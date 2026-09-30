import {
  getLatestHeartbeats,
  getNetworkHeatmapReplay,
  getNodes,
  getOtbrList,
  pollAllHeartbeats,
} from '../api.js';
import { mountMap } from '../components/map/map.js';
import {
  closeNetworkMarkerPopup,
  restoreNetworkHeatmapLiveData,
  setNetworkHeatmapReplayData,
} from '../components/map/map-layers.js';

const OFFLINE_THRESHOLD_MS = 60 * 60 * 1000;
const KL_OFFSET_MS = 8 * 60 * 60 * 1000;

function normalizeId(value) {
  return String(value || '').trim().replace(/^0x/i, '').toUpperCase();
}

function normalizeParlimen(value) {
  return String(value || '').trim() || 'Unknown';
}

function normalizeTimestamp(raw) {
  if (raw == null) return NaN;
  if (typeof raw === 'number') return raw > 1e12 ? raw : Math.round(raw * 1000);
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (/^\d+$/.test(text)) {
      const n = Number(text);
      return n > 1e12 ? n : Math.round(n * 1000);
    }
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? NaN : parsed;
  }
  return NaN;
}

function formatLocalTime(date = new Date()) {
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function setText(root, selector, value) {
  const el = root.querySelector(selector);
  if (el) el.textContent = value;
}

function getHeartbeatTimestamp(heartbeat) {
  return normalizeTimestamp(
    heartbeat?.ts_ms ??
    heartbeat?.timestamp ??
    heartbeat?.reported_time ??
    heartbeat?.time_stamp ??
    heartbeat?.updated_at ??
    heartbeat?.created_at ??
    heartbeat?.last_seen
  );
}

function isHeartbeatOnline(heartbeat, now = Date.now()) {
  const ts = getHeartbeatTimestamp(heartbeat);
  return Number.isFinite(ts) && (now - ts) < OFFLINE_THRESHOLD_MS;
}

function getSelectedParlimen(root) {
  const selected = root.querySelector('#network-selected-parlimen')?.textContent?.trim();
  if (selected && selected !== 'All Parliaments' && selected !== 'None selected') return selected;

  const mapSelection = document.getElementById('currentParliamentDisplay')?.textContent?.trim();
  if (mapSelection && mapSelection !== 'None selected') return mapSelection;

  return null;
}

function buildNetworkStats({ devices, otbrs, heartbeats, selectedParlimen }) {
  const otbrParlimenById = new Map();
  const now = Date.now();

  otbrs.forEach((otbr) => {
    const id = String(otbr?.otbr_id || '').trim();
    if (id) otbrParlimenById.set(id, normalizeParlimen(otbr.parlimen));
  });

  const matchesParlimen = (parlimen) => {
    if (!selectedParlimen) return true;
    return normalizeParlimen(parlimen).toUpperCase() === selectedParlimen.toUpperCase();
  };

  const scopedOtbrs = otbrs.filter((otbr) => matchesParlimen(otbr.parlimen));
  const scopedDevices = devices.filter((device) => {
    const parlimen = device?.parlimen || otbrParlimenById.get(String(device?.otbr_id || '').trim());
    return matchesParlimen(parlimen);
  });

  const onlineDevices = scopedDevices.filter((device) => {
    const candidates = [
      normalizeId(device.eui64),
      normalizeId(device.node_id),
      normalizeId(device.id),
    ].filter(Boolean);

    return candidates.some((id) => isHeartbeatOnline(heartbeats[id], now));
  }).length;

  const onlineOtbrs = scopedOtbrs.filter((otbr) => otbr.online === true || otbr.status === 'online').length;

  return {
    totalDevices: scopedDevices.length,
    onlineDevices,
    offlineDevices: Math.max(scopedDevices.length - onlineDevices, 0),
    totalOtbrs: scopedOtbrs.length,
    onlineOtbrs,
    offlineOtbrs: Math.max(scopedOtbrs.length - onlineOtbrs, 0),
  };
}

function normalizeHeartbeatLookup(value) {
  const lookup = {};

  const addHeartbeat = (key, heartbeat) => {
    const ids = [
      key,
      heartbeat?.eui64,
      heartbeat?.node_id,
      heartbeat?.id,
    ].map(normalizeId).filter(Boolean);

    ids.forEach((id) => { lookup[id] = heartbeat; });
  };

  if (Array.isArray(value)) {
    value.forEach((heartbeat) => addHeartbeat(heartbeat?.eui64 || heartbeat?.node_id || heartbeat?.id, heartbeat));
    return lookup;
  }

  if (value && typeof value === 'object') {
    Object.entries(value).forEach(([key, heartbeat]) => addHeartbeat(key, heartbeat));
  }

  return lookup;
}

function klDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const out = {};
  parts.forEach((part) => {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  });
  return out;
}

function klWallTimeToUtcMs({ year, month, day, hour, minute = 0 }) {
  return Date.UTC(year, month - 1, day, hour, minute, 0) - KL_OFFSET_MS;
}

function getDefaultReplayRange() {
  const { year, month, day } = klDateParts();
  const todayKlMidnightUtcMs = klWallTimeToUtcMs({ year, month, day, hour: 0 });
  const yesterday = new Date(todayKlMidnightUtcMs - 24 * 60 * 60 * 1000 + KL_OFFSET_MS);
  const y = {
    year: yesterday.getUTCFullYear(),
    month: yesterday.getUTCMonth() + 1,
    day: yesterday.getUTCDate(),
  };

  return {
    start: new Date(klWallTimeToUtcMs({ ...y, hour: 18 })).toISOString(),
    end: new Date(klWallTimeToUtcMs({ year, month, day, hour: 7 })).toISOString(),
  };
}

function formatReplayFrameTime(frame) {
  if (!frame?.start) return '--';
  return new Date(frame.start).toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function viewNetwork() {
  return `
    <div id="network-workspace" class="network-workspace">
      <section class="network-map-stage" aria-label="Network operations map">
        <div id="network-map-root" class="network-map-root"></div>
      </section>

      <aside class="network-ops-panel" aria-label="Network operations summary">
        <div class="network-panel-header">
          <div>
            <span class="network-eyebrow">Live Operations</span>
            <h1>Network</h1>
          </div>
          <span id="network-refresh-time" class="network-refresh-time">--</span>
        </div>

        <div class="network-selection">
          <span>Current Parliament</span>
          <strong id="network-selected-parlimen">All Parliaments</strong>
        </div>

        <div class="network-metrics">
          <div class="network-metric">
            <span>Node-FTD Online</span>
            <strong id="network-ftd-online">0</strong>
            <small id="network-ftd-offline">0 offline</small>
          </div>
          <div class="network-metric">
            <span>OTBR Online</span>
            <strong id="network-otbr-online">0</strong>
            <small id="network-otbr-offline">0 offline</small>
          </div>
          <div class="network-metric">
            <span>Total FTD</span>
            <strong id="network-ftd-total">0</strong>
            <small>Selected scope</small>
          </div>
          <div class="network-metric">
            <span>Total OTBR</span>
            <strong id="network-otbr-total">0</strong>
            <small>Selected scope</small>
          </div>
        </div>

        <div class="network-actions">
          <button id="network-refresh" class="network-btn" type="button">
            <i data-lucide="refresh-cw"></i>
            Refresh
          </button>
          <button id="network-poll-all" class="network-btn network-btn-primary" type="button">
            <i data-lucide="radio-tower"></i>
            Poll Heartbeats
          </button>
          <button id="network-clear-selection" class="network-btn" type="button">
            <i data-lucide="x"></i>
            Clear Selection
          </button>
        </div>

        <div class="network-replay" aria-label="Network heatmap replay controls">
          <div class="network-replay-head">
            <div>
              <span>Heatmap Replay</span>
              <strong id="network-replay-frame-time">Last night</strong>
            </div>
            <button id="network-replay-load" class="network-icon-btn" type="button" title="Load last night replay">
              <i data-lucide="history"></i>
            </button>
          </div>

          <input
            id="network-replay-slider"
            class="network-replay-slider"
            type="range"
            min="0"
            max="0"
            value="0"
            step="1"
            disabled
            aria-label="Replay frame"
          />

          <div class="network-replay-actions">
            <button id="network-replay-play" class="network-btn" type="button" disabled>
              <i data-lucide="play"></i>
              Play
            </button>
            <select id="network-replay-speed" class="network-select" aria-label="Replay speed" disabled>
              <option value="1200">1x</option>
              <option value="700">2x</option>
              <option value="350">4x</option>
            </select>
            <button id="network-replay-live" class="network-btn" type="button" disabled>
              <i data-lucide="radio"></i>
              Live
            </button>
          </div>

          <div id="network-replay-meta" class="network-replay-meta">15 minute frames, last night 18:00-07:00</div>
        </div>

        <div id="network-status" class="network-status" role="status" aria-live="polite"></div>
      </aside>

      <section
        id="network-marker-sheet"
        class="network-marker-sheet"
        role="dialog"
        aria-label="Network marker information"
        hidden
      >
        <button
          class="network-marker-sheet-close"
          type="button"
          aria-label="Close marker information"
        >
          &times;
        </button>
        <div class="network-marker-sheet-content"></div>
      </section>
    </div>
  `;
}

viewNetwork.afterRender = async function () {
  const root = document.getElementById('network-workspace');
  const mapRoot = document.getElementById('network-map-root');

  if (!root || !mapRoot) {
    console.error('[Network] Workspace root missing');
    return;
  }

  let destroyed = false;
  let cleanupMap = null;
  let devicesCache = [];
  let otbrsCache = [];
  let heartbeatsCache = {};
  let replayFrames = [];
  let replayFrameIndex = 0;
  let replayTimer = null;
  let replayPlaying = false;

  const setStatus = (message, type = '') => {
    const el = root.querySelector('#network-status');
    if (!el) return;
    el.textContent = message || '';
    el.className = `network-status ${type}`.trim();
  };

  const stopReplayTimer = () => {
    if (replayTimer) window.clearInterval(replayTimer);
    replayTimer = null;
    replayPlaying = false;
    const playBtn = root.querySelector('#network-replay-play');
    if (playBtn) {
      playBtn.innerHTML = '<i data-lucide="play"></i> Play';
      window.lucide?.createIcons?.({ width: 18, height: 18 });
    }
  };

  const setReplayControlsEnabled = (enabled) => {
    root.querySelector('#network-replay-slider')?.toggleAttribute('disabled', !enabled);
    root.querySelector('#network-replay-play')?.toggleAttribute('disabled', !enabled);
    root.querySelector('#network-replay-speed')?.toggleAttribute('disabled', !enabled);
    root.querySelector('#network-replay-live')?.toggleAttribute('disabled', !enabled);
  };

  const renderReplayFrame = (index) => {
    if (!replayFrames.length) return;

    replayFrameIndex = Math.min(Math.max(Number(index) || 0, 0), replayFrames.length - 1);
    const frame = replayFrames[replayFrameIndex];
    setNetworkHeatmapReplayData(frame?.data);

    const slider = root.querySelector('#network-replay-slider');
    if (slider) slider.value = String(replayFrameIndex);

    setText(root, '#network-replay-frame-time', formatReplayFrameTime(frame));
    setText(
      root,
      '#network-replay-meta',
      `Frame ${replayFrameIndex + 1}/${replayFrames.length} • ${frame?.feature_count || 0} heat points`
    );
    root.classList.add('is-replay-mode');
  };

  const restoreLiveHeatmap = () => {
    stopReplayTimer();
    replayFrames = [];
    replayFrameIndex = 0;
    restoreNetworkHeatmapLiveData();
    root.classList.remove('is-replay-mode');
    setReplayControlsEnabled(false);

    const slider = root.querySelector('#network-replay-slider');
    if (slider) {
      slider.min = '0';
      slider.max = '0';
      slider.value = '0';
    }

    setText(root, '#network-replay-frame-time', 'Last night');
    setText(root, '#network-replay-meta', '15 minute frames, last night 18:00-07:00');
  };

  const playReplay = () => {
    if (!replayFrames.length) return;

    stopReplayTimer();
    replayPlaying = true;
    const playBtn = root.querySelector('#network-replay-play');
    if (playBtn) playBtn.innerHTML = '<i data-lucide="pause"></i> Pause';

    const speed = Number(root.querySelector('#network-replay-speed')?.value || 1200);
    replayTimer = window.setInterval(() => {
      if (!replayFrames.length) return;
      const nextIndex = replayFrameIndex + 1;
      if (nextIndex >= replayFrames.length) {
        stopReplayTimer();
        return;
      }
      renderReplayFrame(nextIndex);
    }, Number.isFinite(speed) ? speed : 1200);

    window.lucide?.createIcons?.({ width: 18, height: 18 });
  };

  const loadReplay = async () => {
    const { start, end } = getDefaultReplayRange();
    const selectedParlimen = getSelectedParlimen(root);

    setStatus('Loading last night heatmap replay...');
    stopReplayTimer();

    const result = await getNetworkHeatmapReplay({
      start,
      end,
      bucket_minutes: 15,
      parlimen: selectedParlimen || '',
    });

    if (!Array.isArray(result?.frames) || result.frames.length === 0) {
      restoreLiveHeatmap();
      setStatus('No replay frames found for the selected scope.', 'error');
      return;
    }

    replayFrames = result.frames;
    replayFrameIndex = 0;

    const slider = root.querySelector('#network-replay-slider');
    if (slider) {
      slider.min = '0';
      slider.max = String(Math.max(replayFrames.length - 1, 0));
      slider.value = '0';
    }

    setReplayControlsEnabled(true);
    renderReplayFrame(0);
    setStatus(`Replay loaded: ${result.total_features || 0} heat points.`, 'success');
  };

  const renderStats = () => {
    if (destroyed) return;

    const selectedParlimen = getSelectedParlimen(root);
    setText(root, '#network-selected-parlimen', selectedParlimen || 'All Parliaments');

    const stats = buildNetworkStats({
      devices: devicesCache,
      otbrs: otbrsCache,
      heartbeats: heartbeatsCache,
      selectedParlimen,
    });

    setText(root, '#network-ftd-online', String(stats.onlineDevices));
    setText(root, '#network-ftd-offline', `${stats.offlineDevices} offline`);
    setText(root, '#network-ftd-total', String(stats.totalDevices));
    setText(root, '#network-otbr-online', String(stats.onlineOtbrs));
    setText(root, '#network-otbr-offline', `${stats.offlineOtbrs} offline`);
    setText(root, '#network-otbr-total', String(stats.totalOtbrs));
    setText(root, '#network-refresh-time', formatLocalTime());
  };

  const loadStats = async () => {
    setStatus('Refreshing network summary...');
    const [devices, otbrs, heartbeats] = await Promise.all([
      getNodes(),
      getOtbrList(),
      getLatestHeartbeats(),
    ]);

    if (destroyed) return;

    devicesCache = Array.isArray(devices) ? devices : [];
    otbrsCache = Array.isArray(otbrs) ? otbrs : [];
    heartbeatsCache = normalizeHeartbeatLookup(heartbeats);
    renderStats();
    setStatus('');
  };

  const cleanup = () => {
    destroyed = true;
    stopReplayTimer();
    restoreNetworkHeatmapLiveData();
    closeNetworkMarkerPopup();
    try { cleanupMap?.(); } catch (err) { console.warn('[Network] map cleanup failed:', err); }
    cleanupMap = null;
    if (selectionObserver) selectionObserver.disconnect();
    window.removeEventListener('s5:parlimen-selected', handleParlimenSelected);
    window.removeEventListener('heartbeat', handleRealtimeUpdate);
    window.removeEventListener('snode_heartbeat_update', handleRealtimeUpdate);
    window.removeEventListener('otbr_self_heartbeat_update', handleRealtimeUpdate);
  };

  const refreshMap = async () => {
    setStatus('Reloading network map...');
    restoreLiveHeatmap();
    closeNetworkMarkerPopup();
    try { cleanupMap?.(); } catch (err) { console.warn('[Network] previous map cleanup failed:', err); }
    cleanupMap = null;
    selectionObserver?.disconnect();
    selectionObserver = null;
    mapRoot.innerHTML = '';
    cleanupMap = await mountMap(mapRoot);
    await loadStats();
    setTimeout(attachSelectionObserver, 500);
  };

  const handleParlimenSelected = () => {
    closeNetworkMarkerPopup();
    if (replayFrames.length) {
      restoreLiveHeatmap();
      setStatus('Replay reset for the new Parliament selection.');
    }
    setTimeout(renderStats, 0);
  };

  const handleRealtimeUpdate = () => {
    loadStats().catch((err) => {
      console.warn('[Network] realtime summary refresh failed:', err);
    });
  };

  let selectionObserver = null;
  const attachSelectionObserver = () => {
    const display = document.getElementById('currentParliamentDisplay');
    if (!display || selectionObserver) return;

    selectionObserver = new MutationObserver(renderStats);
    selectionObserver.observe(display, { childList: true, characterData: true, subtree: true });
  };

  root.querySelector('#network-refresh')?.addEventListener('click', () => {
    refreshMap().catch((err) => {
      console.error('[Network] refresh failed:', err);
      setStatus('Refresh failed. Check the API connection.', 'error');
    });
  });

  root.querySelector('#network-clear-selection')?.addEventListener('click', () => {
    closeNetworkMarkerPopup();
    document.getElementById('clearSelectionBtn')?.click();
    setTimeout(renderStats, 0);
  });

  root.querySelector('#network-poll-all')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setStatus('Polling all Node-FTD heartbeats...');

    try {
      const result = await pollAllHeartbeats('network_workspace');
      if (!result) throw new Error('poll request failed');
      setStatus('Heartbeat poll request queued.', 'success');
      await loadStats();
    } catch (err) {
      console.error('[Network] poll all heartbeats failed:', err);
      setStatus('Heartbeat poll failed. Check backend or MQTT status.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  root.querySelector('#network-replay-load')?.addEventListener('click', () => {
    loadReplay().catch((err) => {
      console.error('[Network] heatmap replay load failed:', err);
      restoreLiveHeatmap();
      setStatus('Replay failed to load. Check the API connection.', 'error');
    });
  });

  root.querySelector('#network-replay-play')?.addEventListener('click', () => {
    if (replayPlaying) {
      stopReplayTimer();
      return;
    }
    playReplay();
  });

  root.querySelector('#network-replay-live')?.addEventListener('click', () => {
    restoreLiveHeatmap();
    setStatus('Live heatmap restored.', 'success');
  });

  root.querySelector('#network-replay-slider')?.addEventListener('input', (event) => {
    stopReplayTimer();
    renderReplayFrame(event.target.value);
  });

  root.querySelector('#network-replay-speed')?.addEventListener('change', () => {
    if (replayPlaying) playReplay();
  });

  window.__S5_NETWORK_WORKSPACE_CLEANUP__?.();
  window.__S5_NETWORK_WORKSPACE_CLEANUP__ = cleanup;

  window.addEventListener('s5:parlimen-selected', handleParlimenSelected);
  window.addEventListener('heartbeat', handleRealtimeUpdate);
  window.addEventListener('snode_heartbeat_update', handleRealtimeUpdate);
  window.addEventListener('otbr_self_heartbeat_update', handleRealtimeUpdate);

  cleanupMap = await mountMap(mapRoot);
  await loadStats();
  setTimeout(attachSelectionObserver, 500);
  window.lucide?.createIcons?.({ width: 18, height: 18 });
};
