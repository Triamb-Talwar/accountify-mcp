import { createHash, timingSafeEqual } from "node:crypto";
import type { firestore } from "firebase-admin";

import { directMatch } from "./account";
import { deleteAllFor } from "./partner";

// Demo sign-in for OpenAI/Anthropic app reviewers. They get a fixed sandbox account (no Google
// account of ours, no public password sign-up): email below + the REVIEWER_PASSWORD secret.
// The sandbox can only challenge its own demo friend (account.ts) and is hidden from leaderboards.

export const REVIEWER_EMAIL = "reviewer@accountifyapp.com";
export const REVIEWER_UID = "demo_reviewer";
const FRIEND_UID = "demo_reviewer_friend";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** The reviewer uid when the email + password match the secret; null otherwise (or when unset). */
export function reviewerUid(email: unknown, password: unknown, secret = process.env.REVIEWER_PASSWORD): string | null {
  if (!secret || typeof email !== "string" || typeof password !== "string") return null;
  if (email.trim().toLowerCase() !== REVIEWER_EMAIL) return null;
  return timingSafeEqual(digest(password), digest(secret)) ? REVIEWER_UID : null;
}

const profile = (name: string, username: string) => ({
  displayName: name, displayNameLower: name.toLowerCase(), username, usernameLower: username,
  email: `${username}@accountifyapp.com`, emailLower: `${username}@accountifyapp.com`,
  coins: 1000, totalDebts: 0, paidDebts: 0, honorScore: 1, streaks: { gym: 0, leetcode: 0 },
  isPrivate: true, timezone: "Asia/Kolkata", _reviewerDemo: true,
});

/** (Re)builds the sandbox on every reviewer sign-in: two users, one invite to them, no leftover test invites. */
export async function resetReviewerSandbox(db: firestore.Firestore, now = new Date()): Promise<void> {
  const far = new Date("2099-01-01T00:00:00Z");
  await db.doc(`users/${REVIEWER_UID}`).set(
    { ...profile("App Reviewer", "app_reviewer"), isPremium: true, subscriptionExpiresAt: far }, { merge: true });
  await db.doc(`users/${FRIEND_UID}`).set(profile("Demo Friend", "demo_friend"), { merge: true });
  await deleteAllFor(db, REVIEWER_UID);
  const sent = await db.collection("matches").where("createdBy", "==", REVIEWER_UID).get();
  await Promise.all(sent.docs.map((d) => d.ref.delete()));
  await db.doc("matches/demo_reviewer_invite").set({
    ...directMatch({ uid: FRIEND_UID, name: "Demo Friend" }, { uid: REVIEWER_UID, name: "App Reviewer" },
      { taskType: "gym", coinsPerDay: 25, days: 14 }, now),
    _reviewerDemo: true,
  });
}
