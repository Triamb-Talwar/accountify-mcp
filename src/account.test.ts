import { test } from "node:test";
import assert from "node:assert/strict";

import {
  UserFirestore, challengeFriend, directMatch, endpoints, fromFields, istDate, matchLimit, myStatus, summarize, toFields,
} from "./account";
import { REVIEWER_EMAIL, resetReviewerSandbox, reviewerUid } from "./reviewer";

const NOW = new Date("2026-10-22T20:00:00Z"); // 01:30 IST on the 23rd

test("IST date rolls over at IST midnight, not UTC", () => {
  assert.equal(istDate(NOW), "2026-10-23");
  assert.equal(istDate(new Date("2026-10-22T18:00:00Z")), "2026-10-22");
});

test("match limit mirrors the app: Pro only while the subscription is live", () => {
  assert.equal(matchLimit({}, NOW), 3);
  assert.equal(matchLimit({ isPremium: true, subscriptionExpiresAt: new Date("2026-11-01") }, NOW), 10);
  assert.equal(matchLimit({ isPremium: true, subscriptionExpiresAt: new Date("2026-10-01") }, NOW), 3);
  assert.equal(matchLimit({ isPremium: true }, NOW), 3);
});

test("a plugin invite has exactly the fields the app's createMatch writes", () => {
  const m = directMatch({ uid: "a", name: "Asha" }, { uid: "b", name: "Bilal" },
    { taskType: "custom", coinsPerDay: 50, days: 14, customTaskName: "Sleep before 11" }, NOW);
  assert.deepEqual(Object.keys(m).sort(), ["createdAt", "createdBy", "currentStreak", "customTaskName", "durationDays",
    "endDate", "stake", "startDate", "status", "taskType", "totalTasks", "user1Id", "user1Name", "user2Id", "user2Name"]);
  assert.equal(m.status, "pending");
  assert.equal(m.isRealMoney, undefined); // never real money
  assert.equal(directMatch({ uid: "a", name: "A" }, { uid: "b", name: "B" },
    { taskType: "gym", coinsPerDay: 25, customTaskName: "ignored" }, NOW).customTaskName, undefined);
});

test("Firestore REST encoding round-trips", () => {
  const o = { s: "x", n: 3, f: 1.5, b: true, z: null, d: NOW, a: [1, "y"], m: { user1: 0 } };
  assert.deepEqual(fromFields(toFields(o)), o);
});

test("summary is from my side of the match", () => {
  const m = { id: "m1", user1Id: "b", user2Id: "a", user1Name: "Bilal", user2Name: "Asha", status: "active",
    taskType: "gym", stake: 25, currentStreak: { user1: 4, user2: 2 }, durationDays: 30,
    startDate: new Date("2026-10-10T00:00:00Z") };
  const s = summarize("a", m, { completed: true }, null, NOW);
  assert.deepEqual([s.friend, s.myStreak, s.friendStreak, s.iPostedToday, s.friendPostedToday, s.daysLeft],
    ["Bilal", 2, 4, true, false, 18]);
});

// ---- against the Firestore + Auth emulators with the real security rules ----
const EMU = process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST;

test("reviewer sign-in needs the exact email and the secret password", () => {
  assert.equal(reviewerUid(REVIEWER_EMAIL, "s3cret-pass", "s3cret-pass"), "demo_reviewer");
  assert.equal(reviewerUid(" Reviewer@AccountifyApp.com ", "s3cret-pass", "s3cret-pass"), "demo_reviewer");
  assert.equal(reviewerUid(REVIEWER_EMAIL, "wrong", "s3cret-pass"), null);
  assert.equal(reviewerUid("someone@gmail.com", "s3cret-pass", "s3cret-pass"), null);
  assert.equal(reviewerUid(REVIEWER_EMAIL, "", ""), null); // secret unset: demo sign-in is off
});

test("emulator: challenge_friend passes the live rules; blocked cases stay blocked", { skip: !EMU }, async () => {
  const admin = await import("firebase-admin");
  const app = admin.initializeApp({ projectId: "demo-accountify" }, "plugin-test");
  const fs = app.firestore();
  const user = (name: string, extra = {}) => ({
    displayName: name, username: name.toLowerCase(), usernameLower: name.toLowerCase(), coins: 500,
    isPremium: false, unpaidDebts: 0, ...extra,
  });
  await fs.doc("users/asha").set(user("Asha"));
  await fs.doc("users/bilal").set(user("Bilal"));
  await fs.doc("users/poor").set(user("Poor", { coins: 10 }));

  const ep = endpoints("demo-accountify", "fake-api-key");
  const mint = (uid: string) => app.auth().createCustomToken(uid);
  const asha = await UserFirestore.signIn("asha", mint, ep);

  const ok = await challengeFriend(asha, "@Bilal", { taskType: "custom", coinsPerDay: 50, days: 14, customTaskName: "Read 20 pages" }, new Date());
  assert.equal(ok.ok, true);
  const saved = (await fs.doc(`matches/${(ok as { matchId: string }).matchId}`).get()).data()!;
  assert.equal(saved.status, "pending");
  assert.equal(saved.user2Id, "bilal");

  assert.equal((await challengeFriend(asha, "nobody_here", { taskType: "gym", coinsPerDay: 25 }, new Date())).ok, false);
  assert.equal((await challengeFriend(asha, "asha", { taskType: "gym", coinsPerDay: 25 }, new Date())).ok, false);

  // rules still enforce stake cover: 'poor' has 10 coins, can't stake 50
  const poor = await UserFirestore.signIn("poor", mint, ep);
  const denied = await challengeFriend(poor, "bilal", { taskType: "gym", coinsPerDay: 50 }, new Date());
  assert.equal(denied.ok, false);
  assert.equal((denied as { reason: string }).reason, "not_allowed");

  // free plan: 3 live matches max (asha has 1; add 2 more, then the 4th is refused before writing)
  await challengeFriend(asha, "bilal", { taskType: "gym", coinsPerDay: 25 }, new Date());
  await challengeFriend(asha, "bilal", { taskType: "leetcode", coinsPerDay: 25 }, new Date());
  const fourth = await challengeFriend(asha, "bilal", { taskType: "gym", coinsPerDay: 25 }, new Date());
  assert.equal((fourth as { reason: string }).reason, "match_limit");

  // my_status as Bilal sees the 3 pending invites from his side
  const bilal = await UserFirestore.signIn("bilal", mint, ep);
  const st = await myStatus(bilal, new Date());
  assert.equal(st.matches.length, 3);
  assert.ok(st.matches.every((m) => m.friend === "Asha" && m.status === "pending"));

  // reviewer sandbox: sees the seeded invite, can challenge only the demo friend, resets cleanly
  await resetReviewerSandbox(fs);
  const rev = await UserFirestore.signIn("demo_reviewer", mint, ep);
  assert.equal((await myStatus(rev, new Date())).matches.length, 1);
  assert.equal((await challengeFriend(rev, "demo_friend", { taskType: "gym", coinsPerDay: 25 }, new Date())).ok, true);
  assert.equal((await challengeFriend(rev, "bilal", { taskType: "gym", coinsPerDay: 25 }, new Date())).ok, false);
  await resetReviewerSandbox(fs);
  assert.equal((await myStatus(rev, new Date())).matches.length, 1);
  await app.delete();
});
