import { getApiBase } from "../config.js";

const API_BASE = getApiBase();
const PARLIMEN_GEOJSON_URL = "/assets/data/geojson/kuala-lumpur-parlimen.geojson";
const DEFAULT_KWH_PAGE_SIZE = 50;
const KWH_PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const SIDEBAR_WIDTH = 320;

function escapeCell(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeText(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeParlimenName(value) {
  return normalizeText(value)
    .replace(/^P\.?\s*\d+\s*/i, "")
    .replace(/^PARLIMEN\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sameParlimen(a, b) {
  return normalizeParlimenName(a) === normalizeParlimenName(b);
}

function toArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.items)) return payload.items;
  if (payload && typeof payload === "object") return Object.values(payload);
  return [];
}

function numberOrZero(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function getFeatureParlimenName(feature) {
  return String(
    feature?.properties?.Parliament ||
      feature?.properties?.PARLIMEN ||
      feature?.properties?.Parlimen ||
      feature?.properties?.parlimen ||
      feature?.properties?.name ||
      feature?.properties?.Name ||
      "",
  ).trim();
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function localDateString(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatKwh(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(3) : "-";
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

function formatCompactDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getFirstValue(row, keys) {
  for (const key of keys) {
    const value = row?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return "";
}

function isValidGroupValue(value) {
  const text = String(value ?? "").trim();
  return text !== "" && !["0", "-", "N/A", "NULL"].includes(text.toUpperCase());
}

function displayGroup(row) {
  const values = [row?.group_id, row?.group];
  const value = values.find(isValidGroupValue);
  return value === undefined ? "-" : String(value).trim();
}

function getKwhNodeKey(row) {
  return normalizeText(
    getFirstValue(row, ["lantern_id", "lanternId", "eui64", "node_id", "nodeId"]),
  );
}

function dateRangeForKwh() {
  const range = document.getElementById("va-kwh-range")?.value || "30d";
  const today = new Date();
  const from = new Date(today);
  const to = new Date(today);

  if (range === "custom") {
    return {
      from: document.getElementById("va-kwh-from")?.value || "",
      to: document.getElementById("va-kwh-to")?.value || "",
    };
  }

  if (range === "yesterday") {
    from.setDate(today.getDate() - 1);
    to.setDate(today.getDate() - 1);
  } else if (range === "7d") {
    from.setDate(today.getDate() - 6);
  } else if (range === "30d") {
    from.setDate(today.getDate() - 29);
  }

  return { from: localDateString(from), to: localDateString(to) };
}

function buildCSV(rows) {
  const header = ["Parlimen", "Total", "On", "Off", "Faulty", "Power Cut", "Energy kWh", "Missing Reports"];
  const body = rows.map((n) => [
    n.parlimen || n.name || "",
    n.total || 0,
    n.lantern_on || 0,
    n.lantern_off || 0,
    n.faulty || 0,
    n.power_cut_events ?? n.power_cut ?? n.e2_events ?? 0,
    n.kwh ?? n.period_kwh ?? 0,
    n.missing_reports ?? n.incomplete_reports ?? 0,
  ]);

  return [header, ...body]
    .map((row) =>
      row
        .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
        .join(","),
    )
    .join("\n");
}

export function viewAnalytics() {
  return `
<div id="va-root">
  <div id="va-header">
    <h2>Energy & <span>Lantern Analytics</span></h2>
    <div class="va-header-right">
      <div class="va-filter-group" aria-label="Analytics date range">
        <button class="va-filter-btn active" data-range="today" type="button">Today</button>
        <button class="va-filter-btn" data-range="7d" type="button">7 Days</button>
        <button class="va-filter-btn" data-range="30d" type="button">30 Days</button>
        <button class="va-filter-btn" data-range="custom" type="button">Custom</button>
      </div>
      <div id="va-custom-range">
        <input type="date" id="va-date-from" aria-label="From date">
        <span>→</span>
        <input type="date" id="va-date-to" aria-label="To date">
        <button class="va-btn" id="va-apply-custom" type="button">Apply</button>
      </div>
      <button class="va-btn" id="va-export-csv" type="button">Export CSV</button>
      <button class="va-btn primary" id="va-export-pdf" type="button">Print PDF</button>
    </div>
    <nav class="va-category-nav" aria-label="Analytics category quick navigation">
      <button class="va-category-btn active" data-target="night" type="button">Night Operation</button>
      <button class="va-category-btn" data-target="lantern" type="button">Lantern Status</button>
      <button class="va-category-btn" data-target="energy" type="button">Energy & kWh</button>
      <button class="va-category-btn" data-target="reliability" type="button">Reliability</button>
      <button class="va-category-btn" data-target="reports" type="button">Reports</button>
    </nav>
  </div>

  <div id="va-body">
    <aside id="sidebarParlimen" aria-label="Analytics Parliament sidebar">
      <div id="sidebarContentParlimen">
        <div class="sidebar-header">
          <h3 class="parliament">PARLIAMENT</h3>
          <span id="parliamentCount">0</span>
        </div>

        <div class="search-wrapper">
          <input type="text" id="searchParlimen" placeholder="Search PARLIAMENT..." autocomplete="off">
          <span class="search-icon">🔍</span>
        </div>

        <div class="tree-item parent-item">
          <div class="tree-header">
            <strong>KUALA LUMPUR</strong>
            <span class="toggle-icon rotated">▼</span>
          </div>
          <ul id="treeParlimen" class="parlimen-list">
            <li class="va-tree-loading">Loading parliaments…</li>
          </ul>
        </div>

        <div id="sidebarFooter">
          <div>CURRENT SELECTION</div>
          <div id="currentParliamentDisplay">None selected</div>
          <div id="currentNodeCount">0 lanterns</div>
          <button id="clearSelectionBtn" type="button">Clear Selection</button>
        </div>
      </div>
    </aside>

    <button id="sidebarHandleParlimen" type="button" aria-label="Toggle analytics sidebar">
      <span id="handleIcon">✕</span>
    </button>

    <main id="va-main">
      <section class="va-panel va-night-panel" id="va-night-operation-section">
        <div class="va-section-head">
          <div>
            <h3><span class="dot"></span>Night Operation Review</h3>
            <p id="va-night-window">Yesterday 19:00 to Today 07:00</p>
          </div>
          <div class="va-operations-filters">
            <input id="va-night-group" placeholder="Group / Jalan" autocomplete="off">
            <input id="va-night-otbr" placeholder="OTBR ID" autocomplete="off">
            <input id="va-night-q" placeholder="Search lantern / EUI64" autocomplete="off">
            <select id="va-night-accumulator-period" aria-label="Night consumption accumulator period">
              <option value="night" selected>Night</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
              <option value="year">Year</option>
            </select>
            <select id="va-night-severity" aria-label="Night warning severity">
              <option value="all">All Severity</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
            <button class="va-btn" id="va-night-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="va-night-kpi-grid" aria-label="Night operation summary">
          <div class="va-night-kpi"><span>Total Lanterns</span><strong id="va-night-total">--</strong></div>
          <div class="va-night-kpi success"><span>Normal ON</span><strong id="va-night-normal-on">--</strong></div>
          <div class="va-night-kpi"><span>Normal OFF</span><strong id="va-night-normal-off">--</strong></div>
          <div class="va-night-kpi warn"><span>Other</span><strong id="va-night-other">--</strong></div>
          <div class="va-night-kpi success"><span>Normal</span><strong id="va-night-normal">--</strong></div>
          <div class="va-night-kpi warn"><span>Warning</span><strong id="va-night-warning">--</strong></div>
          <div class="va-night-kpi danger"><span>Fault</span><strong id="va-night-fault">--</strong></div>
          <div class="va-night-kpi muted"><span>No Data</span><strong id="va-night-no-data">--</strong></div>
          <div class="va-night-kpi success"><span>Compliance</span><strong id="va-night-compliance">--</strong></div>
          <div class="va-night-kpi success"><span>Uptime</span><strong id="va-night-uptime">--</strong></div>
          <div class="va-night-kpi success"><span>SLA Performance</span><strong id="va-night-sla">--</strong></div>
          <div class="va-night-kpi"><span>Night kWh</span><strong id="va-night-kwh">--</strong></div>
          <div class="va-night-kpi"><span>Accumulator</span><strong id="va-night-accumulator">--</strong></div>
          <div class="va-night-kpi warn"><span>Missing Reports</span><strong id="va-night-missing">--</strong></div>
        </div>

        <div class="va-night-split">
          <div class="va-night-summary-card">
            <h4>Warning Sources</h4>
            <div class="va-night-source-grid">
              <span><b id="va-night-missing-heartbeat">0</b> No heartbeat</span>
              <span><b id="va-night-missing-kwh">0</b> Missing kWh</span>
              <span><b id="va-night-warning-count">0</b> Warning rows</span>
            </div>
          </div>
          <div class="va-night-summary-card">
            <h4>Linked Records</h4>
            <div class="va-night-source-grid">
              <span><b id="va-night-linked-alerts">0</b> Alerts</span>
              <span><b id="va-night-linked-events">0</b> Events</span>
              <span><b id="va-night-active-warnings">0</b> Active/Ack</span>
            </div>
          </div>
        </div>

        <div class="va-night-chart-grid" aria-label="Night operation chart panels">
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Operation Trend</h4>
              <span id="va-night-trend-range">14 nights</span>
            </div>
            <div id="va-night-trend-bars" class="va-mini-chart">
              <p class="va-empty-block">Loading trend…</p>
            </div>
          </div>
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Warnings by Zone</h4>
              <span id="va-night-zone-count">0 zones</span>
            </div>
            <div id="va-night-zone-bars" class="va-mini-chart">
              <p class="va-empty-block">Loading zones…</p>
            </div>
          </div>
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Energy Pattern</h4>
              <span id="va-night-energy-total">-- kWh</span>
            </div>
            <div id="va-night-energy-bars" class="va-mini-chart">
              <p class="va-empty-block">Loading energy…</p>
            </div>
          </div>
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Reliability by Zone</h4>
              <span id="va-night-reliability-lowest">--</span>
            </div>
            <div id="va-night-reliability-bars" class="va-mini-chart">
              <p class="va-empty-block">Loading reliability…</p>
            </div>
          </div>
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Resolution Time</h4>
              <span id="va-night-resolution-count">0 resolved</span>
            </div>
            <div id="va-night-resolution-bars" class="va-mini-chart">
              <p class="va-empty-block">Loading resolution data…</p>
            </div>
          </div>
          <div class="va-night-chart-card va-insights-card">
            <div class="va-card-head">
              <h4>Insights</h4>
              <span id="va-night-insight-count">0 actions</span>
            </div>
            <div id="va-night-insights">
              <p class="va-empty-block">Loading insights…</p>
            </div>
          </div>
        </div>

        <div class="va-night-lower-grid">
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Repeated Fault Locations</h4>
              <span>No map</span>
            </div>
            <div class="va-table-wrap va-repeated-table-wrap">
              <table class="va-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th>Jalan</th>
                    <th>Occurrences</th>
                    <th>Lanterns</th>
                    <th>Top Warning</th>
                    <th>Latest</th>
                  </tr>
                </thead>
                <tbody id="va-repeated-fault-tbody">
                  <tr><td colspan="6" class="va-empty-cell">Loading repeated locations…</td></tr>
                </tbody>
              </table>
            </div>
          </div>
          <div class="va-night-chart-card">
            <div class="va-card-head">
              <h4>Warning Linkage</h4>
              <span id="va-night-linkage-summary">0 linked</span>
            </div>
            <div id="va-night-linkage-list" class="va-linkage-list">
              <p class="va-empty-block">Loading linked warnings…</p>
            </div>
          </div>
        </div>

        <div class="va-table-wrap va-night-table-wrap">
          <table class="va-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Lantern</th>
                <th>EUI64</th>
                <th>Group</th>
                <th>OTBR</th>
                <th>Warning</th>
                <th>Severity</th>
                <th>Expected</th>
                <th>Status</th>
                <th>View</th>
              </tr>
            </thead>
            <tbody id="va-night-warning-tbody">
              <tr><td colspan="10" class="va-empty-cell">Loading night operation warnings…</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="va-panel va-kwh-history-panel">
        <h3><span class="dot"></span>kWh History</h3>

        <div class="va-kwh-filters">
          <select id="va-kwh-range" aria-label="kWh range">
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="7d">7 Days</option>
            <option value="30d" selected>30 Days</option>
            <option value="custom">Custom</option>
          </select>

          <span id="va-kwh-custom" class="va-kwh-custom" style="display:none">
            <input type="date" id="va-kwh-from" aria-label="kWh from date">
            <input type="date" id="va-kwh-to" aria-label="kWh to date">
          </span>

          <select id="va-kwh-class" aria-label="Node class filter">
            <option value="all">All Nodes</option>
            <option value="node-ftd">Node-FTD</option>
            <option value="node-otbr">Node-OTBR</option>
          </select>

          <select id="va-kwh-page-size" aria-label="Rows per page">
            <option value="25">25 rows</option>
            <option value="50" selected>50 rows</option>
            <option value="100">100 rows</option>
            <option value="200">200 rows</option>
          </select>

          <input id="va-kwh-q" placeholder="Search lantern / EUI64 / node" autocomplete="off">
          <button class="va-btn" id="va-kwh-apply" type="button">Apply</button>
          <button class="va-btn" id="va-kwh-refresh" type="button">Refresh</button>
          <button class="va-btn" id="va-kwh-export" type="button">Export kWh CSV</button>
        </div>

        <div class="va-kwh-summary-grid" aria-label="kWh summary">
          <div class="va-kwh-summary-card">
            <span class="va-summary-label">Total Energy</span>
            <strong id="va-kwh-total-energy">--</strong>
            <small>Backend aggregate / current result</small>
          </div>
          <div class="va-kwh-summary-card green">
            <span class="va-summary-label">Period Energy</span>
            <strong id="va-kwh-period-energy">--</strong>
            <small>Current filter window</small>
          </div>
          <div class="va-kwh-summary-card blue">
            <span class="va-summary-label">Reporting Lanterns</span>
            <strong id="va-kwh-reporting-nodes">--</strong>
            <small>Unique lanterns in selected range</small>
          </div>
          <div class="va-kwh-summary-card orange">
            <span class="va-summary-label">Missing Reports</span>
            <strong id="va-kwh-incomplete-reports">--</strong>
            <small>Morning/evening/boot completeness</small>
          </div>
          <div class="va-kwh-summary-card purple">
            <span class="va-summary-label">Highest Usage</span>
            <strong id="va-kwh-top-node">--</strong>
            <small id="va-kwh-top-node-meta">Top lantern</small>
          </div>
        </div>

        <div class="va-kwh-completeness-card">
          <div class="va-kwh-completeness-head">
            <div>
              <h4>Report Completeness</h4>
              <p>Tracks scheduled kWh report completeness for morning, evening, and boot reports.</p>
            </div>
            <span id="va-kwh-completeness-score" class="va-completeness-score">--%</span>
          </div>
          <div class="va-kwh-completeness-metrics">
            <span><b id="va-kwh-morning-count">0</b> Morning</span>
            <span><b id="va-kwh-evening-count">0</b> Evening</span>
            <span><b id="va-kwh-boot-count">0</b> Boot</span>
            <span><b id="va-kwh-missing-node-count">0</b> Missing reports shown</span>
          </div>
          <div class="va-table-wrap va-completeness-table-wrap">
            <table class="va-table va-completeness-table">
              <thead>
                <tr>
                  <th>Lantern</th>
                  <th>Morning</th>
                  <th>Evening</th>
                  <th>Boot</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="va-kwh-completeness-tbody">
                <tr><td colspan="5" class="va-empty-cell">Waiting for kWh data…</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="va-kwh-missing-card">
          <div class="va-kwh-completeness-head">
            <div>
              <h4>Missing kWh Reports</h4>
              <p>Backend-ready table for scheduled report gaps. Falls back to loaded kWh rows until the dedicated API is available.</p>
            </div>
            <span id="va-missing-report-source" class="va-report-source-pill">Fallback</span>
          </div>
          <div class="va-table-wrap va-missing-table-wrap">
            <table class="va-table va-missing-table">
              <thead>
                <tr>
                  <th>Lantern / EUI64</th>
                  <th>Expected Report</th>
                  <th>Parlimen</th>
                  <th>Group</th>
                  <th>Last kWh Update</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="va-missing-tbody">
                <tr><td colspan="6" class="va-empty-cell">Waiting for report completeness data…</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="va-table-wrap va-kwh-table-wrap">
          <table class="va-table">
            <thead>
              <tr>
                <th class="sortable" data-sort="lantern_id">Lantern ID</th>
                <th class="sortable" data-sort="eui64">EUI64</th>
                <th class="sortable" data-sort="group_id">Group</th>
                <th class="sortable" data-sort="parlimen">Parlimen</th>
                <th class="sortable" data-sort="total_kwh">Total kWh</th>
                <th class="sortable" data-sort="period_kwh">Period kWh</th>
                <th class="sortable" data-sort="latest_update_at">Updated</th>
                <th class="sortable" data-sort="morning_update_at">Morning</th>
                <th class="sortable" data-sort="evening_update_at">Evening</th>
                <th class="sortable" data-sort="boot_update_at">Boot</th>
              </tr>
            </thead>
            <tbody id="va-kwh-tbody">
              <tr><td colspan="10" class="va-empty-cell">Loading…</td></tr>
            </tbody>
          </table>
        </div>

        <div class="va-kwh-pager">
          <span id="va-kwh-count">0-0 / 0</span>
          <div>
            <button class="va-btn" id="va-kwh-prev" type="button">Prev</button>
            <button class="va-btn" id="va-kwh-next" type="button">Next</button>
          </div>
        </div>
      </section>

      <section id="va-kpi-row">
        <div class="va-kpi"><div class="va-kpi-val" id="kpiTotal">--</div><div class="va-kpi-label">Total Lanterns</div></div>
        <div class="va-kpi green"><div class="va-kpi-val" id="kpiLanternOn">--</div><div class="va-kpi-label">Lantern ON</div></div>
        <div class="va-kpi"><div class="va-kpi-val" id="kpiLanternOff">--</div><div class="va-kpi-label">Lantern OFF</div></div>
        <div class="va-kpi orange"><div class="va-kpi-val" id="kpiFaulted">--</div><div class="va-kpi-label">Lantern Faults</div></div>
        <div class="va-kpi yellow"><div class="va-kpi-val" id="kpiLateOn">--</div><div class="va-kpi-label">Lantern Late ON</div></div>
        <div class="va-kpi red"><div class="va-kpi-val" id="kpiBlackout">--</div><div class="va-kpi-label">Blackout Zone Count</div></div>
        <div class="va-kpi red"><div class="va-kpi-val" id="kpiPowerCut">--</div><div class="va-kpi-label">Power Cut Events</div></div>
        <div class="va-kpi"><div class="va-kpi-val" id="kpiEnergy">-- <span>kWh</span></div><div class="va-kpi-label">Period Energy</div></div>
      </section>

      <section class="va-panel va-operations-panel" id="va-lantern-operations-section">
        <div class="va-section-head">
          <div>
            <h3><span class="dot"></span>Lantern Operations</h3>
            <p id="va-operations-window">Latest operation view</p>
          </div>
          <div class="va-operations-filters">
            <select id="va-ops-class" aria-label="Lantern operation node class">
              <option value="all">All Nodes</option>
              <option value="node-ftd">Node-FTD</option>
              <option value="node-otbr">Node-OTBR</option>
            </select>
            <input id="va-ops-group" placeholder="Target group" autocomplete="off">
            <input id="va-ops-q" placeholder="Search lantern / EUI64 / node" autocomplete="off">
            <select id="va-ops-accumulator-period" aria-label="Operations consumption accumulator period">
              <option value="night" selected>Night</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
              <option value="year">Year</option>
            </select>
            <button class="va-btn" id="va-ops-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="va-ops-kpi-grid">
          <div class="va-ops-kpi"><span>ON</span><strong id="va-ops-on">--</strong></div>
          <div class="va-ops-kpi"><span>OFF</span><strong id="va-ops-off">--</strong></div>
          <div class="va-ops-kpi danger"><span>Faulty</span><strong id="va-ops-faulty">--</strong></div>
          <div class="va-ops-kpi warn"><span>Low Power</span><strong id="va-ops-low">--</strong></div>
          <div class="va-ops-kpi warn"><span>High Power</span><strong id="va-ops-high">--</strong></div>
          <div class="va-ops-kpi danger"><span>Expected ON but OFF</span><strong id="va-ops-expected-off">--</strong></div>
          <div class="va-ops-kpi"><span>Consumed</span><strong id="va-ops-consumed">--</strong></div>
          <div class="va-ops-kpi success"><span>Accumulated</span><strong id="va-ops-accumulated">--</strong></div>
          <div class="va-ops-kpi success"><span>Avg Accumulated</span><strong id="va-ops-avg-accumulated">--</strong></div>
        </div>

        <div class="va-ops-grid">
          <div class="va-ops-chart-card">
            <h4>Status Breakdown</h4>
            <div class="va-chart-shell compact">
              <canvas id="operationStatusChart"></canvas>
              <div id="operationStatusChartFallback" class="va-chart-fallback" style="display:none;">Chart.js is unavailable.</div>
            </div>
          </div>
          <div class="va-ops-chart-card">
            <h4>Consumption Accumulator</h4>
            <div class="va-chart-shell compact">
              <canvas id="operationEnergyChart"></canvas>
              <div id="operationEnergyChartFallback" class="va-chart-fallback" style="display:none;">Chart.js is unavailable.</div>
            </div>
          </div>
          <div class="va-ops-chart-card">
            <h4>Expected vs Actual Power</h4>
            <div class="va-chart-shell compact">
              <canvas id="operationPowerProjectionChart"></canvas>
              <div id="operationPowerProjectionFallback" class="va-chart-fallback" style="display:none;">Select a group to view power projection.</div>
            </div>
          </div>
        </div>

        <div class="va-ops-grid">
          <div class="va-ops-chart-card">
            <h4>Consumption by Parlimen</h4>
            <div id="va-ops-parlimen-bars"></div>
          </div>
          <div class="va-ops-chart-card">
            <h4>Consumption by Group</h4>
            <div id="va-ops-group-bars"></div>
          </div>
        </div>

        <div class="va-table-wrap va-ops-table-wrap">
          <table class="va-table">
            <thead>
              <tr>
                <th>Lantern</th>
                <th>EUI64</th>
                <th>Status</th>
                <th>Power</th>
                <th>Target Power</th>
                <th>Profile</th>
                <th>Parlimen</th>
                <th>Group</th>
                <th>Consumed</th>
                <th>Accumulated</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody id="va-ops-tbody">
              <tr><td colspan="11" class="va-empty-cell">Loading lantern operations…</td></tr>
            </tbody>
          </table>
        </div>

        <div class="va-kwh-pager">
          <span id="va-ops-count">0-0 / 0</span>
          <div>
            <button class="va-btn" id="va-ops-prev" type="button">Prev</button>
            <button class="va-btn" id="va-ops-next" type="button">Next</button>
          </div>
        </div>
      </section>

      <section class="va-grid-1 va-lantern-status-section" id="va-lantern-status-section">
        <div class="va-panel">
          <h3><span class="dot"></span>Lantern Status Overview</h3>
          <div class="va-chart-shell">
            <canvas id="lanternStatusChart"></canvas>
            <div id="lanternStatusChartFallback" class="va-chart-fallback" style="display:none;">Chart.js is unavailable.</div>
          </div>
        </div>
      </section>

      <section class="va-grid-1" id="va-power-consumption-section">
        <div class="va-panel">
          <h3><span class="dot"></span>Energy Trend</h3>
          <canvas id="energyChart"></canvas>
          <div id="energyChartFallback" class="va-chart-fallback" style="display:none;">Chart.js is unavailable.</div>
        </div>
      </section>

      <section class="va-grid-2">
        <div class="va-panel">
          <h3><span class="dot red"></span>Lantern Fault List</h3>
          <div class="va-table-wrap">
            <table class="va-table">
              <thead>
                <tr>
                  <th>Lantern ID</th>
                  <th>EUI64</th>
                  <th>Parlimen</th>
                  <th>Group</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody id="va-fault-tbody">
                <tr><td colspan="6" class="va-empty-cell">Loading…</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="va-panel">
          <h3><span class="dot orange"></span>Energy by Parliament</h3>
          <div id="va-zone-bars"></div>
        </div>
      </section>

      <section class="va-panel">
        <h3><span class="dot"></span>Parliament Statistics</h3>
        <div class="va-table-wrap">
          <table class="va-parl-table">
            <thead>
              <tr>
                <th>Parliament</th>
                <th>Total</th>
                <th>On</th>
                <th>Off</th>
                <th>Faulty</th>
                <th>Power Cut</th>
                <th>Energy (kWh)</th>
                <th>Missing Reports</th>
              </tr>
            </thead>
            <tbody id="va-parl-tbody">
              <tr><td colspan="8" class="va-empty-cell">Loading…</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>
  </div>
</div>

<aside id="va-warning-drawer" class="va-warning-drawer" aria-hidden="true" aria-label="Warning details">
  <div class="va-warning-drawer-head">
    <div>
      <span id="va-warning-drawer-severity" class="va-severity-pill low">low</span>
      <h3 id="va-warning-drawer-title">Warning detail</h3>
    </div>
    <button id="va-warning-drawer-close" class="va-drawer-close" type="button" aria-label="Close warning details">×</button>
  </div>
  <div id="va-warning-drawer-body" class="va-warning-drawer-body"></div>
  <div class="va-warning-drawer-actions">
    <button id="va-warning-open-alert" class="va-btn" type="button">Open Alert</button>
    <button id="va-warning-open-event" class="va-btn" type="button">Open Event</button>
  </div>
</aside>
<div id="va-warning-backdrop" class="va-warning-backdrop" hidden></div>

<div id="va-toast"></div>
`;
}

viewAnalytics.afterRender = function afterRenderAnalytics() {
  const state = {
    activeRange: "today",
    selectedParlimen: "",
    kwhPage: 1,
    kwhTotal: 0,
    kwhPageSize: DEFAULT_KWH_PAGE_SIZE,
    kwhRows: [],
    missingRows: [],
    operationRows: [],
    operationTotal: 0,
    operationPage: 1,
    operationPageSize: 50,
    operationSummary: null,
    powerProjectionRows: [],
    nightSummary: null,
    nightWarnings: [],
    nightTrend: [],
    nightZones: [],
    repeatedFaults: [],
    nightEnergyPattern: [],
    nightResolution: [],
    nightReliability: [],
    nightInsights: null,
    kwhSortKey: "latest_update_at",
    kwhSortDir: "desc",
    parlimenList: [],
    summary: null,
    sidebarOpen: true,
  };

  let energyChart = null;
  let lanternStatusChart = null;
  let operationStatusChart = null;
  let operationEnergyChart = null;
  let operationPowerProjectionChart = null;
  let searchBindToken = 0;

  const $ = (id) => document.getElementById(id);

  function showToast(message) {
    const toast = $("va-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.classList.remove("show"), 2600);
  }

  async function fetchJson(url, options = {}) {
    const response = await fetch(url, { cache: "no-store", ...options });
    if (!response.ok) {
      const error = new Error(`${url} failed: HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  function setSidebarOpen(open) {
    state.sidebarOpen = open;
    const root = $("va-root");
    const sidebar = $("sidebarParlimen");
    const handle = $("sidebarHandleParlimen");
    const icon = $("handleIcon");

    root?.classList.toggle("analytics-sidebar-open", open);
    root?.classList.toggle("analytics-sidebar-closed", !open);
    if (sidebar) sidebar.style.width = open ? `${SIDEBAR_WIDTH}px` : "0";
    if (handle) {
      handle.style.left = open ? `${SIDEBAR_WIDTH}px` : "0";
      if (icon) icon.textContent = open ? "✕" : "☰";
    }
  }

  function updateSelectionCard() {
    const nameEl = $("currentParliamentDisplay");
    const countEl = $("currentNodeCount");
    const clearBtn = $("clearSelectionBtn");

    if (!nameEl || !countEl || !clearBtn) return;

    if (!state.selectedParlimen) {
      nameEl.textContent = "None selected";
      countEl.textContent = "0 lanterns";
      clearBtn.style.display = "none";
      return;
    }

    const count = numberOrZero(state.summary?.kpis?.total_lanterns);
    nameEl.textContent = state.selectedParlimen;
    countEl.textContent = `${count} ${count === 1 ? "lantern" : "lanterns"}`;
    clearBtn.style.display = "block";
  }

  function renderParlimenSidebar() {
    const list = $("treeParlimen");
    const count = $("parliamentCount");
    if (!list) return;

    const names = [...new Set(state.parlimenList)]
      .map((name) => String(name || "").trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));

    if (count) count.textContent = String(names.length);

    if (!names.length) {
      list.innerHTML = `<li class="va-tree-loading">No Kuala Lumpur Parlimen found</li>`;
      return;
    }

    list.innerHTML = names
      .map((name) => {
        const active = sameParlimen(name, state.selectedParlimen) ? " active" : "";
        return `
          <li class="parlimen-item${active}" data-parlimen="${escapeCell(name)}" role="button" tabindex="0">
            <span>${escapeCell(name)}</span>
          </li>`;
      })
      .join("");

    bindSidebarSearch();
  }

  function bindSidebarSearch() {
    const input = $("searchParlimen");
    if (!input) return;

    const token = ++searchBindToken;
    input.oninput = () => {
      if (token !== searchBindToken) return;
      const query = input.value.trim().toLowerCase();
      document.querySelectorAll("#treeParlimen .parlimen-item").forEach((item) => {
        item.style.display = item.textContent.toLowerCase().includes(query) ? "flex" : "none";
      });
    };
  }

  function selectParlimen(name) {
    const selected = String(name || "").trim();
    if (!selected) return;

    state.selectedParlimen = selected;

    document.querySelectorAll("#treeParlimen .parlimen-item").forEach((item) => {
      const itemName = item.dataset.parlimen || item.textContent || "";
      item.classList.toggle("active", sameParlimen(itemName, selected));
      item.classList.toggle("selected", sameParlimen(itemName, selected));
    });

    updateSelectionCard();
    Promise.allSettled([loadDashboardSummary(), loadLanternOperations(), loadGroupPowerProjection(), loadNightOperation(), reloadKwhFirstPageAsync()])
      .then(reportSettledErrors);
  }

  function clearParlimenSelection() {
    state.selectedParlimen = "";

    document.querySelectorAll("#treeParlimen .parlimen-item.active").forEach((item) => {
      item.classList.remove("active", "selected");
    });

    updateSelectionCard();
    Promise.allSettled([loadDashboardSummary(), loadLanternOperations(), loadGroupPowerProjection(), loadNightOperation(), reloadKwhFirstPageAsync()])
      .then(reportSettledErrors);
  }

  async function loadParlimenList() {
    try {
      const geojson = await fetchJson(PARLIMEN_GEOJSON_URL);
      const names = toArray(geojson?.features)
        .map(getFeatureParlimenName)
        .filter(Boolean);
      state.parlimenList = [...new Set(names)].sort((a, b) => a.localeCompare(b));
    } catch (err) {
      console.warn("[Analytics] Parlimen GeoJSON failed, falling back to OTBR data:", err);
      const otbrPayload = await fetchJson(`${API_BASE}/api/otbr`);
      state.parlimenList = [
        ...new Set(
          toArray(otbrPayload)
            .map((row) => row.parlimen || row.parliament || row.Parlimen || row.PARLIMEN || "")
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b));
    }

    renderParlimenSidebar();
    updateSelectionCard();
  }

  function dashboardDateParams() {
    const params = new URLSearchParams({ range: state.activeRange });
    if (state.activeRange === "custom") {
      const from = $("va-date-from")?.value || "";
      const to = $("va-date-to")?.value || "";
      if (from) params.set("from", from);
      if (to) params.set("to", to);
    }
    if (state.selectedParlimen) params.set("parlimen", state.selectedParlimen);
    return params;
  }

  function operationParams() {
    const params = dashboardDateParams();
    params.set("limit", String(state.operationPageSize));
    params.set("page", String(state.operationPage));
    params.set("node_class", $("va-ops-class")?.value || "all");
    params.set("accumulator_period", $("va-ops-accumulator-period")?.value || "night");

    const groupId = $("va-ops-group")?.value.trim() || "";
    const q = $("va-ops-q")?.value.trim() || "";
    if (groupId) params.set("group_id", groupId);
    if (q) params.set("q", q);
    return params;
  }

  function powerProjectionParams() {
    const params = dashboardDateParams();
    const groupId = $("va-ops-group")?.value.trim() || "";
    if (groupId) params.set("group_id", groupId);
    return params;
  }

  function nightOperationParams() {
    const params = new URLSearchParams();
    if (state.selectedParlimen) params.set("parlimen", state.selectedParlimen);

    const groupId = $("va-night-group")?.value.trim() || "";
    const otbrId = $("va-night-otbr")?.value.trim() || "";
    const q = $("va-night-q")?.value.trim() || "";
    const severity = $("va-night-severity")?.value || "all";
    const accumulatorPeriod = $("va-night-accumulator-period")?.value || "night";
    if (groupId) params.set("group_id", groupId);
    if (otbrId) params.set("otbr_id", otbrId);
    if (q) params.set("q", q);
    if (severity && severity !== "all") params.set("severity", severity);
    params.set("accumulator_period", accumulatorPeriod);

    return params;
  }

  async function loadDashboardSummary() {
    const payload = await fetchJson(`${API_BASE}/api/analytics/dashboard-summary?${dashboardDateParams()}`);
    state.summary = payload || {};
    renderDashboardSummary();
  }

  async function loadLanternOperations() {
    const tbody = $("va-ops-tbody");
    if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="va-empty-cell">Loading lantern operations…</td></tr>`;

    const payload = await fetchJson(`${API_BASE}/api/analytics/lantern-operations?${operationParams()}`);
    state.operationSummary = payload || {};
    state.operationRows = toArray(payload.rows);
    state.operationTotal = Number(payload.total || state.operationRows.length || 0);
    state.operationPage = Number(payload.page || state.operationPage);
    renderLanternOperations();
  }

  async function loadGroupPowerProjection() {
    const groupId = $("va-ops-group")?.value.trim() || "";
    if (!groupId) {
      state.powerProjectionRows = [];
      renderPowerProjectionChart([], { emptyMessage: "Select a group to view power projection." });
      return;
    }

    const payload = await fetchJson(`${API_BASE}/api/analytics/group-power-projection?${powerProjectionParams()}`);
    state.powerProjectionRows = toArray(payload.rows);
    renderPowerProjectionChart(state.powerProjectionRows);
  }

  async function loadNightOperation() {
    const tbody = $("va-night-warning-tbody");
    if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="va-empty-cell">Loading night operation warnings…</td></tr>`;
    setNightPanelLoading();

    let summaryPayload;
    let warningsPayload;
    try {
      const params = nightOperationParams();
      const trendParams = new URLSearchParams(params);
      trendParams.set("days", "14");
      const [
        trendPayload,
        zonesPayload,
        repeatedPayload,
        energyPayload,
        resolutionPayload,
        reliabilityPayload,
        insightsPayload,
      ] = await Promise.all([
        fetchJson(`${API_BASE}/api/analytics/night-operation-trend?${trendParams}`),
        fetchJson(`${API_BASE}/api/analytics/warnings-by-zone?${params}`),
        fetchJson(`${API_BASE}/api/analytics/repeated-fault-locations?${params}`),
        fetchJson(`${API_BASE}/api/analytics/night-energy-pattern?${trendParams}`),
        fetchJson(`${API_BASE}/api/analytics/resolution-time?${params}`),
        fetchJson(`${API_BASE}/api/analytics/lantern-reliability?${params}`),
        fetchJson(`${API_BASE}/api/analytics/night-operation-insights?${params}`),
      ]);
      [summaryPayload, warningsPayload] = await Promise.all([
        fetchJson(`${API_BASE}/api/analytics/night-operation-summary?${params}`),
        fetchJson(`${API_BASE}/api/analytics/night-operation-warnings?${params}`),
      ]);
      state.nightTrend = toArray(trendPayload.rows || trendPayload);
      state.nightZones = toArray(zonesPayload.rows || zonesPayload);
      state.repeatedFaults = toArray(repeatedPayload.rows || repeatedPayload);
      state.nightEnergyPattern = toArray(energyPayload.rows || energyPayload);
      state.nightResolution = toArray(resolutionPayload.rows || resolutionPayload);
      state.nightReliability = toArray(reliabilityPayload.rows || reliabilityPayload);
      state.nightInsights = insightsPayload || null;
    } catch (err) {
      setNightError("Night operation data could not be loaded.");
      setNightPanelError("Night operation chart data could not be loaded.");
      throw err;
    }

    state.nightSummary = summaryPayload || {};
    state.nightWarnings = toArray(warningsPayload.items || warningsPayload.rows || warningsPayload);
    renderNightOperation();
  }

  function renderDashboardSummary() {
    const summary = state.summary || {};
    updateKPIs(summary.kpis || {});
    updateLanternStatusChart(summary.kpis || {});
    updateChart(toArray(summary.energy_trend));
    updateFaultTable(toArray(summary.fault_list));
    updateEnergyByParlimenBars(toArray(summary.parliament_stats));
    updateParliamentTable(toArray(summary.parliament_stats));
    updateSelectionCard();
  }

  function refreshAll() {
    renderDashboardSummary();
  }

  function currentKwhParams() {
    const { from, to } = dateRangeForKwh();
    const params = new URLSearchParams({
      limit: String(state.kwhPageSize),
      page: String(state.kwhPage),
      node_class: $("va-kwh-class")?.value || "all",
    });

    const values = {
      from,
      to,
      parlimen: state.selectedParlimen || "",
      q: $("va-kwh-q")?.value.trim() || "",
    };

    Object.entries(values).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });

    return params;
  }
  async function loadKwhHistory() {
    const tbody = $("va-kwh-tbody");
    if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="va-empty-cell">Loading…</td></tr>`;

    const url = `${API_BASE}/api/analytics/kwh/lantern-history?${currentKwhParams()}`;
    const payload = await fetchJson(url);
    const rows = toArray(payload.rows || payload.data || payload);

    state.kwhRows = rows;
    state.kwhTotal = Number(payload.total ?? rows.length ?? 0);
    state.kwhPage = Number(payload.page ?? state.kwhPage);

    renderKwhHistory(rows);
    updateKwhSummary(rows, payload.summary || null);
    renderKwhCompleteness(rows);
    await loadMissingReports({ silent: true });
    syncKwhPager();
    updateSelectionCard();
  }

  function getSortableKwhValue(row, key) {
    if (["total_kwh", "period_kwh"].includes(key)) return numberOrZero(row[key]);
    if (["latest_update_at", "updated_at", "morning_update_at", "evening_update_at", "boot_update_at"].includes(key)) {
      const date = new Date(row[key] || row.updated_at || 0);
      return Number.isNaN(date.getTime()) ? 0 : date.getTime();
    }
    if (key === "lantern_id") return normalizeText(row.lantern_id || row.lanternId);
    if (key === "group_id") return normalizeText(displayGroup(row));
    if (key === "parlimen") return normalizeParlimenName(row.parlimen || row.parliament);
    return normalizeText(row[key]);
  }

  function getSortedKwhRows(rows) {
    const sorted = [...rows];
    const key = state.kwhSortKey;
    const direction = state.kwhSortDir === "asc" ? 1 : -1;
    sorted.sort((a, b) => {
      const av = getSortableKwhValue(a, key);
      const bv = getSortableKwhValue(b, key);
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * direction;
      return String(av).localeCompare(String(bv)) * direction;
    });
    return sorted;
  }

  function renderKwhHistory(rows) {
    const tbody = $("va-kwh-tbody");
    if (!tbody) return;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="va-empty-cell">No kWh records found for the selected filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = getSortedKwhRows(rows)
      .map(
        (row) => `
        <tr>
          <td>${escapeCell(row.lantern_id || row.lanternId || "-")}</td>
          <td class="mono">${escapeCell(row.eui64 || "-")}</td>
          <td>${escapeCell(displayGroup(row))}</td>
          <td>${escapeCell(row.parlimen || row.parliament || "-")}</td>
          <td>${formatKwh(row.total_kwh)}</td>
          <td>${formatKwh(row.period_kwh)}</td>
          <td>${formatDateTime(row.latest_update_at || row.updated_at)}</td>
          <td>${formatDateTime(row.morning_update_at)}</td>
          <td>${formatDateTime(row.evening_update_at)}</td>
          <td>${formatDateTime(row.boot_update_at)}</td>
        </tr>`,
      )
      .join("");
  }

  function syncKwhPager() {
    const count = $("va-kwh-count");
    const prev = $("va-kwh-prev");
    const next = $("va-kwh-next");
    const start = state.kwhTotal === 0 ? 0 : (state.kwhPage - 1) * state.kwhPageSize + 1;
    const end = Math.min(state.kwhPage * state.kwhPageSize, state.kwhTotal);

    if (count) count.textContent = `${start}-${end} / ${state.kwhTotal}`;
    if (prev) prev.disabled = state.kwhPage <= 1;
    if (next) next.disabled = state.kwhPage * state.kwhPageSize >= state.kwhTotal;
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function setNightError(message) {
    const tbody = $("va-night-warning-tbody");
    if (tbody) tbody.innerHTML = `<tr><td colspan="10" class="va-empty-cell">${escapeCell(message)}</td></tr>`;
  }

  function setPanelHtml(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }

  function setNightPanelLoading() {
    setPanelHtml("va-night-trend-bars", `<p class="va-empty-block">Loading trend…</p>`);
    setPanelHtml("va-night-zone-bars", `<p class="va-empty-block">Loading zones…</p>`);
    setPanelHtml("va-night-energy-bars", `<p class="va-empty-block">Loading energy…</p>`);
    setPanelHtml("va-night-reliability-bars", `<p class="va-empty-block">Loading reliability…</p>`);
    setPanelHtml("va-night-resolution-bars", `<p class="va-empty-block">Loading resolution data…</p>`);
    setPanelHtml("va-night-insights", `<p class="va-empty-block">Loading insights…</p>`);
    setPanelHtml("va-night-linkage-list", `<p class="va-empty-block">Loading linked warnings…</p>`);
    const repeated = $("va-repeated-fault-tbody");
    if (repeated) repeated.innerHTML = `<tr><td colspan="6" class="va-empty-cell">Loading repeated locations…</td></tr>`;
  }

  function setNightPanelError(message) {
    const error = `<p class="va-empty-block error">${escapeCell(message)}</p>`;
    [
      "va-night-trend-bars",
      "va-night-zone-bars",
      "va-night-energy-bars",
      "va-night-reliability-bars",
      "va-night-resolution-bars",
      "va-night-insights",
      "va-night-linkage-list",
    ].forEach((id) => setPanelHtml(id, error));
    const repeated = $("va-repeated-fault-tbody");
    if (repeated) repeated.innerHTML = `<tr><td colspan="6" class="va-empty-cell">${escapeCell(message)}</td></tr>`;
  }

  function warningTypeLabel(value) {
    return String(value || "")
      .replace(/_/g, " ")
      .toLowerCase()
      .replace(/\b\w/g, (char) => char.toUpperCase()) || "-";
  }

  function compactReading(reading = {}) {
    if (!reading || typeof reading !== "object") return "-";
    const preferred = ["source", "pwr", "vrms", "irms", "pf", "brightness", "ack_code", "morning_update_at", "evening_update_at"];
    const parts = preferred
      .filter((key) => reading[key] !== undefined && reading[key] !== null && reading[key] !== "")
      .map((key) => `${key.replace(/_/g, " ")}: ${reading[key]}`);
    return parts.slice(0, 4).join(" · ") || "-";
  }

  function detailRow(label, value, className = "") {
    return `
      <div class="va-warning-detail-row ${className}">
        <span>${escapeCell(label)}</span>
        <strong>${escapeCell(value ?? "-")}</strong>
      </div>`;
  }

  function renderReadingDetails(reading = {}) {
    if (!reading || typeof reading !== "object" || !Object.keys(reading).length) {
      return `<div class="va-warning-reading-empty">No actual reading payload available.</div>`;
    }

    return Object.entries(reading)
      .map(([key, value]) => detailRow(key.replace(/_/g, " "), typeof value === "object" ? JSON.stringify(value) : value))
      .join("");
  }

  function setDrawerOpen(open) {
    const drawer = $("va-warning-drawer");
    const backdrop = $("va-warning-backdrop");
    if (!drawer || !backdrop) return;
    drawer.classList.toggle("open", open);
    drawer.setAttribute("aria-hidden", open ? "false" : "true");
    backdrop.hidden = !open;
    document.body.classList.toggle("va-warning-drawer-open", open);
  }

  function openLinkedNotification(kind, id) {
    if (!id) return;
    window.location.hash = `#/notifications?${kind}=${encodeURIComponent(id)}`;
  }

  function suggestedWarningAction(row = {}) {
    const type = String(row.warning_type || "").toUpperCase();
    if (type.includes("NO_HEARTBEAT")) return "Check device connectivity, OTBR reachability, and heartbeat polling for this lantern.";
    if (type.includes("NO_KWH")) return "Verify scheduled cumulative kWh reporting and confirm evening/morning report delivery.";
    if (type.includes("FAILED_TO_TURN_ON")) return "Dispatch operation check for lamp driver, supply, relay, and active profile schedule.";
    if (type.includes("FAILED_TO_TURN_OFF")) return "Review active profile schedule and confirm control command execution for this lantern.";
    if (type.includes("VOLTAGE")) return "Inspect supply voltage quality and feeder-side electrical conditions for the affected location.";
    if (type.includes("POWER") || type.includes("FACTOR")) return "Compare measured power with lantern rating and inspect driver/load condition.";
    if (type.includes("SENSOR") || type.includes("ZCD")) return "Inspect sensor wiring, zero-cross detection, and device health diagnostics.";
    return "Review the linked telemetry, confirm field condition, and create or update the operator action record.";
  }

  function handleWarningView(row = {}) {
    if (row.linked_alert_id) {
      openLinkedNotification("alert", row.linked_alert_id);
      return;
    }
    if (row.linked_event_id) {
      openLinkedNotification("event", row.linked_event_id);
      return;
    }
    openWarningDrawer(row);
  }

  function openWarningDrawer(row = {}) {
    const title = $("va-warning-drawer-title");
    const severity = $("va-warning-drawer-severity");
    const body = $("va-warning-drawer-body");
    const alertButton = $("va-warning-open-alert");
    const eventButton = $("va-warning-open-event");
    const severityValue = String(row.severity || "low").toLowerCase();

    if (title) title.textContent = warningTypeLabel(row.warning_type);
    if (severity) {
      severity.textContent = severityValue;
      severity.className = `va-severity-pill ${severityValue}`;
    }

    if (body) {
      body.innerHTML = `
        <section class="va-warning-detail-section">
          <h4>Lantern</h4>
          ${detailRow("Lantern ID", row.lantern_id || "-")}
          ${detailRow("EUI64", row.eui64 || "-")}
          ${detailRow("Group / Jalan", row.jalan_id || row.group_id || "-")}
          ${detailRow("Zone", row.zone || "-")}
          ${detailRow("OTBR ID", row.otbr_id || "-")}
        </section>
        <section class="va-warning-detail-section">
          <h4>Warning</h4>
          ${detailRow("Time detected", formatDateTime(row.time))}
          ${detailRow("Warning type", warningTypeLabel(row.warning_type))}
          ${detailRow("Severity", severityValue)}
          ${detailRow("Expected state", row.expected_state || "-")}
          ${detailRow("Status", row.status || "info")}
        </section>
        <section class="va-warning-detail-section">
          <h4>Actual Readings</h4>
          <div class="va-warning-reading-grid">${renderReadingDetails(row.actual_reading)}</div>
        </section>
        <section class="va-warning-detail-section">
          <h4>Linked Records</h4>
          ${detailRow("Linked event", row.linked_event_id || "None")}
          ${detailRow("Linked alert", row.linked_alert_id || "None")}
        </section>
        <section class="va-warning-detail-section">
          <h4>Suggested Operator Action</h4>
          ${detailRow("Action", suggestedWarningAction(row), "wide")}
        </section>`;
    }

    if (alertButton) {
      alertButton.disabled = !row.linked_alert_id;
      alertButton.onclick = () => openLinkedNotification("alert", row.linked_alert_id);
    }
    if (eventButton) {
      eventButton.disabled = !row.linked_event_id;
      eventButton.onclick = () => openLinkedNotification("event", row.linked_event_id);
    }

    setDrawerOpen(true);
  }

  function renderNightOperation() {
    const payload = state.nightSummary || {};
    const summary = payload.summary || {};
    const warnings = state.nightWarnings || [];
    const windowFrom = payload.window?.from;
    const windowTo = payload.window?.to;

    setText("va-night-window", windowFrom && windowTo
      ? `${formatDateTime(windowFrom)} to ${formatDateTime(windowTo)}`
      : "Yesterday 19:00 to Today 07:00");
    setText("va-night-total", String(numberOrZero(summary.total_lanterns)));
    setText("va-night-normal-on", String(numberOrZero(summary.normal_on)));
    setText("va-night-normal-off", String(numberOrZero(summary.normal_off)));
    setText("va-night-other", String(numberOrZero(summary.other)));
    setText("va-night-normal", String(numberOrZero(summary.normal)));
    setText("va-night-warning", String(numberOrZero(summary.warning)));
    setText("va-night-fault", String(numberOrZero(summary.fault)));
    setText("va-night-no-data", String(numberOrZero(summary.no_data)));
    setText("va-night-compliance", formatPct(summary.operation_compliance_pct));
    setText("va-night-uptime", formatPct(summary.uptime_pct ?? summary.heartbeat_reporting_rate_pct));
    setText("va-night-sla", `${formatPct(summary.sla_performance_pct ?? summary.operation_compliance_pct)} ${String(summary.sla_status || "").toLowerCase() === "met" ? "Met" : "Miss"}`);
    $("va-night-sla")?.closest(".va-night-kpi")?.classList.toggle("warn", String(summary.sla_status || "").toLowerCase() !== "met");
    $("va-night-sla")?.closest(".va-night-kpi")?.classList.toggle("success", String(summary.sla_status || "").toLowerCase() === "met");
    setText("va-night-kwh", `${formatKwh(summary.total_night_kwh)} kWh`);
    setText("va-night-accumulator", `${formatKwh(summary.consumption_accumulator_kwh ?? summary.total_night_kwh)} kWh`);
    setText("va-night-missing", String(numberOrZero(summary.missing_heartbeat) + numberOrZero(summary.missing_kwh_report)));
    setText("va-night-missing-heartbeat", String(numberOrZero(summary.missing_heartbeat)));
    setText("va-night-missing-kwh", String(numberOrZero(summary.missing_kwh_report)));
    setText("va-night-warning-count", String(warnings.length));
    setText("va-night-linked-alerts", String(warnings.filter((row) => row.linked_alert_id).length));
    setText("va-night-linked-events", String(warnings.filter((row) => row.linked_event_id).length));
    setText("va-night-active-warnings", String(warnings.filter((row) => ["active", "acknowledged"].includes(String(row.status || "").toLowerCase())).length));
    renderNightChartPanels();
    renderNightWarnings(warnings);
  }

  function renderMiniBars(id, rows, options = {}) {
    const container = $(id);
    if (!container) return;
    const items = toArray(rows).slice(0, options.limit || 14);
    const valueKey = options.valueKey || "value";
    const labelKey = options.labelKey || "label";
    const max = Math.max(...items.map((row) => numberOrZero(row[valueKey])), 0);

    if (!items.length || max <= 0) {
      container.innerHTML = `<p class="va-empty-block">${escapeCell(options.empty || "No data available for the selected filters.")}</p>`;
      return;
    }

    container.innerHTML = items.map((row) => {
      const value = numberOrZero(row[valueKey]);
      const pct = Math.max(4, Math.min(100, (value / max) * 100));
      const sub = options.sub ? options.sub(row) : "";
      return `
        <div class="va-mini-bar">
          <div class="va-mini-bar-label">
            <span>${escapeCell(row[labelKey] || row.date || row.zone || row.priority || "Unknown")}</span>
            <strong>${escapeCell(options.format ? options.format(value, row) : value)}</strong>
          </div>
          <div class="va-mini-bar-track"><div class="va-mini-bar-fill ${escapeCell(options.className || "")}" style="width:${pct}%"></div></div>
          ${sub ? `<small>${escapeCell(sub)}</small>` : ""}
        </div>`;
    }).join("");
  }

  function renderNightChartPanels() {
    const trend = toArray(state.nightTrend);
    const zones = toArray(state.nightZones);
    const energy = toArray(state.nightEnergyPattern);
    const resolution = toArray(state.nightResolution);
    const reliability = toArray(state.nightReliability);
    const insights = state.nightInsights || {};
    const recommendations = toArray(insights.recommendations);
    const energyTotal = energy.reduce((sum, row) => sum + numberOrZero(row.total_night_kwh), 0);
    const resolvedCount = resolution.reduce((sum, row) => sum + numberOrZero(row.resolved_count), 0);

    setText("va-night-trend-range", trend.length ? `${trend.length} nights` : "0 nights");
    setText("va-night-zone-count", `${zones.length} ${zones.length === 1 ? "zone" : "zones"}`);
    setText("va-night-energy-total", `${formatKwh(energyTotal)} kWh`);
    setText("va-night-resolution-count", `${resolvedCount} resolved`);
    setText("va-night-insight-count", `${recommendations.length} ${recommendations.length === 1 ? "action" : "actions"}`);
    setText("va-night-reliability-lowest", reliability[0] ? `${formatPct(reliability[0].reliability_pct)} lowest` : "--");

    renderMiniBars("va-night-trend-bars", trend.map((row) => ({
      ...row,
      label: formatCompactDate(row.date),
      value: numberOrZero(row.operation_compliance_pct),
    })), {
      valueKey: "value",
      labelKey: "label",
      className: "success",
      empty: "No trend records found.",
      format: (value) => formatPct(value),
      sub: (row) => `${numberOrZero(row.warnings)} warnings · ${formatKwh(row.total_night_kwh)} kWh`,
    });

    renderMiniBars("va-night-zone-bars", zones, {
      valueKey: "warning_count",
      labelKey: "zone",
      className: "warn",
      empty: "No zone warnings found.",
      format: (value) => `${value} warnings`,
      sub: (row) => `${numberOrZero(row.affected_lanterns)} lanterns · ${warningTypeLabel(row.top_warning_type)}`,
    });

    renderMiniBars("va-night-energy-bars", energy.map((row) => ({
      ...row,
      label: formatCompactDate(row.date),
      value: numberOrZero(row.total_night_kwh),
    })), {
      valueKey: "value",
      labelKey: "label",
      className: "energy",
      empty: "No night energy records found.",
      format: (value) => `${formatKwh(value)} kWh`,
      sub: (row) => `${numberOrZero(row.reporting_lanterns)} reporting · ${numberOrZero(row.missing_kwh_report)} missing`,
    });

    renderMiniBars("va-night-reliability-bars", reliability.slice(0, 8), {
      valueKey: "reliability_pct",
      labelKey: "zone",
      className: "success",
      empty: "No reliability records found.",
      format: (value) => formatPct(value),
      sub: (row) => `${numberOrZero(row.total_lanterns)} lanterns · ${numberOrZero(row.fault)} faults`,
    });

    renderMiniBars("va-night-resolution-bars", resolution.map((row) => ({
      ...row,
      value: numberOrZero(row.avg_resolution_minutes),
    })), {
      valueKey: "value",
      labelKey: "priority",
      className: "resolution",
      empty: "No resolved alerts found for this night window.",
      format: (value) => `${value.toFixed(1)} min`,
      sub: (row) => `${numberOrZero(row.resolved_count)} resolved · median ${numberOrZero(row.median_resolution_minutes).toFixed(1)} min`,
    });

    renderRepeatedFaultLocations();
    renderNightInsights(recommendations);
    renderWarningLinkage(state.nightWarnings);
  }

  function renderRepeatedFaultLocations() {
    const tbody = $("va-repeated-fault-tbody");
    if (!tbody) return;
    const rows = toArray(state.repeatedFaults);

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="va-empty-cell">No repeated fault locations found for the selected filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.slice(0, 12).map((row) => `
      <tr>
        <td>${escapeCell(row.zone || row.parlimen || "-")}</td>
        <td>${escapeCell(row.jalan_id || row.group_id || "-")}</td>
        <td>${numberOrZero(row.occurrences)}</td>
        <td>${numberOrZero(row.affected_lanterns)}</td>
        <td>${escapeCell(warningTypeLabel(row.top_warning_type))}</td>
        <td>${escapeCell(formatDateTime(row.latest_warning_at))}</td>
      </tr>`).join("");
  }

  function renderNightInsights(recommendations) {
    const container = $("va-night-insights");
    if (!container) return;
    const rows = toArray(recommendations);

    if (!rows.length) {
      container.innerHTML = `<p class="va-empty-block">No recommended actions for the selected filters.</p>`;
      return;
    }

    container.innerHTML = rows.slice(0, 5).map((row) => `
      <div class="va-insight-item ${escapeCell(row.priority || "medium")}">
        <span>${escapeCell(row.priority || "medium")}</span>
        <strong>${escapeCell(row.title || row.category || "Insight")}</strong>
        <small>${escapeCell(row.detail || "")}</small>
      </div>`).join("");
  }

  function renderWarningLinkage(rows) {
    const container = $("va-night-linkage-list");
    if (!container) return;
    const linkedRows = toArray(rows).filter((row) => row.linked_alert_id || row.linked_event_id);
    setText("va-night-linkage-summary", `${linkedRows.length} linked`);

    if (!linkedRows.length) {
      container.innerHTML = `<p class="va-empty-block">No linked alert or event records for current warnings.</p>`;
      return;
    }

    container.innerHTML = linkedRows.slice(0, 8).map((row, index) => `
      <button class="va-linkage-item va-view-warning" type="button" data-night-warning-index="${state.nightWarnings.indexOf(row)}">
        <span>${escapeCell(row.lantern_id || row.eui64 || "-")}</span>
        <strong>${escapeCell(warningTypeLabel(row.warning_type))}</strong>
        <small>Alert ${escapeCell(row.linked_alert_id || "-")} · Event ${escapeCell(row.linked_event_id || "-")}</small>
      </button>`).join("");
  }

  function renderNightWarnings(rows) {
    const tbody = $("va-night-warning-tbody");
    if (!tbody) return;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="va-empty-cell">No night operation warnings found for the selected filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((row, index) => {
      const severity = String(row.severity || "low").toLowerCase();
      const status = String(row.status || "info").toLowerCase();
      const reading = compactReading(row.actual_reading);
      return `
        <tr data-night-warning-index="${index}">
          <td>${escapeCell(formatDateTime(row.time))}</td>
          <td class="mono">${escapeCell(row.lantern_id || "-")}</td>
          <td class="mono">${escapeCell(row.eui64 || "-")}</td>
          <td>${escapeCell(row.group_id || "-")}</td>
          <td>${escapeCell(row.otbr_id || "-")}</td>
          <td>
            <strong class="va-warning-title">${escapeCell(warningTypeLabel(row.warning_type))}</strong>
            <small>${escapeCell(reading)}</small>
          </td>
          <td><span class="va-severity-pill ${escapeCell(severity)}">${escapeCell(severity)}</span></td>
          <td>${escapeCell(row.expected_state || "-")}</td>
          <td><span class="va-report-pill ${escapeCell(status)}">${escapeCell(status)}</span></td>
          <td><button class="va-btn va-view-warning" type="button" data-night-warning-index="${index}">View</button></td>
        </tr>`;
    }).join("");
  }

  function viewNightWarning(index) {
    const row = state.nightWarnings[Number(index)];
    if (!row) return;
    handleWarningView(row);
  }

  function updateKwhSummary(rows, summary = null) {
    const totalEnergy = summary
      ? numberOrZero(summary.total_energy)
      : rows.reduce((sum, row) => sum + numberOrZero(row.total_kwh), 0);
    const periodEnergy = summary
      ? numberOrZero(summary.period_energy)
      : rows.reduce((sum, row) => sum + numberOrZero(row.period_kwh), 0);
    const reportingNodes = summary
      ? numberOrZero(summary.reporting_nodes)
      : new Set(rows.map(getKwhNodeKey).filter(Boolean)).size;
    const incomplete = summary
      ? numberOrZero(summary.incomplete_reports)
      : rows.filter((row) => !row.morning_update_at || !row.evening_update_at).length;
    const topRow = summary?.highest_usage || [...rows].sort((a, b) => numberOrZero(b.period_kwh) - numberOrZero(a.period_kwh))[0];

    setText("va-kwh-total-energy", `${formatKwh(totalEnergy)} kWh`);
    setText("va-kwh-period-energy", `${formatKwh(periodEnergy)} kWh`);
    setText("va-kwh-reporting-nodes", String(reportingNodes));
    setText("va-kwh-incomplete-reports", String(incomplete));

    if (topRow) {
      setText("va-kwh-top-node", topRow.lantern_id || topRow.lanternId || topRow.eui64 || topRow.node_id || "-");
      setText("va-kwh-top-node-meta", `${formatKwh(topRow.period_kwh)} kWh period`);
    } else {
      setText("va-kwh-top-node", "--");
      setText("va-kwh-top-node-meta", "Top lantern");
    }
  }

  function formatWatts(value) {
    const n = Number(value);
    return Number.isFinite(n) ? `${n.toFixed(1)} W` : "-";
  }

  function formatPct(value) {
    const n = Number(value);
    return Number.isFinite(n) ? `${n.toFixed(1)}%` : "--";
  }

  function renderOperationBars(id, rows, labelKey = "name") {
    const container = $(id);
    if (!container) return;

    const items = toArray(rows)
      .filter((row) => numberOrZero(row.consumption_accumulator_kwh) > 0 || numberOrZero(row.consumed_kwh) > 0 || numberOrZero(row.total_lanterns) > 0)
      .slice(0, 10);

    if (!items.length) {
      container.innerHTML = `<p class="va-empty-block">No operation summary available</p>`;
      return;
    }

    const maxAccumulated = Math.max(...items.map((row) => numberOrZero(row.consumption_accumulator_kwh)), 1);
    container.innerHTML = items
      .map((row) => {
        const accumulated = numberOrZero(row.consumption_accumulator_kwh);
        const avg = numberOrZero(row.avg_consumption_accumulator_kwh);
        const pct = Math.max(4, Math.min(100, (accumulated / maxAccumulated) * 100));
        return `
        <div class="va-zone-bar-wrap">
          <div class="va-zone-bar-label">
            <span>${escapeCell(row[labelKey] || row.name || "Unknown")}</span>
            <span>${formatKwh(accumulated)} kWh</span>
          </div>
          <div class="va-zone-bar-track"><div class="va-zone-bar-fill success" style="width:${pct}%"></div></div>
          <div class="va-zone-bar-meta">${numberOrZero(row.total_lanterns)} lanterns · ${formatKwh(row.consumed_kwh)} kWh current range · ${formatKwh(avg)} kWh average</div>
        </div>`;
      })
      .join("");
  }

  function renderOperationStatusChart(kpis = {}) {
    const canvas = $("operationStatusChart");
    const fallback = $("operationStatusChartFallback");
    if (!canvas) return;

    if (typeof Chart === "undefined") {
      if (fallback) fallback.style.display = "block";
      canvas.style.display = "none";
      return;
    }

    if (fallback) fallback.style.display = "none";
    canvas.style.display = "block";

    const labels = ["ON", "OFF", "Faulty", "Low Power", "High Power", "Expected ON but OFF", "Power Cut"];
    const values = [
      numberOrZero(kpis.lantern_on),
      numberOrZero(kpis.lantern_off),
      numberOrZero(kpis.faulty),
      numberOrZero(kpis.low_power),
      numberOrZero(kpis.high_power),
      numberOrZero(kpis.expected_on_but_off),
      numberOrZero(kpis.power_cut),
    ];

    if (operationStatusChart) {
      operationStatusChart.data.labels = labels;
      operationStatusChart.data.datasets[0].data = values;
      operationStatusChart.update();
      return;
    }

    operationStatusChart = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [{
          label: "Lanterns",
          data: values,
          backgroundColor: ["#16a34a", "#64748b", "#dc2626", "#ca8a04", "#d97706", "#ef4444", "#991b1b"],
          borderRadius: 8,
          maxBarThickness: 48,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: "#64748b", maxRotation: 0, autoSkip: true }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: "#64748b", precision: 0 }, grid: { color: "#e2e8f0" } },
        },
      },
    });
  }

  function renderOperationEnergyChart(kpis = {}) {
    const canvas = $("operationEnergyChart");
    const fallback = $("operationEnergyChartFallback");
    if (!canvas) return;

    if (typeof Chart === "undefined") {
      if (fallback) fallback.style.display = "block";
      canvas.style.display = "none";
      return;
    }

    if (fallback) fallback.style.display = "none";
    canvas.style.display = "block";

    const labels = ["Current Range", "Accumulator", "Average"];
    const values = [
      numberOrZero(kpis.consumed_kwh),
      numberOrZero(kpis.consumption_accumulator_kwh),
      numberOrZero(kpis.avg_consumption_accumulator_kwh),
    ];

    if (operationEnergyChart) {
      operationEnergyChart.data.labels = labels;
      operationEnergyChart.data.datasets[0].data = values;
      operationEnergyChart.update();
      return;
    }

    operationEnergyChart = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [{
          label: "kWh",
          data: values,
          backgroundColor: ["#2563eb", "#16a34a", "#94a3b8"],
          borderRadius: 8,
          maxBarThickness: 58,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (context) => `${formatKwh(context.parsed.y)} kWh` } },
        },
        scales: {
          x: { ticks: { color: "#64748b" }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: "#64748b" }, grid: { color: "#e2e8f0" } },
        },
      },
    });
  }

  function renderPowerProjectionChart(rows = [], { emptyMessage = "No projection rows available for this group." } = {}) {
    const canvas = $("operationPowerProjectionChart");
    const fallback = $("operationPowerProjectionFallback");
    if (!canvas) return;

    const items = toArray(rows);
    if (typeof Chart === "undefined" || !items.length) {
      if (fallback) {
        fallback.style.display = "block";
        fallback.textContent = typeof Chart === "undefined" ? "Chart.js is unavailable." : emptyMessage;
      }
      canvas.style.display = "none";
      if (operationPowerProjectionChart) {
        operationPowerProjectionChart.destroy();
        operationPowerProjectionChart = null;
      }
      return;
    }

    if (fallback) fallback.style.display = "none";
    canvas.style.display = "block";

    const labels = items.map((row) => {
      const date = new Date(row.bucket_start);
      if (Number.isNaN(date.getTime())) return "-";
      return date.toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" });
    });
    const expected = items.map((row) => numberOrZero(row.expected_power_w));
    const actual = items.map((row) => numberOrZero(row.actual_power_w));
    const difference = items.map((row) => numberOrZero(row.difference_w));

    if (operationPowerProjectionChart) {
      operationPowerProjectionChart.data.labels = labels;
      operationPowerProjectionChart.data.datasets[0].data = expected;
      operationPowerProjectionChart.data.datasets[1].data = actual;
      operationPowerProjectionChart.data.datasets[2].data = difference;
      operationPowerProjectionChart.update();
      return;
    }

    operationPowerProjectionChart = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Expected W",
            data: expected,
            borderColor: "#f59e0b",
            borderDash: [6, 4],
            tension: 0.28,
            pointRadius: 1,
          },
          {
            label: "Actual W",
            data: actual,
            borderColor: "#2563eb",
            backgroundColor: "rgba(37, 99, 235, 0.08)",
            fill: true,
            tension: 0.28,
            pointRadius: 1,
          },
          {
            label: "Difference W",
            data: difference,
            borderColor: "#dc2626",
            tension: 0.28,
            pointRadius: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 450 },
        plugins: {
          legend: { position: "top", labels: { color: "#64748b" } },
          tooltip: { callbacks: { label: (context) => `${context.dataset.label}: ${formatWatts(context.parsed.y)}` } },
        },
        scales: {
          x: { ticks: { color: "#64748b", maxRotation: 0, autoSkip: true }, grid: { display: false } },
          y: { beginAtZero: false, ticks: { color: "#64748b" }, grid: { color: "#e2e8f0" } },
        },
      },
    });
  }

  function renderLanternOperations() {
    const payload = state.operationSummary || {};
    const kpis = payload.kpis || {};
    const rows = state.operationRows || [];

    setText("va-operations-window", payload.from && payload.to
      ? `${formatCompactDate(payload.from)} to ${formatCompactDate(payload.to)}`
      : "Current analytics range");
    setText("va-ops-on", String(numberOrZero(kpis.lantern_on)));
    setText("va-ops-off", String(numberOrZero(kpis.lantern_off)));
    setText("va-ops-faulty", String(numberOrZero(kpis.faulty)));
    setText("va-ops-low", String(numberOrZero(kpis.low_power)));
    setText("va-ops-high", String(numberOrZero(kpis.high_power)));
    setText("va-ops-expected-off", String(numberOrZero(kpis.expected_on_but_off)));
    setText("va-ops-consumed", `${formatKwh(kpis.consumed_kwh)} kWh`);
    setText("va-ops-accumulated", `${formatKwh(kpis.consumption_accumulator_kwh)} kWh`);
    setText("va-ops-avg-accumulated", `${formatKwh(kpis.avg_consumption_accumulator_kwh)} kWh`);

    renderOperationStatusChart(kpis);
    renderOperationEnergyChart(kpis);
    renderPowerProjectionChart(state.powerProjectionRows);
    renderOperationBars("va-ops-parlimen-bars", payload.parlimen_breakdown, "name");
    renderOperationBars("va-ops-group-bars", payload.group_breakdown, "name");
    renderOperationTable(rows);
    syncOperationPager();
  }

  function statusLabel(value) {
    const text = String(value || "").replace(/_/g, " ");
    return text ? text.toUpperCase() : "-";
  }

  function renderOperationTable(rows) {
    const tbody = $("va-ops-tbody");
    if (!tbody) return;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="11" class="va-empty-cell">No lantern operation records found.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((row) => {
      const status = row.status || "unknown";
      const band = row.power_band && row.power_band !== "normal" ? row.power_band : status;
      return `
        <tr>
          <td class="mono">${escapeCell(row.lantern_id || row.node_id || "-")}</td>
          <td class="mono">${escapeCell(row.eui64 || "-")}</td>
          <td><span class="va-ops-pill ${escapeCell(status)}">${escapeCell(statusLabel(status))}</span></td>
          <td><span class="va-ops-pill ${escapeCell(band)}">${escapeCell(formatWatts(row.actual_power_w))}</span></td>
          <td>${escapeCell(formatWatts(row.expected_power_w))}</td>
          <td>${escapeCell(row.profile_source || "fallback")} #${escapeCell(row.active_profile ?? 0)}</td>
          <td>${escapeCell(row.parlimen || "-")}</td>
          <td>${escapeCell(row.group_id || "-")}</td>
          <td>${escapeCell(formatKwh(row.consumed_kwh))}</td>
          <td>${escapeCell(formatKwh(row.consumption_accumulator_kwh))}</td>
          <td>${escapeCell(formatDateTime(row.latest_update_at))}</td>
        </tr>`;
    }).join("");
  }

  function syncOperationPager() {
    const count = $("va-ops-count");
    const prev = $("va-ops-prev");
    const next = $("va-ops-next");
    const start = state.operationTotal === 0 ? 0 : (state.operationPage - 1) * state.operationPageSize + 1;
    const end = Math.min(state.operationPage * state.operationPageSize, state.operationTotal);

    if (count) count.textContent = `${start}-${end} / ${state.operationTotal}`;
    if (prev) prev.disabled = state.operationPage <= 1;
    if (next) next.disabled = state.operationPage * state.operationPageSize >= state.operationTotal;
  }

  function renderKwhCompleteness(rows) {
    const tbody = $("va-kwh-completeness-tbody");
    const morning = rows.filter((row) => !!row.morning_update_at).length;
    const evening = rows.filter((row) => !!row.evening_update_at).length;
    const boot = rows.filter((row) => !!row.boot_update_at).length;
    const possible = rows.length * 2;
    const score = possible ? (((morning + evening) / possible) * 100).toFixed(1) : "0.0";
    const missingInLoadedPage = 0;

    setText("va-kwh-morning-count", String(morning));
    setText("va-kwh-evening-count", String(evening));
    setText("va-kwh-boot-count", String(boot));
    setText("va-kwh-missing-node-count", String(missingInLoadedPage));
    setText("va-kwh-completeness-score", `${score}%`);

    if (!tbody) return;
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="va-empty-cell">No report rows available for completeness check.</td></tr>`;
      return;
    }

    const issueRows = rows
      .filter((row) => !row.morning_update_at || !row.evening_update_at || !row.boot_update_at)
      .slice(0, 12);

    if (!issueRows.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="va-empty-cell">All loaded rows have morning, evening, and boot timestamps.</td></tr>`;
      return;
    }

    tbody.innerHTML = issueRows.map((row) => {
      const morningOk = !!row.morning_update_at;
      const eveningOk = !!row.evening_update_at;
      const bootOk = !!row.boot_update_at;
      const ok = morningOk && eveningOk;
      return `
        <tr>
          <td class="mono">${escapeCell(row.lantern_id || row.eui64 || "-")}</td>
          <td><span class="va-report-pill ${morningOk ? "ok" : "missing"}">${morningOk ? "Received" : "Missing"}</span></td>
          <td><span class="va-report-pill ${eveningOk ? "ok" : "missing"}">${eveningOk ? "Received" : "Missing"}</span></td>
          <td><span class="va-report-pill ${bootOk ? "ok" : "missing"}">${bootOk ? "Received" : "Missing"}</span></td>
          <td><span class="va-badge ${ok ? "complete" : "incomplete"}">${ok ? "Complete" : "Incomplete"}</span></td>
        </tr>`;
    }).join("");
  }

  function buildKwhCSV(rows) {
    const header = [
      "Lantern ID",
      "EUI64",
      "Group",
      "Parlimen",
      "Total kWh",
      "Period kWh",
      "Updated",
      "Morning",
      "Evening",
      "Boot",
    ];
    const body = getSortedKwhRows(rows).map((row) => [
      row.lantern_id || row.lanternId || "",
      row.eui64 || "",
      displayGroup(row) === "-" ? "" : displayGroup(row),
      row.parlimen || row.parliament || "",
      row.total_kwh || "",
      row.period_kwh || "",
      row.latest_update_at || row.updated_at || "",
      row.morning_update_at || "",
      row.evening_update_at || "",
      row.boot_update_at || "",
    ]);
    return [header, ...body]
      .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
  }

  function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
    const blob = new Blob([content], { type: mime });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function isLanternFaultStatus(value) {
    const status = String(value || "").trim().toLowerCase();
    if (!status) return false;
    return ["fault", "faulty", "faulted", "e3", "sensor_fault", "power_anomaly", "abnormal"].includes(status);
  }

  function isPowerCutStatus(value) {
    const status = String(value || "").trim().toLowerCase();
    return ["e2", "power_cut", "powercut", "ac_loss", "ac_missing"].includes(status);
  }

  function currentMissingReportParams() {
    const { from, to } = dateRangeForKwh();
    const params = new URLSearchParams({
      limit: "50",
      node_class: $("va-kwh-class")?.value || "all",
    });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (state.selectedParlimen) params.set("parlimen", state.selectedParlimen);
    const q = $("va-kwh-q")?.value.trim() || "";
    if (q) params.set("q", q);
    return params;
  }

  async function loadMissingReports({ silent = false } = {}) {
    const sourceEl = $("va-missing-report-source");
    try {
      const payload = await fetchJson(`${API_BASE}/api/analytics/kwh/missing-reports?${currentMissingReportParams()}`);
      const rows = toArray(payload.rows || payload.data || payload.items || payload);
      state.missingRows = rows;
      if (sourceEl) sourceEl.textContent = "Backend API";
      renderMissingReports(rows, { fromBackend: true });
    } catch (err) {
      state.missingRows = deriveMissingReportsFromKwhRows(state.kwhRows);
      if (sourceEl) sourceEl.textContent = "Fallback";
      renderMissingReports(state.missingRows, { fromBackend: false });
      if (!silent && err?.status !== 404) showToast(err.message);
    }
  }

  function deriveMissingReportsFromKwhRows(rows) {
    const missing = [];
    toArray(rows).forEach((row) => {
      const base = {
        lantern_id: row.lantern_id || row.lanternId || row.eui64 || row.node_id || "-",
        eui64: row.eui64 || row.node_id || "",
        parlimen: row.parlimen || row.parliament || "",
        group_id: displayGroup(row),
        latest_update_at: row.latest_update_at || row.updated_at || row.boot_update_at || row.evening_update_at || row.morning_update_at || "",
      };
      if (!row.morning_update_at) missing.push({ ...base, expected_report: "Morning", status: "missing" });
      if (!row.evening_update_at) missing.push({ ...base, expected_report: "Evening", status: "missing" });
      if (!row.boot_update_at) missing.push({ ...base, expected_report: "Boot", status: "missing" });
    });
    return missing.slice(0, 50);
  }

  function renderMissingReports(rows, { fromBackend = false } = {}) {
    const tbody = $("va-missing-tbody");
    if (!tbody) return;
    const items = toArray(rows);
    setText("va-kwh-missing-node-count", String(items.length));

    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="va-empty-cell">No missing scheduled kWh reports found.</td></tr>`;
      return;
    }

    tbody.innerHTML = items
      .map((row) => {
        const identity = row.lantern_id || row.lanternId || row.eui64 || row.node_id || "-";
        const expected = row.expected_report || row.report_type || row.slot || "Scheduled";
        const status = row.status || "missing";
        return `
        <tr>
          <td class="mono">${escapeCell(identity)}</td>
          <td>${escapeCell(expected)}</td>
          <td>${escapeCell(row.parlimen || row.parliament || "-")}</td>
          <td>${escapeCell(row.group_id || row.group || "-")}</td>
          <td>${escapeCell(formatDateTime(row.latest_update_at || row.last_report_at || row.updated_at))}</td>
          <td><span class="va-report-pill ${String(status).toLowerCase()}">${escapeCell(status)}</span></td>
        </tr>`;
      })
      .join("");
  }

  function reloadKwhFirstPage() {
    reloadKwhFirstPageAsync().catch((err) => showToast(err.message));
  }

  async function reloadKwhFirstPageAsync() {
    state.kwhPage = 1;
    await loadKwhHistory();
  }

  function reportSettledErrors(results) {
    results.forEach((result) => {
      if (result.status === "rejected") showToast(result.reason?.message || String(result.reason));
    });
  }

  function updateKPIs(kpis) {
    if ($("kpiTotal")) $("kpiTotal").textContent = numberOrZero(kpis.total_lanterns);
    if ($("kpiLanternOn")) $("kpiLanternOn").textContent = numberOrZero(kpis.lantern_on);
    if ($("kpiLanternOff")) $("kpiLanternOff").textContent = numberOrZero(kpis.lantern_off);
    if ($("kpiFaulted")) $("kpiFaulted").textContent = numberOrZero(kpis.faulty);
    if ($("kpiLateOn")) $("kpiLateOn").textContent = numberOrZero(kpis.lantern_late_on ?? kpis.late_on);
    
    const blackoutZoneCount = numberOrZero(
      kpis.blackout_zone_count ??
      kpis.blackout_areas ??
      kpis.blackout_zones ??
      kpis.lantern_blackout ??
      kpis.blackout
    );

    if ($("kpiBlackout")) $("kpiBlackout").textContent = blackoutZoneCount;
    if ($("kpiPowerCut")) $("kpiPowerCut").textContent = numberOrZero(kpis.power_cut_events ?? kpis.power_cut ?? kpis.e2_events);
    if ($("kpiEnergy")) $("kpiEnergy").innerHTML = `${formatKwh(kpis.period_kwh ?? kpis.today_kwh)} <span>kWh</span>`;
  }

  function updateLanternStatusChart(kpis = {}) {
    const canvas = $("lanternStatusChart");
    const fallback = $("lanternStatusChartFallback");
    if (!canvas) return;

    if (typeof Chart === "undefined") {
      if (fallback) fallback.style.display = "block";
      canvas.style.display = "none";
      return;
    }

    if (fallback) fallback.style.display = "none";
    canvas.style.display = "block";

    const labels = [
      "Total Lanterns",
      "Lantern Faulty",
      "Lantern ON",
      "Lantern OFF",
      "Lantern Late ON",
      "Blackout Zone Count",
    ];

    const values = [
      numberOrZero(kpis.total_lanterns),
      numberOrZero(kpis.faulty),
      numberOrZero(kpis.lantern_on),
      numberOrZero(kpis.lantern_off),
      numberOrZero(kpis.lantern_late_on ?? kpis.late_on),
      numberOrZero(
        kpis.blackout_zone_count ??
        kpis.blackout_areas ??
        kpis.blackout_zones ??
        kpis.lantern_blackout ??
        kpis.blackout
      ),
    ];

    if (lanternStatusChart) {
      lanternStatusChart.data.labels = labels;
      lanternStatusChart.data.datasets[0].data = values;
      lanternStatusChart.update();
      return;
    }

    lanternStatusChart = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Lantern Status",
            data: values,
            borderWidth: 1,
            borderRadius: 8,
            maxBarThickness: 58,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 450 },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => `${context.parsed.y ?? 0} lanterns`,
            },
          },
        },
        scales: {
          x: {
            ticks: {
              color: "#64748b",
              maxRotation: 0,
              autoSkip: false,
            },
            grid: { display: false },
          },
          y: {
            beginAtZero: true,
            ticks: { color: "#64748b", precision: 0 },
            grid: { color: "#e2e8f0" },
          },
        },
      },
    });
  }

  function initChart() {
    const canvas = $("energyChart");
    const fallback = $("energyChartFallback");
    if (!canvas || typeof Chart === "undefined") {
      if (fallback) fallback.style.display = "block";
      return;
    }

    const ctx = canvas.getContext("2d");
    energyChart = new Chart(ctx, {
      type: "line",
      data: {
        labels: Array.from({ length: 24 }, (_, i) => `${i}:00`),
        datasets: [
          {
            label: "Actual",
            data: [],
            borderColor: "#2563eb",
            backgroundColor: "rgba(37, 99, 235, 0.08)",
            fill: true,
            tension: 0.3,
            pointRadius: 2,
          },
          {
            label: "Projected",
            data: [],
            borderColor: "#f59e0b",
            borderDash: [5, 4],
            fill: false,
            tension: 0.3,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 450 },
        plugins: {
          legend: { position: "top", labels: { color: "#64748b" } },
        },
        scales: {
          x: { ticks: { color: "#64748b" }, grid: { color: "#e2e8f0" } },
          y: { beginAtZero: true, ticks: { color: "#64748b" }, grid: { color: "#e2e8f0" } },
        },
      },
    });
  }

  function updateChart(trendRows) {
    if (!energyChart) return;
    const rows = toArray(trendRows);
    energyChart.data.labels = rows.length ? rows.map((row) => row.label || "-") : [];
    const actual = rows.map((row) => numberOrZero(row.kwh));
    energyChart.data.datasets[0].data = actual;
    energyChart.data.datasets[1].data = actual.map((value) => Number((value * 1.05).toFixed(3)));
    energyChart.update();
  }

  function updateFaultTable(rows) {
    const tbody = $("va-fault-tbody");
    if (!tbody) return;

    const faults = toArray(rows).filter((node) => {
      if (node.lantern_fault_code) return true;
      const status = node.status || node.detail || node.ack_code || node.lantern_status;
      return isLanternFaultStatus(status) && !isPowerCutStatus(status);
    });

    if (!faults.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="va-empty-cell">No active lantern faults detected</td></tr>`;
      return;
    }

    tbody.innerHTML = faults
      .map((node) => {
        const status = node.lantern_fault_code
          ? `${node.lantern_fault_code} ${node.lantern_fault_label || ""}`.trim()
          : (node.status || node.detail || node.ack_code || "faulty");
        return `
        <tr>
          <td class="mono">${escapeCell(node.lantern_id || node.node_id || "-")}</td>
          <td class="mono">${escapeCell(node.eui64 || "-")}</td>
          <td>${escapeCell(node.parlimen || "-")}</td>
          <td>${escapeCell(node.group_id || "N/A")}</td>
          <td><span class="va-badge faulted">${escapeCell(status)}</span></td>
          <td>${escapeCell(formatDateTime(node.latest_update_at))}</td>
        </tr>`;
      })
      .join("");
  }

  function updateEnergyByParlimenBars(rows) {
    const container = $("va-zone-bars");
    if (!container) return;

    const zones = toArray(rows)
      .map((row) => ({
        name: row.zone || row.parlimen || row.name || "Unknown",
        kwh: numberOrZero(row.kwh ?? row.period_kwh),
        total: numberOrZero(row.total),
        faulty: numberOrZero(row.faulty),
      }))
      .filter((row) => row.kwh > 0 || row.total > 0)
      .sort((a, b) => b.kwh - a.kwh)
      .slice(0, 10);

    if (!zones.length) {
      container.innerHTML = `<p class="va-empty-block">No energy summary available</p>`;
      return;
    }

    const maxKwh = Math.max(...zones.map((row) => row.kwh), 1);
    container.innerHTML = zones
      .map((row) => {
        const pct = Math.max(4, Math.min(100, (row.kwh / maxKwh) * 100));
        return `
        <div class="va-zone-bar-wrap">
          <div class="va-zone-bar-label">
            <span>${escapeCell(row.name)}</span>
            <span>${formatKwh(row.kwh)} kWh</span>
          </div>
          <div class="va-zone-bar-track"><div class="va-zone-bar-fill" style="width:${pct}%"></div></div>
          <div class="va-zone-bar-meta">${row.total} lanterns · ${row.faulty} faults</div>
        </div>`;
      })
      .join("");
  }

  function updateParliamentTable(rows) {
    const tbody = $("va-parl-tbody");
    if (!tbody) return;

    const stats = toArray(rows);
    if (!stats.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="va-empty-cell">No data available</td></tr>`;
      return;
    }

    tbody.innerHTML = stats
      .map((row) => `
        <tr>
          <td class="parl-name">${escapeCell(row.parlimen || row.name || "Unknown")}</td>
          <td>${numberOrZero(row.total)}</td>
          <td class="text-green">${numberOrZero(row.lantern_on)}</td>
          <td>${numberOrZero(row.lantern_off)}</td>
          <td class="text-yellow">${numberOrZero(row.faulty)}</td>
          <td class="text-red">${numberOrZero(row.power_cut_events ?? row.power_cut ?? row.e2_events)}</td>
          <td class="text-accent">${formatKwh(row.kwh ?? row.period_kwh)}</td>
          <td>${numberOrZero(row.missing_reports ?? row.incomplete_reports)}</td>
        </tr>`,
      )
      .join("");
  }

  function bindCategoryNavigation() {
    const findSection = (target) => {
      if (target === "night") {
        return $("va-night-operation-section");
      }

      if (target === "lantern") {
        return $("va-lantern-status-section") || $("va-kpi-row");
      }

      if (target === "energy") {
        return (
          $("va-power-consumption-section") ||
          document.querySelector(".va-kwh-history-panel") ||
          $("energyChart")
        );
      }

      if (target === "reliability") {
        return (
          $("va-reliability-section") ||
          $("va-night-reliability-bars")?.closest(".va-night-chart-card") ||
          $("va-repeated-fault-tbody")?.closest(".va-night-lower-grid")
        );
      }

      if (target === "reports") {
        return (
          $("va-reports-section") ||
          $("va-parl-tbody")?.closest(".va-panel") ||
          $("va-kwh-tbody")?.closest(".va-kwh-history-panel")
        );
      }

      return $("va-night-operation-section") || $("va-kpi-row");
    };

    document.querySelectorAll(".va-category-btn").forEach((button) => {
      button.addEventListener("click", () => {
        const target = button.dataset.target || "night";

        document
          .querySelectorAll(".va-category-btn")
          .forEach((item) => item.classList.remove("active"));

        button.classList.add("active");

        const targetEl = findSection(target);
        if (!targetEl) {
          showToast("Section is not available yet.");
          return;
        }

        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function bindHeaderControls() {
    document.querySelectorAll(".va-filter-btn").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(".va-filter-btn").forEach((item) => item.classList.remove("active"));
        button.classList.add("active");
        state.activeRange = button.dataset.range || "today";
        const customRange = $("va-custom-range");
        if (customRange) customRange.style.display = state.activeRange === "custom" ? "flex" : "none";
        if (state.activeRange !== "custom") {
          state.operationPage = 1;
          Promise.allSettled([loadDashboardSummary(), loadLanternOperations(), loadGroupPowerProjection()])
            .then(reportSettledErrors);
        }
      });
    });

    $("va-apply-custom")?.addEventListener("click", () => {
      state.operationPage = 1;
      Promise.allSettled([loadDashboardSummary(), loadLanternOperations(), loadGroupPowerProjection()])
        .then(reportSettledErrors);
    });

    $("va-export-csv")?.addEventListener("click", () => {
      const csv = buildCSV(toArray(state.summary?.parliament_stats));
      downloadTextFile(`analytics_${state.activeRange}_${Date.now()}.csv`, csv, "text/csv;charset=utf-8");
      showToast("CSV exported successfully");
    });

    $("va-export-pdf")?.addEventListener("click", () => {
      showToast("Preparing print view…");
      setTimeout(() => window.print(), 250);
    });
  }

  function bindSidebarControls() {
    setSidebarOpen(true);

    $("sidebarHandleParlimen")?.addEventListener("click", () => {
      setSidebarOpen(!state.sidebarOpen);
    });

    document.querySelector("#sidebarParlimen .parent-item")?.addEventListener("click", () => {
      const parent = document.querySelector("#sidebarParlimen .parent-item");
      const list = $("treeParlimen");
      const icon = document.querySelector("#sidebarParlimen .toggle-icon");
      if (!parent || !list || !icon) return;

      const isVisible = list.style.display !== "none";
      list.style.display = isVisible ? "none" : "block";
      icon.classList.toggle("rotated", !isVisible);
    });

    $("treeParlimen")?.addEventListener("click", (event) => {
      const item = event.target.closest(".parlimen-item[data-parlimen]");
      if (!item) return;
      event.stopPropagation();
      selectParlimen(item.dataset.parlimen || item.textContent);
    });

    $("treeParlimen")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const item = event.target.closest(".parlimen-item[data-parlimen]");
      if (!item) return;
      event.preventDefault();
      selectParlimen(item.dataset.parlimen || item.textContent);
    });

    $("clearSelectionBtn")?.addEventListener("click", clearParlimenSelection);
  }

  function bindKwhControls() {
    $("va-kwh-range")?.addEventListener("change", () => {
      const custom = $("va-kwh-custom");
      if (custom) custom.style.display = $("va-kwh-range").value === "custom" ? "inline-flex" : "none";
      if ($("va-kwh-range").value !== "custom") reloadKwhFirstPage();
    });

    $("va-kwh-class")?.addEventListener("change", reloadKwhFirstPage);
    $("va-kwh-page-size")?.addEventListener("change", () => {
      const value = Number($("va-kwh-page-size")?.value || DEFAULT_KWH_PAGE_SIZE);
      state.kwhPageSize = KWH_PAGE_SIZE_OPTIONS.includes(value) ? value : DEFAULT_KWH_PAGE_SIZE;
      reloadKwhFirstPage();
    });
    $("va-kwh-apply")?.addEventListener("click", reloadKwhFirstPage);
    $("va-kwh-refresh")?.addEventListener("click", reloadKwhFirstPage);
    $("va-kwh-export")?.addEventListener("click", () => {
      downloadTextFile(`kwh_history_${Date.now()}.csv`, buildKwhCSV(state.kwhRows), "text/csv;charset=utf-8");
      showToast("kWh CSV exported successfully");
    });

    document.querySelectorAll(".va-kwh-history-panel th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (!key) return;
        if (state.kwhSortKey === key) {
          state.kwhSortDir = state.kwhSortDir === "asc" ? "desc" : "asc";
        } else {
          state.kwhSortKey = key;
          state.kwhSortDir = ["total_kwh", "period_kwh", "latest_update_at"].includes(key) ? "desc" : "asc";
        }
        renderKwhHistory(state.kwhRows);
        showToast(`Sorted by ${key.replace(/_/g, " ")}`);
      });
    });

    $("va-kwh-q")?.addEventListener("input", (event) => {
      clearTimeout(event.currentTarget._timer);
      event.currentTarget._timer = setTimeout(reloadKwhFirstPage, 350);
    });

    $("va-kwh-prev")?.addEventListener("click", () => {
      if (state.kwhPage <= 1) return;
      state.kwhPage -= 1;
      loadKwhHistory().catch((err) => showToast(err.message));
    });

    $("va-kwh-next")?.addEventListener("click", () => {
      if (state.kwhPage * state.kwhPageSize >= state.kwhTotal) return;
      state.kwhPage += 1;
      loadKwhHistory().catch((err) => showToast(err.message));
    });
  }

  function reloadOperationsFirstPage() {
    state.operationPage = 1;
    Promise.allSettled([loadLanternOperations(), loadGroupPowerProjection()])
      .then(reportSettledErrors);
  }

  function reloadNightOperation() {
    loadNightOperation().catch((err) => {
      setNightError("Night operation warnings could not be loaded.");
      showToast(err.message);
    });
  }

  function syncAccumulatorPeriod(sourceId) {
    const source = $(sourceId);
    if (!source) return;
    const value = source.value || "night";
    ["va-night-accumulator-period", "va-ops-accumulator-period"].forEach((id) => {
      const target = $(id);
      if (target && target !== source) target.value = value;
    });
  }

  function bindOperationControls() {
    $("va-ops-class")?.addEventListener("change", reloadOperationsFirstPage);
    $("va-ops-refresh")?.addEventListener("click", reloadOperationsFirstPage);
    $("va-ops-accumulator-period")?.addEventListener("change", () => {
      syncAccumulatorPeriod("va-ops-accumulator-period");
      state.operationPage = 1;
      Promise.allSettled([loadLanternOperations(), loadGroupPowerProjection(), loadNightOperation()])
        .then(reportSettledErrors);
    });

    ["va-ops-group", "va-ops-q"].forEach((id) => {
      $(id)?.addEventListener("input", (event) => {
        clearTimeout(event.currentTarget._timer);
        event.currentTarget._timer = setTimeout(reloadOperationsFirstPage, 350);
      });
    });

    $("va-ops-prev")?.addEventListener("click", () => {
      if (state.operationPage <= 1) return;
      state.operationPage -= 1;
      Promise.allSettled([loadLanternOperations(), loadGroupPowerProjection()])
        .then(reportSettledErrors);
    });

    $("va-ops-next")?.addEventListener("click", () => {
      if (state.operationPage * state.operationPageSize >= state.operationTotal) return;
      state.operationPage += 1;
      Promise.allSettled([loadLanternOperations(), loadGroupPowerProjection()])
        .then(reportSettledErrors);
    });
  }

  function bindNightOperationControls() {
    $("va-night-refresh")?.addEventListener("click", reloadNightOperation);
    $("va-night-severity")?.addEventListener("change", reloadNightOperation);
    $("va-night-accumulator-period")?.addEventListener("change", () => {
      syncAccumulatorPeriod("va-night-accumulator-period");
      state.operationPage = 1;
      Promise.allSettled([loadNightOperation(), loadLanternOperations(), loadGroupPowerProjection()])
        .then(reportSettledErrors);
    });

    ["va-night-group", "va-night-otbr", "va-night-q"].forEach((id) => {
      $(id)?.addEventListener("input", (event) => {
        clearTimeout(event.currentTarget._timer);
        event.currentTarget._timer = setTimeout(reloadNightOperation, 350);
      });
    });

    $("va-night-warning-tbody")?.addEventListener("click", (event) => {
      const button = event.target.closest(".va-view-warning[data-night-warning-index]");
      if (!button) return;
      viewNightWarning(button.dataset.nightWarningIndex);
    });

    $("va-night-linkage-list")?.addEventListener("click", (event) => {
      const button = event.target.closest(".va-view-warning[data-night-warning-index]");
      if (!button) return;
      viewNightWarning(button.dataset.nightWarningIndex);
    });

    $("va-warning-drawer-close")?.addEventListener("click", () => setDrawerOpen(false));
    $("va-warning-backdrop")?.addEventListener("click", () => setDrawerOpen(false));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setDrawerOpen(false);
    });
  }

  bindCategoryNavigation();
  bindHeaderControls();
  bindSidebarControls();
  bindKwhControls();
  bindOperationControls();
  bindNightOperationControls();
  initChart();
  renderDashboardSummary();

  Promise.allSettled([loadParlimenList(), loadDashboardSummary(), loadLanternOperations(), loadGroupPowerProjection(), loadNightOperation()])
    .then((results) => {
      reportSettledErrors(results);
      return loadKwhHistory();
    })
    .catch((err) => showToast(err.message));
};
