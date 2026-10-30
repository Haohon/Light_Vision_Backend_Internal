import { Op, fn, col } from 'sequelize';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { classifyStreetlight } from '../services/streetlightRuleEngine.js';

const limitFor = (value, fallback = 100) => Math.max(1, Math.min(500, Number(value) || fallback));
const offsetFor = (value) => Math.max(0, Number(value) || 0);

export async function findStreetlightStateByIdentifier(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return null;
  const upperKey = key.toUpperCase();

  // Try direct primary key lookup first
  let state = await StreetlightRuleState.findByPk(key, { raw: true });
  if (state) return state;

  if (upperKey !== key) {
    state = await StreetlightRuleState.findByPk(upperKey, { raw: true });
    if (state) return state;
  }

  // Search by identity_key or node_id (exact or case-insensitive)
  state = await StreetlightRuleState.findOne({
    where: {
      [Op.or]: [
        { identity_key: key },
        { identity_key: upperKey },
        { node_id: key },
        { node_id: upperKey },
        { identity_key: { [Op.iLike]: key } },
        { node_id: { [Op.iLike]: key } },
      ],
    },
    raw: true,
  });
  return state || null;
}

export async function listStreetlightHealth(req, res, next) {
  try {
    const where = {};
    if (req.query.status) where.status = String(req.query.status).trim().toUpperCase();
    if (req.query.rule_id) where.active_rule_id = String(req.query.rule_id).trim().toUpperCase();
    if (req.query.source) where.data_source = String(req.query.source).trim().toUpperCase();
    if (req.query.q) {
      const query = `%${String(req.query.q).trim()}%`;
      where[Op.or] = [{ identity_key: { [Op.iLike]: query } }, { node_id: { [Op.iLike]: query } }];
    }
    const result = await StreetlightRuleState.findAndCountAll({
      where,
      limit: limitFor(req.query.limit),
      offset: offsetFor(req.query.offset),
      order: [
        ['last_evaluated_at', 'DESC'],
        ['identity_key', 'ASC'],
      ],
      raw: true,
    });
    return res.json({ count: result.count, rows: result.rows });
  } catch (error) {
    return next(error);
  }
}

export async function getStreetlightHealth(req, res, next) {
  try {
    const rawKey = String(req.params.identityKey || '').trim();
    const state = await findStreetlightStateByIdentifier(rawKey);

    if (req.query.state_only === 'true') {
      res.set('Cache-Control', 'private, no-store');
      return res.json({ state: state || null });
    }

    const upperKey = rawKey.toUpperCase();
    const candidateKeys = Array.from(
      new Set([rawKey, upperKey, state?.identity_key, state?.node_id].filter(Boolean)),
    );

    const [observations, events] = await Promise.all([
      CanonicalNodeObservation.findAll({
        where: {
          [Op.or]: [
            { identity_key: { [Op.in]: candidateKeys } },
            { node_id: { [Op.in]: candidateKeys } },
          ],
        },
        limit: 25,
        order: [
          ['source_timestamp', 'DESC'],
          ['id', 'DESC'],
        ],
        raw: true,
      }),
      StreetlightRuleEvent.findAll({
        where: {
          identity_key: { [Op.in]: candidateKeys },
        },
        limit: 50,
        order: [
          ['occurred_at', 'DESC'],
          ['id', 'DESC'],
        ],
        raw: true,
      }),
    ]);

    if (!state && !observations.length && !events.length) {
      return res.status(404).json({ error: 'Street-light health state not found' });
    }
    return res.json({ state: state || null, observations, events });
  } catch (error) {
    return next(error);
  }
}

export async function listStreetlightRuleEvents(req, res, next) {
  try {
    const where = {};
    if (req.params.identityKey) {
      const rawKey = String(req.params.identityKey || '').trim();
      const upperKey = rawKey.toUpperCase();
      const state = await findStreetlightStateByIdentifier(rawKey);
      const candidateKeys = Array.from(
        new Set([rawKey, upperKey, state?.identity_key, state?.node_id].filter(Boolean)),
      );
      where.identity_key = { [Op.in]: candidateKeys };
    }
    if (req.query.rule_id) where.rule_id = String(req.query.rule_id).trim().toUpperCase();
    const result = await StreetlightRuleEvent.findAndCountAll({
      where,
      limit: limitFor(req.query.limit),
      offset: offsetFor(req.query.offset),
      order: [
        ['occurred_at', 'DESC'],
        ['id', 'DESC'],
      ],
      raw: true,
    });
    return res.json({ count: result.count, rows: result.rows });
  } catch (error) {
    return next(error);
  }
}

export async function listStreetlightAreaEpisodes(req, res, next) {
  try {
    const groupId = String(req.params.groupId || '').trim();
    if (!groupId) return res.status(400).json({ error: 'groupId is required' });
    const scopeKey = `v2:group:${groupId.toUpperCase()}`;
    const events = await StreetlightRuleEvent.findAll({
      where: { identity_key: scopeKey, rule_id: 'R13' },
      order: [
        ['occurred_at', 'ASC'],
        ['id', 'ASC'],
      ],
      raw: true,
    });
    const episodes = [];
    let active = null;
    events.forEach((event) => {
      if (event.transition === 'ACTIVATED') {
        if (active) episodes.push(active);
        active = {
          id: event.id,
          group_id: groupId,
          first_seen_at: event.occurred_at,
          last_seen_at: event.occurred_at,
          resolved_at: null,
          status: 'active',
          latest_payload: event.evidence,
        };
      } else if (event.transition === 'RESOLVED' && active) {
        active.last_seen_at = event.occurred_at;
        active.resolved_at = event.occurred_at;
        active.status = 'resolved';
        active.resolution_payload = event.evidence;
        episodes.push(active);
        active = null;
      }
    });
    if (active) episodes.push(active);
    episodes.reverse();
    const limit = limitFor(req.query.limit);
    const offset = offsetFor(req.query.offset);
    return res.json({
      count: episodes.length,
      items: episodes.slice(offset, offset + limit),
      authority: 'streetlight_rule_engine_v2',
    });
  } catch (error) {
    return next(error);
  }
}

export async function streetlightHealthSummary(req, res, next) {
  try {
    const [statusRows, ruleRows] = await Promise.all([
      StreetlightRuleState.findAll({
        attributes: ['status', [fn('COUNT', col('identity_key')), 'count']],
        group: ['status'],
        raw: true,
      }),
      StreetlightRuleState.findAll({
        attributes: ['active_rule_id', [fn('COUNT', col('identity_key')), 'count']],
        where: { active_rule_id: { [Op.ne]: null } },
        group: ['active_rule_id'],
        raw: true,
      }),
    ]);
    return res.json({
      by_status: Object.fromEntries(statusRows.map((row) => [row.status, Number(row.count)])),
      by_active_rule: Object.fromEntries(
        ruleRows.map((row) => [row.active_rule_id, Number(row.count)]),
      ),
    });
  } catch (error) {
    return next(error);
  }
}

export async function replayStreetlightDecision(req, res, next) {
  try {
    const observationId = Number(req.body?.observation_id);
    const stored = Number.isInteger(observationId)
      ? await CanonicalNodeObservation.findByPk(observationId, { raw: true })
      : null;
    const observation = stored?.canonical_payload || req.body?.observation;
    if (!observation)
      return res.status(400).json({ error: 'observation_id or canonical observation is required' });
    const decision = classifyStreetlight(
      observation,
      req.body?.context || {},
      req.body?.config || {},
    );
    return res.json({ persisted: false, observation_id: stored?.id || null, decision });
  } catch (error) {
    return next(error);
  }
}
