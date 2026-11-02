/*
 * One lantern's history: its heartbeats, its rule timeline and the
 * visualization replay.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import { controllerOutputsAt, controllerOutputsKey } from '../../services/lampFaultNodeOutputs.js';
import { LAMP_DARK_BELOW_W } from '../../services/engineLampBand.js';
import { isKafkaHeard } from '../../services/kafkaHeardNodes.js';
import {
  clampInt,
  HIGH_VOLTAGE_THRESHOLD,
  KAFKA_HEARTBEAT_SOURCE,
  LOW_VOLTAGE_THRESHOLD,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  POWER_LOSS_VOLTAGE_THRESHOLD,
} from './shared.js';
import {
  classifyLanternVisualizationRow,
  latestUpdateMs,
  makeEmptyLanternFrame,
  parseVisualizationReplayRange,
} from './visualizationRows.js';
import {
  HISTORICAL_V2_FAULT_RULES,
  HISTORICAL_V2_OBSERVED_AT,
  historicalV2StatusForRow,
} from './historical.js';

/*
|--------------------------------------------------------------------------
| Per-lantern heartbeat history
|--------------------------------------------------------------------------
| One button in the details drawer: "when did this lantern actually report".
| Deliberately NOT built on /devices/heatmap-replay, which the drawer's
| existing "Active Timetable" fetch already (mis)uses for this same question --
| that endpoint scans the ENTIRE city's `heartbeats` table for its whole
| requested window and ignores any node/eui64/lantern_id filter passed to it
| (see getNetworkHeatmapReplay), so every open of a canonical lantern's drawer
| pays for a full-fleet 24h query to answer a one-lantern question, and (a
| second, independent defect) the frontend's response walker does not even
| recognise that endpoint's `frames` key, so the whole cost buys nothing --
| `selectedNodeHistory` comes back empty for it regardless.
|
| This endpoint answers the same question the cheap way: canonical_node_
| observations already carries BOTH the canonical Kafka stream and the SELMOS
| feed under one identity_key (see [[canonical-heartbeat-identity-overlap]]),
| indexed as (identity_key, source_timestamp) -- an index range scan keyed on
| the lantern's own identities, not a table scan. Verified against node 8F76:
| 4.6ms warm for 138 rows spanning a month, against multi-second full-table
| queries elsewhere in this file for the SAME table without that index.
|--------------------------------------------------------------------------
*/
const LANTERN_HEARTBEAT_HISTORY_DEFAULT_DAYS = 14;
const LANTERN_HEARTBEAT_HISTORY_MAX_DAYS = 90;
const LANTERN_HEARTBEAT_HISTORY_DEFAULT_LIMIT = 200;
const LANTERN_HEARTBEAT_HISTORY_MAX_LIMIT = 500;

/**
 * GET /analytics/lantern-heartbeat-history
 *
 * Query params:
 *   identities  - required. Comma-separated candidate identity strings for
 *                 ONE lantern (its node_id, eui64, lantern_id -- whichever the
 *                 caller has). Every alias a lantern is known by maps to the
 *                 same identity_key on this table, so passing more than one
 *                 candidate costs nothing extra: the index serves an
 *                 `identity_key = ANY(...)` the same way it serves an
 *                 equality check.
 *   days        - lookback window, 1-90 (default 14). Bounds the response
 *                 size; the index scan itself is not what it protects, since
 *                 range-scanning a wider slice of one lantern's own rows on an
 *                 (identity_key, source_timestamp) index costs the same
 *                 either way.
 *   from, to    - optional ISO instants naming an ABSOLUTE window. When both
 *                 parse and `to` is after `from` (by at most 90 days) they
 *                 replace `days` entirely. Needed by the Historical page,
 *                 which reviews one past night rather than a lookback; see
 *                 the note at the window resolution below.
 *   limit       - row cap, 1-500 (default 200).
 *   source      - optional data_source to keep (CANONICAL_HEARTBEAT_V1 for
 *                 the gateway feed only). With limit=1 this is the lantern's
 *                 newest Kafka reading, which the drawer shows for every
 *                 lantern the gateway feed carries. A lantern Kafka has never
 *                 carried is answered from memory (kafkaHeardNodes.js): the
 *                 filter is not indexed per identity, and that lantern's
 *                 months of SELMOS rows would all be read to find nothing.
 */
/*
 * Power factor for one history reading, under the same policy the lantern
 * details card already uses (selmosPowerFactor in selmosService.js): prefer
 * what the controller reported, otherwise derive it from the reading itself.
 *
 * This matters because SELMOS's bulk status feed -- which produces ~99% of
 * the observations on this table -- reports voltage, current and active power
 * but NO power factor, so a reported pf exists on barely 1% of rows. The three
 * quantities it is computed from are present on ~100% of them, which is why
 * the details card can show a lantern's power factor while the chart beside it
 * showed "--" for the same instant: the card derives, the chart did not.
 *
 * `source` is returned alongside the value so the UI never presents a derived
 * figure as a controller reading.
 */
const historyPowerFactor = (reported, vrms, irms, powerW) => {
  if (Number.isFinite(reported) && reported >= 0 && reported <= 1) {
    return { value: reported, source: 'reported' };
  }
  if (!Number.isFinite(vrms) || !Number.isFinite(irms) || !Number.isFinite(powerW)) {
    return { value: null, source: null };
  }
  const apparentPower = Math.abs(vrms * irms);
  // Below ~1 VA the ratio is noise over a rounding error, not a power factor.
  if (apparentPower < 1) return { value: null, source: null };
  const ratio = Math.abs(powerW) / apparentPower;
  // Same tolerance as the card: a little over 1 is rounding, well over is a
  // reading that does not describe one circuit and must not be shown.
  if (!Number.isFinite(ratio) || ratio > 1.2) return { value: null, source: null };
  return { value: Number(Math.min(1, ratio).toFixed(3)), source: 'derived' };
};

export async function lanternHeartbeatHistory(req, res, next) {
  try {
    const query = req.query || {};
    const identities = String(query.identities || query.identity || '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    // Dedupe: the same lantern's node_id/eui64/lantern_id often collapse to
    // one literal string (e.g. a SELMOS node where all three are equal), and
    // ANY() over a shorter array is strictly cheaper for the planner.
    const uniqueIdentities = [...new Set(identities)];
    if (!uniqueIdentities.length) {
      return res.status(400).json({ error: 'identities (comma-separated) is required' });
    }
    const source = String(query.source || '')
      .trim()
      .toUpperCase();
    if (source && !/^[A-Z0-9_]{1,64}$/.test(source)) {
      return res.status(400).json({ error: 'source must be a data_source name' });
    }

    const days = clampInt(
      query.days,
      LANTERN_HEARTBEAT_HISTORY_DEFAULT_DAYS,
      1,
      LANTERN_HEARTBEAT_HISTORY_MAX_DAYS,
    );
    const limit = clampInt(
      query.limit,
      LANTERN_HEARTBEAT_HISTORY_DEFAULT_LIMIT,
      1,
      LANTERN_HEARTBEAT_HISTORY_MAX_LIMIT,
    );

    /*
     * Two ways to name the window, and they are not interchangeable.
     *
     * `days` is a lookback from now, which is what the drawer's chart wants.
     * The Historical page reviews ONE past operational night, and cannot use
     * it: this query answers newest-first under a row cap, so asking for a
     * night three weeks back as days=22 spends the whole cap on the last few
     * days and returns nothing from the night actually being reviewed -- an
     * empty answer that looks exactly like a lantern that sent nothing.
     * `from`/`to` name that night directly. Both are ISO instants; a
     * malformed or inverted pair falls back to the lookback rather than
     * erroring, so an older caller is unaffected.
     */
    const parseBound = (value) => {
      const parsed = Date.parse(String(value ?? ''));
      return Number.isFinite(parsed) ? new Date(parsed) : null;
    };
    const requestedFrom = parseBound(query.from);
    const requestedTo = parseBound(query.to);
    const hasExplicitWindow =
      requestedFrom &&
      requestedTo &&
      requestedTo.getTime() > requestedFrom.getTime() &&
      // Same ceiling the lookback is clamped to, so neither entry point can
      // ask this index for a wider range than the other.
      requestedTo.getTime() - requestedFrom.getTime() <=
        LANTERN_HEARTBEAT_HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;

    const to = hasExplicitWindow ? requestedTo : new Date();
    const from = hasExplicitWindow
      ? requestedFrom
      : new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

    if (source === KAFKA_HEARTBEAT_SOURCE && !(await isKafkaHeard(uniqueIdentities))) {
      return res.json({
        identities: uniqueIdentities,
        window: { from: from.toISOString(), to: to.toISOString() },
        source,
        count: 0,
        truncated: false,
        rows: [],
      });
    }

    const rows = await sequelize.query(
      `
        SELECT
          identity_key,
          source_timestamp,
          -- When the reading reached our Kafka broker, for rows stored before
          -- received_at meant that: they hold the time our consumer got to
          -- them, hours late behind the 18-19 Oct backlog, which the drawer
          -- showed as Last Seen. least() skips the NULL on SELMOS rows.
          least(received_at, (canonical_payload ->> 'transport_timestamp')::timestamptz) AS received_at,
          data_source,
          canonical_payload ->> 'ack_code_label' AS ack_code,
          (canonical_payload ->> 'power_w')::double precision AS power_w,
          (canonical_payload ->> 'vrms')::double precision AS vrms,
          -- irms is present on effectively every observation (both data
          -- sources) and pf on the canonical-heartbeat ones. Leaving them out
          -- of this SELECT is why the drawer's heartbeat chart showed "--"
          -- for Current on every lantern and every reading: the data was
          -- there, it just never left the server.
          (canonical_payload ->> 'irms')::double precision AS irms,
          (canonical_payload ->> 'pf')::double precision AS pf,
          -- The control registers. Without them a consumer can classify a
          -- reading on the supply/power rows only: R04, R05, R07 and R18 all
          -- turn on whether the lamp was COMMANDED on, and the browser's
          -- projection of the V2 workbook has no other way to know. Leaving
          -- them out is why a relay-stuck-closed lantern read as a plain ON
          -- on the Historical page's status timeline while the card beside it
          -- named the rule. Present on the canonical rows and null on the
          -- SELMOS copies, which is exactly the row the consumer keeps when
          -- the same instant arrives from both feeds.
          (canonical_payload ->> 'lamp_ctrl')::double precision AS lamp_ctrl,
          (canonical_payload ->> 'zcd')::double precision AS zcd,
          (canonical_payload ->> 'on_ctrl')::double precision AS on_ctrl,
          (canonical_payload ->> 'off_ctrl')::double precision AS off_ctrl,
          (canonical_payload ->> 'dim_ctrl')::double precision AS dim_ctrl,
          /*
           * The rest of the controller's own status byte and header.
           *
           * None of these classify anything -- the rules above do that -- but
           * they are what makes a heartbeat readable as an EVENT rather than
           * as four electrical numbers: why the node sent it
           * (ack_code_meaning), whether it still had mains (ac_status),
           * whether its voltage sensor was answering (vsensor), what dim
           * level it believed it was at, and how its own controller was
           * powered (dc_v -- the ~5 V logic rail, NOT the mains).
           *
           * Present on CANONICAL_HEARTBEAT_V1 rows and null on the SELMOS
           * copies, which carry no status byte at all; see the note on the
           * control registers above.
           */
          canonical_payload ->> 'ack_code_meaning' AS ack_code_meaning,
          canonical_payload ->> 'message_id' AS message_id,
          (canonical_payload ->> 'queue_msg')::double precision AS queue_msg,
          (canonical_payload ->> 'dc_v')::double precision AS dc_v,
          (canonical_payload ->> 'brightness_percent')::double precision AS brightness_percent,
          (canonical_payload ->> 'ac_status')::double precision AS ac_status,
          (canonical_payload ->> 'vsensor')::double precision AS vsensor,
          (canonical_payload ->> 'auto_profile')::double precision AS auto_profile,
          (canonical_payload ->> 'gps_timefix')::double precision AS gps_timefix,
          -- Stored as a string by the normalizer, and it is a raw 4-bit code
          -- from the GPS status byte rather than a dilution-of-precision
          -- figure, so it is passed through untouched and never given a unit.
          canonical_payload ->> 'hdop' AS hdop,
          -- The two documented S3 fields still missing above, so the drawer's
          -- Telemetry tab can show this reading in full for a lantern still on
          -- the SELMOS side of the merge (its Kafka fallback).
          (canonical_payload ->> 'ctrl_mode')::double precision AS ctrl_mode,
          canonical_payload ->> 'siv' AS siv,
          -- The gateway the reading came through (Kafka rows only).
          nullif(btrim(canonical_payload ->> 'gateway_id'), '') AS gateway_id
        -- Each lantern through its own index, newest first (2 Nov). As one
        -- IN () query the planner may walk the (data_source, source_timestamp)
        -- index newest-first instead, expecting the lantern's rows soon: for a
        -- lantern with none of that source in the window that read every
        -- lantern's readings over 90 days -- a days=90&limit=1 probe for
        -- E4B323FFFE876164 ran over 20 minutes and held the disk at 90%. The
        -- inner ORDER BY names identity_key so only that index can serve it.
        FROM unnest(ARRAY[:identities]::text[]) AS wanted(identity)
        CROSS JOIN LATERAL (
          SELECT *
          FROM canonical_node_observations o
          WHERE o.identity_key = wanted.identity
            AND o.source_timestamp >= :from
            AND o.source_timestamp <= :to
            ${source ? 'AND o.data_source = :source' : ''}
          ORDER BY o.identity_key, o.source_timestamp DESC
          LIMIT :limit
        ) observation
        ORDER BY source_timestamp DESC
        LIMIT :limit
      `,
      {
        replacements: { identities: uniqueIdentities, from, to, limit, source },
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      identities: uniqueIdentities,
      window: { from: from.toISOString(), to: to.toISOString() },
      ...(source ? { source } : {}),
      count: rows.length,
      truncated: rows.length >= limit,
      rows: rows.map((row) => {
        const pf = historyPowerFactor(row.pf, row.vrms, row.irms, row.power_w);
        return {
          timestamp: row.source_timestamp,
          received_at: row.received_at,
          source: row.data_source,
          ack_code: row.ack_code || null,
          power_w: row.power_w,
          vrms: row.vrms,
          irms: row.irms,
          pf: pf.value,
          pf_source: pf.source,
          lamp_ctrl: row.lamp_ctrl,
          zcd: row.zcd,
          on_ctrl: row.on_ctrl,
          off_ctrl: row.off_ctrl,
          dim_ctrl: row.dim_ctrl,
          ack_code_meaning: row.ack_code_meaning,
          message_id: row.message_id,
          queue_msg: row.queue_msg,
          dc_v: row.dc_v,
          brightness_percent: row.brightness_percent,
          ac_status: row.ac_status,
          vsensor: row.vsensor,
          auto_profile: row.auto_profile,
          gps_timefix: row.gps_timefix,
          hdop: row.hdop,
          ctrl_mode: row.ctrl_mode,
          siv: row.siv,
          gateway_id: row.gateway_id || null,
        };
      }),
    });
  } catch (err) {
    return next(err);
  }
}

const projectRuleIntervalEvidence = (evidence) => {
  if (!evidence || typeof evidence !== 'object') return null;
  const registers =
    evidence.evidence && typeof evidence.evidence === 'object' ? evidence.evidence : {};
  const projected = {
    effective_command: registers.effective_command ?? evidence.effective_command ?? null,
    vrms: registers.vrms ?? null,
    irms: registers.irms ?? null,
    power_w: registers.power_w ?? null,
    zcd: registers.zcd ?? null,
    fault_code: evidence.fault_code || null,
    severity: evidence.severity || null,
  };
  return Object.values(projected).some((value) => value !== null) ? projected : null;
};

/**
 * GET /analytics/lantern-rule-timeline
 *
 * The rule engine's OWN verdict history for one lantern across a window, as
 * closed intervals rather than as events.
 *
 * Why this exists, and why the heartbeat history cannot answer it:
 *
 * A consumer handed raw telemetry can only re-derive the rows the registers
 * reach. Half the workbook is not reachable that way at all -- R08 "lantern
 * fault while on" needs the commanded state, which a SELMOS-sourced
 * observation does not carry -- and none of it is reachable once the lantern
 * goes quiet, because there are no registers to read. So a lantern the
 * Historical map drew BECAUSE it was faulted would be re-derived as a calm
 * OFF, and the review would show no fault at all on a screen whose entire
 * purpose is to show when the fault was. Node 63B1 is the case that named
 * this: R08 ACTIVATED 2026-09-20 and never resolved, so every hour of the
 * 21 Sept review was a standing lantern fault, and the band drew ON/OFF.
 *
 * The engine is the fault authority (see the notes on
 * getStreetlightV2LiveStatus in the browser and applyFreshRuleStateOverlay
 * here). This returns what it decided, on the same terms
 * historicalV2EventsOutcomeRows uses for the map, so the band and the pin can
 * never disagree:
 *
 *   - Intervals are measured on the READING's clock
 *     (HISTORICAL_V2_OBSERVED_AT), not on ingest time. A SELMOS power cut is
 *     routinely ingested well after the hour it describes.
 *   - The engine holds one active rule per lantern, so an activation's
 *     interval is closed by the NEXT event of any kind for that lantern --
 *     including R10, which is not a fault but still moves the lantern off
 *     whatever it was carrying.
 *   - Events BEFORE the window are read. A fault that activated days earlier
 *     and was never resolved stands through the whole window; bounding the
 *     scan at `from` is what would lose exactly the case this was built for.
 *   - R10 is not a fault and is never returned as an interval, matching
 *     HISTORICAL_V2_FAULT_RULES.
 *
 * Query params: identities (required, comma-separated aliases for ONE
 * lantern), from / to (ISO instants, required).
 */
export async function lanternRuleTimeline(req, res, next) {
  try {
    const query = req.query || {};
    const identities = [
      ...new Set(
        String(query.identities || query.identity || '')
          .split(',')
          .map((value) => value.trim().toUpperCase())
          .filter(Boolean),
      ),
    ];
    if (!identities.length) {
      return res.status(400).json({ error: 'identities (comma-separated) is required' });
    }

    const parseBound = (value) => {
      const parsed = Date.parse(String(value ?? ''));
      return Number.isFinite(parsed) ? new Date(parsed) : null;
    };
    const from = parseBound(query.from);
    const to = parseBound(query.to);
    if (!from || !to || to.getTime() <= from.getTime()) {
      return res.status(400).json({ error: 'from and to must be ISO instants with to after from' });
    }
    if (to.getTime() - from.getTime() > LANTERN_HEARTBEAT_HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000) {
      return res
        .status(400)
        .json({ error: `window must be at most ${LANTERN_HEARTBEAT_HISTORY_MAX_DAYS} days` });
    }

    const rows = await sequelize.query(
      `
        WITH ordered AS (
          SELECT
            e.id,
            e.rule_id,
            e.transition,
            e.data_source,
            e.evidence,
            ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
            -- One active rule per lantern: whatever comes next closes this.
            lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
              PARTITION BY e.identity_key
              ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
            ) AS superseded_at
          FROM streetlight_rule_events e
          WHERE e.identity_key IN (:identities)
            AND ${HISTORICAL_V2_OBSERVED_AT} <= :to
        )
        SELECT *
        FROM ordered
        WHERE transition = 'ACTIVATED'
          AND rule_id IN (:faultRules)
          -- Overlaps the window: still open, or closed after it started.
          AND coalesce(superseded_at, 'infinity'::timestamptz) > :from
        ORDER BY observed_at ASC
      `,
      {
        replacements: { identities, from, to, faultRules: HISTORICAL_V2_FAULT_RULES },
        type: QueryTypes.SELECT,
      },
    );

    // An R08 interval is judged at its own end (or the window's): the node's
    // fault while its controller was holding the lamp off, as on the map.
    const intervalEndMs = (row) =>
      Math.min(
        row.superseded_at ? new Date(row.superseded_at).getTime() : to.getTime(),
        to.getTime(),
      ) - 1;
    const r08Rows = rows.filter((row) => String(row.rule_id).toUpperCase() === 'R08');
    let outputsAt = new Map();
    if (r08Rows.length) {
      try {
        outputsAt = await controllerOutputsAt(
          r08Rows.flatMap((row) =>
            identities.map((identity) => ({ identity, atMs: intervalEndMs(row) })),
          ),
        );
      } catch (error) {
        console.warn('[rule-timeline] controller outputs unavailable:', error.message);
      }
    }
    const outputsOf = (row) => {
      if (String(row.rule_id).toUpperCase() !== 'R08') return undefined;
      for (const identity of identities) {
        const outputs = outputsAt.get(controllerOutputsKey(identity, intervalEndMs(row)));
        if (outputs) return outputs;
      }
      return null;
    };

    return res.json({
      identities,
      window: { from: from.toISOString(), to: to.toISOString() },
      count: rows.length,
      intervals: rows.map((row) => ({
        rule_id: row.rule_id,
        // The same taxonomy the historical map paints the pin with.
        status: historicalV2StatusForRow({ rule_id: row.rule_id, node_outputs: outputsOf(row) }),
        ...(outputsOf(row) !== undefined ? { node_outputs: outputsOf(row) } : {}),
        from: row.observed_at,
        // null means the engine had not moved this lantern off the rule by
        // the end of the window -- the fault was still standing.
        to: row.superseded_at || null,
        data_source: row.data_source || null,
        // Projected, not passed through. The stored decision is ~3KB of
        // engine bookkeeping (thresholds, candidates, version stamps) and a
        // night can carry several intervals; what a reader needs is the
        // reading that tripped the rule, which is the same handful of
        // registers the heartbeat tooltip beside it shows.
        evidence: projectRuleIntervalEvidence(row.evidence),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

export async function lanternVisualizationReplay(req, res, next) {
  try {
    const parsed = parseVisualizationReplayRange(req.query || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const { startMs, endMs, bucketMinutes } = parsed;
    const bucketMs = bucketMinutes * 60 * 1000;
    const frameCount = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));
    const parlimen = normalizeParlimenFilter(req.query?.parlimen);
    const whereParlimen = parlimen
      ? `AND ${normalizedParlimenSql("coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, od.parlimen)")} = :parlimen`
      : '';

    const rows = await sequelize.query(
      `
        SELECT
          coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
            nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
          ) AS identity_key,
          coalesce(d.lantern_id, od.lantern_id, h.node_id) AS lantern_id,
          coalesce(d.eui64, od.eui64, h.node_id) AS eui64,
          coalesce(d.node_id, od.eui64, h.node_id) AS node_id,
          coalesce(h.otbr_id, d.otbr_id, od.otbr_id) AS otbr_id,
          coalesce(d.group_id, od.group_id, '') AS group_id,
          coalesce(d.lat, od.lat) AS lat,
          coalesce(d.lon, od.lon) AS lon,
          coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, od.parlimen, '') AS parlimen,
          coalesce(h.ack_code, '') AS ack_code,
          lower(coalesce(h.ack_code, '')) AS heartbeat_status,
          h.pwr,
          h.irms,
          h.vrms,
          h.pf,
          h.dim_ctrl AS brightness,
          h.created_at AS reported_time,
          (extract(epoch from h.created_at) * 1000)::bigint AS ts_ms,
          (
            upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
            OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
          ) AS is_powercut,
          (
            NOT (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            )
            AND h.vrms IS NOT NULL
            AND h.vrms > 0
            AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
          ) AS is_supply_fault,
          (
            NOT (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            )
            AND NOT (
              h.vrms IS NOT NULL
              AND h.vrms > 0
              AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
            )
            AND h.dim_ctrl >= 100
            AND h.pwr IS NOT NULL
            AND h.pwr < ${LAMP_DARK_BELOW_W}
          ) AS is_faulty,
          true AS has_lantern_data,
          CASE WHEN od.eui64 IS NOT NULL THEN 'node-otbr' ELSE 'node-ftd' END AS node_class
        FROM heartbeats h
        LEFT JOIN devices d
          ON upper(d.node_id) = upper(h.node_id)
          OR upper(d.eui64) = upper(h.node_id)
        LEFT JOIN otbrs od
          ON upper(od.eui64) = upper(h.node_id)
          OR upper(od.otbr_id) = upper(h.node_id)
        LEFT JOIN otbrs o
          ON o.otbr_id = coalesce(h.otbr_id, d.otbr_id, od.otbr_id)
        WHERE h.created_at >= :start
          AND h.created_at < :end
          ${whereParlimen}
        ORDER BY h.created_at ASC
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          start: new Date(startMs),
          end: new Date(endMs),
          parlimen,
        },
      },
    );

    const frames = Array.from({ length: frameCount }, (_, index) =>
      makeEmptyLanternFrame(startMs + index * bucketMs, bucketMs),
    );

    for (const row of rows) {
      const rowMs = latestUpdateMs(row);
      if (!Number.isFinite(rowMs) || rowMs < startMs || rowMs >= endMs) continue;
      const frameIndex = Math.min(
        frames.length - 1,
        Math.max(0, Math.floor((rowMs - startMs) / bucketMs)),
      );
      const state = classifyLanternVisualizationRow(row, new Date(rowMs));
      const replayLampState =
        state.powerCut || state.supplyFault || state.faulty
          ? 'fault'
          : state.actualOn
            ? 'on'
            : 'off';
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      frames[frameIndex].data.features.push({
        type: 'Feature',
        id: `${row.lantern_id || row.eui64 || row.node_id || row.identity_key || 'lantern'}-${rowMs}`,
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {
          lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
          eui64: row.eui64 || '',
          node_id: row.node_id || '',
          node_class: row.node_class || '',
          parlimen: row.parlimen || 'Unknown',
          group_id: row.group_id || '',
          otbr_id: row.otbr_id || '',
          lamp_state: replayLampState,
          is_online: true,
          is_faulty: state.faulty,
          is_supply_fault: state.supplyFault,
          is_blackout: state.blackout,
          is_late_on: state.lateOn,
          issue_status: state.issueStatus,
          expected_lantern_on: state.expectedOn,
          actual_lantern_on: state.actualOn,
          latest_update_at: state.latestUpdateAt,
          replay_ts_ms: rowMs,
        },
      });
      frames[frameIndex].feature_count += 1;
      frames[frameIndex].blackout_count += state.blackout ? 1 : 0;
      frames[frameIndex].late_on_count += state.lateOn ? 1 : 0;
      frames[frameIndex].incident_count += state.issueStatus ? 1 : 0;
    }

    return res.json({
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      bucket_minutes: bucketMinutes,
      parlimen: parlimen || null,
      frame_count: frames.length,
      total_features: frames.reduce((sum, frame) => sum + frame.feature_count, 0),
      total_blackouts: frames.reduce((sum, frame) => sum + frame.blackout_count, 0),
      total_late_on: frames.reduce((sum, frame) => sum + frame.late_on_count, 0),
      frames,
    });
  } catch (e) {
    next(e);
  }
}
