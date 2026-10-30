import { createOtaRollout, getOtaRollout, listOtaRollouts } from '../services/otaRolloutService.js';

export async function startOta(req, res, next) {
  try {
    const job = await createOtaRollout(req.body);
    res.status(201).json(job);
  } catch (e) {
    if (e.status) {
      return res.status(e.status).json({ error: e.message });
    }
    next(e);
  }
}

export async function listOta(req, res, next) {
  try {
    const limit = Number(req.query.limit || 20);
    const page = Number(req.query.page || 1);
    const hasHistoryFilters = [
      'range',
      'from',
      'to',
      'status',
      'target_class',
      'targetClass',
      'page',
    ].some((key) => req.query[key] !== undefined);
    const result = await listOtaRollouts({
      limit: Number.isFinite(limit) ? limit : 20,
      page: Number.isFinite(page) ? page : 1,
      range: req.query.range,
      from: req.query.from,
      to: req.query.to,
      status: req.query.status,
      targetClass: req.query.target_class || req.query.targetClass,
    });
    res.json(hasHistoryFilters ? result : result.rows);
  } catch (e) {
    next(e);
  }
}

export async function getOta(req, res, next) {
  try {
    const job = await getOtaRollout(req.params.id);
    if (!job) return res.status(404).json({ error: 'OTA rollout not found' });
    res.json(job);
  } catch (e) {
    next(e);
  }
}
