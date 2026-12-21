// Pure logic for the v1 tools: no network, no Firestore, no user data.
import templates from "./templates.json";

export interface Template {
  id: string;
  name: string;
  description: string;
  taskType: string; // 'gym' | 'leetcode' | 'custom'
  customTaskDescription: string | null;
  suggestedDuration: number;
  suggestedStake: number;
  category: string;
}

export const TEMPLATES: Template[] = templates as Template[];

export const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.accountify.accountability_app";

// Mirrors the app's daily settlement (11 PM IST): both done +25 each; one done →
// the winner takes the loser's stake; neither → -25 each. Coins only.
export const BOTH_DONE_BONUS = 25;
export const NEITHER_DONE_PENALTY = 25;

const PROOF: Record<string, string> = {
  gym: "GPS check-in at your gym plus a photo, verified by your partner",
  leetcode: "your LeetCode submission, auto-verified",
  custom: "a photo, short video or note, reviewed by your partner",
};

/** Rank templates by keyword overlap with a free-text goal. */
export function suggestTemplates(goal: string, limit = 3): Template[] {
  const words = goal.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length === 0) return TEMPLATES.slice(0, limit);
  const scored = TEMPLATES.map((t) => {
    const hay = `${t.name} ${t.description} ${t.category} ${t.customTaskDescription ?? ""}`.toLowerCase();
    return { t, score: words.filter((w) => w.length > 2 && hay.includes(w)).length };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.t);
}

export interface CoinScenario {
  label: string;
  yourCoinChange: number;
}

export interface ChallengePlan {
  goal: string;
  days: number;
  stakePerDay: number;
  proof: string;
  checkpoints: { day: number; note: string }[];
  coinScenarios: CoinScenario[];
  tips: string[];
}

/** Build a day-by-day accountability plan with the coin math for a 1v1 match. */
export function planChallenge(goal: string, days: number, stakePerDay: number, taskType = "custom"): ChallengePlan {
  if (!Number.isInteger(days) || days < 3 || days > 92) throw new RangeError("days must be 3–92");
  if (!Number.isInteger(stakePerDay) || stakePerDay < 1 || stakePerDay > 500) {
    throw new RangeError("stake must be 1–500 coins per day");
  }
  const marks = [1, 3, 7, 14, 21, 30, 45, 60, 66, 75, 92].filter((d) => d <= days);
  if (!marks.includes(days)) marks.push(days);
  const noteFor = (d: number) =>
    d === 1 ? "Day 1: submit proof before 11 PM IST, even a small win counts" :
    d === 3 ? "First milestone: three days in a row" :
    d === 7 ? "One week: review what time of day works best and lock it in" :
    d === 66 ? "Day 66: the average time for a habit to feel automatic (Lally et al., UCL 2009)" :
    d === days ? "Final day: finish strong and decide whether to run it back" :
    `Day ${d}: check your streak and your partner's`;
  return {
    goal,
    days,
    stakePerDay,
    proof: PROOF[taskType] ?? PROOF.custom,
    checkpoints: marks.map((d) => ({ day: d, note: noteFor(d) })),
    coinScenarios: [
      { label: "You both finish every day", yourCoinChange: BOTH_DONE_BONUS * days },
      { label: "You finish every day, your partner never does", yourCoinChange: stakePerDay * days },
      { label: "You miss every day, your partner never misses", yourCoinChange: -stakePerDay * days },
      { label: "Neither of you ever finishes", yourCoinChange: -NEITHER_DONE_PENALTY * days },
    ],
    tips: [
      "Pick a partner who will actually check your proof.",
      "Sick or travelling? Request a leave day in the app instead of losing the day.",
      "Missed yesterday? Streak Repair can restore a broken streak (it does not refund coins).",
    ],
  };
}
