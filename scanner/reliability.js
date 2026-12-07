// A 90% one-sided Wilson lower confidence bound for a binomial win rate.
// z = Phi^-1(0.90); do not use 1.645 (the 90% two-sided / 95% one-sided value).
export const RELIABILITY_CONFIDENCE_LEVEL = 0.90;
const Z_90_ONE_SIDED = 1.2815515655446004;

export function reliabilityScore(wins, losses) {
  if (!Number.isInteger(wins) || !Number.isInteger(losses) ||
      wins < 0 || losses < 0) return null;
  const n = wins + losses;
  if (n === 0) return null;
  const p = wins / n;
  const z2 = Z_90_ONE_SIDED ** 2;
  const lower = (
    p + z2 / (2 * n) -
    Z_90_ONE_SIDED * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)
  ) / (1 + z2 / n);
  return Math.max(0, Math.min(100, lower * 100));
}
