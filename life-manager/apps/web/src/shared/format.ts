/** Display formatters shared by several features (money in cents, FIRE horizon). */

/** The two fields of a FIRE projection that `formatFireDuration` reads. */
export interface FireDurationInput {
  years_to_fi?: number;
  months_to_fi?: number;
}

export function formatBrlCents(cents: unknown): string {
  const raw = Number(cents ?? 0);
  const safeCents = Number.isFinite(raw) ? Math.round(raw) : 0;
  const sign = safeCents < 0 ? '-' : '';
  const abs = Math.abs(safeCents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const wholeFormatted = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}R$ ${wholeFormatted},${frac}`;
}

export function formatUsdCents(cents: unknown): string {
  const raw = Number(cents ?? 0);
  const safeCents = Number.isFinite(raw) ? Math.round(raw) : 0;
  const sign = safeCents < 0 ? '-' : '';
  const abs = Math.abs(safeCents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const wholeFormatted = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$ ${wholeFormatted}.${frac}`;
}

export function formatFireDuration(fire: FireDurationInput | null | undefined): string {
  if (!fire) return '0Y 0M';
  const monthsRaw = Number(fire.months_to_fi);
  if (Number.isFinite(monthsRaw) && monthsRaw > 0) {
    const totalMonths = Math.round(monthsRaw);
    const years = Math.floor(totalMonths / 12);
    const remMonths = totalMonths % 12;
    return `${years}Y ${remMonths}M`;
  }
  const yearsRaw = Number(fire.years_to_fi);
  if (Number.isFinite(yearsRaw) && yearsRaw > 0) {
    const totalMonths = Math.round(yearsRaw * 12);
    const years = Math.floor(totalMonths / 12);
    const remMonths = totalMonths % 12;
    return `${years}Y ${remMonths}M`;
  }
  return '0Y 0M';
}
