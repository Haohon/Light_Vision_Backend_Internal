// File: s5-web/assets/js/pages/group-management.js
import { getApiBase } from '../config.js';
import { socket } from '../socket.js';

const API_BASE = getApiBase();
const ENDPOINTS = {
  NODES: `${API_BASE}/api/devices/nodes_locations`,
  GROUPS: `${API_BASE}/api/groups`,
  HEARTBEATS: `${API_BASE}/api/devices/latest-heartbeats`,
  OTBR: `${API_BASE}/api/otbr`
};

// ----------------------------- UI + HTML (exported view) -----------------------------
export function viewGroupManagement() {
  return `
<div class="group-container">

  <!-- FIXED header bar -->
  <div class="group-header-bar">
    <h2>Group Management</h2>

    <div class="actions-wrap">
      <button id="createGroupBtn" class="primary">Create Group</button>
      <button id="deleteGroupBtn" class="warn">Delete Group</button>
      <button id="addNodeBtn" class="ghost">Add Single Node</button>
    </div>
  </div>

  <div class="group-main">

    <!-- Sidebar -->
    <div class="group-left">
      <input id="searchGroup" placeholder="Search groups...">
      <select id="groupDropdown">
        <option disabled selected>Select Group</option>
      </select>
      <ul class="group-list" id="groupList"></ul>
    </div>

    <!-- Map -->
    <div class="map-area">
      <div id="map"></div>

      <!-- Right panel -->
      <div id="createGroupPanel" class="create-group-panel">
        <h4>Create Group</h4>

        <div class="panel-row">
          <input id="newGroupName" placeholder="Group Name">
        </div>

        <div class="panel-row">
          <div class="hint">Double-click map markers to select nodes.</div>
          <div style="margin-top:8px; display:flex; gap:6px;">
            <button id="btnSelectNodes" class="ghost">Select Nodes</button>
            <button id="btnClearSelection" class="ghost">Clear</button>
          </div>
        </div>

        <ul id="selectedNodesList">
          <li class="node-item">(No nodes selected)</li>
        </ul>

        <div class="panel-actions" style="margin-top:10px;">
          <button id="btnCancelGroup" class="ghost">Cancel</button>
          <button id="btnSaveGroup" class="primary">Save</button>
        </div>
      </div>

    </div>
  </div>
</div>

<!--
<div id="overlay" class="overlay"></div>
<div id="addNodeModal" class="modal-centered">
  <h3 style="margin:0 0 10px 0; color:var(--accent);">Add Node</h3>
  <input id="nodeIdInput" placeholder="Node ID" style="width:100%; padding:8px; margin-bottom:10px;">
  <div style="display:flex; gap:6px; justify-content:flex-end;">
    <button id="cancelAddNode" class="ghost">Cancel</button>
    <button id="saveNodeBtn" class="primary">Add</button>
  </div>
</div>
-->

`;
}

// ----------------------------- afterRender -----------------------------
viewGroupManagement.afterRender = async function() {
  console.log('[GroupManagement] afterRender started');

  // State
  let nodes = [], groups = {}, selectedGroup = null;
  const modalSelectedNodes = new Set();
  const deleteSelected = new Set();    // groups selected in delete mode
  let map = null;
  let selectionMode = false;
  let highlightedNodes = new Set();
  let addNodeMode = false;
  let deleteMode = false;              // <-- new deleteMode flag

  // DOM refs
  const groupListEl = document.getElementById('groupList');
  const ddEl = document.getElementById('groupDropdown');
  const deleteBtn = document.getElementById('deleteGroupBtn');

  // create a small cancel link next to delete button (inserted dynamically)
  let cancelDeleteEl = null;
  const ensureCancelElement = () => {
    if (cancelDeleteEl) return;
    cancelDeleteEl = document.createElement('button');
    cancelDeleteEl.type = 'button';
    cancelDeleteEl.id = 'cancelDeleteBtn';
    cancelDeleteEl.className = 'ghost';
    cancelDeleteEl.style.marginLeft = '8px';
    cancelDeleteEl.textContent = 'Cancel';
    cancelDeleteEl.addEventListener('click', (e) => {
      e.stopPropagation();
      exitDeleteMode();
    });
    // append after deleteBtn
    deleteBtn.parentElement.appendChild(cancelDeleteEl);
  };

  // ------------------- Node Selection -------------------
  const handleNodeSelection = (lng, lat, featureId) => {
    if(!document.getElementById('createGroupPanel').classList.contains('show')) return;
    if(!selectionMode) return;

    let id = featureId ? featureId.toUpperCase() : null;

    if(!id){
      let best = null, bestDist = Infinity;
      nodes.forEach(n => {
        if(!n.coords) return;
        const dx = n.coords[0] - lng, dy = n.coords[1] - lat;
        const d2 = dx*dx + dy*dy;
        if(d2 < bestDist) { bestDist = d2; best = n; }
      });
      const threshold = 0.0008;
      if(best && bestDist <= threshold*threshold) id = best.id.toUpperCase();
    }

    if(!id) return;

    modalSelectedNodes.has(id) ? modalSelectedNodes.delete(id) : modalSelectedNodes.add(id);
    updateModalSelectedList();
    updateNodeLayer(Array.from(modalSelectedNodes));
  };

  // ------------------- Node Layer -------------------
  const updateNodeLayer = (selectedNodes = []) => {
    const selectedSet = new Set(selectedNodes.map(s => s.toUpperCase()));
    const geojson = {
      type: "FeatureCollection",
      features: nodes.map(node => ({
        type: "Feature",
        properties: {
          id: node.id,
          selected: selectedSet.has(node.id.toUpperCase()),
          highlighted: highlightedNodes.has(node.id.toUpperCase())
        },
        geometry: { type: "Point", coordinates: node.coords }
      }))
    };

    if(map.getSource && map.getSource('nodes')) {
      try { map.getSource('nodes').setData(geojson); } catch {}
    } else {
      try {
        map.addSource('nodes', { type: 'geojson', data: geojson });
        map.addLayer({
          id: 'nodes-circle',
          type: 'circle',
          source: 'nodes',
          paint: {
            'circle-radius': 8,
            'circle-color': ['case', ['get', 'highlighted'], '#00FFFF', ['get', 'selected'], '#0000FF', '#FF0000'],
            'circle-stroke-width': ['case', ['get', 'highlighted'], 3, ['get', 'selected'], 2, 1],
            'circle-stroke-color': ['case', ['get', 'highlighted'], '#0FF', ['get', 'selected'], '#00F', '#000']
          }
        });

        map.on('click', 'nodes-circle', (e) => {
          const props = e.features[0].properties;
          new mapboxgl.Popup({ offset: 6 })
            .setLngLat(e.lngLat)
            .setHTML(`<b>${props.id}</b>`)
            .addTo(map);
        });
      } catch (err) {
        console.warn('[GroupManagement] addSource/addLayer error', err);
      }
    }
  };

  // ------------------- Modal Node List -------------------
  const updateModalSelectedList = () => {
    const list = document.getElementById('selectedNodesList');
    if(!list) return;
    list.innerHTML = '';

    const ids = Array.from(modalSelectedNodes).sort();
    if(ids.length === 0){
      const empty = document.createElement('li');
      empty.className = 'node-item';
      empty.textContent = '(No nodes selected)';
      list.appendChild(empty);
      return;
    }

    ids.forEach(id => {
      const li = document.createElement('li');
      li.className = 'node-item';
      li.innerHTML = `<span>${id}</span><button class="remove-node" data-node="${id}">❌</button>`;
      li.querySelector('.remove-node').addEventListener('click', (e) => {
        const nodeId = e.currentTarget.dataset.node;
        modalSelectedNodes.delete(nodeId);
        updateModalSelectedList();
        updateNodeLayer(Array.from(modalSelectedNodes));
      });
      list.appendChild(li);
    });
  };

  // ------------------- Map -------------------
  const initMap = () => {
    if(map) return;
    map = new mapboxgl.Map({
      container: 'map',
      style: 'mapbox://styles/mapbox/light-v11',
      center: [101.6869,3.1390],
      zoom: 11
    });
    map.on('load', () => { try { map.doubleClickZoom.disable(); } catch{} });

    map.on('dblclick', async (e) => {
      e.originalEvent.stopPropagation();
      const feature = map.queryRenderedFeatures(e.point, { layers: ['nodes-circle'] })[0];
      const featureId = feature?.properties?.id?.toUpperCase();
      if (!featureId) return;

      if (addNodeMode) {
        if (!selectedGroup) {
          alert("No group selected!");
          addNodeMode = false;
          return;
        }

        try {
          const groupId = groups[selectedGroup].id;
          const res = await fetch(
            `${ENDPOINTS.GROUPS}/${groupId}/add-node`,
            {
              method: 'PATCH',
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ nodeId: featureId })
            }
          );

          if (!res.ok) throw new Error("Failed to add node");

          groups[selectedGroup].nodes.add(featureId);

          highlightedNodes = new Set([featureId]);
          updateNodeLayer(Array.from(modalSelectedNodes));

          renderGroupsList();

          addNodeMode = false;
          alert(`Node ${featureId} added to group "${selectedGroup}"`);
        } catch (err) {
          console.error("[GroupManagement] Add node error:", err);
          alert("Failed to add node");
          addNodeMode = false;
        }
      } else {
        handleNodeSelection(e.lngLat.lng, e.lngLat.lat, featureId);
      }
    });

    map.on('mouseenter', 'nodes-circle', () => map.getCanvas().style.cursor = 'pointer');
    map.on('mouseleave', 'nodes-circle', () => map.getCanvas().style.cursor = '');
  };

  // ------------------- Load Nodes & Groups -------------------
  const loadInitialNodes = async () => {
    try {
      const res = await fetch(ENDPOINTS.NODES);
      if(!res.ok) throw new Error('Failed to fetch nodes');
      const data = await res.json();
      nodes = data.map(d => ({
        id: (d.node_id ?? d.eui64 ?? '').toUpperCase(),
        coords: [Number(d.lon ?? d.longitude ?? d.lon_deg), Number(d.lat ?? d.latitude ?? d.lat_deg)],
        raw: d
      })).filter(n => n.coords.length === 2 && Number.isFinite(n.coords[0]) && Number.isFinite(n.coords[1]));
      updateNodeLayer();
    } catch(e) {
      console.error('[GroupManagement] Error loading nodes:', e);
      nodes = [];
      updateNodeLayer();
    }
  };

  const loadGroups = async () => {
    try {
      const res = await fetch(ENDPOINTS.GROUPS);
      if(!res.ok) throw new Error('Failed to fetch groups');
      const data = await res.json();
      groups = {};
      data.forEach(g => {
        groups[g.name] = { id: g.id, nodes: new Set(g.nodes) };
      });
      renderGroupsList();
      updateGroupDropdown();
      refreshDeleteButtonState();
    } catch(e) {
      console.error('[GroupManagement] Error loading groups:', e);
    }
  };

  // ------------------- Render Groups List (deleteMode-aware) -------------------
  const renderGroupsList = () => {
    groupListEl.innerHTML = '';

    Object.entries(groups).forEach(([name, gObj]) => {
      const li = document.createElement('li');
      li.className = 'group-item';

      // build header: checkbox only visible in deleteMode
      const header = document.createElement('div');
      header.className = 'group-header';
      header.style.display = 'flex';
      header.style.alignItems = 'center';
      header.style.justifyContent = 'space-between';
      header.style.gap = '8px';

      // left area (checkbox + title)
      const leftWrap = document.createElement('div');
      leftWrap.style.display = 'flex';
      leftWrap.style.alignItems = 'center';
      leftWrap.style.gap = '8px';

      if (deleteMode) {
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'multi-delete-check';
        chk.dataset.group = name;
        chk.checked = deleteSelected.has(name);
        chk.addEventListener('change', (e) => {
          if (e.target.checked) deleteSelected.add(name);
          else deleteSelected.delete(name);
          refreshDeleteButtonState();
          updateDeleteModeHighlights();
        });
        leftWrap.appendChild(chk);
      }

      const titleSpan = document.createElement('span');
      titleSpan.className = 'group-title';
      titleSpan.textContent = name;
      titleSpan.style.cursor = 'pointer';
      titleSpan.addEventListener('click', () => {
        // toggle node list visibility (only when not in deleteMode)
        if (deleteMode) {
          // in deleteMode clicking title toggles checkbox instead
          if (deleteSelected.has(name)) deleteSelected.delete(name);
          else deleteSelected.add(name);
          renderGroupsList();
          refreshDeleteButtonState();
          updateDeleteModeHighlights();
          return;
        }
        selectedGroup = name;
        highlightedNodes = new Set(gObj.nodes);
        updateNodeLayer(Array.from(modalSelectedNodes));
        // preserve existing toggle behaviour: open/close nodes
        const nodeList = li.querySelector('.node-list');
        if (nodeList) {
          const visible = nodeList.style.display === 'block';
          nodeList.style.display = visible ? 'none' : 'block';
          const toggleSpan = li.querySelector('.toggle');
          if (toggleSpan) toggleSpan.textContent = visible ? '▶' : '▼';
        }
        refreshDeleteButtonState();
      });

      leftWrap.appendChild(titleSpan);

      const rightWrap = document.createElement('div');
      rightWrap.style.display = 'flex';
      rightWrap.style.alignItems = 'center';
      rightWrap.style.gap = '8px';

      const toggleSpan = document.createElement('span');
      toggleSpan.className = 'toggle';
      toggleSpan.textContent = '▶';
      toggleSpan.style.fontWeight = 'bold';
      toggleSpan.style.opacity = 0.7;
      toggleSpan.style.cursor = 'pointer';
      toggleSpan.addEventListener('click', () => {
        const nodeList = li.querySelector('.node-list');
        const visible = nodeList.style.display === 'block';
        nodeList.style.display = visible ? 'none' : 'block';
        toggleSpan.textContent = visible ? '▶' : '▼';
      });

      rightWrap.appendChild(toggleSpan);

      header.appendChild(leftWrap);
      header.appendChild(rightWrap);

      li.appendChild(header);

      // node list
      const nodeListEl = document.createElement('ul');
      nodeListEl.className = 'node-list';
      nodeListEl.style.display = 'none';
      Array.from(gObj.nodes).sort().forEach(nodeId => {
        const nli = document.createElement('li');
        nli.className = 'node-item';
        nli.style.display = 'flex';
        nli.style.justifyContent = 'space-between';
        nli.style.padding = '6px 4px';
        nli.innerHTML = `
          <span class="node-label" style="cursor:pointer">${nodeId}</span>
          <button class="remove-node-btn" data-node="${nodeId}" data-group="${name}" style="margin-left:8px; padding:2px 6px;">x</button>
        `;

        nli.querySelector('.node-label').addEventListener('click', (e) => {
          e.stopPropagation();
          highlightedNodes = new Set([nodeId.toUpperCase()]);
          updateNodeLayer(Array.from(modalSelectedNodes));
        });

        nli.querySelector('.remove-node-btn').addEventListener('click', async (e) => {
          e.stopPropagation();
          const nodeId = e.currentTarget.dataset.node;
          const groupId = groups[name].id;
          if(!confirm(`Remove node ${nodeId} from group ${name}?`)) return;
          try {
            const res = await fetch(`${ENDPOINTS.GROUPS}/${groupId}/remove-node`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ nodeId })
            });
            if(!res.ok) throw new Error('Failed to remove node');
            groups[name].nodes.delete(nodeId);
            renderGroupsList();
            updateNodeLayer(Array.from(modalSelectedNodes));
          } catch (err) {
            console.error('[GroupManagement] remove node error', err);
            alert('Failed to remove node');
          }
        });

        nodeListEl.appendChild(nli);
      });

      li.appendChild(nodeListEl);
      groupListEl.appendChild(li);
    });
  };

  // ------------------- Delete Mode helpers -------------------
  const enterDeleteMode = () => {
    deleteMode = true;
    deleteSelected.clear();
    ensureCancelElement();
    cancelDeleteEl.style.display = 'inline-block';
    renderGroupsList();
    refreshDeleteButtonState();
    // make delete button visually confirm style
    deleteBtn.classList.add('warn');
  };

  const exitDeleteMode = () => {
    deleteMode = false;
    deleteSelected.clear();
    if (cancelDeleteEl) cancelDeleteEl.style.display = 'none';
    renderGroupsList();
    refreshDeleteButtonState();
    deleteBtn.classList.remove('warn');
    deleteBtn.disabled = false;
  };

  const refreshDeleteButtonState = () => {
    // update delete button text and disabled state depending on mode
    if (!deleteMode) {
      deleteBtn.textContent = 'Delete Group';
      deleteBtn.disabled = Object.keys(groups).length === 0;
    } else {
      const count = deleteSelected.size;
      deleteBtn.textContent = `Confirm Delete (${count})`;
      deleteBtn.disabled = count === 0;
    }
  };

  const updateDeleteModeHighlights = () => {
  if (!deleteMode) return;
  // collect all nodes of selected groups
  const nodesToHighlight = new Set();
  deleteSelected.forEach(groupName => {
    const g = groups[groupName];
    if (g && g.nodes) {
      g.nodes.forEach(n => nodesToHighlight.add(n));
    }
  });
  highlightedNodes = nodesToHighlight;
  updateNodeLayer(Array.from(modalSelectedNodes));
};

  // ------------------- Delete button handler (single-button flow) -------------------
  deleteBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    // if not in deleteMode => enter it
    if (!deleteMode) {
      enterDeleteMode();
      return;
    }

    // in deleteMode => act as Confirm Delete
    if (deleteSelected.size === 0) return; // safety

    const toDelete = Array.from(deleteSelected);
    if (!confirm(`Delete selected group(s): ${toDelete.join(', ')}?`)) return;

    // delete sequentially
    for (const name of toDelete) {
      try {
        const groupId = groups[name].id;
        const res = await fetch(`${ENDPOINTS.GROUPS}/${groupId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`Failed to delete ${name}`);
        delete groups[name];
      } catch (err) {
        console.error('[GroupManagement] Error deleting group:', err);
        alert(`Error deleting group "${name}": ${err.message}`);
      }
    }

    // done, exit delete mode and refresh UI
    exitDeleteMode();
    highlightedNodes.clear();
    renderGroupsList();
    updateGroupDropdown();
    updateNodeLayer(Array.from(modalSelectedNodes));
  });

  // ------------------- Dropdown & Panel -------------------
  const updateGroupDropdown = () => {
    ddEl.innerHTML = `<option disabled>Select Group</option>`;
    Object.keys(groups).forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      if(name === selectedGroup) opt.selected = true;
      ddEl.appendChild(opt);
    });
  };

  // ------------------- Selection Mode toggle (map selection) -------------------
  const toggleSelectionMode = (force) => {
    const btn = document.getElementById('btnSelectNodes');
    if(typeof force === 'boolean') selectionMode = force;
    else selectionMode = !selectionMode;
    btn.textContent = selectionMode ? 'Selecting nodes... (click to stop)' : 'Select Nodes from Map';
    btn.classList.toggle('ghost', !selectionMode);
  };

  const showPanel = () => {
    const panel = document.getElementById('createGroupPanel');
    panel.classList.add('show');
    panel.setAttribute('aria-hidden','false');
    updateModalSelectedList();
    toggleSelectionMode(false);
    setTimeout(() => document.getElementById('newGroupName')?.focus(), 50);
  };
  const hidePanel = () => {
    const panel = document.getElementById('createGroupPanel');
    panel.classList.remove('show');
    panel.setAttribute('aria-hidden','true');
    toggleSelectionMode(false);
  };

  // ------------------- UI Init -------------------
  const initUI = () => {
    document.getElementById('createGroupBtn')?.addEventListener('click', (e) => {
      const panel = document.getElementById('createGroupPanel');
      if(panel.classList.contains('show')) hidePanel();
      else {
        document.getElementById('newGroupName').value = '';
        modalSelectedNodes.clear();
        updateModalSelectedList();
        showPanel();
      }
      e.stopPropagation();
    });

    document.getElementById('btnSaveGroup')?.addEventListener('click', async () => {
      const name = document.getElementById('newGroupName').value.trim();
      if(!name){ alert('Enter group name'); return; }
      if(modalSelectedNodes.size === 0){ alert('No nodes selected'); return; }

      const nodesArray = Array.from(modalSelectedNodes);
      try {
        const res = await fetch(ENDPOINTS.GROUPS, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, nodes: nodesArray })
        });
        if(!res.ok) throw new Error('Failed to create group');

        const group = await res.json();
        groups[group.name] = { id: group.id, nodes: new Set(group.nodes) };
        selectedGroup = group.name;

        renderGroupsList();
        updateGroupDropdown();
        highlightedNodes = new Set(group.nodes);
        updateNodeLayer(Array.from(groups[group.name].nodes));

        modalSelectedNodes.clear();
        updateModalSelectedList();
        hidePanel();
        refreshDeleteButtonState();
      } catch(err){
        console.error('[GroupManagement] Error creating group:', err);
        alert(`Error creating group: ${err.message}`);
      }
    });

    document.getElementById('btnCancelGroup')?.addEventListener('click', () => {
      modalSelectedNodes.clear();
      updateModalSelectedList();
      hidePanel();
      updateNodeLayer();
    });

    document.getElementById('btnSelectNodes')?.addEventListener('click', () => toggleSelectionMode());
    document.getElementById('btnClearSelection')?.addEventListener('click', () => {
      modalSelectedNodes.clear();
      updateModalSelectedList();
      updateNodeLayer();
      toggleSelectionMode(false);
    });

    document.getElementById('addNodeBtn')?.addEventListener('click', () => {
      if (!selectedGroup) {
        alert('Select a group first');
        return;
      }
      addNodeMode = true;
      alert('Click a node on the map to add it to group "' + selectedGroup + '"');
    });

    // initial cancel element (hidden)
    ensureCancelElement();
    if (cancelDeleteEl) cancelDeleteEl.style.display = 'none';
  };

  // ------------------- Init -------------------
  initMap();
  await loadInitialNodes();
  await loadGroups();
  initUI();
};
