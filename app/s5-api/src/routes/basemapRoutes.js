import { Router } from 'express';
import { getBasemapTile } from '../services/basemapTileService.js';

const router = Router();

router.get('/:theme/:zoom/:x/:y.png', async (req, res) => {
  try {
    const result = await getBasemapTile(
      String(req.params.theme || '').toLowerCase(),
      req.params.zoom,
      req.params.x,
      req.params.y,
    );
    return res
      .status(200)
      .set({
        'Cache-Control': 'public, max-age=604800, stale-while-revalidate=2592000',
        'Content-Type': 'image/png',
        'X-Basemap-Cache': result.cacheStatus,
      })
      .send(result.buffer);
  } catch (error) {
    return res.status(error.status || 502).json({
      error: error.message || 'Basemap tile is unavailable',
    });
  }
});

export default router;
