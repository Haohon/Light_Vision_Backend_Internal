// File: s5-web/assets/js/components/map/map-groups.js
// Single source of truth for Network View group creation, selection, and quick actions.
import { resolveCanonicalId } from './map-core.js';

let groups = {};
let selectedGroup = null;
const modalSelectedNodes = new Set();

function saveGroups() {
  try {
    const plain = Object.fromEntries(
      Object.entries(groups).map(([name, set]) => [name, Array.from(set)])
    );
    localStorage.setItem('lampGroups', JSON.stringify(plain));
  } catch (err) {
    console.warn('[map-groups] saveGroups failed:', err);
  }
}

function loadGroups() {
  try {
    const raw = localStorage.getItem('lampGroups');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return Object.fromEntries(
      Object.entries(parsed).map(([name, ids]) => [name, new Set(Array.isArray(ids) ? ids : [])])
    );
  } catch (err) {
    console.warn('[map-groups] loadGroups failed:', err);
    return {};
  }
}

function createEventScope() {
  const disposers = [];

  const on = (target, event, handler, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(event, handler, options);
    disposers.push(() => target.removeEventListener(event, handler, options));
  };

  const onMap = (map, event, layerOrHandler, maybeHandler) => {
    if (!map?.on || !map?.off) return;
    if (typeof layerOrHandler === 'string') {
      map.on(event, layerOrHandler, maybeHandler);
      disposers.push(() => map.off(event, layerOrHandler, maybeHandler));
    } else {
      map.on(event, layerOrHandler);
      disposers.push(() => map.off(event, layerOrHandler));
    }
  };

  const cleanup = () => {
    while (disposers.length) {
      try { disposers.pop()(); } catch (err) { console.warn('[map-groups] cleanup failed:', err); }
    }
  };

  return { on, onMap, cleanup };
}

function canonicalFromFeature(feature) {
  const props = feature?.properties || {};
  return resolveCanonicalId(
    feature?.id || props.eui64 || props.id || props.node_id || props.nodeId || props.nodeIdDisplay
  );
}

export function initGroupModule(map, root = document) {
  const { on, onMap, cleanup } = createEventScope();
  const q = (selector) => root.querySelector?.(selector) || document.querySelector(selector);

  groups = loadGroups();
  let selectionMode = false;

  const panel = q('#createGroupPanel');
  const inputName = q('#groupNameInput');
  const hint = q('#selectingHint');
  const btnSelectNodes = q('#btnSelectNodes');
  const btnSaveGroup = q('#btnSaveGroup');
  const btnCancelGroup = q('#btnCancelGroup');
  const btnClosePanel = q('#closeCreateGroupPanel');
  const dropdown = q('#groupDropdown');

  function updateSelectedLayer() {
    if (!map?.getLayer?.('nodes-selected')) return;
    map.setFilter('nodes-selected', ['in', ['id'], ['literal', Array.from(modalSelectedNodes)]]);
  }

  function updateSelectedList() {
    const list = q('#selectedNodesList');
    if (!list) return;

    list.innerHTML = '';
    Array.from(modalSelectedNodes).forEach((id) => {
      const li = document.createElement('li');
      li.className = 'node-item';
      li.innerHTML = `
        <span class="node-id">${id}</span>
        <button class="remove-node" data-node="${id}" type="button" aria-label="Remove ${id}">
          <i data-lucide="x"></i>
        </button>
      `;
      on(li.querySelector('.remove-node'), 'click', (event) => {
        const nodeId = event.currentTarget?.getAttribute('data-node');
        if (nodeId) modalSelectedNodes.delete(nodeId);
        updateSelectedLayer();
        updateSelectedList();
        window.lucide?.createIcons?.({ width: 14, height: 14 });
      });
      list.appendChild(li);
    });

    window.lucide?.createIcons?.({ width: 14, height: 14 });
  }

  function updateDropdown() {
    if (!dropdown) return;

    const current = dropdown.value || selectedGroup;
    dropdown.innerHTML = '<option disabled selected>Select Group</option>';

    Object.entries(groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([name, ids]) => {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = `${name} (${ids.size} nodes)`;
        dropdown.appendChild(option);
      });

    if (current && groups[current]) {
      dropdown.value = current;
      selectedGroup = current;
    }
  }

  function setPanelOpen(open) {
    if (!panel) return;
    panel.classList.toggle('show', open);
    panel.style.pointerEvents = open ? 'none' : 'none';
    const card = panel.querySelector('.group-card');
    if (card) card.style.pointerEvents = open ? 'auto' : 'none';
  }

  function openGroupPanel() {
    selectionMode = true;
    modalSelectedNodes.clear();
    updateSelectedLayer();
    updateSelectedList();

    if (inputName) inputName.value = '';
    if (hint) hint.style.display = 'block';
    if (btnSelectNodes) btnSelectNodes.textContent = 'Selecting... Double-click markers';
    setPanelOpen(true);
  }

  function closeGroupPanel() {
    selectionMode = false;
    modalSelectedNodes.clear();
    updateSelectedLayer();
    updateSelectedList();

    if (hint) hint.style.display = 'none';
    if (btnSelectNodes) btnSelectNodes.textContent = 'Select Nodes from Map';
    setPanelOpen(false);
  }

  function makePanelDraggable() {
    if (!panel) return;
    const handle = panel.querySelector('.group-header');
    if (!handle) return;

    let dragState = null;

    const onMove = (event) => {
      if (!dragState) return;
      panel.style.left = `${event.clientX - dragState.offsetX}px`;
      panel.style.top = `${event.clientY - dragState.offsetY}px`;
      panel.style.transform = 'none';
    };

    const onUp = () => {
      dragState = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    on(handle, 'mousedown', (event) => {
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      dragState = {
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    on(panel, 'remove', onUp);
  }

  updateDropdown();
  makePanelDraggable();

  on(dropdown, 'change', (event) => {
    selectedGroup = event.target.value;
  });

  on(q('#btnCreateGroup'), 'click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openGroupPanel();
  });

  on(btnClosePanel, 'click', closeGroupPanel);
  on(btnCancelGroup, 'click', closeGroupPanel);

  on(btnSelectNodes, 'click', () => {
    selectionMode = true;
    if (hint) hint.style.display = 'block';
    if (btnSelectNodes) btnSelectNodes.textContent = 'Selecting... Double-click markers';
  });

  on(btnSaveGroup, 'click', () => {
    const name = String(inputName?.value || '').trim();
    if (!name) return alert('Enter a group name.');
    if (!modalSelectedNodes.size) return alert('No nodes selected.');

    groups[name] = new Set(modalSelectedNodes);
    selectedGroup = name;
    saveGroups();
    updateDropdown();
    closeGroupPanel();
    alert(`Group "${name}" saved with ${groups[name].size} nodes.`);
  });

  on(q('#qaOn'), 'click', () => {
    if (!selectedGroup || !groups[selectedGroup]?.size) return alert('Please select a group with nodes.');
    groups[selectedGroup].forEach((id) => window.sendLampCommand?.(id, 'turn_on', {}));
    alert(`Turn ON sent to group "${selectedGroup}".`);
  });

  on(q('#qaOff'), 'click', () => {
    if (!selectedGroup || !groups[selectedGroup]?.size) return alert('Please select a group with nodes.');
    groups[selectedGroup].forEach((id) => window.sendLampCommand?.(id, 'turn_off', {}));
    alert(`Turn OFF sent to group "${selectedGroup}".`);
  });

  on(q('#btnFindNode'), 'click', () => {
    const raw = prompt('Enter Node ID to Find Me:');
    const nodeId = String(raw || '').trim().toUpperCase();
    if (!nodeId) return;

    window.findNode?.(nodeId);
    if (window.sendLampCommand) {
      window.sendLampCommand(nodeId, 'find_me', { target_type: 'node' });
    }
  });

  if (map) {
    try { map.doubleClickZoom?.disable(); } catch (_) {}

    onMap(map, 'dblclick', 'nodes-circle', (event) => {
      if (!selectionMode) return;
      event.preventDefault?.();
      event.originalEvent?.stopPropagation?.();

      const feature = event.features?.[0];
      const id = canonicalFromFeature(feature);
      if (!id) return;

      if (modalSelectedNodes.has(id)) modalSelectedNodes.delete(id);
      else modalSelectedNodes.add(id);

      updateSelectedLayer();
      updateSelectedList();
    });

    onMap(map, 'dblclick', (event) => {
      if (selectionMode) event.preventDefault?.();
    });
  }

  return function cleanupGroupModule() {
    closeGroupPanel();
    cleanup();
  };
}
