import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

const CACHE_ROOT = String(
  process.env.BASEMAP_CACHE_DIR || '/app/logs/basemap-cache'
).trim();
const CACHE_MAX_AGE_MS = Math.max(
  24 * 60 * 60 * 1000,
  Number(process.env.BASEMAP_CACHE_MAX_AGE_MS || 30 * 24 * 60 * 60 * 1000)
);
const UPSTREAM_TIMEOUT_MS = Math.max(
  2_000,
  Number(process.env.BASEMAP_UPSTREAM_TIMEOUT_MS || 12_000)
);
const MAX_TILE_BYTES = 3 * 1024 * 1024;
const THEMES = new Set(['dark', 'light']);
const SERVICE_BOUNDS = {
  west: 100.5,
  south: 2.0,
  east: 102.8,
  north: 4.5,
};
const inFlightTiles = new Map();

const tileLatitude = (y, zoom) => {
  const n = Math.PI - (2 * Math.PI * y) / (2 ** zoom);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};

const tileBounds = (zoom, x, y) => ({
  west: (x / (2 ** zoom)) * 360 - 180,
  east: ((x + 1) / (2 ** zoom)) * 360 - 180,
  north: tileLatitude(y, zoom),
  south: tileLatitude(y + 1, zoom),
});

const intersectsServiceBounds = (zoom, x, y) => {
  const bounds = tileBounds(zoom, x, y);
  return bounds.east >= SERVICE_BOUNDS.west
    && bounds.west <= SERVICE_BOUNDS.east
    && bounds.north >= SERVICE_BOUNDS.south
    && bounds.south <= SERVICE_BOUNDS.north;
};

export function validateBasemapTile(theme, zoomValue, xValue, yValue) {
  const zoom = Number(zoomValue);
  const x = Number(xValue);
  const y = Number(yValue);
  const maxCoordinate = (2 ** zoom) - 1;
  const valid = THEMES.has(theme)
    && Number.isInteger(zoom)
    && zoom >= 0
    && zoom <= 20
    && Number.isInteger(x)
    && Number.isInteger(y)
    && x >= 0
    && y >= 0
    && x <= maxCoordinate
    && y <= maxCoordinate
    && intersectsServiceBounds(zoom, x, y);
  if (!valid) {
    const error = new Error('Basemap tile is outside the supported Kuala Lumpur area');
    error.status = 400;
    throw error;
  }
  return { theme, zoom, x, y };
}

const cachePathFor = ({ theme, zoom, x, y }) => (
  path.join(CACHE_ROOT, theme, String(zoom), String(x), `${y}.png`)
);

const upstreamUrlFor = ({ theme, zoom, x, y }) => {
  const style = theme === 'dark' ? 'dark_all' : 'light_all';
  return `https://basemaps.cartocdn.com/${style}/${zoom}/${x}/${y}@2x.png`;
};

const readCachedTile = async (filePath) => {
  try {
    const fileStat = await stat(filePath);
    return {
      buffer: await readFile(filePath),
      fresh: Date.now() - fileStat.mtimeMs <= CACHE_MAX_AGE_MS,
    };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
};

const fetchUpstreamTile = async (tile) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(upstreamUrlFor(tile), {
      headers: {
        Accept: 'image/png,image/*;q=0.8',
        'User-Agent': 'KL-Light-Vision/1.0',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`Basemap upstream returned HTTP ${response.status}`);
      error.status = 502;
      throw error;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_TILE_BYTES) {
      const error = new Error('Basemap upstream returned an invalid tile');
      error.status = 502;
      throw error;
    }
    return buffer;
  } catch (error) {
    if (error.name === 'AbortError') {
      const timeoutError = new Error('Basemap upstream timed out');
      timeoutError.status = 504;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

const writeCachedTile = async (filePath, buffer) => {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryPath, buffer);
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
};

export async function getBasemapTile(theme, zoomValue, xValue, yValue) {
  const tile = validateBasemapTile(theme, zoomValue, xValue, yValue);
  const cacheKey = `${tile.theme}/${tile.zoom}/${tile.x}/${tile.y}`;
  const existing = inFlightTiles.get(cacheKey);
  if (existing) return existing;

  const request = (async () => {
    const filePath = cachePathFor(tile);
    const cached = await readCachedTile(filePath);
    if (cached?.fresh) return { buffer: cached.buffer, cacheStatus: 'HIT' };

    try {
      const buffer = await fetchUpstreamTile(tile);
      await writeCachedTile(filePath, buffer);
      return { buffer, cacheStatus: cached ? 'REFRESH' : 'MISS' };
    } catch (error) {
      if (cached?.buffer) {
        return { buffer: cached.buffer, cacheStatus: 'STALE' };
      }
      throw error;
    }
  })().finally(() => {
    inFlightTiles.delete(cacheKey);
  });

  inFlightTiles.set(cacheKey, request);
  return request;
}

const longitudeToTileX = (longitude, zoom) => Math.floor(
  ((longitude + 180) / 360) * (2 ** zoom)
);
const latitudeToTileY = (latitude, zoom) => Math.floor(
  (1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI)
    / 2
    * (2 ** zoom)
);

export async function prewarmBasemapTiles() {
  const tiles = [];
  for (const theme of THEMES) {
    for (let zoom = 10; zoom <= 12; zoom += 1) {
      const minX = longitudeToTileX(101.43, zoom);
      const maxX = longitudeToTileX(101.95, zoom);
      const minY = latitudeToTileY(3.35, zoom);
      const maxY = latitudeToTileY(2.93, zoom);
      for (let x = minX; x <= maxX; x += 1) {
        for (let y = minY; y <= maxY; y += 1) {
          tiles.push({ theme, zoom, x, y });
        }
      }
    }
  }

  let nextIndex = 0;
  let warmed = 0;
  let failed = 0;
  const workers = Array.from({ length: Math.min(8, tiles.length) }, async () => {
    while (nextIndex < tiles.length) {
      const tile = tiles[nextIndex];
      nextIndex += 1;
      try {
        await getBasemapTile(tile.theme, tile.zoom, tile.x, tile.y);
        warmed += 1;
      } catch {
        failed += 1;
      }
    }
  });
  await Promise.all(workers);
  return { total: tiles.length, warmed, failed };
}
