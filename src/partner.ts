import type { firestore } from "firebase-admin";

import { istDate } from "./account";

// "ChatGPT is my partner": a solo challenge that lives in the assistant. The user shows proof in the
// chat, the assistant (which can see photos) judges it and logs the day here; a scheduled task in
// ChatGPT can call my_status every night to nudge. No photos are stored, only the date and a short note.
// Written with the admin SDK (clients can't touch this collection), always scoped to the token's uid.

export const COLLECTION = "partnerChallenges";
export const MAX_ACTIVE = 3;

export interface PartnerChallenge {
  id: string;
  habit: string;
  proof: string;
  days: number;
  startDate: string; // IST YYYY-MM-DD
  checkins: Record<string, string>; // IST date -> what the proof showed
}

const DAY = 86400000;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Where a challenge stands on `today`: streak counts back from today (or yesterday if today isn't logged yet). */
export function progress(c: PartnerChallenge, today: string) {
  const dayNumber = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.startDate}T00:00:00Z`)) / DAY) + 1;
  const loggedToday = today in c.checkins;
  let streak = 0;
  for (let d = loggedToday ? today : addDays(today, -1); d in c.checkins; d = addDays(d, -1)) streak++;
  const done = Object.keys(c.checkins).filter((d) => d >= c.startDate && d <= today).length;
  return {
    challengeId: c.id,
    habit: c.habit,
    proof: c.proof,
    day: Math.min(dayNumber, c.days),
    of: c.days,
    loggedToday,
    streak,
    daysDone: done,
    daysMissed: Math.max(0, Math.min(dayNumber, c.days) - done - (loggedToday ? 0 : 1)),
    finished: dayNumber > c.days,
  };
}

export type Progress = ReturnType<typeof progress>;

const toChallenge = (d: firestore.DocumentSnapshot): PartnerChallenge => ({
  id: d.id,
  habit: String(d.get("habit")),
  proof: String(d.get("proof")),
  days: Number(d.get("days")),
  startDate: String(d.get("startDate")),
  checkins: (d.get("checkins") ?? {}) as Record<string, string>,
});

export async function listActive(db: firestore.Firestore, uid: string, now: Date): Promise<Progress[]> {
  const snap = await db.collection(COLLECTION).where("uid", "==", uid).get();
  const today = istDate(now);
  return snap.docs.map((d) => progress(toChallenge(d), today)).filter((p) => !p.finished);
}

export async function startChallenge(db: firestore.Firestore, uid: string,
  input: { habit: string; proof: string; days: number }, now: Date) {
  const active = await listActive(db, uid, now);
  if (active.length >= MAX_ACTIVE) {
    return { ok: false as const, detail: `You already have ${MAX_ACTIVE} partner challenges running. Finish one first.` };
  }
  const ref = db.collection(COLLECTION).doc();
  const doc = { uid, habit: input.habit, proof: input.proof, days: input.days, startDate: istDate(now), checkins: {}, createdAt: now };
  await ref.set(doc);
  return { ok: true as const, challenge: progress({ id: ref.id, ...doc }, istDate(now)) };
}

/** Logs today's proof once; a second call the same day just returns the current progress. */
export async function logProof(db: firestore.Firestore, uid: string, challengeId: string | undefined, note: string, now: Date) {
  const active = await listActive(db, uid, now);
  const target = challengeId ? active.find((p) => p.challengeId === challengeId) : active.length === 1 ? active[0] : undefined;
  if (!target) {
    return { ok: false as const, detail: active.length ? "Say which challenge this proof is for." : "There's no partner challenge running. Start one first.",
      active: active.map((p) => ({ challengeId: p.challengeId, habit: p.habit })) };
  }
  const today = istDate(now);
  const ref = db.collection(COLLECTION).doc(target.challengeId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.get("uid") !== uid) throw new Error("not your challenge");
    if (!(today in ((snap.get("checkins") ?? {}) as object))) tx.update(ref, { [`checkins.${today}`]: note });
  });
  return { ok: true as const, challenge: progress(toChallenge(await ref.get()), today) };
}

/** Account deletion (auth user removed) wipes the user's partner challenges too. */
export async function deleteAllFor(db: firestore.Firestore, uid: string): Promise<void> {
  const snap = await db.collection(COLLECTION).where("uid", "==", uid).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}
