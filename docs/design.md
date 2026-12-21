# Design: your Accountify account inside ChatGPT and Claude

Goal: a chat assistant becomes a way to find Accountify and start a challenge, while the app stays
where the work happens (proof, reminders, the 11 PM settlement). A good chat ends with two people in
the app.

## What users can do

| Tool | What it does | Writes? |
|---|---|---|
| Planning tools (no sign-in) | Find templates, plan a challenge, get the app | no |
| `my_status` | Today's matches: did I post proof, did my friend, my streaks and coins | no |
| `challenge_friend` | Send a match invite to a friend's username (habit, days, coins per day). It appears in their Invites tab exactly as an app-made invite would | yes, as the user |
| `invite_message` | For a friend who isn't on the app yet: a ready WhatsApp message with the store link and "challenge me at @username" | no |

Deliberately not in the assistant: posting proof (camera, GPS and video stay in the app), real-money
features, accepting invites, and leave requests.

## Sign-in

- **An OAuth server is required** by ChatGPT and Claude (client metadata documents, dynamic client
  registration, tokens, JWKS). The design uses WorkOS Connect in standalone mode for that.
- **The login page is the app's own.** It reuses the app's Google sign-in (Firebase Auth) and hands the
  Firebase user id to the OAuth server, so the assistant user *is* the app user. No email matching, no
  second account.
- **Lazy sign-in.** Tools that need an account return a tool-level `mcp/www_authenticate` result, which
  triggers the connect screen. Signed-out planning tools keep working. Protected-resource metadata is
  published at `/.well-known/oauth-protected-resource`.

## Safety: the database rules still decide everything

- The server verifies the access token (issuer, audience equal to the server's own URL, expiry), takes
  the user id, mints a short-lived Firebase custom token for **that user only**, and calls Firestore
  **as that user**. Every existing security rule (match limits, debt lock, no real money, clean names)
  therefore applies unchanged to the assistant.
- It runs under a dedicated service account that can only mint tokens, with no direct database access.
- Anything another user wrote (names, task text) is treated as untrusted text in tool output.
- Write tools declare themselves honestly in their annotations, and `challenge_friend` asks for
  confirmation in chat.

## Testing approach

Unit tests cover planning, auth and the account logic. Emulator-backed tests run the signed-in tools
against the real security rules and check that an assistant-made invite is identical to an app-made one.

## Reviewer access

App reviewers need to sign in without a real account. A "Reviewing this app?" form on the login page
accepts a fixed reviewer email and a password held in a secret. It signs in to a private sandbox user
that is rebuilt on every reviewer sign-in with one pending invite from a demo friend, and it can only
challenge that demo friend. No email/password sign-up is enabled on the project, and the function will
not deploy until the secret exists.
