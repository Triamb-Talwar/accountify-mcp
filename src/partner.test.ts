import assert from "node:assert/strict";
import { test } from "node:test";

import { COLLECTION, deleteAllFor, logProof, progress, startChallenge } from "./partner";

const EMU = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const base = { id: "c1", habit: "Read 20 pages", proof: "photo of the page", days: 30, startDate: "2026-10-20" };

test("streak counts back from today, or from yesterday while today is still open", () => {
  const c = { ...base, checkins: { "2026-10-20": "p", "2026-10-22": "p", "2026-10-23": "p", "2026-10-24": "p" } };
  const open = progress(c, "2026-10-25");
  assert.deepEqual([open.day, open.loggedToday, open.streak, open.daysDone, open.daysMissed], [6, false, 3, 4, 1]);
  const logged = progress({ ...c, checkins: { ...c.checkins, "2026-10-25": "p" } }, "2026-10-25");
  assert.deepEqual([logged.loggedToday, logged.streak, logged.daysMissed], [true, 4, 1]);
  assert.equal(progress(c, "2026-10-27").streak, 0); // missed the 25th and 26th: streak broken
});

test("a challenge is finished after its last day", () => {
  assert.equal(progress({ ...base, days: 3, checkins: {} }, "2026-10-22").finished, false);
  assert.equal(progress({ ...base, days: 3, checkins: {} }, "2026-10-23").finished, true);
});

test("emulator: start, log once a day, cap of 3, account deletion wipes them", { skip: !EMU }, async () => {
  const admin = await import("firebase-admin");
  const app = admin.initializeApp({ projectId: "demo-accountify" }, "partner-test");
  const db = app.firestore();
  const now = new Date("2026-10-25T10:00:00Z");

  const s = await startChallenge(db, "solo", { habit: "Read 20 pages", proof: "photo of the page", days: 30 }, now);
  assert.equal(s.ok, true);
  const first = await logProof(db, "solo", undefined, "page 41 of Atomic Habits", now);
  const again = await logProof(db, "solo", undefined, "second try", now);
  assert.equal(first.ok && first.challenge.streak, 1);
  assert.equal(again.ok && again.challenge.daysDone, 1); // same day: not counted twice
  const doc = await db.collection(COLLECTION).doc((s as { challenge: { challengeId: string } }).challenge.challengeId).get();
  assert.equal(doc.get("checkins")["2026-10-25"], "page 41 of Atomic Habits");

  assert.equal((await logProof(db, "someone-else", doc.id, "x", now)).ok, false); // other users can't log to it
  await startChallenge(db, "solo", { habit: "Sleep by 11", proof: "screenshot", days: 14 }, now);
  await startChallenge(db, "solo", { habit: "No reels", proof: "screen time", days: 7 }, now);
  assert.equal((await startChallenge(db, "solo", { habit: "4th", proof: "x", days: 7 }, now)).ok, false);
  assert.equal((await logProof(db, "solo", undefined, "ambiguous", now)).ok, false); // 3 running: must say which

  await deleteAllFor(db, "solo");
  assert.equal((await db.collection(COLLECTION).where("uid", "==", "solo").get()).size, 0);
  await app.delete();
});
