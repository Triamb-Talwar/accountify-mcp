import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import { onRequest } from "firebase-functions/v2/https";

import { UserFirestore, endpoints } from "./account";
import { deleteAllFor } from "./partner";
import { ACCOUNT_TOOLS, SignInRequired, WWW_AUTHENTICATE, authEnabled, protectedResourceMetadata, uidFromAuthHeader } from "./auth";
import { REVIEWER_EMAIL, resetReviewerSandbox, reviewerUid } from "./reviewer";
import { createServer } from "./server";

// Separate Functions codebase ("mcp"): deploying it never touches the app's
// functions. Stateless Streamable HTTP with plain JSON responses (no SSE), so it
// fits Cloud Functions' request model. v1 tools need no sign-in; the v2 account
// tools exist only once MCP_AUTH_ISSUER is configured (see auth.ts).

let app: admin.app.App | undefined;
const firebase = () => (app ??= admin.initializeApp());

// The Firebase web API key is public (it ships in the app); it only names the project.
const EP = endpoints(process.env.GCLOUD_PROJECT ?? "your-firebase-project", process.env.WEB_API_KEY ?? "");

const isAccountCall = (body: unknown) => {
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((c) => c?.method === "tools/call" && ACCOUNT_TOOLS.has(c?.params?.name));
};

/**
 * accountifyapp.com/connect signs the user in with Firebase (same Google account as the app)
 * and posts here. We check the Firebase ID token, require an existing Accountify profile, and
 * tell WorkOS who it is; WorkOS then finishes the OAuth flow for ChatGPT/Claude.
 */
type ConnectBody = { external_auth_id?: unknown; id_token?: unknown; reviewer_email?: unknown; reviewer_password?: unknown };

/** The app user (Firebase ID token), or the app reviewers' sandbox account (reviewer.ts). */
async function connectingUser(body: ConnectBody): Promise<{ uid: string; email?: string; name?: string } | null> {
  if (typeof body.id_token === "string") return firebase().auth().verifyIdToken(body.id_token).catch(() => null);
  const uid = reviewerUid(body.reviewer_email, body.reviewer_password);
  if (!uid) return null;
  await resetReviewerSandbox(firebase().firestore());
  return { uid, email: REVIEWER_EMAIL };
}

async function completeConnect(body: ConnectBody) {
  if (typeof body.external_auth_id !== "string") return { status: 400, json: { error: "bad_request" } };
  const user = await connectingUser(body);
  if (!user) return { status: 401, json: { error: "not_signed_in" } };
  // No app account needed: ChatGPT can be the partner on its own. Friend challenges still need the app.
  const profile = await firebase().firestore().doc(`users/${user.uid}`).get();
  const name = String(profile.get("displayName") ?? user.name ?? "");
  const r = await fetch("https://api.workos.com/authkit/oauth2/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WORKOS_API_KEY}` },
    body: JSON.stringify({
      external_auth_id: body.external_auth_id,
      user: { id: user.uid, email: user.email ?? "", first_name: name.split(" ")[0] || "Accountify", last_name: "" },
    }),
  });
  if (!r.ok) return { status: 502, json: { error: "connect_failed" } };
  return { status: 200, json: { redirect_uri: ((await r.json()) as { redirect_uri: string }).redirect_uri } };
}

export const mcp = onRequest(
  { region: "asia-south1", memory: "256MiB", timeoutSeconds: 30, maxInstances: 10, secrets: ["WORKOS_API_KEY", "REVIEWER_PASSWORD"] },
  async (req, res) => {
    if (req.method === "GET" && req.path.endsWith("/.well-known/oauth-protected-resource") && authEnabled()) {
      res.json(protectedResourceMetadata());
      return;
    }
    if (req.method === "POST" && req.path.endsWith("/connect/complete") && authEnabled()) {
      const out = await completeConnect(req.body ?? {});
      res.status(out.status).json(out.json);
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
      return;
    }

    let uid: string | null = null;
    if (authEnabled()) {
      try {
        uid = await uidFromAuthHeader(req.headers.authorization);
      } catch {
        res.status(401).set("WWW-Authenticate", `${WWW_AUTHENTICATE}, error="invalid_token"`).json({ error: "invalid_token" });
        return;
      }
      // Claude (and the MCP spec) sign in on an HTTP 401; ChatGPT treats that as a broken server and instead
      // wants a tool error carrying the challenge (server.ts SIGN_IN_RESULT).
      if (!uid && isAccountCall(req.body) && !/openai/i.test(req.get("user-agent") ?? "")) {
        res.status(401).set("WWW-Authenticate", WWW_AUTHENTICATE).json({ error: "sign_in_required" });
        return;
      }
    }

    const signedIn = uid;
    const server = createServer(authEnabled() ? {
      account: () => {
        if (!signedIn) throw new SignInRequired();
        return UserFirestore.signIn(signedIn, (u) => firebase().auth().createCustomToken(u), EP);
      },
      partner: () => {
        if (!signedIn) throw new SignInRequired();
        return { db: firebase().firestore(), uid: signedIn };
      },
    } : {});
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  },
);

/** Deleting an account (the app's deleteAccount removes the auth user) also wipes ChatGPT partner challenges. */
export const cleanupPartnerData = functionsV1.region("asia-south1").auth.user().onDelete((user) =>
  deleteAllFor(firebase().firestore(), user.uid));
