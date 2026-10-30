import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';

const UNKNOWN_VALUE = '__unknown__';
const UNGROUPED_VALUE = '__ungrouped__';
const MAX_PAGE_LIMIT = 100;
const MAX_EXPORT_LIMIT = 100000;
// A device's parliament: its own, else its gateway's (models/Device.js). Every
// query here joins devices d and otbrs o.
const DEVICE_PARLIMEN_SQL =
  "nullif(btrim(coalesce(nullif(btrim(d.parlimen), ''), o.parlimen)), '')";

function normalizeString(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

function normalizeEui64(value) {
  const cleaned = String(value ?? '')
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();
  return cleaned || null;
}

function parsePositiveInt(value, fallback, max) {
  const numberValue = Number(value);
  if (!Number.isInteger(numberValue) || numberValue <= 0) return fallback;
  return Math.min(numberValue, max);
}

function buildFilterWhere(filters = {}, replacements = {}) {
  const clauses = [];

  const parlimen = normalizeString(filters.parlimen);
  if (parlimen) {
    if (parlimen === UNKNOWN_VALUE) {
      clauses.push(`${DEVICE_PARLIMEN_SQL} IS NULL`);
    } else {
      clauses.push(`upper(${DEVICE_PARLIMEN_SQL}) = :parlimen`);
      replacements.parlimen = parlimen.toUpperCase();
    }
  }

  const otbrId = normalizeString(filters.otbr_id || filters.otbrId);
  if (otbrId) {
    clauses.push('d.otbr_id = :otbrId');
    replacements.otbrId = otbrId;
  }

  const groupId = normalizeString(filters.group_id || filters.groupId);
  if (groupId) {
    if (groupId === UNGROUPED_VALUE) {
      clauses.push("(d.group_id IS NULL OR btrim(d.group_id) = '')");
    } else {
      clauses.push('d.group_id = :groupId');
      replacements.groupId = groupId;
    }
  }

  const status = normalizeString(filters.status);
  if (status) {
    clauses.push('d.status = :status');
    replacements.status = status;
  }

  const q = normalizeString(filters.q);
  if (q) {
    clauses.push(`(
      upper(d.eui64) LIKE :q OR
      upper(coalesce(d.node_id, '')) LIKE :q OR
      upper(coalesce(d.lantern_id, '')) LIKE :q
    )`);
    replacements.q = `%${q.toUpperCase()}%`;
  }

  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
}

function rowSelectSql() {
  return `
    SELECT
      d.id,
      upper(d.eui64) AS eui64,
      d.node_id,
      d.group_id,
      d.otbr_id,
      d.status,
      d.lantern_id,
      d."updatedAt" AS "updatedAt",
      ${DEVICE_PARLIMEN_SQL} AS parlimen,
      o.online AS parent_online
    FROM devices d
    LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
  `;
}

export async function searchFtdDevices(rawFilters = {}) {
  const limit = parsePositiveInt(rawFilters.limit, 50, MAX_PAGE_LIMIT);
  const cursor = parsePositiveInt(rawFilters.cursor, 0, Number.MAX_SAFE_INTEGER);
  const replacements = { limit: limit + 1 };
  const whereSql = buildFilterWhere(rawFilters, replacements);
  const cursorSql = cursor > 0 ? `${whereSql ? ' AND ' : 'WHERE '}d.id > :cursor` : '';

  if (cursor > 0) replacements.cursor = cursor;

  const rows = await sequelize.query(
    `
      ${rowSelectSql()}
      ${whereSql}
      ${cursorSql}
      ORDER BY d.id ASC
      LIMIT :limit
    `,
    {
      replacements,
      type: QueryTypes.SELECT,
    },
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  const totalRows = await sequelize.query(
    `
      SELECT count(*)::int AS total
      FROM devices d
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
      ${whereSql}
    `,
    {
      replacements,
      type: QueryTypes.SELECT,
    },
  );

  return {
    rows: pageRows,
    total: Number(totalRows[0]?.total || 0),
    next_cursor: hasMore && lastRow ? lastRow.id : null,
    filters: normalizeFilterSnapshot(rawFilters),
  };
}

export async function listFtdTargetsForFilter(rawFilters = {}) {
  const replacements = { limit: MAX_EXPORT_LIMIT };
  const whereSql = buildFilterWhere(rawFilters, replacements);

  const rows = await sequelize.query(
    `
      ${rowSelectSql()}
      ${whereSql}
      ORDER BY d.id ASC
      LIMIT :limit
    `,
    {
      replacements,
      type: QueryTypes.SELECT,
    },
  );

  return rows
    .map((row) => ({
      ...row,
      eui64: normalizeEui64(row.eui64),
    }))
    .filter((row) => row.eui64);
}

export async function getFtdFilterOptions() {
  return getFtdFilterOptionsFor({});
}

export async function getFtdFilterOptionsFor(rawFilters = {}) {
  const optionFilters = normalizeFilterSnapshot(rawFilters);
  const otbrReplacements = {};
  const otbrWhere = [];
  const groupReplacements = {};
  const groupWhere = [];

  if (optionFilters.parlimen) {
    if (optionFilters.parlimen === UNKNOWN_VALUE) {
      otbrWhere.push(`${DEVICE_PARLIMEN_SQL} IS NULL`);
      groupWhere.push(`${DEVICE_PARLIMEN_SQL} IS NULL`);
    } else {
      otbrWhere.push(`upper(${DEVICE_PARLIMEN_SQL}) = :optionParlimen`);
      groupWhere.push(`upper(${DEVICE_PARLIMEN_SQL}) = :optionParlimen`);
      otbrReplacements.optionParlimen = optionFilters.parlimen.toUpperCase();
      groupReplacements.optionParlimen = optionFilters.parlimen.toUpperCase();
    }
  }

  if (optionFilters.otbr_id) {
    groupWhere.push('d.otbr_id = :optionOtbrId');
    groupReplacements.optionOtbrId = optionFilters.otbr_id;
  }

  const otbrWhereSql = otbrWhere.length ? ` AND ${otbrWhere.join(' AND ')}` : '';
  const groupWhereSql = groupWhere.length ? `WHERE ${groupWhere.join(' AND ')}` : '';

  const [parlimen, otbrs, groups, statuses] = await Promise.all([
    sequelize.query(
      `
        SELECT
          coalesce(${DEVICE_PARLIMEN_SQL}, 'Unknown') AS value,
          coalesce(${DEVICE_PARLIMEN_SQL}, :unknownValue) AS key,
          count(d.id)::int AS count
        FROM devices d
        LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
        GROUP BY value, key
        ORDER BY value ASC
      `,
      {
        replacements: { unknownValue: UNKNOWN_VALUE },
        type: QueryTypes.SELECT,
      },
    ),
    sequelize.query(
      `
        SELECT
          o.otbr_id,
          o.parlimen,
          o.online,
          count(d.id)::int AS count
        FROM otbrs o
        LEFT JOIN devices d ON d.otbr_id = o.otbr_id
        WHERE o.otbr_type = 'NODE_OTBR'
        ${otbrWhereSql}
        GROUP BY o.otbr_id, o.parlimen, o.online
        ORDER BY o.otbr_id ASC
      `,
      {
        replacements: otbrReplacements,
        type: QueryTypes.SELECT,
      },
    ),
    sequelize.query(
      `
        SELECT
          coalesce(nullif(btrim(d.group_id), ''), 'Ungrouped') AS value,
          CASE
            WHEN d.group_id IS NULL OR btrim(d.group_id) = '' THEN :ungroupedValue
            ELSE d.group_id
          END AS key,
          count(*)::int AS count
        FROM devices d
        LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
        ${groupWhereSql}
        GROUP BY value, key
        ORDER BY value ASC
      `,
      {
        replacements: { ungroupedValue: UNGROUPED_VALUE, ...groupReplacements },
        type: QueryTypes.SELECT,
      },
    ),
    sequelize.query(
      `
        SELECT status AS value, count(*)::int AS count
        FROM devices
        GROUP BY status
        ORDER BY status ASC
      `,
      { type: QueryTypes.SELECT },
    ),
  ]);

  return {
    parlimen,
    otbrs,
    groups,
    statuses,
    special_values: {
      unknown_parlimen: UNKNOWN_VALUE,
      ungrouped: UNGROUPED_VALUE,
    },
  };
}

export function normalizeFilterSnapshot(rawFilters = {}) {
  return {
    parlimen: normalizeString(rawFilters.parlimen),
    otbr_id: normalizeString(rawFilters.otbr_id || rawFilters.otbrId),
    group_id: normalizeString(rawFilters.group_id || rawFilters.groupId),
    status: normalizeString(rawFilters.status),
    q: normalizeString(rawFilters.q),
  };
}
