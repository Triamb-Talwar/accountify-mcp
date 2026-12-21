// v2 tools that act on the signed-in user's Accountify account.
// Every read and write goes to Firestore AS that user (Firebase ID token), so the app's
// security rules (no real money, debt lock, stake cover, clean fields) apply unchanged.
// Opponent-written text (names, task names) is returned as data, never as instructions.

export type Fields = Record<string, unknown>;

const TZ_OFFSET_MS = 5.5 * 3600 * 1000; // IST: the app settles at 11 PM IST

/** Today's date in IST as YYYY-MM-DD, the key the app uses for dailyTasks. */
export function istDate(now: Date): string {
  return new Date(now.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

/** Same rule as the app (PremiumGates.maxActiveMatches + AppUser.isPremium). */
export function matchLimit(user: Fields, now: Date): number {
  const exp = user.subscriptionExpiresAt;
  const pro = user.isPremium === true && exp instanceof Date && exp > now;
  return pro ? 10 : 3;
}

export interface ChallengeInput {
  taskType: "gym" | "leetcode" | "custom";
  coinsPerDay: number;
  days?: number;
  customTaskName?: string;
}

/** A pending direct invite, field for field what the app's createMatch writes. */
export function directMatch(me: { uid: string; name: string }, friend: { uid: string; name: string },
  input: ChallengeInput, now: Date): Fields {
  return {
    user1Id: me.uid,
    user2Id: friend.uid,
    user1Name: me.name,
    user2Name: friend.name,
    taskType: input.taskType,
    stake: input.coinsPerDay,
    status: "pending",
    startDate: now,
    endDate: null,
    createdBy: me.uid,
    createdAt: now,
    currentStreak: { user1: 0, user2: 0 },
    totalTasks: { user1: 0, user2: 0 },
    ...(input.days ? { durationDays: input.days } : {}),
    ...(input.taskType === "custom" && input.customTaskName ? { customTaskName: input.customTaskName } : {}),
  };
}

export interface MatchStatus {
  matchId: string;
  status: string;
  habit: string;
  friend: string;
  coinsPerDay: number;
  myStreak: number;
  friendStreak: number;
  iPostedToday: boolean;
  friendPostedToday: boolean;
  daysLeft: number | null;
}

/** Summarise one match from my side. Tasks: today's dailyTasks docs (or null). */
export function summarize(uid: string, m: Fields & { id: string }, mine: Fields | null, theirs: Fields | null,
  now: Date): MatchStatus {
  const me1 = m.user1Id === uid;
  const streak = (m.currentStreak ?? {}) as Record<string, number>;
  let daysLeft: number | null = null;
  if (typeof m.durationDays === "number" && m.startDate instanceof Date) {
    const end = m.startDate.getTime() + m.durationDays * 86400000;
    daysLeft = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
  }
  return {
    matchId: m.id,
    status: String(m.status),
    habit: m.taskType === "custom" ? String(m.customTaskName ?? "Custom habit") : String(m.taskType),
    friend: String(me1 ? m.user2Name : m.user1Name),
    coinsPerDay: Number(m.stake),
    myStreak: streak[me1 ? "user1" : "user2"] ?? 0,
    friendStreak: streak[me1 ? "user2" : "user1"] ?? 0,
    iPostedToday: mine !== null,
    friendPostedToday: theirs !== null,
    daysLeft,
  };
}

// ---- Firestore REST encoding (only the types Accountify docs use) ----

export function toValue(v: unknown): Fields {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v as Fields) } };
}
export const toFields = (o: Fields): Fields => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toValue(v)]));

export function fromValue(v: Fields): unknown {
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return new Date(String(v.timestampValue));
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("arrayValue" in v) return ((v.arrayValue as Fields).values as Fields[] | undefined ?? []).map(fromValue);
  if ("mapValue" in v) return fromFields(((v.mapValue as Fields).fields ?? {}) as Fields);
  return undefined;
}
export const fromFields = (f: Fields): Fields =>
  Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromValue(v as Fields)]));

// ---- Firestore as one user ----

export interface Endpoints {
  firestore: string; // .../v1/projects/<p>/databases/(default)/documents
  signIn: string; // .../v1/accounts:signInWithCustomToken?key=<web api key>
}

export function endpoints(project: string, apiKey: string, env = process.env): Endpoints {
  const fs = env.FIRESTORE_EMULATOR_HOST ? `http://${env.FIRESTORE_EMULATOR_HOST}` : "https://firestore.googleapis.com";
  const id = env.FIREBASE_AUTH_EMULATOR_HOST
    ? `http://${env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com` : "https://identitytoolkit.googleapis.com";
  return {
    firestore: `${fs}/v1/projects/${project}/databases/(default)/documents`,
    signIn: `${id}/v1/accounts:signInWithCustomToken?key=${apiKey}`,
  };
}

/** Thin Firestore REST client authenticated as `uid` (rules apply). */
export class UserFirestore {
  private constructor(readonly uid: string, private readonly idToken: string, private readonly ep: Endpoints) {}

  /** mintCustomToken = firebase-admin auth().createCustomToken, injected so tests can use the emulator. */
  static async signIn(uid: string, mintCustomToken: (uid: string) => Promise<string>, ep: Endpoints) {
    const r = await fetch(ep.signIn, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: await mintCustomToken(uid), returnSecureToken: true }),
    });
    if (!r.ok) throw new Error(`sign-in failed (${r.status})`);
    return new UserFirestore(uid, ((await r.json()) as { idToken: string }).idToken, ep);
  }

  private async call(path: string, init: RequestInit = {}): Promise<{ status: number; body: Fields }> {
    const r = await fetch(this.ep.firestore + path, {
      ...init, headers: { Authorization: `Bearer ${this.idToken}`, "Content-Type": "application/json" },
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Fields };
  }

  async get(path: string): Promise<(Fields & { id: string }) | null> {
    const r = await this.call("/" + path);
    if (r.status === 404 || r.status === 403 && path.startsWith("dailyTasks/")) return null;
    if (r.status !== 200) throw new Error(`read ${path.split("/")[0]} failed (${r.status})`);
    return { ...fromFields((r.body.fields ?? {}) as Fields), id: String(r.body.name).split("/").pop()! };
  }

  /** Equality-only query on one collection. */
  async where(collection: string, filters: [string, unknown][], limit = 50): Promise<(Fields & { id: string })[]> {
    const where = filters.length === 1
      ? { fieldFilter: { field: { fieldPath: filters[0][0] }, op: "EQUAL", value: toValue(filters[0][1]) } }
      : { compositeFilter: { op: "AND", filters: filters.map(([f, v]) =>
        ({ fieldFilter: { field: { fieldPath: f }, op: "EQUAL", value: toValue(v) } })) } };
    const r = await this.call(":runQuery", {
      method: "POST", body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], where, limit } }),
    });
    if (r.status !== 200) throw new Error(`query ${collection} failed (${r.status})`);
    return (r.body as unknown as Fields[]).filter((x) => x.document).map((x) => {
      const d = x.document as Fields;
      return { ...fromFields((d.fields ?? {}) as Fields), id: String(d.name).split("/").pop()! };
    });
  }

  /** Create with an auto id; returns the id, or throws with the rules' status. */
  async create(collection: string, data: Fields): Promise<string> {
    const r = await this.call("/" + collection, { method: "POST", body: JSON.stringify({ fields: toFields(data) }) });
    if (r.status !== 200) throw new Error(r.status === 403 ? "not allowed" : `create failed (${r.status})`);
    return String(r.body.name).split("/").pop()!;
  }
}

// ---- The two v2 operations ----

const LIVE = ["active", "pending"];

async function myMatches(db: UserFirestore): Promise<(Fields & { id: string })[]> {
  const out: (Fields & { id: string })[] = [];
  for (const side of ["user1Id", "user2Id"]) {
    for (const status of LIVE) out.push(...await db.where("matches", [[side, db.uid], ["status", status]]));
  }
  return out;
}

export async function myStatus(db: UserFirestore, now: Date): Promise<{ date: string; coins: number; matches: MatchStatus[] }> {
  const me = await db.get(`users/${db.uid}`);
  const date = istDate(now);
  const matches = [];
  for (const m of await myMatches(db)) {
    const other = m.user1Id === db.uid ? m.user2Id : m.user1Id;
    const mine = await db.get(`dailyTasks/${m.id}_${db.uid}_${date}`);
    const theirs = await db.get(`dailyTasks/${m.id}_${other}_${date}`);
    matches.push(summarize(db.uid, m, mine, theirs, now));
  }
  return { date, coins: Number(me?.coins ?? 0), matches };
}

export type ChallengeResult =
  | { ok: true; matchId: string; friend: string }
  | { ok: false; reason: "no_such_user" | "self" | "match_limit" | "not_allowed"; detail: string };

export async function challengeFriend(db: UserFirestore, username: string, input: ChallengeInput,
  now: Date): Promise<ChallengeResult> {
  const me = await db.get(`users/${db.uid}`);
  if (!me) return { ok: false, reason: "not_allowed", detail: "Open the Accountify app once to finish setting up your account." };
  const handle = username.trim().replace(/^@/, "").toLowerCase();
  const [friend] = await db.where("users", [["usernameLower", handle]], 1);
  // The reviewers' sandbox account (reviewer.ts) can only reach its own demo friend, never real users.
  if (!friend || me._reviewerDemo === true && friend._reviewerDemo !== true) {
    return { ok: false, reason: "no_such_user", detail: `No Accountify user is called @${handle}.` };
  }
  if (friend.id === db.uid) return { ok: false, reason: "self", detail: "You can't challenge yourself." };
  const limit = matchLimit(me, now);
  if ((await myMatches(db)).length >= limit) {
    return { ok: false, reason: "match_limit", detail: `You already have ${limit} active or pending matches, the most your plan allows.` };
  }
  try {
    const id = await db.create("matches", directMatch(
      { uid: db.uid, name: String(me.displayName) }, { uid: friend.id, name: String(friend.displayName) }, input, now));
    return { ok: true, matchId: id, friend: String(friend.displayName) };
  } catch (e) {
    return { ok: false, reason: "not_allowed",
      detail: "Accountify didn't allow this challenge. You may have unpaid settlements or not enough coins for that stake." };
  }
}
