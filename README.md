# accountify-mcp

**The MCP server that lets people start and follow a habit challenge from inside ChatGPT or Claude, with
sign-in that reuses their app account and a design where the assistant can never do more than the user
could in the app.**

[Accountify](https://accountifyapp.com) is a 1v1 accountability app for Indian students and first-jobbers:
two friends each pick a daily habit and post proof, and a nightly job settles the day. It is
[live on Google Play](https://play.google.com/store/apps/details?id=com.accountify.accountability_app).
This server is the plugin behind it for ChatGPT and Claude.

The interesting part is the security model. An AI assistant acting on someone's account is a
prompt-injection risk, so the server never gets database power of its own. It signs in as the user, and
the app's existing security rules decide what is allowed.

I designed the sign-in and safety model and wrote the server with Claude Code. It is extracted from the
private app repository, so it shows the design and the code, but it is not a standalone deployable.

## What it offers

Eight tools: three planning tools that work signed out, and five that act as the signed-in user.

| Tool | What it does |
|---|---|
| `find_challenge_templates`, `plan_accountability_challenge`, `get_accountify_app` | Browse templates, plan a 1v1 challenge, get the app (no account needed) |
| `my_status` | Today's matches, proof status for me and my friend, streaks |
| `challenge_friend` | Send a match invite to a friend's username |
| `invite_message` | A ready message for a friend who isn't on Accountify yet |
| `start_partner_challenge` | A solo challenge where the assistant itself is the accountability partner |
| `log_proof` | The assistant logs today's proof only after judging that it shows the habit (one log per day) |

## How it works

- **Lazy sign-in.** Planning tools work signed out. Account tools return a tool-level
  `_meta["mcp/www_authenticate"]` result, because a plain HTTP 401 doesn't trigger ChatGPT's connect
  screen. OAuth protected-resource metadata is served per RFC 9728.
- **No second account.** Sign-in uses an OAuth server (WorkOS Connect) with a login page that reuses the
  app's Google sign-in, so the chat user is the app user.
- **The database rules still decide everything.** The server verifies the access token (issuer, audience,
  expiry) with `jose`, takes the user id, mints a short-lived Firebase custom token for that user only,
  and calls Firestore as that user. A dedicated service account can only mint tokens and has no direct
  database access.
- **Untrusted text.** Names and task text written by other users are treated as untrusted in tool output.
- **Honest tool hints.** Read-only tools are marked read-only, and write tools say so.
- **Reviewer sandbox.** A fixed demo account for app reviewers, with its password in a secret. It is
  rebuilt on each sign-in and can only challenge its own demo friend.

See [`docs/design.md`](docs/design.md) for the full write-up.

## Tech stack

TypeScript on Node 22, the Model Context Protocol SDK, Firebase (Cloud Functions, Auth, Firestore),
`jose` for token verification, WorkOS Connect for OAuth, `zod` for input schemas, and Node's built-in
test runner.

## Layout

| Path | What |
|---|---|
| `src/server.ts` | Tool registration and annotations |
| `src/auth.ts` | Token verification, protected-resource metadata, lazy sign-in result |
| `src/account.ts` | Signed-in tools: act as the user against Firestore |
| `src/partner.ts` | Partner-challenge logic (the assistant acts as the partner) |
| `src/plan.ts`, `src/templates.json` | Planning tools and challenge templates |
| `src/reviewer.ts` | Reviewer sandbox sign-in |
| `src/index.ts` | Cloud Functions entry point |

## How to run

Requires Node 22.

```
npm install
npm test
```

`npm test` runs the unit tests with Node's built-in test runner. The emulator-backed suites
(`npm run test:emulator`) need a Firebase emulator configuration and the app's Firestore rules, which
are not part of this extract. To deploy, copy `.env.example` to `.env` and set your own Firebase
project, OAuth issuer and public URL. `WORKOS_API_KEY` and `REVIEWER_PASSWORD` belong in Cloud Functions
secrets, not in files.

## Honest limits

- It depends on a Firebase project and the app's Firestore data model and security rules, none of which
  are included, so it won't run on its own.
- Platform review and connector behaviour are outside my control. As of mid-November, ChatGPT's connect
  step had an unresolved platform-side problem, so I treat the signed-in flow there as unverified.
- I make no claims about user numbers or adoption.
