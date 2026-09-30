// file: s5-web/assets/js/components/map/map-toolbar.js
import {
  isNight,
  setNight,
  currentView,
  setCurrentView,
  getCurrentMapStyleUrl
} from './map-core.js';

function resolveNightFlag() {
  return (typeof isNight === 'function') ? isNight() : isNight;
}

function resolveCurrentView() {
  return (typeof currentView === 'function') ? currentView() : currentView;
}

export function toolbarHTML() {
  return `
    <div id="mapControls" class="map-controls" aria-label="Map toolbar">
      <label class="switch" title="Toggle night mode">
        <input type="checkbox" id="toggleDayNight" aria-label="Toggle night mode">
        <span class="slider"></span>
      </label>

      <button class="toolbarBtn" id="btn2D" title="2D Map" type="button">
        <i data-lucide="map"></i><span>2D</span>
      </button>
      <button class="toolbarBtn" id="btnSat" title="Satellite" type="button">
        <i data-lucide="satellite"></i><span>Sat</span>
      </button>
      <button class="toolbarBtn" id="btn3D" title="3D" type="button">
        <i data-lucide="box"></i><span>3D</span>
      </button>
      <button class="toolbarBtn" id="openActions" title="Quick Actions" type="button"
              aria-haspopup="dialog" aria-expanded="false">
        <i data-lucide="zap"></i><span>Actions</span>
      </button>
      <button class="toolbarBtn" id="openAlerts" title="Alerts & Events" type="button">
        <i data-lucide="bell"></i><span>Alerts</span>
      </button>
    </div>

    <div id="actionsPopover" class="popover" role="dialog"
         aria-hidden="true" aria-label="Quick Actions">
      <div class="popover-title">Quick Actions</div>
      <div class="group-action">
        <button id="btnCreateGroup" class="btn create-btn" type="button">
          <i data-lucide="plus"></i> Create Group
        </button>
        <select id="groupDropdown" class="group-select" aria-label="Select group">
          <option disabled selected>Select Group</option>
        </select>
      </div>
      <button class="btn full" id="qaOn" type="button">
        <i data-lucide="lightbulb"></i> Turn ON Group
      </button>
      <button class="btn full" id="qaOff" type="button">
        <i data-lucide="lightbulb-off"></i> Turn OFF Group
      </button>
      <button class="btn full" id="btnFindNode" type="button">
        <i data-lucide="radar"></i> Find Me
      </button>
    </div>
  `;
}

export function bindToolbar(map, root = document) {
  if (!map) {
    console.warn('[map-toolbar] bindToolbar: map is not ready');
    return () => {};
  }

  const disposers = [];
  const q = (selector) => root.querySelector?.(selector) || document.querySelector(selector);

  const on = (target, event, handler, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(event, handler, options);
    disposers.push(() => target.removeEventListener(event, handler, options));
  };

  function highlightActiveButton() {
    const view = resolveCurrentView();
    q('#btn2D')?.classList.toggle('active', view === '2d');
    q('#btnSat')?.classList.toggle('active', view === 'satellite');
    q('#btn3D')?.classList.toggle('active', view === '3d');
  }

  function add3DBuildingsOnce() {
    const styleObj = map.getStyle?.();
    if (!styleObj?.sources || !Object.prototype.hasOwnProperty.call(styleObj.sources, 'composite')) {
      return;
    }
    if (map.getLayer?.('3d-buildings')) return;

    const labelLayerId = (styleObj.layers || []).find(
      (layer) => layer.type === 'symbol' && layer.layout?.['text-field']
    )?.id;

    if (!labelLayerId) return;

    map.addLayer({
      id: '3d-buildings',
      source: 'composite',
      'source-layer': 'building',
      filter: ['==', 'extrude', 'true'],
      type: 'fill-extrusion',
      minzoom: 15,
      paint: {
        'fill-extrusion-color': '#aaa',
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-base': ['get', 'min_height'],
        'fill-extrusion-opacity': 0.6
      }
    }, labelLayerId);
  }

  function applyStyle() {
    const night = resolveNightFlag();
    const view = resolveCurrentView();

    map.setStyle(getCurrentMapStyleUrl(), { diff: false });

    if (view === '3d') {
      map.once('style.load', add3DBuildingsOnce);
    }

    highlightActiveButton();
  }

  const nightToggle = q('#toggleDayNight');
  if (nightToggle) {
    nightToggle.checked = resolveNightFlag();
    on(nightToggle, 'change', function () {
      setNight(this.checked);
      applyStyle();
    });
  }

  on(q('#btn2D'), 'click', () => {
    setCurrentView('2d');
    map.easeTo({ pitch: 0, bearing: 0, duration: 800 });
    applyStyle();
  });

  on(q('#btnSat'), 'click', () => {
    setCurrentView('satellite');
    applyStyle();
  });

  on(q('#btn3D'), 'click', () => {
    setCurrentView('3d');
    map.easeTo({ pitch: 60, bearing: -17.6, duration: 1000 });
    applyStyle();
  });

  const pop = q('#actionsPopover');
  const openBtn = q('#openActions');

  if (pop && openBtn) {
    const closePopover = () => {
      pop.classList.remove('open');
      pop.setAttribute('aria-hidden', 'true');
      openBtn.setAttribute('aria-expanded', 'false');
    };

    on(openBtn, 'click', (event) => {
      event.stopPropagation();
      const isOpen = pop.classList.toggle('open');
      pop.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
      openBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    on(window, 'click', (event) => {
      if (!pop.classList.contains('open')) return;
      if (!pop.contains(event.target) && event.target !== openBtn) closePopover();
    });
  }

  on(q('#openAlerts'), 'click', () => {
    document.getElementById('openNotify')?.click();
  });

  highlightActiveButton();

  if (resolveCurrentView() === '3d') {
    if (map.isStyleLoaded?.()) {
      add3DBuildingsOnce();
    } else {
      map.once?.('style.load', add3DBuildingsOnce);
      disposers.push(() => map.off?.('style.load', add3DBuildingsOnce));
    }
  }

  if (window.lucide) {
    window.lucide.createIcons({ width: 18, height: 18 });
  }

  return function cleanupToolbar() {
    while (disposers.length) {
      try { disposers.pop()(); } catch (err) { console.warn('[map-toolbar] cleanup failed:', err); }
    }
  };
}
