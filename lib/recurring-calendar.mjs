// Pure UTC calendar-date helpers for recurring invoice schedules.
// The scheduler uses the original start day, not the previous month's clipped day.
function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('Expected YYYY-MM-DD');
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.toISOString().slice(0, 10) !== value) throw new Error('Invalid calendar date');
  return { year, month, day };
}
function formatDate(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
export function occurrenceDate(startDate, cadence, index) {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid occurrence index');
  const { year, month, day } = parseDate(startDate);
  if (cadence === 'weekly') {
    const d = new Date(Date.UTC(year, month - 1, day));
    d.setUTCDate(d.getUTCDate() + index * 7);
    return d.toISOString().slice(0, 10);
  }
  const months = { monthly: 1, quarterly: 3, annually: 12 }[cadence];
  if (!months) throw new Error('Unsupported cadence');
  const targetMonth = month - 1 + index * months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12 + 1;
  return formatDate(targetYear, normalizedMonth, Math.min(day, daysInMonth(targetYear, normalizedMonth)));
}
export function nextOccurrenceAfter(startDate, cadence, afterDate) {
  parseDate(afterDate);
  if (afterDate < startDate) return startDate;
  // Bound iteration to 100 years of weekly schedules.
  for (let i = 1; i <= 5300; i++) {
    const next = occurrenceDate(startDate, cadence, i);
    if (next > afterDate) return next;
  }
  throw new Error('Schedule exceeds supported horizon');
}
