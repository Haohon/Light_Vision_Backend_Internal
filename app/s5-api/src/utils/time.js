// src/utils/time.js

export function ensureTsMs(payload) {
  // 1) prefer explicit ts_ms (string or number)
  const tsStr = payload?.ts_ms;
  if (tsStr != null) {
    const n = Number(tsStr);
    if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : Math.round(n * 1000);
  }

  // 2) try generic numeric timestamp
  const ts = Number(payload?.timestamp);
  if (Number.isFinite(ts) && ts > 0) return ts > 1e12 ? ts : Math.round(ts * 1000);

  // 3) ISO-ish fields (with timezone)
  const iso =
    payload?.updated_at || payload?.created_at || payload?.time_stamp || payload?.last_seen;
  if (typeof iso === 'string') {
    const p = Date.parse(iso);
    if (!Number.isNaN(p)) return p;
  }

  // 4) Fallback to server receive time
  return Date.now();
}

// Back-compat alias so kafka_handler.js import works
export const normalizeTsMs = ensureTsMs;
export default ensureTsMs;
