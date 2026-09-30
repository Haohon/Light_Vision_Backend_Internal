// file: s5-web/assets/js/views/dashboard.js
import { mountMap } from '../components/map/map.js';
import { mountLanternMap } from '../components/map/map-lantern.js';

export function viewDashboard() {
  return `
    <div id="dashboard-root" class="dashboard-root">
      <div id="map-root-wrap" class="map-root-wrap">
        <div id="map-root"></div>

        <div id="view-switcher" class="view-switcher" aria-label="Dashboard map view switcher">
          <button
            id="btn-view-network"
            class="dashboard-view-btn"
            data-view="network"
            type="button"
          >
            <i data-lucide="radio-tower"></i>
            <span>Network View</span>
          </button>
          <button
            id="btn-view-lantern"
            class="dashboard-view-btn is-active"
            data-view="lantern"
            type="button"
          >
            <i data-lucide="lightbulb"></i>
            <span>Lantern View</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

viewDashboard.afterRender = async function () {
  const root = document.getElementById('dashboard-root');
  const mapRoot = document.getElementById('map-root');
  const viewSwitcher = document.getElementById('view-switcher');

  if (!root || !mapRoot || !viewSwitcher) {
    console.error('[Dashboard] Root / map-root / view-switcher missing');
    return;
  }

  let currentView = null;
  let cleanupCurrentView = null;
  let renderSeq = 0;

  function updateSwitcherButtons() {
    viewSwitcher.querySelectorAll('.dashboard-view-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === currentView);
    });
    window.lucide?.createIcons?.({ width: 18, height: 18 });
  }

  function cleanupMountedView() {
    if (typeof cleanupCurrentView === 'function') {
      try { cleanupCurrentView(); } catch (err) { console.warn('[Dashboard] Map cleanup failed:', err); }
    }
    cleanupCurrentView = null;
    mapRoot.innerHTML = '';
  }

  async function renderView(view) {
    if (view === currentView && mapRoot.firstChild) return;

    const seq = ++renderSeq;
    cleanupMountedView();
    currentView = view;
    updateSwitcherButtons();

    const cleanup = view === 'network'
      ? await mountMap(mapRoot)
      : await mountLanternMap(mapRoot);

    if (seq !== renderSeq) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }

    cleanupCurrentView = typeof cleanup === 'function' ? cleanup : null;
    updateSwitcherButtons();
  }

  viewSwitcher.addEventListener('click', async (event) => {
    const button = event.target.closest('.dashboard-view-btn');
    if (!button) return;
    const view = button.dataset.view === 'network' ? 'network' : 'lantern';
    await renderView(view);
  });

  window.__S5_DASHBOARD_CLEANUP__?.();
  window.__S5_DASHBOARD_CLEANUP__ = () => {
    renderSeq += 1;
    cleanupMountedView();
  };

  await renderView('lantern');
  window.lucide?.createIcons?.({ width: 18, height: 18 });
};
