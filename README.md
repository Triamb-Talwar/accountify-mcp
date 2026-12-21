# accountify-mcp

The [Model Context Protocol](https://modelcontextprotocol.io) server behind the Accountify plugin for
ChatGPT and Claude. [Accountify](https://accountifyapp.com) is a 1v1 accountability app for Indian
students and first-jobbers: two friends each pick a daily habit and post proof, and a nightly job
settles the day. This server lets someone start and follow a challenge from inside a chat assistant,
while the app stays where the proof and settlement happen.

I designed the sign-in and safety model and wrote the server with Claude Code. It is extracted from the
private app repository, so it shows the design and the code, but it is not a standalone deployable.

## Tools

Signed out (no account needed):

| Tool | What it does |
|---|---|
| `find_challenge_templates` | Browse habit challenge templates |
| `plan_accountability_challenge` | Plan a 1v1 challenge: habit, days, stake |
| `get_accountify_app` | Link to the app |

Signed in (acts as the user):

| Tool | What it does |
|---|---|
| `my_status` | Today's matches, proof status for me and my friend, streaks |
| `challenge_friend` | Send a match invite to a friend's username |
| `invite_message` | A ready message for a friend who isn't on Accountify yet |
| `start_partner_challenge` | Start a solo challenge where the assistant itself is the accountability partner (no friend or app needed) |
| `log_proof` | The assistant logs today's proof, only after judging in the conversation that it shows the habit (one log per day) |

## Design highlights

- **Lazy sign-in.** Planning tools work signed out. Account tools return a tool-level
  `_meta["mcp/www_authenticate"]` result, because a plain HTTP 401 doesn't trigger ChatGPT's connect
  screen. OAuth protected-resource metadata is served per RFC 9728.
- **No second account.** Sign-in uses an OAuth server (WorkOS Connect) with a login page that reuses the
  app's own Google sign-in, so the chat user is the app user.
- **The database rules still decide everything.** The server verifies the access token (issuer, audience,
  expiry) with `jose`, takes the user id, mints a short-lived Firebase custom token for **that user
  only**, and calls Firestore as that user. A dedicated service account can only mint tokens and has no
  direct database access, so the security rules apply to the assistant exactly as they do to the app.
- **Untrusted text.** Names and task text written by other users are treated as untrusted in tool output
  (prompt-injection defence).
- **Honest tool hints.** Read-only tools are marked read-only, and write tools say so.
- **Reviewer sandbox.** A fixed demo account for app reviewers, with its password in a secret, not in
  source. It is rebuilt on each sign-in and can only challenge its own demo friend.

See [`docs/design.md`](docs/design.md) for the full write-up.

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

## Running the tests

Requires Node 22.

```
npm install
npm test
```

`npm test` runs the unit tests with Node's built-in test runner. The emulator-backed suites
(`npm run test:emulator`) need a Firebase emulator configuration and the app's Firestore rules, which
are not part of this extract.

## Configuration

Copy `.env.example` to `.env` and fill in your own values. `WORKOS_API_KEY` and `REVIEWER_PASSWORD`
are meant to be Cloud Functions secrets, not environment files. Nothing secret belongs in this
repository.
