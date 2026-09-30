// s5-web/server.js
import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000; // Frontend port
const MAPBOX_ACCESS_TOKEN = String(process.env.MAPBOX_ACCESS_TOKEN || '').trim();

if (!MAPBOX_ACCESS_TOKEN) {
  throw new Error('MAPBOX_ACCESS_TOKEN is required to start the V1 frontend');
}

const serializeForJavaScript = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');

const runtimeConfig = `window.__S5_MAPBOX_TOKEN__ = ${serializeForJavaScript(MAPBOX_ACCESS_TOKEN)};\n`;

app.get('/runtime-config.js', (_req, res) => {
  res
    .status(200)
    .set({
      'Cache-Control': 'no-store, max-age=0',
      'Content-Type': 'application/javascript; charset=utf-8',
      Pragma: 'no-cache',
    })
    .send(runtimeConfig);
});

// ---------------------------
// 1️⃣ Serve static files
// ---------------------------
app.use('/assets', express.static(path.join(__dirname, 'assets')));


app.use(express.static(__dirname));

// ---------------------------
// 2️⃣ Serve index.html for SPA routes
// ---------------------------
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ---------------------------
// 3️⃣ Start server
// ---------------------------
app.listen(PORT, () => {
  console.log(`Frontend running at http://localhost:${PORT}`);
});
