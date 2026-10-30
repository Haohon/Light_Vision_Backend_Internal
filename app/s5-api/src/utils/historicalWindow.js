/*
 * A window of the Historical rail: a whole hour, or a quarter or half of one
 * (user, 23 Oct: "see by 15 minute and 30 minute and 1 hour window data
 * change"). `span` is 15, 30 or 60 minutes; `minute` is where the window
 * starts inside its hour, aligned to the span. Anything else asks for the
 * whole hour, as every request did before.
 *
 * Nothing extra is stored for this: readings, rule events and state
 * transitions are all kept with their own times, so a shorter window is only a
 * narrower look at the same records.
 */
export const HISTORICAL_SUB_HOUR_SPANS = Object.freeze([15, 30]);

export function historicalWindowOf(query = {}) {
  const span = HISTORICAL_SUB_HOUR_SPANS.includes(Number(query.span)) ? Number(query.span) : 60;
  if (span === 60) return { span, minute: 0 };
  const asked = Math.trunc(Number(query.minute));
  const minute = Number.isFinite(asked) ? Math.min(59, Math.max(0, asked)) : 0;
  return { span, minute: Math.floor(minute / span) * span };
}
