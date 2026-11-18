/*
 * One-off (user, 29 Oct 2026): past nights judged under the CURRENT rule
 * engine, so the Historical map defines device faults the way the live map
 * does (the three device fault layers, the control path not checked).
 *
 * Every gateway lantern with readings in the window has its readings replayed
 * through the current engine exactly as the live path judges them
 * (rulesetReconciliationService.replayLatches: as of Kafka arrival, the lamp
 * command it reports, its own timetable, the current-sensor history), and its
 * rule events in the window are replaced by the ones that replay writes --
 * the same rows appendTransitionEvents writes live. The old events are copied
 * to streetlight_rule_events_archive first, under one batch id, so the
 * rewrite can be undone:
 *
 *   INSERT INTO streetlight_rule_events SELECT <columns> FROM
 *     streetlight_rule_events_archive WHERE archive_batch = '<batch>';
 *   (after deleting the batch's replacement rows, tagged evidence.rejudged)
 *
 * The window's edges join the stored history: a lantern whose replay at the
 * window's start differs from the fault the stored events had open then gets
 * the change written at the start, and one whose replay ends on a different
 * fault than the live state took over with gets it written at the end.
 * Lanterns with no reading in the window keep their events.
 *
 *   node rejudgeHistoricalRuleEvents.js                     dry run
 *   node rejudgeHistoricalRuleEvents.js --apply
 *   node rejudgeHistoricalRuleEvents.js --from <iso> --to <iso>
 */
import { QueryTypes } from 'sequelize';
import sequelize from './src/config/db.js';
import { invalidateHistoricalStore } from './src/services/historicalNightStore.js';
import StreetlightRuleEvent from './src/models/StreetlightRuleEvent.js';
import {
  RULESET_VERSION,
  classifyStreetlight,
  reduceStreetlightLifecycle,
} from './src/services/streetlightRuleEngine.js';
import {
  evaluationClock,
  streetlightConfigForSource,
} from './src/services/streetlightRuleEngineV2.js';
import { resolveSwitchWindow } from './src/services/nodeSwitchWindowService.js';
import { cycleAt, currentSensorHistory } from './src/services/lanternStateService.js';

const CANONICAL = 'CANONICAL_HEARTBEAT_V1';
const argument = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};
const apply = process.argv.includes('--apply');
// 21 Oct 12:00 MYT (the workbook engine went live at 14:02) to the moment
// the current ruleset took over live judging (29 Oct 03:54:18Z).
const START = new Date(argument('from') || '2026-10-21T04:00:00Z');
const END = new Date(argument('to') || '2026-10-29T03:54:18.347Z');
// Readings before the window that set the state it opens with: the previous
// night's, for a lamp fault a day of silence does not clear.
const WARMUP_MS = 12 * 60 * 60 * 1000;
const CHUNK_MS = 60 * 60 * 1000;
const BATCH = `rejudge-${new Date().toISOString()}`;
const DEVICE_RULES = new Set([
  'R04',
  'R05',
  'R06',
  'R07',
  'R08',
  'R09',
  'R14',
  'R16',
  'R17',
  'R18',
  'R19',
  'R20',
  'R21',
  'R22',
]);
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

const ms = (value) => {
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : NaN;
};
const config = streetlightConfigForSource(CANONICAL);

// The lamp command the node reports, as the live path reads it
// (rulesetReconciliationService.commandFromLampCtrl).
function commandFromLampCtrl(observation = {}) {
  const value = Number(observation.lamp_ctrl);
  if (
    ![0, 1, 2].includes(value) ||
    observation.lamp_ctrl === null ||
    observation.lamp_ctrl === undefined
  )
    return undefined;
  return {
    effective_command: value === 0 ? 'OFF' : value === 1 ? 'ON' : 'DIM',
    source: 'raw_lamp_ctrl',
    deterministic: true,
    evidence: { lamp_ctrl: value },
  };
}

const lanterns = new Map();
async function lanternOf(identityKey, nodeId) {
  let entry = lanterns.get(identityKey);
  if (entry) return entry;
  const nodeKey = String(nodeId || identityKey)
    .trim()
    .toUpperCase();
  entry = {
    identityKey,
    nodeId: nodeId || null,
    window: await resolveSwitchWindow(nodeKey, { node_id: nodeKey }).catch(() => null),
    currentSensor: await currentSensorHistory(identityKey).catch(() => null),
    state: {},
    opened: false,
    inWindow: false,
    events: [],
  };
  lanterns.set(identityKey, entry);
  return entry;
}

const eventRows = (
  entry,
  { previousRule, nextRule, action, at, sourceTimestamp, decision, observationId, boundary = null },
) => {
  const common = {
    identity_key: entry.identityKey,
    node_id: entry.nodeId,
    data_source: CANONICAL,
    occurred_at: at,
    source_timestamp: sourceTimestamp,
    rule_version: decision?.engine_version || RULESET_VERSION,
    config_version: decision?.config_version || RULESET_VERSION,
    evidence: {
      ...(decision || {}),
      rejudged: { batch: BATCH, ruleset: RULESET_VERSION, ...(boundary ? { boundary } : {}) },
    },
    observation_id: observationId ?? null,
  };
  const rows = [];
  if (action === 'replaced' && previousRule)
    rows.push({ ...common, rule_id: previousRule, transition: 'RESOLVED_REPLACED' });
  if (['activated', 'replaced'].includes(action) && nextRule)
    rows.push({ ...common, rule_id: nextRule, transition: 'ACTIVATED' });
  if (action === 'resolved' && previousRule)
    rows.push({ ...common, rule_id: previousRule, transition: 'RESOLVED' });
  return rows;
};

// A change between two active rules written at a window edge.
const edgeAction = (before, after) =>
  before && after ? 'replaced' : after ? 'activated' : before ? 'resolved' : null;

async function storedOpenAtStart() {
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) identity_key, rule_id, transition
    FROM streetlight_rule_events
    WHERE occurred_at >= :since AND coalesce(source_timestamp, occurred_at) < :start
    ORDER BY identity_key, coalesce(source_timestamp, occurred_at) DESC, id DESC
  `,
    {
      replacements: { since: new Date(START.getTime() - 60 * 24 * 3600 * 1000), start: START },
      type: QueryTypes.SELECT,
    },
  );
  return new Map(
    rows.map((row) => [row.identity_key, row.transition === 'ACTIVATED' ? row.rule_id : null]),
  );
}

// The fault the live state carried on from the window's end: the first event
// after it says what it ended, else the stored state is unchanged since.
async function liveAtEnd(keys) {
  const after = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) identity_key, rule_id, transition
    FROM streetlight_rule_events
    WHERE identity_key IN (:keys) AND occurred_at >= :end AND coalesce(source_timestamp, occurred_at) >= :end
    ORDER BY identity_key, coalesce(source_timestamp, occurred_at), id
  `,
    { replacements: { keys, end: END }, type: QueryTypes.SELECT },
  );
  const states = await sequelize.query(
    'SELECT identity_key, active_rule_id FROM streetlight_rule_states WHERE identity_key IN (:keys)',
    { replacements: { keys }, type: QueryTypes.SELECT },
  );
  const result = new Map(states.map((row) => [row.identity_key, row.active_rule_id || null]));
  for (const row of after)
    result.set(row.identity_key, row.transition === 'ACTIVATED' ? null : row.rule_id);
  return result;
}

async function replay(openAtStart) {
  let readings = 0;
  for (let from = START.getTime() - WARMUP_MS; from < END.getTime(); from += CHUNK_MS) {
    const to = Math.min(from + CHUNK_MS, END.getTime());
    const rows = await sequelize.query(
      `
      SELECT id, identity_key, node_id, received_at, canonical_payload
      FROM canonical_node_observations
      WHERE data_source = :source AND source_timestamp >= :from AND source_timestamp < :to
      ORDER BY source_timestamp, id
    `,
      {
        replacements: { source: CANONICAL, from: new Date(from), to: new Date(to) },
        type: QueryTypes.SELECT,
      },
    );
    for (const row of rows) {
      if (!row.canonical_payload || typeof row.canonical_payload !== 'object') continue;
      const observation = {
        ...row.canonical_payload,
        received_at: row.canonical_payload.received_at || row.received_at,
      };
      const entry = await lanternOf(row.identity_key, row.node_id);
      const sourceMs = ms(observation.source_timestamp);
      if (sourceMs >= START.getTime() && !entry.opened) {
        // The window opens: join the stored history.
        entry.opened = true;
        entry.inWindow = true;
        const before = openAtStart.get(entry.identityKey) || null;
        const after = entry.state.active_rule_id || null;
        if (before !== after) {
          entry.events.push(
            ...eventRows(entry, {
              previousRule: before,
              nextRule: after,
              action: edgeAction(before, after),
              at: START,
              sourceTimestamp: START,
              decision: entry.lastDecision,
              boundary: 'window_start',
            }),
          );
        }
      }
      const arrived = evaluationClock(
        observation,
        new Date(ms(observation.received_at) || sourceMs + 1),
      );
      const decision = classifyStreetlight(
        observation,
        {
          now: arrived,
          command_result: commandFromLampCtrl(observation),
          expected_on:
            entry.window && Number.isFinite(entry.window.onMinute)
              ? cycleAt(entry.window, arrived.getTime()).phase === 'ACTIVE'
              : undefined,
          current_sensor: entry.currentSensor,
          gps_time_valid: Number(observation.gps_timefix) > 0,
        },
        config,
      );
      const previousRule = entry.state.active_rule_id || null;
      const transition = reduceStreetlightLifecycle(entry.state, decision, config);
      if (entry.opened) {
        entry.events.push(
          ...eventRows(entry, {
            previousRule,
            nextRule: transition.active_rule_id || null,
            action: transition.action,
            at: new Date(decision.as_of || decision.evaluated_at || arrived),
            sourceTimestamp: observation.source_timestamp,
            decision,
            observationId: row.id,
          }),
        );
      }
      entry.state = transition;
      entry.lastDecision = decision;
      readings += 1;
    }
    process.stdout.write(
      `\r  replayed to ${new Date(to).toISOString()} · ${readings} readings · ${lanterns.size} lanterns   `,
    );
  }
  process.stdout.write('\n');
  return readings;
}

// Distinct lanterns per rule per night (12:00-12:00 MYT), for the report.
const nightOf = (atMs) =>
  new Date(atMs + MYT_OFFSET_MS - 12 * 3600 * 1000).toISOString().slice(0, 10);
function tally(rows) {
  const out = {};
  for (const row of rows) {
    if (row.transition !== 'ACTIVATED') continue;
    const night = nightOf(ms(row.source_timestamp || row.occurred_at));
    out[night] ||= {};
    (out[night][row.rule_id] ||= new Set()).add(row.identity_key);
  }
  return out;
}

async function main() {
  console.log(
    `window ${START.toISOString()} -> ${END.toISOString()} · ruleset ${RULESET_VERSION} · ${apply ? 'APPLY' : 'dry run'}`,
  );
  const openAtStart = await storedOpenAtStart();
  const readings = await replay(openAtStart);
  const replayed = [...lanterns.values()].filter((entry) => entry.inWindow);
  const keys = replayed.map((entry) => entry.identityKey);

  const endState = await liveAtEnd(keys);
  let endJoins = 0;
  for (const entry of replayed) {
    const before = entry.state.active_rule_id || null;
    const after = endState.has(entry.identityKey) ? endState.get(entry.identityKey) : before;
    if (before === after) continue;
    endJoins += 1;
    const edge = new Date(END.getTime() - 1000);
    entry.events.push(
      ...eventRows(entry, {
        previousRule: before,
        nextRule: after,
        action: edgeAction(before, after),
        at: edge,
        sourceTimestamp: edge,
        decision: entry.lastDecision,
        boundary: 'window_end',
      }),
    );
  }

  const oldRows = await sequelize.query(
    `
    SELECT identity_key, rule_id, transition, source_timestamp, occurred_at
    FROM streetlight_rule_events
    WHERE identity_key IN (:keys) AND occurred_at >= :since
      AND coalesce(source_timestamp, occurred_at) >= :start AND coalesce(source_timestamp, occurred_at) < :end
  `,
    {
      replacements: {
        keys,
        since: new Date(START.getTime() - 24 * 3600 * 1000),
        start: START,
        end: END,
      },
      type: QueryTypes.SELECT,
    },
  );
  const newRows = replayed.flatMap((entry) => entry.events);

  console.log(
    `${readings} readings, ${replayed.length} lanterns in the window; ${oldRows.length} stored events -> ${newRows.length} re-judged (${endJoins} joined at the end)`,
  );
  const before = tally(oldRows);
  const after = tally(newRows);
  const rules = [
    ...new Set(
      [...Object.values(before), ...Object.values(after)].flatMap((night) => Object.keys(night)),
    ),
  ].sort();
  console.log(
    `night       ${rules.map((rule) => rule.padStart(9)).join('')}   (lanterns raised, stored -> re-judged)`,
  );
  for (const night of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    console.log(
      `${night}  ${rules.map((rule) => `${before[night]?.[rule]?.size || 0}>${after[night]?.[rule]?.size || 0}`.padStart(9)).join('')}`,
    );
  }
  const deviceNow = newRows.filter(
    (row) => row.transition === 'ACTIVATED' && DEVICE_RULES.has(row.rule_id),
  ).length;
  console.log(`device-fault activations re-judged: ${deviceNow}`);
  if (!apply) return;

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS streetlight_rule_events_archive (LIKE streetlight_rule_events);
    ALTER TABLE streetlight_rule_events_archive ADD COLUMN IF NOT EXISTS archived_at timestamptz;
    ALTER TABLE streetlight_rule_events_archive ADD COLUMN IF NOT EXISTS archive_batch varchar(64);
  `);
  await sequelize.transaction(async (transaction) => {
    const filter = `identity_key IN (:keys) AND occurred_at >= :since
      AND coalesce(source_timestamp, occurred_at) >= :start AND coalesce(source_timestamp, occurred_at) < :end`;
    const replacements = {
      keys,
      since: new Date(START.getTime() - 24 * 3600 * 1000),
      start: START,
      end: END,
      batch: BATCH,
    };
    const [, archived] = await sequelize.query(
      `
      INSERT INTO streetlight_rule_events_archive
      SELECT e.*, now(), :batch FROM streetlight_rule_events e WHERE ${filter}
    `,
      { replacements, transaction },
    );
    const [, removed] = await sequelize.query(
      `DELETE FROM streetlight_rule_events WHERE ${filter}`,
      { replacements, transaction },
    );
    for (let index = 0; index < newRows.length; index += 1000) {
      await StreetlightRuleEvent.bulkCreate(newRows.slice(index, index + 1000), { transaction });
    }
    console.log(
      `archived ${archived?.rowCount ?? archived}, removed ${removed?.rowCount ?? removed}, wrote ${newRows.length} · batch ${BATCH}`,
    );
  });
  // Historical nights and hours kept from the old events are rebuilt on their
  // next use (historicalNightStore.js, 13 Nov).
  await invalidateHistoricalStore(START, END, `rejudge ${BATCH}`)
    .then(() => console.log('historical store: window marked changed'))
    .catch((error) => console.warn('historical store NOT marked changed:', error.message));
}

main()
  .then(() => sequelize.close())
  .catch(async (error) => {
    console.error(error);
    await sequelize.close().catch(() => {});
    process.exit(1);
  });
