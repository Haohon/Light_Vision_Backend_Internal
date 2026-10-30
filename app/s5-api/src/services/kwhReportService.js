import KwhReport from '../models/KwhReport.js';

function cleanString(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

function cleanEui64(value) {
  const text = cleanString(value);
  return text ? text.replace(/[^a-fA-F0-9]/g, '').toUpperCase() : null;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function boolOrNull(value) {
  if (value === null || value === undefined) return null;
  return Boolean(value);
}

export function normalizeKwhSnapshotType(reportType, reportSlot) {
  const text = `${reportType || ''} ${reportSlot || ''}`.toLowerCase();
  if (text.includes('boot')) return 'boot';
  if (text.includes('morning') || text.includes('sunrise') || text.includes('dawn'))
    return 'morning';
  if (text.includes('evening') || text.includes('sunset') || text.includes('dusk'))
    return 'evening';
  return 'adhoc';
}

function normalizeNodeClass(value) {
  const text = cleanString(value);
  return text ? text.toLowerCase().replace(/_/g, '-') : null;
}

export async function saveKwhReport(data = {}) {
  const reportType = cleanString(data.report_type) || cleanString(data.type) || 'kwh_report';
  const reportSlot = cleanString(data.report_slot);
  const totalKwh = numberOrNull(data.total_kwh ?? data.kwh_total);
  const totalWh = numberOrNull(data.total_wh);
  const ts = data.ts
    ? new Date(data.ts)
    : data.gateway_received_at
      ? new Date(data.gateway_received_at)
      : new Date();

  return KwhReport.create({
    node_id: cleanString(data.node_id),
    eui64: cleanEui64(data.eui64 || data.otbr_eui64),
    lantern_id: cleanString(data.lantern_id),
    otbr_id: cleanString(data.otbr_id || data.parent_otbr_id),
    group_id: cleanString(data.group_id),
    node_class: normalizeNodeClass(data.node_class || data.source),
    ts: Number.isNaN(ts.getTime()) ? new Date() : ts,
    kwh_total: totalKwh ?? (totalWh != null ? totalWh / 1000 : null),
    total_wh: totalWh ?? (totalKwh != null ? totalKwh * 1000 : null),
    report_type: reportType,
    report_slot: reportSlot,
    snapshot_type: normalizeKwhSnapshotType(reportType, reportSlot),
    node_running_hours: numberOrNull(data.node_running_hours),
    lantern_running_hours: numberOrNull(data.lantern_running_hours),
    measurement_valid: boolOrNull(data.measurement_valid),
    measurement_fresh: boolOrNull(data.measurement_fresh),
    raw_payload: data.raw_payload || data,
  });
}
