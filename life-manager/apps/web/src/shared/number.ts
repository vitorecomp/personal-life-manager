/** Lenient numeric parsing shared by the feature models (API payloads mix numbers and strings). */

export function safeFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function clampPercentage(value: unknown, fallback = 0): number {
  const num = safeFiniteNumber(value, fallback);
  const clamped = Math.min(100, Math.max(0, num));
  return Math.round(clamped * 10) / 10;
}
