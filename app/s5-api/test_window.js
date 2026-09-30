function parseDateTime(text) {
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function malaysiaDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return formatter.formatToParts(date).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});
}
function defaultNightOperationWindow(referenceDate = new Date()) {
  const parts = malaysiaDateParts(referenceDate);
  const todayMy = `${parts.year}-${parts.month}-${parts.day}`;
  const to = new Date(`${todayMy}T07:00:00.000+08:00`);
  const from = new Date(new Date(`${todayMy}T19:00:00.000+08:00`).getTime() - 24 * 60 * 60 * 1000);
  return { from, to };
}
function nightOperationWindow(query = {}) {
  const defaultWindow = defaultNightOperationWindow();
  const days = Number(query.days || query.historicalDays || 0);
  if (days > 0 && !query.from) {
    const to = parseDateTime(query.to) || defaultWindow.to;
    const from = new Date(to.getTime() - (days * 24 * 60 * 60 * 1000));
    return { from, to };
  }
  const from = parseDateTime(query.from) || defaultWindow.from;
  const to = parseDateTime(query.to) || defaultWindow.to;
  return to > from ? { from, to } : defaultWindow;
}

console.log(nightOperationWindow({ days: 7 }));
