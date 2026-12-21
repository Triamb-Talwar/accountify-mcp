import { createRemoteJWKSet, jwtVerify } from "jose";

// Sign-in for the v2 account tools. The authorization server is WorkOS Connect (Standalone):
// it runs the OAuth flow ChatGPT/Claude require, our own login page signs the user in with
// Firebase, and the access token's `sub` is the Firebase uid. Nothing here is active until
// MCP_AUTH_ISSUER is set, so deploying this code alone changes nothing.

export const RESOURCE = process.env.MCP_RESOURCE ?? "https://accountifyapp.com/mcp";
export const METADATA_URL = "https://accountifyapp.com/.well-known/oauth-protected-resource";
const ISSUER = process.env.MCP_AUTH_ISSUER; // e.g. https://<your-subdomain>.authkit.app

export const authEnabled = () => Boolean(ISSUER);

const jwks = ISSUER ? createRemoteJWKSet(new URL(`${ISSUER}/oauth2/jwks`)) : null;

/** The Firebase uid from a valid bearer token; null when absent; throws when present but invalid. */
export async function uidFromAuthHeader(header: string | undefined): Promise<string | null> {
  if (!header?.startsWith("Bearer ") || !jwks) return null;
  const { payload } = await jwtVerify(header.slice(7), jwks, { issuer: ISSUER, audience: RESOURCE });
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("token has no subject");
  return payload.sub;
}

/** RFC 9728 metadata: tells ChatGPT/Claude where to sign the user in. */
export const protectedResourceMetadata = () => ({
  resource: RESOURCE,
  authorization_servers: [ISSUER],
  bearer_methods_supported: ["header"],
});

export const WWW_AUTHENTICATE = `Bearer resource_metadata="${METADATA_URL}"`;

/** Tools that need a signed-in user: calling one without a token gets a 401 (lazy sign-in). */
export const ACCOUNT_TOOLS = new Set(["my_status", "challenge_friend", "invite_message", "start_partner_challenge", "log_proof"]);

/** Thrown by an account tool when the caller has no token; server.ts turns it into ChatGPT's link prompt. */
export class SignInRequired extends Error {
  constructor() { super("Connect your Accountify account to use this."); }
}

/** ChatGPT shows its "Connect" UI only for a tool error carrying this, not for an HTTP 401. */
export const SIGN_IN_RESULT = {
  content: [{ type: "text" as const, text: "Connect your Accountify account to use this." }],
  isError: true,
  _meta: { "mcp/www_authenticate": [
    `${WWW_AUTHENTICATE}, error="insufficient_scope", error_description="Connect your Accountify account to continue"`,
  ] },
};
