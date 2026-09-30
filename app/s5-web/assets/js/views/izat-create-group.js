// File: s5-web/assets/js/components/create-group.js

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts
} from '../components/map/map-core.js';

import {
  installLanternSourcesAndLayers,
  applyLanternStatusFilter,
  bindLanternNodeClickPopup
} from '../components/map/map-lantern-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse
} from '../components/map/map-heartbeat.js';

import { toolbarHTML, bindToolbar } from '../components/map/map-toolbar.js';
import {
  hidePOIs,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar
} from '../components/map/map-layers.js';

import {
  highlightGroup,
  clearGroupHighlight,
  restoreGroupHighlight,
  highlightSingleNode,
  flashNode,
  blinkNode
} from '../components/group-highlights.js';


import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

// ------------------------------
// Global state
// ------------------------------
let map = null;
let groups = [];
let selectedNodesForNewGroup = new Set();
let deleteMode = false;
let selectedGroupsForDelete = new Set();
let createGroupModal = null;
let nodeSelectionMode = false;
let activeGroupId = null;
let existingGroupNames = [];


// Add Node to Group mode
let addNodeMode = false;
let selectedGroupForAdd = null;
let selectedNodesForAdd = new Set();

// Expose time helpers for popups
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// ------------------------------
// Exported view
// ------------------------------
export function viewCreateGroup() {
  return `
  <div style="display:flex;height:100%;">
    <!-- Sidebar -->
    <div id="groupSidebar" style="width:300px;padding:10px;border-right:1px solid #ccc;overflow-y:auto;">
      <h3>Groups</h3>
      <ul id="groupList" style="list-style:none;padding:0;"></ul>
    </div>

    <!-- Main -->
    <div style="flex:1;display:flex;flex-direction:column;">
      <!-- Toolbar -->
      <div id="mapToolbar" class="map-toolbar">
        <button id="btnCreateGroup" class="btn btn-primary">Create Group</button>
        <button id="btnDeleteGroup" class="btn btn-danger">Delete Mode</button>
        <button id="btnCancelDelete" class="btn btn-outline btn-inline" style="display:none;">Cancel</button>
        <button id="btnAddNodeToGroup" class="btn btn-secondary">Add Node</button>
        <button id="btnConfirmAddNode" class="btn btn-success btn-inline" style="display:none;">Confirm</button>
        <button id="btnCancelAddNode" class="btn btn-outline btn-inline" style="display:none;">Cancel</button>
        <div class="toolbar-spacer"></div>
        <button id="btnBack" class="btn btn-outline">Back</button>
      </div>

      <!-- Map -->
      <div id="mapContainer" style="flex:1;position:relative;">
        <div id="map" style="width:100%;height:100%;"></div>
      </div>
    </div>
  </div>
  `;
}


// ------------------------------
// After render hook
// ------------------------------
viewCreateGroup.afterRender = () => {
  initMap();
  bindUI();
};

// ------------------------------
// Initialize Map
// ------------------------------
async function initMap() {
  map = new mapboxgl.Map({
    container: 'map',
    style: 'mapbox://styles/mapbox/light-v11',
    center: [101.6869, 3.1390],
    zoom: 11
  });

  setMap(map);

  map.on('load', async () => {
    await loadParlimenGeoJSONAndSidebar();
    addParlimenLayersIfNeededSafe();
    hidePOIs();

    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();

    installLanternSourcesAndLayers(map);
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(new Set(['LAMP_ON','LAMP_OFF','LAMP_FAULT','LAMP_OFFLINE']));

    startLastSeenTicker();
    startGlobalHaloPulse();
    refreshLegendCounts();
  });

  map.on('style.load', () => {
    addParlimenLayersIfNeededSafe();
    hidePOIs();
    installLanternSourcesAndLayers(map);
    bindLanternNodeClickPopup();
    refreshLegendCounts();
  });

  window.addEventListener('resize', () => map.resize());
  bindToolbar(map);
}

// ------------------------------
// Bind toolbar buttons
// ------------------------------
function bindUI() {
  const btnDeleteGroup = document.getElementById('btnDeleteGroup');
  const btnCancelDelete = document.getElementById('btnCancelDelete'); // fixed: use ID
  const btnConfirmAddNode = document.getElementById('btnConfirmAddNode');
  const btnCancelAddNode = document.getElementById('btnCancelAddNode');

  if (btnCancelDelete) {
    btnCancelDelete.addEventListener('click', () => toggleDeleteMode(false));
  }

  btnDeleteGroup.addEventListener('click', () => {
    if (!deleteMode) toggleDeleteMode(true);
    else if (selectedGroupsForDelete.size > 0) deleteSelectedGroups();
    else alert('Tick groups to delete');
  });

  document.getElementById('btnCreateGroup').addEventListener('click', openCreateGroupModal);
  document.getElementById('btnAddNodeToGroup').addEventListener('click', enableAddNodeMode);
  btnConfirmAddNode.addEventListener('click', confirmAddNodesToGroup);
  btnCancelAddNode.addEventListener('click', exitAddNodeMode);
  document.getElementById('btnBack').addEventListener('click', backToManagement);

  renderGroupList();
}

// ------------------------------
// Render group sidebar
// ------------------------------
async function renderGroupList() {
  console.log('[Sidebar] renderGroupList() start');

  const ul = document.getElementById('groupList');
  if (!ul) {
    console.warn('[Sidebar] groupList element not found');
    return;
  }

  try {
    console.log('[Sidebar] Fetching groups...');
    const res = await fetch(`${API_BASE}/api/groups`);
    if (!res.ok) throw new Error('Failed to fetch groups');

    const data = await res.json();
    groups = data.map(g => ({
      id: g.id,
      name: g.name,
      nodes: g.nodes.map(n => ({ id: n, name: n }))
    }));

    console.log('[Sidebar] Groups loaded:', groups);
  } catch (err) {
    console.error('[Sidebar] Failed to load groups:', err);
    groups = [];
  }

  ul.innerHTML = '';

  groups.forEach(group => {
    console.log('[Sidebar] Rendering group:', group.id);

    const li = document.createElement('li');
    li.style.marginBottom = '8px';
    li.style.borderRadius = '6px';
    li.style.padding = '6px 8px';
    li.style.cursor = 'pointer';
    li.style.background = '#f7f8fa';
    li.style.transition = 'background 0.2s, box-shadow 0.2s';
    li.dataset.groupId = group.id;

    li.addEventListener('mouseenter', () => li.style.background = '#e2e6ea');
    li.addEventListener('mouseleave', () => li.style.background = '#f7f8fa');

    const title = document.createElement('div');
    title.style.fontWeight = '600';
    title.style.display = 'flex';
    title.style.justifyContent = 'space-between';
    title.style.alignItems = 'center';

    // Delete Mode checkbox
    if (deleteMode) {
      console.log('[Sidebar] Delete mode ON for group:', group.id);

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.style.marginRight = '8px';
      checkbox.checked = selectedGroupsForDelete.has(group.id);

      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          selectedGroupsForDelete.add(group.id);
          console.log('[DeleteMode] Selected group:', group.id);
        } else {
          selectedGroupsForDelete.delete(group.id);
          console.log('[DeleteMode] Deselected group:', group.id);
        }
      });

      title.appendChild(checkbox);
    }

    // Add Node Mode checkbox (single select)
    if (addNodeMode) {
      console.log('[Sidebar] AddNodeMode ON for group:', group.id);

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.style.marginRight = '8px';
      checkbox.checked = selectedGroupForAdd === group.id;

      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          selectedGroupForAdd = group.id;
          console.log('[AddNodeMode] Group selected:', selectedGroupForAdd);
        } else {
          selectedGroupForAdd = null;
          console.log('[AddNodeMode] Group deselected');
        }
        renderGroupList();
      });

      if (selectedGroupForAdd && selectedGroupForAdd !== group.id) {
        checkbox.disabled = true;
      }

      title.prepend(checkbox);
    }

    const nameSpan = document.createElement('span');
    nameSpan.textContent = group.name;
    title.appendChild(nameSpan);

    title.addEventListener('click', () => {
      console.log('[Sidebar] Group clicked:', group.id);

      activeGroupId = group.id;
      toggleGroupNodes(group.id);

      console.log('[Sidebar] highlightGroup →', group.id);
      highlightGroup(
        map,
        group.id,
        group.nodes.map(n => n.id)
      );
    });

    li.appendChild(title);

    const nodeList = document.createElement('ul');
    nodeList.id = `nodes-${group.id}`;
    nodeList.style.listStyle = 'none';
    nodeList.style.paddingLeft = '15px';
    nodeList.style.marginTop = '5px';
    nodeList.style.display = 'none';

    group.nodes.forEach(node => {
      console.log('[Sidebar] Rendering node:', node.id);

      const nodeLi = document.createElement('li');
      nodeLi.style.display = 'flex';
      nodeLi.style.justifyContent = 'space-between';
      nodeLi.style.alignItems = 'center';
      nodeLi.style.padding = '4px 6px';
      nodeLi.style.borderRadius = '4px';
      nodeLi.style.marginBottom = '2px';
      nodeLi.style.fontSize = '0.95rem';
      nodeLi.dataset.nodeId = node.id;

      nodeLi.addEventListener('click', (e) => {
        e.stopPropagation();
        console.log('[Sidebar] Node clicked → blinkNode:', node.id);
        blinkNode(map, node.id, 400, 4); // 400ms interval, 4 times
      });


      nodeLi.addEventListener('mouseenter', () => nodeLi.style.background = '#e9ecef');
      nodeLi.addEventListener('mouseleave', () => nodeLi.style.background = 'transparent');

      const span = document.createElement('span');
      span.textContent = node.name;
      nodeLi.appendChild(span);

      if (!deleteMode) {
        const btnX = document.createElement('button');
        btnX.textContent = '✕';
        btnX.style.marginLeft = '8px';
        btnX.style.background = '#ff4d4f';
        btnX.style.color = '#fff';
        btnX.style.border = 'none';
        btnX.style.borderRadius = '3px';
        btnX.style.padding = '0 6px';
        btnX.style.cursor = 'pointer';
        btnX.style.fontSize = '0.85rem';

        btnX.addEventListener('mouseenter', () => btnX.style.background = '#d9363e');
        btnX.addEventListener('mouseleave', () => btnX.style.background = '#ff4d4f');

        btnX.addEventListener('click', (e) => {
          e.stopPropagation();
          console.log('[Sidebar] Delete node:', node.id, 'from group:', group.id);
          deleteNodeFromGroup(group.id, node.id);
        });

        nodeLi.appendChild(btnX);
      }

      nodeList.appendChild(nodeLi);
    });

    li.appendChild(nodeList);
    ul.appendChild(li);
  });

  console.log('[Sidebar] Restoring group highlight');
  restoreGroupHighlight(map);

  console.log('[Sidebar] renderGroupList() end');
}

// ------------------------------
// Toggle node list & highlight
// ------------------------------
function toggleGroupNodes(groupId) {
  const nodeList = document.getElementById(`nodes-${groupId}`);
  if (!nodeList) return;
  nodeList.style.display = nodeList.style.display === 'none' ? 'block' : 'none';
  resetNodeHighlight();
  highlightGroupNodes(groupId);
}

// Highlight nodes using feature-state
function highlightGroupNodes(groupId) {
  if (!map.getLayer('lantern-circle')) return;
  const group = groups.find(g => g.id === groupId);
  if (!group) return;

  const nodeIds = group.nodes.map(n => n.id);
  nodeIds.forEach(id => {
    map.setFeatureState({ source: 'nodes', id }, { highlight: true });
  });
}

// Reset highlights
function resetNodeHighlight() {
  if (!map.getLayer('lantern-circle')) return;
  const source = map.getSource('nodes');
  if (!source || !source._data || !source._data.features) return;

  source._data.features.forEach(f => {
    map.setFeatureState({ source: 'nodes', id: f.properties.id }, { highlight: false });
  });
}

// Node delete with backend
async function deleteNodeFromGroup(groupId, nodeId) {
  if (!confirm(`Remove node ${nodeId} from this group?`)) return;

  try {
    const res = await fetch(`${API_BASE}/api/groups/${groupId}/nodes/${nodeId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`API failed with status ${res.status}`);

    const group = groups.find(g => g.id === groupId);
    if (group) group.nodes = group.nodes.filter(n => n.id !== nodeId);

    renderGroupList();
    resetNodeHighlight();
  } catch (err) {
    console.error('[DeleteNode] Failed', err);
    alert('Failed to remove node from group');
  }
}

// ------------------------------
// Delete Mode
// ------------------------------
function toggleDeleteMode(enable = null) {
  deleteMode = enable !== null ? enable : !deleteMode;

  const btnDeleteGroup = document.getElementById('btnDeleteGroup');
  const btnCancelDelete = document.getElementById('btnCancelDelete'); // fixed: use ID

  if (deleteMode) {
    btnDeleteGroup.textContent = 'Delete Group';
    if (btnCancelDelete) btnCancelDelete.style.display = 'inline-block';
    selectedGroupsForDelete.clear();
  } else {
    btnDeleteGroup.textContent = 'Delete Mode';
    if (btnCancelDelete) btnCancelDelete.style.display = 'none';
    selectedGroupsForDelete.clear();
  }

  renderGroupList();
}


// Delete selected groups
async function deleteSelectedGroups() {
  if (!selectedGroupsForDelete.size) return;
  if (!confirm(`Delete ${selectedGroupsForDelete.size} group(s)?`)) return;

  try {
    for (const id of selectedGroupsForDelete) {
      const res = await fetch(`${API_BASE}/api/groups/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Failed to delete group ${id}`);
    }

    groups = groups.filter(g => !selectedGroupsForDelete.has(g.id));
    selectedGroupsForDelete.clear();
    toggleDeleteMode(false);
    resetNodeHighlight();
  } catch (err) {
    console.error(err);
    alert('Failed to delete selected groups');
  }
}


// ------------------------------
// Create Group Modal
// ------------------------------
function openCreateGroupModal() {
  if (!createGroupModal) {
    createGroupModal = document.createElement('div');
    createGroupModal.style.position = 'absolute';
    createGroupModal.style.top = '50px';
    createGroupModal.style.right = '10px';
    createGroupModal.style.width = '380px';
    createGroupModal.style.background = '#fff';
    createGroupModal.style.borderRadius = '12px';
    createGroupModal.style.padding = '20px';
    createGroupModal.style.zIndex = 999;
    createGroupModal.style.boxShadow = '0 8px 20px rgba(0,0,0,0.2)';
    createGroupModal.style.display = 'none';
    createGroupModal.style.fontFamily = 'Arial, sans-serif';
    createGroupModal.style.color = '#333';
    createGroupModal.style.transition = 'all 0.2s ease-in-out';

    createGroupModal.innerHTML = `
      <h4 style="margin-top:0; margin-bottom:12px; font-weight:600; font-size:18px; color:#111;">
        Create Group
      </h4>

      <input id="newGroupName" placeholder="Group Name"
        style="width:100%; padding:8px 10px; margin-bottom:4px; border:1px solid #ccc; border-radius:6px; outline:none; transition:0.2s;">

      <small id="groupNameError"
        style="color:#d32f2f; display:none; margin-bottom:8px; font-size:12px;">
        Group name already exists
      </small>

      <small style="color:#666; display:block; margin-bottom:12px; font-size:12px;">
        Group name must be in format e.g. <strong>JRB3-01-A-1</strong>
      </small>

      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <button id="btnSelectNodes"
          style="flex:1; padding:8px; border:none; border-radius:6px; background:#4CAF50; color:white; cursor:pointer;">
          Select Nodes
        </button>
        <button id="btnClearSelection"
          style="flex:1; padding:8px; border:none; border-radius:6px; background:#f44336; color:white; cursor:pointer;">
          Clear
        </button>
      </div>

      <ul id="selectedNodesList"
        style="list-style:none; padding:0; margin:0 0 12px 0; font-size:14px; color:#444;">
        <li>(No nodes selected)</li>
      </ul>

      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button id="btnCancelGroup"
          style="padding:8px 12px; border:none; border-radius:6px; background:#ddd; cursor:pointer;">
          Cancel
        </button>
        <button id="btnSaveGroupModal"
          style="padding:8px 12px; border:none; border-radius:6px; background:#007BFF; color:white; cursor:pointer;">
          Save
        </button>
      </div>
    `;

    document.getElementById('mapContainer').appendChild(createGroupModal);

    // Elements
    const nameInput = document.getElementById('newGroupName');
    const errorEl = document.getElementById('groupNameError');
    const saveBtn = document.getElementById('btnSaveGroupModal');

    // --- Live name uniqueness validation ---
    nameInput.addEventListener('input', () => {
      const value = nameInput.value.trim().toLowerCase();

      if (!value) {
        errorEl.style.display = 'none';
        saveBtn.disabled = false;
        saveBtn.style.opacity = '1';
        return;
      }

      if (existingGroupNames.includes(value)) {
        errorEl.style.display = 'block';
        saveBtn.disabled = true;
        saveBtn.style.opacity = '0.6';
      } else {
        errorEl.style.display = 'none';
        saveBtn.disabled = false;
        saveBtn.style.opacity = '1';
      }
    });

    // Buttons
    document.getElementById('btnCancelGroup').addEventListener('click', () => {
      selectedNodesForNewGroup.clear();
      updateSelectedNodeList();
      updateNodeHighlights();
      disableNodeSelectionMode();
      createGroupModal.style.display = 'none';
    });

    document.getElementById('btnClearSelection').addEventListener('click', () => {
      selectedNodesForNewGroup.clear();
      updateSelectedNodeList();
      updateNodeHighlights();
      disableNodeSelectionMode();
    });

    document.getElementById('btnSelectNodes')
      .addEventListener('click', enableNodeSelectionMode);

    document.getElementById('btnSaveGroupModal')
      .addEventListener('click', saveNewGroup);
  }

  // Reset state every time modal opens
  createGroupModal.style.display = 'block';
  document.getElementById('newGroupName').value = '';
  document.getElementById('groupNameError').style.display = 'none';
  document.getElementById('btnSaveGroupModal').disabled = false;
  document.getElementById('btnSaveGroupModal').style.opacity = '1';

  selectedNodesForNewGroup.clear();
  updateSelectedNodeList();
  updateNodeHighlights();
  disableNodeSelectionMode();

  loadExistingGroupNames();
}


// ------------------------------
// Node Selection Functions
// ------------------------------
function enableNodeSelectionMode() {
  nodeSelectionMode = true;
  alert('Node selection enabled. Click nodes to select.');
  console.log('[NodeSelectionMode] ENABLED');

  map.on('click', 'lantern-circle', (e) => {
    if (!nodeSelectionMode) return;
    const nodeId = e.features[0].properties.id;
    if (!nodeId) return;

    if (selectedNodesForNewGroup.has(nodeId)) {
      selectedNodesForNewGroup.delete(nodeId);
      console.log(`[NodeSelectionMode] DESELECTED ${nodeId}`);
    } else {
      selectedNodesForNewGroup.add(nodeId);
      console.log(`[NodeSelectionMode] SELECTED ${nodeId}`);
    }

    updateSelectedNodeList();
    updateNodeHighlights();
  });
}

function disableNodeSelectionMode() {
  nodeSelectionMode = false;
  map.off('click', 'lantern-circle');
  console.log('[NodeSelectionMode] DISABLED');
}

// ------------------------------
// Update node highlights
// ------------------------------
function updateNodeHighlights() {
  if (!map.getLayer('lantern-circle')) return;
  const source = map.getSource('nodes');
  if (!source || !source._data || !source._data.features) return;

  source._data.features.forEach(f => {
    map.setFeatureState(
      { source: 'nodes', id: f.properties.id },
      { highlight: selectedNodesForNewGroup.has(f.properties.id) }
    );
  });
}

// ------------------------------
// Update selected node list
// ------------------------------
function updateSelectedNodeList() {
  const ul = document.getElementById('selectedNodesList');
  ul.innerHTML = '';
  if (selectedNodesForNewGroup.size === 0) {
    ul.innerHTML = '<li>(No nodes selected)</li>';
    return;
  }

  Array.from(selectedNodesForNewGroup).sort().forEach(nodeId => {
    const li = document.createElement('li');
    li.style.display = 'flex';
    li.style.justifyContent = 'space-between';
    li.style.alignItems = 'center';
    li.innerHTML = `<span>${nodeId}</span> <button style="margin-left:5px;">❌</button>`;
    li.querySelector('button').addEventListener('click', () => {
      selectedNodesForNewGroup.delete(nodeId);
      updateSelectedNodeList();
      updateNodeHighlights();
      console.log(`[NodeSelectionMode] DESELECTED ${nodeId}`);
    });
    ul.appendChild(li);
  });
}

// ------------------------------
// Save new group
// ------------------------------
async function saveNewGroup() {
  const name = document.getElementById('newGroupName').value.trim();
  if (!name) return alert('Enter a group name');
  if (selectedNodesForNewGroup.size === 0) return alert('Select at least one node');

  try {
    const res = await fetch(`${API_BASE}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, nodes: Array.from(selectedNodesForNewGroup) })
    });
    if (!res.ok) throw new Error('Failed to create group');
    const group = await res.json();

    groups.push({ id: group.id, name: group.name, nodes: group.nodes.map(n => ({ id: n, name: n })) });
    console.log('[NodeSelectionMode] New group created', group);

    renderGroupList();

    selectedNodesForNewGroup.clear();
    createGroupModal.style.display = 'none';
    updateNodeHighlights();
    disableNodeSelectionMode();
  } catch (err) {
    console.error(err);
    alert('Failed to save group');
  }
}

async function loadExistingGroupNames() {
  try {
    const res = await fetch(`${API_BASE}/api/groups`);
    const groups = await res.json();

    existingGroupNames = groups.map(g =>
      g.name.trim().toLowerCase()
    );
  } catch (err) {
    console.error('[Group] Failed to load group names', err);
    existingGroupNames = [];
  }
}

// ------------------------------
// Add Node to Group mode
// ------------------------------
function enableAddNodeMode() {
  addNodeMode = true;
  selectedGroupForAdd = null;
  selectedNodesForAdd.clear();

  document.getElementById('btnConfirmAddNode').style.display = 'inline-block';
  document.getElementById('btnCancelAddNode').style.display = 'inline-block';

  console.log('[AddNodeMode] ENABLED');

  alert('Add Node Mode:\n1) Select ONE group\n2) Select node(s) on map');
  renderGroupList();
  enableAddNodeMapSelection();
}

function enableAddNodeMapSelection() {
  map.on('click', 'lantern-circle', (e) => {
    if (!addNodeMode || !selectedGroupForAdd) {
      console.log('[AddNodeMode] Click ignored: mode off or no group selected');
      return;
    }

    const nodeId = e.features[0].properties.id;
    if (!nodeId) return;

    if (selectedNodesForAdd.has(nodeId)) {
      selectedNodesForAdd.delete(nodeId);
      console.log('[AddNodeMode] DESELECTED', nodeId);
    } else {
      selectedNodesForAdd.add(nodeId);
      console.log('[AddNodeMode] SELECTED', nodeId);
    }

    console.log('[AddNodeMode] Current selection:', Array.from(selectedNodesForAdd));
    updateAddNodeHighlights();
  });
}

function updateAddNodeHighlights() {
  if (!map.getLayer('lantern-circle')) return;
  const source = map.getSource('nodes');
  if (!source || !source._data) return;

  source._data.features.forEach(f => {
    map.setFeatureState(
      { source: 'nodes', id: f.properties.id },
      { highlight: selectedNodesForAdd.has(f.properties.id) }
    );
  });
}

async function confirmAddNodesToGroup() {
  console.log('[AddNodeMode] Confirm clicked');
  console.log('Selected Group:', selectedGroupForAdd);
  console.log('Selected Nodes:', Array.from(selectedNodesForAdd));

  if (!selectedGroupForAdd) {
    alert('Select a group first');
    return;
  }

  if (selectedNodesForAdd.size === 0) {
    alert('Select at least one node');
    return;
  }

  try {
    const res = await fetch(
      `${API_BASE}/api/groups/${selectedGroupForAdd}/nodes`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes: Array.from(selectedNodesForAdd) })
      }
    );

    console.log('[AddNodeMode] API request sent');

    if (!res.ok) throw new Error(`API failed: ${res.status}`);

    const group = groups.find(g => g.id === selectedGroupForAdd);
    if (group) {
      Array.from(selectedNodesForAdd).forEach(id => {
        if (!group.nodes.find(n => n.id === id)) {
          group.nodes.push({ id, name: id });
          console.log(`[AddNodeMode] Node added to local state: ${id}`);
        }
      });
    }

    exitAddNodeMode();
    alert('Node(s) added to group successfully');
    console.log('[AddNodeMode] Completed');

  } catch (err) {
    console.error('[AddNodeMode] Failed to add nodes', err);
    alert('Failed to add nodes to group');
  }
}

function exitAddNodeMode() {
  addNodeMode = false;
  selectedGroupForAdd = null;
  selectedNodesForAdd.clear();

  document.getElementById('btnConfirmAddNode').style.display = 'none';
  document.getElementById('btnCancelAddNode').style.display = 'none';

  map.off('click', 'lantern-circle');
  resetNodeHighlight();
  renderGroupList();
  clearGroupHighlight(map);

  console.log('[AddNodeMode] DISABLED');
}

// ------------------------------
// Back to management
// ------------------------------
function backToManagement() {
  window.location.hash = '#/management';
}


/*
// File: s5-web/assets/js/components/create-group.js

import {
  getMap,
  nodesById,
  formatExactLocal,
  formatTimeAgo
} from '../components/map-core.js';

import { mountLanternMap } from '../components/map-lantern.js';
import { buildLanternPopupHTML } from '../components/utils/popup-lantern.js';
import {
  installLanternSourcesAndLayers,
  bindLanternNodeClickPopup
} from '../components/map-lantern-layers.js';

import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

// ------------------------------
// STATE
// ------------------------------
let map = null;
let groups = [];
let currentGroupId = null;

const modalSelectedNodes = new Set();
const selectedNodeIds = new Set();
const highlightedNodes = new Set();

let modalSelecting = false;
let mapInitialized = false;
let uiInitialized = false;

// selection-layer id (created by this module)
const SEL_LAYER_ID = 'creategroup-selected';
const SEL_SOURCE = 'nodes'; // source installed by lantern modules
const WAIT_LAYER_NAME = 'lantern-circle';

// ------------------------------
// VIEW (router friendly export)
// ------------------------------
export function viewCreateGroup() {
  return `
  <style>
    button { padding:6px 10px; background:#3b82f6;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:14px; }
    button:hover { background:#2563eb; }
    input, select { border:1px solid #ccc;border-radius:4px;padding:6px;font-size:14px;width:100%;box-sizing:border-box; }
    .node-item { display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid #eee;font-size:13px; }
    .node-item .remove-node { background:none;border:none;cursor:pointer;font-size:14px; }
    .node-item .remove-node:hover { color:#dc3545; }
    #groupSidebar h3,#groupSidebar h4 { margin:6px 0; }
  </style>

  <section class="card" id="createGroupWrap" style="display:flex;height:600px;position:relative;">
    <div id="groupSidebar" style="width:260px;border-right:1px solid #ccc;overflow-y:auto;padding:10px;cursor:move;">
      <h3>Group Management</h3>
      <select id="groupDropdown"><option disabled selected>Select Group</option></select>
      <input type="text" id="groupSearch" placeholder="Search groups..." style="margin:6px 0;" />
      <ul id="groupList" style="list-style:none;padding-left:0;margin:0;"></ul>
      <hr style="margin:12px 0;" />
      <h4>Selected Nodes</h4>
      <ul id="selectedNodeList" style="list-style:none;padding-left:0;margin:0;"></ul>
    </div>

    <div style="flex:1;display:flex;flex-direction:column;">
      <div id="groupControls" style="display:flex;justify-content:flex-end;gap:6px;padding:10px;">
        <button id="btnCreateGroup">+ Create Group</button>
        <button id="btnAddNodeMode">Add Nodes</button>
        <button id="btnDeleteNodeMode">Delete Nodes</button>
        <button id="btnSaveGroup">Save</button>
        <button id="btnClearSelection">Clear</button>
      </div>
      <div id="mapLantern" style="flex:1;"></div>
    </div>

    <div id="createGroupPanel" style="
        position:absolute; right:20px; top:80px; width:320px; background:#fff;
        border:1px solid #ddd; border-radius:6px; box-shadow:0 6px 18px rgba(0,0,0,0.08);
        padding:8px; display:none; z-index:50;">
      <div class="group-header" style="cursor:grab;display:flex;justify-content:space-between;align-items:center;padding:6px 4px;border-bottom:1px solid #eee;">
        <strong>Create Group</strong>
        <button id="closeCreateGroupPanel" style="background:none;border:0;font-size:16px;color:#444;">✖</button>
      </div>

      <div class="group-card" style="padding:8px;">
        <label for="groupNameInput">Group name</label>
        <input id="groupNameInput" type="text" style="margin:6px 0;" />
        <div id="selectingHint" style="display:block;margin-bottom:8px;color:#444;font-size:13px;">
          Double-click markers on the map to add/remove nodes.
        </div>
        <button id="btnSelectNodes" style="width:100%;margin-bottom:8px;">Selecting... (Double-click markers)</button>
        <h5>Selected in modal</h5>
        <ul id="selectedNodesList" style="list-style:none;padding-left:0;margin:0 0 8px;max-height:180px;overflow:auto;"></ul>
        <div style="display:flex;gap:6px;">
          <button id="btnSaveGroupModal" type="button" style="flex:1;">Save Group</button>
          <button id="btnCancelGroup" type="button" style="flex:1;">Cancel</button>
        </div>
      </div>
    </div>
  </section>
  `;
}

// ------------------------------
// ENTRYPOINT
// ------------------------------
viewCreateGroup.afterRender = async function () {
  initUI();
  await initMap();
  await waitForLanternLayer(); // ensure lantern-circle exists
  ensureSelectionLayer();
  bindLanternNodeClickPopup(map);
  bindMapSelectionHooks();
  await loadGroups();
  makeSidebarDraggable('groupSidebar');
};

// ------------------------------
// MAP INIT
// ------------------------------
async function initMap() {
  try {
    await mountLanternMap(document.getElementById('mapLantern'));
    map = getMap();
    if (!map) return console.warn('[CreateGroup] Map not initialized');

    if (map.loaded()) {
      initAfterMapReady();
    } else {
      map.once('load', () => initAfterMapReady());
    }
  } catch (err) {
    console.error('[CreateGroup] initMap failed:', err);
  }
}

function initAfterMapReady() {
  if (mapInitialized) return;
  mapInitialized = true;

  // Let lantern modules install their sources & layers (nodes source + lantern-circle, etc.)
  try { installLanternSourcesAndLayers(); }
  catch (err) { console.warn('[CreateGroup] installLanternSourcesAndLayers failed:', err); }
}

// ------------------------------
// WAIT FOR LANTERN LAYER
// ------------------------------
function waitForLanternLayer(maxRetries = 20) {
  return new Promise((resolve, reject) => {
    let tries = 0;
    function check() {
      if (!map) return reject(new Error('map not available'));
      if (map.getLayer(WAIT_LAYER_NAME)) return resolve();
      if (tries < maxRetries) { tries++; setTimeout(check, 300); }
      else reject(new Error(`${WAIT_LAYER_NAME} layer failed to load`));
    }
    check();
  });
}

// ------------------------------
// SELECTION LAYER (visual feedback)
// ------------------------------
function ensureSelectionLayer() {
  if (!map) return;
  // Create a simple circle layer to highlight selected nodes using same 'nodes' source
  if (!map.getLayer(SEL_LAYER_ID)) {
    try {
      map.addLayer({
        id: SEL_LAYER_ID,
        type: 'circle',
        source: SEL_SOURCE,
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            10, 6,
            14, 7,
            18, 9
          ],
          'circle-color': '#ff8a00',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
          'circle-opacity': 0.95
        },
        filter: ['in', ['get', 'id'], ['literal', []]] // empty initial filter
      }, WAIT_LAYER_NAME); // place above the lantern circle
    } catch (err) {
      console.warn('[CreateGroup] failed to add selection layer', err);
    }
  }
}

function updateSelectionLayer() {
  if (!map || !map.getLayer(SEL_LAYER_ID)) return;
  const ids = Array.from(new Set([...modalSelectedNodes, ...selectedNodeIds, ...highlightedNodes]));
  try {
    map.setFilter(SEL_LAYER_ID, ids.length ? ['in', ['get', 'id'], ['literal', ids]] : ['in', ['get', 'id'], ['literal', []]]);
  } catch (err) {
    console.warn('[CreateGroup] setFilter on selection layer failed', err);
  }
}

// ------------------------------
// MAP HOOKS - Double-click selection (Option A)
// ------------------------------
function bindMapSelectionHooks() {
  if (!map) return;

  // disable default zoom-on-dblclick so we can use dblclick for selection
  try { map.doubleClickZoom.disable(); } catch (e) { /* ignore * }

  map.on('dblclick', (e) => {
    if (!map.getLayer(WAIT_LAYER_NAME)) return;
    const features = map.queryRenderedFeatures(e.point, { layers: [WAIT_LAYER_NAME] });
    if (!features || !features.length) return;

    // choose topmost feature
    const f = features[0];
    const rawId = f.properties?.id ?? f.properties?.eui64 ?? f.properties?.lantern_id;
    const id = rawId ? rawId.toString().toUpperCase() : null;
    if (!id) return;

    // If modal open and selecting => add to modalSelectedNodes, else update selectedNodeIds
    const panel = document.getElementById('createGroupPanel');
    const modalVisible = panel && panel.style.display !== 'none';
    if (modalVisible) {
      if (!modalSelecting) return;
      toggleSetMembership(modalSelectedNodes, id);
      updateModalSelectedNodes();
    } else {
      toggleSetMembership(selectedNodeIds, id);
      updateSidebarSelectedNodes();
    }

    // Keep highlightedNodes in sync and update visual layer
    updateHighlights();
  });

  // Keep selection visual in sync when nodes source updates
  // (optionally listen to a custom event if your project emits one; fallback: no-op)
}

// ------------------------------
// UTILS: toggle, highlights, safe source
// ------------------------------
function toggleSetMembership(set, item) {
  if (set.has(item)) set.delete(item);
  else set.add(item);
}

function updateHighlights() {
  highlightedNodes.clear();
  for (const x of modalSelectedNodes) highlightedNodes.add(x);
  for (const x of selectedNodeIds) highlightedNodes.add(x);
  updateSelectionLayer();
}

// ------------------------------
// SIDEBAR + MODAL UPDATES
// ------------------------------
function updateSidebarSelectedNodes() {
  const ul = document.getElementById('selectedNodeList');
  if (!ul) return;
  ul.innerHTML = '';
  for (const id of selectedNodeIds) {
    const node = nodesById.get(id);
    const li = document.createElement('li');
    li.style.display='flex'; li.style.justifyContent='space-between'; li.style.alignItems='center'; li.style.padding='4px 6px';
    const span = document.createElement('span');
    span.textContent = node ? `${node.id} (${node.last_seen ? formatExactLocal(node.last_seen) : '-'})` : id;
    const btn = document.createElement('button');
    btn.className='remove-node'; btn.dataset.node=id; btn.title='Remove'; btn.innerHTML='❌'; btn.style.marginLeft='8px';
    btn.addEventListener('click', (e) => {
      const nid = e.currentTarget.dataset.node;
      selectedNodeIds.delete(nid);
      highlightedNodes.delete(nid);
      updateHighlights();
      updateSidebarSelectedNodes();
    });
    li.appendChild(span); li.appendChild(btn); ul.appendChild(li);
  }
}

function updateModalSelectedNodes() {
  const ul = document.getElementById('selectedNodesList');
  if (!ul) return; ul.innerHTML='';
  for (const id of modalSelectedNodes) {
    const li = document.createElement('li');
    li.style.display='flex'; li.style.justifyContent='space-between'; li.style.padding='6px 4px';
    const span = document.createElement('span'); span.textContent=id;
    const btn = document.createElement('button'); btn.className='remove-node'; btn.dataset.node=id; btn.title='Remove'; btn.innerHTML='❌';
    btn.addEventListener('click', (e)=>{ const nid=e.currentTarget.dataset.node; modalSelectedNodes.delete(nid); updateHighlights(); updateModalSelectedNodes(); });
    li.appendChild(span); li.appendChild(btn); ul.appendChild(li);
  }
}

// ------------------------------
// GROUP CRUD (basic)
// ------------------------------
async function loadGroups() {
  try {
    const res = await fetch(`${API_BASE}/api/groups`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    groups.length = 0; data.forEach(g=>groups.push(g));
    renderGroupList();
    updateGroupDropdown();
  } catch(err){ console.error('[CreateGroup] Failed to load groups:', err);}
}

function renderGroupList() {
  const ul = document.getElementById('groupList'); if(!ul) return; ul.innerHTML='';
  groups.forEach(g=>{
    const li=document.createElement('li');
    li.textContent=g.name;
    li.style.cursor='pointer';
    li.style.padding='6px';
    li.style.borderBottom='1px solid #eee';
    li.addEventListener('click',()=>selectGroup(g.id));
    ul.appendChild(li);
  });
}

function updateGroupDropdown() {
  const dd=document.getElementById('groupDropdown'); if(!dd) return;
  const current=dd.value; dd.innerHTML='';
  const placeholder=document.createElement('option'); placeholder.disabled=true; placeholder.selected=true; placeholder.textContent='Select Group'; dd.appendChild(placeholder);
  groups.forEach(g=>{
    const opt=document.createElement('option'); opt.value=g.id; opt.textContent=`${g.name} (${(g.nodes||[]).length} nodes)`; dd.appendChild(opt);
  });
  if(current && groups.find(x=>x.id===current)) dd.value=current;
}

function selectGroup(id) {
  currentGroupId=id;
  highlightedNodes.clear(); selectedNodeIds.clear(); modalSelectedNodes.clear();
  const group = groups.find(g=>g.id===id);
  if(group?.nodes) group.nodes.forEach(nid=>{ selectedNodeIds.add(nid); highlightedNodes.add(nid); });
  updateHighlights();
  updateSidebarSelectedNodes();
  const dd=document.getElementById('groupDropdown'); if(dd) dd.value=id;
}

// ------------------------------
// UI INIT
// ------------------------------
function initUI() {
  if(uiInitialized) return; uiInitialized=true;

  document.getElementById('groupSearch')?.addEventListener('input',(e)=>{
    const q=(e.target.value||'').toLowerCase();
    document.querySelectorAll('#groupList li').forEach(li=>li.style.display=li.textContent.toLowerCase().includes(q)?'':'none');
  });

  const panel=document.getElementById('createGroupPanel');
  const inputName=document.getElementById('groupNameInput');
  const hint=document.getElementById('selectingHint');
  const btnSelectNodes=document.getElementById('btnSelectNodes');
  const btnSaveModal=panel?.querySelector('#btnSaveGroupModal');
  const btnCancelModal=panel?.querySelector('#btnCancelGroup');
  const btnClose=document.getElementById('closeCreateGroupPanel');
  const btnCreateGroup=document.getElementById('btnCreateGroup');

  makePanelDraggable(panel);

  function openPanel(){
    modalSelectedNodes.clear(); updateModalSelectedNodes(); modalSelecting=true; updateSelectButtonVisual(btnSelectNodes);
    if(inputName) inputName.value='';
    if(hint) hint.style.display='block';
    if(panel) panel.style.display='block';
  }
  function closePanel(){
    modalSelectedNodes.clear(); updateModalSelectedNodes();
    highlightedNodes.clear(); for(const x of selectedNodeIds) highlightedNodes.add(x);
    updateHighlights();
    if(panel) panel.style.display='none';
    if(hint) hint.style.display='none';
    modalSelecting=false; updateSelectButtonVisual(btnSelectNodes);
  }

  btnCreateGroup?.addEventListener('click',openPanel);
  btnClose?.addEventListener('click',closePanel);
  btnCancelModal?.addEventListener('click',closePanel);

  btnSelectNodes?.addEventListener('click',()=>{
    modalSelecting=!modalSelecting; updateSelectButtonVisual(btnSelectNodes);
    if(hint) hint.style.display=modalSelecting?'block':'none';
  });

  btnSaveModal?.addEventListener('click',async ()=>{
    const name=inputName?.value.trim();
    if(!name) return alert('Enter a group name.');
    if(!modalSelectedNodes.size) return alert('No nodes selected.');
    try{
      const res=await fetch(`${API_BASE}/api/groups`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,nodes:Array.from(modalSelectedNodes)})});
      if(!res.ok) throw new Error(`HTTP ${res.status}`);
      const created=await res.json(); groups.push(created); renderGroupList(); updateGroupDropdown();
      alert(`Group "${created.name}" created (${modalSelectedNodes.size} nodes).`);
      closePanel();
    }catch(err){console.error('[CreateGroup] Failed to create group:',err); alert('Failed to create group');}
  });

  document.getElementById('btnAddNodeMode')?.addEventListener('click',()=>{ /* reserved for future * });
  document.getElementById('btnDeleteNodeMode')?.addEventListener('click',()=>{ /* reserved for future * });
  document.getElementById('btnClearSelection')?.addEventListener('click',()=>{ highlightedNodes.clear(); selectedNodeIds.clear(); updateHighlights(); updateSidebarSelectedNodes(); });

  document.getElementById('btnSaveGroup')?.addEventListener('click',async ()=>{
    if(!currentGroupId) return alert('Select a group first!');
    const arr=Array.from(selectedNodeIds);
    try{
      const res=await fetch(`${API_BASE}/api/groups/${currentGroupId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({nodes:arr})});
      if(!res.ok) throw new Error(`HTTP ${res.status}`);
      alert(`Group saved with ${arr.length} nodes`);
      await loadGroups();
    }catch(err){ console.error('[CreateGroup] Failed to save group:',err); alert('Failed to save group'); }
  });

  document.getElementById('groupDropdown')?.addEventListener('change',(e)=>{ if(e.target.value) selectGroup(e.target.value); });
}

// ------------------------------
// UI HELPERS
// ------------------------------
function updateSelectButtonVisual(btn){ if(!btn) return; btn.textContent=modalSelecting?'Selecting... (Double-click markers)':'Select Nodes from Map'; btn.style.background=modalSelecting?'#ffc107':''; }
function makePanelDraggable(panel){
  if(!panel) return;
  const handle=panel.querySelector('.group-header'); if(!handle) return;
  let drag=null;
  handle.addEventListener('mousedown',(e)=>{
    e.preventDefault();
    const rect=panel.getBoundingClientRect();
    drag={ offsetX:e.clientX-rect.left, offsetY:e.clientY-rect.top };
    panel.style.transform='none';
    document.addEventListener('mousemove',move);
    document.addEventListener('mouseup',up);
  });
  function move(e){ if(!drag) return; panel.style.left=(e.clientX-drag.offsetX)+'px'; panel.style.top=(e.clientY-drag.offsetY)+'px'; }
  function up(){ drag=null; document.removeEventListener('mousemove',move); document.removeEventListener('mouseup',up); }
}
function makeSidebarDraggable(id){
  const el=document.getElementById(id); if(!el) return;
  let pos={};
  el.onmousedown=(e)=>{
    e.preventDefault();
    pos={x:e.clientX,y:e.clientY};
    document.onmousemove=drag; document.onmouseup=stop;
  };
  function drag(e){ e.preventDefault(); el.style.top=(el.offsetTop-(pos.y-e.clientY))+'px'; el.style.left=(el.offsetLeft-(pos.x-e.clientX))+'px'; pos={x:e.clientX,y:e.clientY}; }
  function stop(){ document.onmousemove=document.onmouseup=null; }
}

// ------------------------------
// End of file
// ------------------------------
*/
