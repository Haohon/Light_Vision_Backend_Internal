
// assets/js/config.js
// export function getApiBase() {
//   // 0) Explicit override (inject in index.html or env build)
//   if (window.__S5_API_BASE__) return String(window.__S5_API_BASE__).replace(/\/$/, '');

//   const { protocol, host } = window.location;

//   // 1) If you’ve reverse-proxied the API to the same origin, use that.
//   //    (Your FE can call /api/... and /socket.io/... without CORS/mixed-content)
//   //    To actually use same-origin, just set your API calls to relative paths or keep this base.
//   const sameOrigin = `${protocol}//${host}`;

//   // 2) Dev ports → API port mapping (keeps your current behavior)
//   //    - 4000 (your FE) → 8081 (API)
//   //    - 5173 (Vite)    → 8081 (API)
//   const mappedHost = host.replace(/:(4000|5173)$/, ':8081');
//   const mappedBase = `${protocol}//${mappedHost}`;

//   // 3) Fallback (local dev no proxy)
//   const fallback = `${protocol}//localhost:8081`;

//   // Prefer same-origin if you’ve put a reverse proxy in front; otherwise mapped.
//   // NOTE: fetch errors are handled in api.js; we don’t try to probe here to keep it synchronous.
//   return (host && !/:\d+$/.test(host)) ? sameOrigin : mappedBase || fallback;
// }

// assets/js/config.js
// export function getApiBase() {
//   // 0) Explicit override (inject in index.html or env build)
//   if (window.__S5_API_BASE__) return String(window.__S5_API_BASE__).replace(/\/$/, '');

//   const { protocol, hostname, port } = window.location;

//   // If no explicit port (behind reverse proxy / default 80/443), use same origin.
//   if (!port) return `${protocol}//${hostname}`;

//   // Port mapping by environment
//   // - prod FE 4000  -> API 8081
//   // - vite 5173     -> API 8081
//   // - staging FE 4100 -> API 8181
//   const map = {
//     "4000": "8081",
//     "5173": "8081",
//     "4100": "8181",
//   };

//   const apiPort = map[port] || "8081";
//   return `${protocol}//${hostname}:${apiPort}`;
// }

// assets/js/config.js
export function getApiBase() {
  if (window.__S5_API_BASE__) return String(window.__S5_API_BASE__).replace(/\/$/, '');

  const { protocol, hostname, port } = window.location;

  // If served via Nginx on 5174, API is same-origin (Nginx proxies /api and /socket.io)
  if (port === "5174") return `${protocol}//${hostname}:${port}`;

  // Existing mappings
  const map = { "4000": "8081", "5173": "8081", "4100": "8181" };
  const apiPort = map[port] || "8081";
  return `${protocol}//${hostname}:${apiPort}`;
}

export function getMapboxAccessToken() {
  const token = String(window.__S5_MAPBOX_TOKEN__ || '').trim();
  if (!token) {
    throw new Error('V1 Mapbox runtime configuration is missing');
  }
  return token;
}
