// File: s5-web/assets/js/components/create-group.js

// import {
//   setMap,
//   formatTimeAgo,
//   formatExactLocal,
//   refreshLegendCounts
// } from '../components/map-core.js';

// import {
//   installLanternSourcesAndLayers,
//   applyLanternStatusFilter,
//   bindLanternNodeClickPopup
// } from '../components/map-lantern-layers.js';

// import {
//   loadInitialNodes,
//   hydrateLocalHeartbeatCache,
//   loadHeartbeatCache,
//   loadOtbr,
//   startLastSeenTicker,
//   startGlobalHaloPulse
// } from '../components/map-heartbeat.js';

// import { toolbarHTML, bindToolbar } from '../components/map-toolbar.js';
// import {
//   hidePOIs,
//   addParlimenLayersIfNeededSafe,
//   loadParlimenGeoJSONAndSidebar
// } from '../components/map-layers.js';

// import {
//   highlightGroup,
//   clearGroupHighlight,
//   restoreGroupHighlight,
//   highlightSingleNode,
//   flashNode,
//   blinkNode
// } from '../components/group-highlights.js';


// import { getApiBase } from '../config.js';
// const API_BASE = getApiBase();

// // ------------------------------
// // Global state
// // ------------------------------
// let map = null;
// let groups = [];
// let selectedNodesForNewGroup = new Set();
// let deleteMode = false;
// let selectedGroupsForDelete = new Set();
// let createGroupModal = null;
// let nodeSelectionMode = false;
// let activeGroupId = null;
// let existingGroupNames = [];


// // Add Node to Group mode
// let addNodeMode = false;
// let selectedGroupForAdd = null;
// let selectedNodesForAdd = new Set();

// // Expose time helpers for popups
// window._formatTimeAgoForPopup = formatTimeAgo;
// window._formatExactLocalForPopup = formatExactLocal;

// // ------------------------------
// // Exported view
// // ------------------------------
// export function viewCreateGroup() {
//   return `
//   <style>
//     .map-toolbar { display:flex; align-items:center; gap:8px; padding:8px 10px; background:#f8f9fb; border-bottom:1px solid #dcdcdc; }
//     .toolbar-spacer { flex:1; }
//     .btn { font-size:13px; padding:6px 12px; border-radius:4px; border:1px solid transparent; cursor:pointer; background:#fff; transition: background 0.15s ease, border-color 0.15s ease; }
//     .btn-primary { background:#2f80ed; color:#fff; } .btn-primary:hover { background:#1f6fe0; }
//     .btn-secondary { background:#e9eef6; border-color:#cfd8e3; } .btn-secondary:hover { background:#dde6f3; }
//     .btn-success { background:#27ae60; color:#fff; } .btn-success:hover { background:#219653; }
//     .btn-danger { background:#eb5757; color:#fff; } .btn-danger:hover { background:#d94a4a; }
//     .btn-outline { background:#fff; border-color:#ccc; } .btn-outline:hover { background:#f2f2f2; }
//     .btn-inline { margin-left:4px; }

//     .group-active {
//       background-color: #e8f0fe !important;
//       border: 1px solid #c7d2fe;
//     }

//     .node-active {
//       background-color: #f0f5ff;
//       border-radius: 3px;
//     }

//   </style>

//   <div style="display:flex;height:100%;">
//     <!-- Sidebar -->
//     <div id="groupSidebar" style="width:300px;padding:10px;border-right:1px solid #ccc;overflow-y:auto;">
//       <h3>Groups</h3>
//       <ul id="groupList" style="list-style:none;padding:0;"></ul>
//     </div>

//     <!-- Main -->
//     <div style="flex:1;display:flex;flex-direction:column;">
//       <!-- Toolbar -->
//       <div id="mapToolbar" class="map-toolbar">
//         <button id="btnCreateGroup" class="btn btn-primary">Create Group</button>
//         <button id="btnDeleteGroup" class="btn btn-danger">Delete Mode</button>
//         <button id="btnCancelDelete" class="btn btn-outline btn-inline" style="display:none;">Cancel</button>
//         <button id="btnAddNodeToGroup" class="btn btn-secondary">Add Node</button>
//         <button id="btnConfirmAddNode" class="btn btn-success btn-inline" style="display:none;">Confirm</button>
//         <button id="btnCancelAddNode" class="btn btn-outline btn-inline" style="display:none;">Cancel</button>
//         <div class="toolbar-spacer"></div>
//         <button id="btnBack" class="btn btn-outline">Back</button>
//       </div>

//       <!-- Map -->
//       <div id="mapContainer" style="flex:1;position:relative;">
//         <div id="map" style="width:100%;height:100%;"></div>
//       </div>
//     </div>
//   </div>
//   `;
// }


// // ------------------------------
// // After render hook
// // ------------------------------
// viewCreateGroup.afterRender = () => {
//   initMap();
//   bindUI();
// };

// // ------------------------------
// // Initialize Map
// // ------------------------------
// async function initMap() {
//   Mapbox access is configured centrally during V1 application boot.

//   map = new mapboxgl.Map({
//     container: 'map',
//     style: 'mapbox://styles/mapbox/streets-v12',
//     center: [101.6869, 3.1390],
//     zoom: 11
//   });

//   setMap(map);

//   map.on('load', async () => {
//     await loadParlimenGeoJSONAndSidebar();
//     addParlimenLayersIfNeededSafe();
//     hidePOIs();

//     await loadInitialNodes();
//     hydrateLocalHeartbeatCache();
//     await loadHeartbeatCache();
//     await loadOtbr();

//     installLanternSourcesAndLayers(map);
//     bindLanternNodeClickPopup();
//     applyLanternStatusFilter(new Set(['LAMP_ON','LAMP_OFF','LAMP_FAULT','LAMP_OFFLINE']));

//     startLastSeenTicker();
//     startGlobalHaloPulse();
//     refreshLegendCounts();
//   });

//   map.on('style.load', () => {
//     addParlimenLayersIfNeededSafe();
//     hidePOIs();
//     installLanternSourcesAndLayers(map);
//     bindLanternNodeClickPopup();
//     refreshLegendCounts();
//   });

//   window.addEventListener('resize', () => map.resize());
//   bindToolbar(map);
// }

// // ------------------------------
// // Bind toolbar buttons
// // ------------------------------
// function bindUI() {
//   const btnDeleteGroup = document.getElementById('btnDeleteGroup');
//   const btnCancelDelete = document.getElementById('btnCancelDelete'); // fixed: use ID
//   const btnConfirmAddNode = document.getElementById('btnConfirmAddNode');
//   const btnCancelAddNode = document.getElementById('btnCancelAddNode');

//   if (btnCancelDelete) {
//     btnCancelDelete.addEventListener('click', () => toggleDeleteMode(false));
//   }

//   btnDeleteGroup.addEventListener('click', () => {
//     if (!deleteMode) toggleDeleteMode(true);
//     else if (selectedGroupsForDelete.size > 0) deleteSelectedGroups();
//     else alert('Tick groups to delete');
//   });

//   document.getElementById('btnCreateGroup').addEventListener('click', openCreateGroupModal);
//   document.getElementById('btnAddNodeToGroup').addEventListener('click', enableAddNodeMode);
//   btnConfirmAddNode.addEventListener('click', confirmAddNodesToGroup);
//   btnCancelAddNode.addEventListener('click', exitAddNodeMode);
//   document.getElementById('btnBack').addEventListener('click', backToManagement);

//   renderGroupList();
// }

// // ------------------------------
// // Render group sidebar
// // ------------------------------
// async function renderGroupList() {
//   console.log('[Sidebar] renderGroupList() start');

//   const ul = document.getElementById('groupList');
//   if (!ul) {
//     console.warn('[Sidebar] groupList element not found');
//     return;
//   }

//   try {
//     console.log('[Sidebar] Fetching groups...');
//     const res = await fetch(`${API_BASE}/api/groups`);
//     if (!res.ok) throw new Error('Failed to fetch groups');

//     const data = await res.json();
//     groups = data.map(g => ({
//       id: g.id,
//       name: g.name,
//       nodes: g.nodes.map(n => ({ id: n, name: n }))
//     }));

//     console.log('[Sidebar] Groups loaded:', groups);
//   } catch (err) {
//     console.error('[Sidebar] Failed to load groups:', err);
//     groups = [];
//   }

//   ul.innerHTML = '';

//   groups.forEach(group => {
//     console.log('[Sidebar] Rendering group:', group.id);

//     const li = document.createElement('li');
//     li.style.marginBottom = '8px';
//     li.style.borderRadius = '6px';
//     li.style.padding = '6px 8px';
//     li.style.cursor = 'pointer';
//     li.style.background = '#f7f8fa';
//     li.style.transition = 'background 0.2s, box-shadow 0.2s';
//     li.dataset.groupId = group.id;

//     li.addEventListener('mouseenter', () => li.style.background = '#e2e6ea');
//     li.addEventListener('mouseleave', () => li.style.background = '#f7f8fa');

//     const title = document.createElement('div');
//     title.style.fontWeight = '600';
//     title.style.display = 'flex';
//     title.style.justifyContent = 'space-between';
//     title.style.alignItems = 'center';

//     // Delete Mode checkbox
//     if (deleteMode) {
//       console.log('[Sidebar] Delete mode ON for group:', group.id);

//       const checkbox = document.createElement('input');
//       checkbox.type = 'checkbox';
//       checkbox.style.marginRight = '8px';
//       checkbox.checked = selectedGroupsForDelete.has(group.id);

//       checkbox.addEventListener('change', () => {
//         if (checkbox.checked) {
//           selectedGroupsForDelete.add(group.id);
//           console.log('[DeleteMode] Selected group:', group.id);
//         } else {
//           selectedGroupsForDelete.delete(group.id);
//           console.log('[DeleteMode] Deselected group:', group.id);
//         }
//       });

//       title.appendChild(checkbox);
//     }

//     // Add Node Mode checkbox (single select)
//     if (addNodeMode) {
//       console.log('[Sidebar] AddNodeMode ON for group:', group.id);

//       const checkbox = document.createElement('input');
//       checkbox.type = 'checkbox';
//       checkbox.style.marginRight = '8px';
//       checkbox.checked = selectedGroupForAdd === group.id;

//       checkbox.addEventListener('change', () => {
//         if (checkbox.checked) {
//           selectedGroupForAdd = group.id;
//           console.log('[AddNodeMode] Group selected:', selectedGroupForAdd);
//         } else {
//           selectedGroupForAdd = null;
//           console.log('[AddNodeMode] Group deselected');
//         }
//         renderGroupList();
//       });

//       if (selectedGroupForAdd && selectedGroupForAdd !== group.id) {
//         checkbox.disabled = true;
//       }

//       title.prepend(checkbox);
//     }

//     const nameSpan = document.createElement('span');
//     nameSpan.textContent = group.name;
//     title.appendChild(nameSpan);

//     title.addEventListener('click', () => {
//       console.log('[Sidebar] Group clicked:', group.id);

//       activeGroupId = group.id;
//       toggleGroupNodes(group.id);

//       console.log('[Sidebar] highlightGroup →', group.id);
//       highlightGroup(
//         map,
//         group.id,
//         group.nodes.map(n => n.id)
//       );
//     });

//     li.appendChild(title);

//     const nodeList = document.createElement('ul');
//     nodeList.id = `nodes-${group.id}`;
//     nodeList.style.listStyle = 'none';
//     nodeList.style.paddingLeft = '15px';
//     nodeList.style.marginTop = '5px';
//     nodeList.style.display = 'none';

//     group.nodes.forEach(node => {
//       console.log('[Sidebar] Rendering node:', node.id);

//       const nodeLi = document.createElement('li');
//       nodeLi.style.display = 'flex';
//       nodeLi.style.justifyContent = 'space-between';
//       nodeLi.style.alignItems = 'center';
//       nodeLi.style.padding = '4px 6px';
//       nodeLi.style.borderRadius = '4px';
//       nodeLi.style.marginBottom = '2px';
//       nodeLi.style.fontSize = '0.95rem';
//       nodeLi.dataset.nodeId = node.id;

//       nodeLi.addEventListener('click', (e) => {
//         e.stopPropagation();
//         console.log('[Sidebar] Node clicked → blinkNode:', node.id);
//         blinkNode(map, node.id, 400, 4); // 400ms interval, 4 times
//       });


//       nodeLi.addEventListener('mouseenter', () => nodeLi.style.background = '#e9ecef');
//       nodeLi.addEventListener('mouseleave', () => nodeLi.style.background = 'transparent');

//       const span = document.createElement('span');
//       span.textContent = node.name;
//       nodeLi.appendChild(span);

//       if (!deleteMode) {
//         const btnX = document.createElement('button');
//         btnX.textContent = '✕';
//         btnX.style.marginLeft = '8px';
//         btnX.style.background = '#ff4d4f';
//         btnX.style.color = '#fff';
//         btnX.style.border = 'none';
//         btnX.style.borderRadius = '3px';
//         btnX.style.padding = '0 6px';
//         btnX.style.cursor = 'pointer';
//         btnX.style.fontSize = '0.85rem';

//         btnX.addEventListener('mouseenter', () => btnX.style.background = '#d9363e');
//         btnX.addEventListener('mouseleave', () => btnX.style.background = '#ff4d4f');

//         btnX.addEventListener('click', (e) => {
//           e.stopPropagation();
//           console.log('[Sidebar] Delete node:', node.id, 'from group:', group.id);
//           deleteNodeFromGroup(group.id, node.id);
//         });

//         nodeLi.appendChild(btnX);
//       }

//       nodeList.appendChild(nodeLi);
//     });

//     li.appendChild(nodeList);
//     ul.appendChild(li);
//   });

//   console.log('[Sidebar] Restoring group highlight');
//   restoreGroupHighlight(map);

//   console.log('[Sidebar] renderGroupList() end');
// }

// // ------------------------------
// // Toggle node list & highlight
// // ------------------------------
// function toggleGroupNodes(groupId) {
//   const nodeList = document.getElementById(`nodes-${groupId}`);
//   if (!nodeList) return;
//   nodeList.style.display = nodeList.style.display === 'none' ? 'block' : 'none';
//   resetNodeHighlight();
//   highlightGroupNodes(groupId);
// }

// // Highlight nodes using feature-state
// function highlightGroupNodes(groupId) {
//   if (!map.getLayer('lantern-circle')) return;
//   const group = groups.find(g => g.id === groupId);
//   if (!group) return;

//   const nodeIds = group.nodes.map(n => n.id);
//   nodeIds.forEach(id => {
//     map.setFeatureState({ source: 'nodes', id }, { highlight: true });
//   });
// }

// // Reset highlights
// function resetNodeHighlight() {
//   if (!map.getLayer('lantern-circle')) return;
//   const source = map.getSource('nodes');
//   if (!source || !source._data || !source._data.features) return;

//   source._data.features.forEach(f => {
//     map.setFeatureState({ source: 'nodes', id: f.properties.id }, { highlight: false });
//   });
// }

// // Node delete with backend
// async function deleteNodeFromGroup(groupId, nodeId) {
//   if (!confirm(`Remove node ${nodeId} from this group?`)) return;

//   try {
//     const res = await fetch(`${API_BASE}/api/groups/${groupId}/nodes/${nodeId}`, { method: 'DELETE' });
//     if (!res.ok) throw new Error(`API failed with status ${res.status}`);

//     const group = groups.find(g => g.id === groupId);
//     if (group) group.nodes = group.nodes.filter(n => n.id !== nodeId);

//     renderGroupList();
//     resetNodeHighlight();
//   } catch (err) {
//     console.error('[DeleteNode] Failed', err);
//     alert('Failed to remove node from group');
//   }
// }

// // ------------------------------
// // Delete Mode
// // ------------------------------
// function toggleDeleteMode(enable = null) {
//   deleteMode = enable !== null ? enable : !deleteMode;

//   const btnDeleteGroup = document.getElementById('btnDeleteGroup');
//   const btnCancelDelete = document.getElementById('btnCancelDelete'); // fixed: use ID

//   if (deleteMode) {
//     btnDeleteGroup.textContent = 'Delete Group';
//     if (btnCancelDelete) btnCancelDelete.style.display = 'inline-block';
//     selectedGroupsForDelete.clear();
//   } else {
//     btnDeleteGroup.textContent = 'Delete Mode';
//     if (btnCancelDelete) btnCancelDelete.style.display = 'none';
//     selectedGroupsForDelete.clear();
//   }

//   renderGroupList();
// }


// // Delete selected groups
// async function deleteSelectedGroups() {
//   if (!selectedGroupsForDelete.size) return;
//   if (!confirm(`Delete ${selectedGroupsForDelete.size} group(s)?`)) return;

//   try {
//     for (const id of selectedGroupsForDelete) {
//       const res = await fetch(`${API_BASE}/api/groups/${id}`, { method: 'DELETE' });
//       if (!res.ok) throw new Error(`Failed to delete group ${id}`);
//     }

//     groups = groups.filter(g => !selectedGroupsForDelete.has(g.id));
//     selectedGroupsForDelete.clear();
//     toggleDeleteMode(false);
//     resetNodeHighlight();
//   } catch (err) {
//     console.error(err);
//     alert('Failed to delete selected groups');
//   }
// }


// // ------------------------------
// // Create Group Modal
// // ------------------------------
// function openCreateGroupModal() {
//   if (!createGroupModal) {
//     createGroupModal = document.createElement('div');
//     createGroupModal.style.position = 'absolute';
//     createGroupModal.style.top = '50px';
//     createGroupModal.style.right = '10px';
//     createGroupModal.style.width = '380px';
//     createGroupModal.style.background = '#fff';
//     createGroupModal.style.borderRadius = '12px';
//     createGroupModal.style.padding = '20px';
//     createGroupModal.style.zIndex = 999;
//     createGroupModal.style.boxShadow = '0 8px 20px rgba(0,0,0,0.2)';
//     createGroupModal.style.display = 'none';
//     createGroupModal.style.fontFamily = 'Arial, sans-serif';
//     createGroupModal.style.color = '#333';
//     createGroupModal.style.transition = 'all 0.2s ease-in-out';

//     createGroupModal.innerHTML = `
//       <h4 style="margin-top:0; margin-bottom:12px; font-weight:600; font-size:18px; color:#111;">
//         Create Group
//       </h4>

//       <input id="newGroupName" placeholder="Group Name"
//         style="width:100%; padding:8px 10px; margin-bottom:4px; border:1px solid #ccc; border-radius:6px; outline:none; transition:0.2s;">

//       <small id="groupNameError"
//         style="color:#d32f2f; display:none; margin-bottom:8px; font-size:12px;">
//         Group name already exists
//       </small>

//       <small style="color:#666; display:block; margin-bottom:12px; font-size:12px;">
//         Group name must be in format e.g. <strong>JRB3-01-A-1</strong>
//       </small>

//       <div style="display:flex; gap:8px; margin-bottom:12px;">
//         <button id="btnSelectNodes"
//           style="flex:1; padding:8px; border:none; border-radius:6px; background:#4CAF50; color:white; cursor:pointer;">
//           Select Nodes
//         </button>
//         <button id="btnClearSelection"
//           style="flex:1; padding:8px; border:none; border-radius:6px; background:#f44336; color:white; cursor:pointer;">
//           Clear
//         </button>
//       </div>

//       <ul id="selectedNodesList"
//         style="list-style:none; padding:0; margin:0 0 12px 0; font-size:14px; color:#444;">
//         <li>(No nodes selected)</li>
//       </ul>

//       <div style="display:flex; justify-content:flex-end; gap:8px;">
//         <button id="btnCancelGroup"
//           style="padding:8px 12px; border:none; border-radius:6px; background:#ddd; cursor:pointer;">
//           Cancel
//         </button>
//         <button id="btnSaveGroupModal"
//           style="padding:8px 12px; border:none; border-radius:6px; background:#007BFF; color:white; cursor:pointer;">
//           Save
//         </button>
//       </div>
//     `;

//     document.getElementById('mapContainer').appendChild(createGroupModal);

//     // Elements
//     const nameInput = document.getElementById('newGroupName');
//     const errorEl = document.getElementById('groupNameError');
//     const saveBtn = document.getElementById('btnSaveGroupModal');

//     // --- Live name uniqueness validation ---
//     nameInput.addEventListener('input', () => {
//       const value = nameInput.value.trim().toLowerCase();

//       if (!value) {
//         errorEl.style.display = 'none';
//         saveBtn.disabled = false;
//         saveBtn.style.opacity = '1';
//         return;
//       }

//       if (existingGroupNames.includes(value)) {
//         errorEl.style.display = 'block';
//         saveBtn.disabled = true;
//         saveBtn.style.opacity = '0.6';
//       } else {
//         errorEl.style.display = 'none';
//         saveBtn.disabled = false;
//         saveBtn.style.opacity = '1';
//       }
//     });

//     // Buttons
//     document.getElementById('btnCancelGroup').addEventListener('click', () => {
//       selectedNodesForNewGroup.clear();
//       updateSelectedNodeList();
//       updateNodeHighlights();
//       disableNodeSelectionMode();
//       createGroupModal.style.display = 'none';
//     });

//     document.getElementById('btnClearSelection').addEventListener('click', () => {
//       selectedNodesForNewGroup.clear();
//       updateSelectedNodeList();
//       updateNodeHighlights();
//       disableNodeSelectionMode();
//     });

//     document.getElementById('btnSelectNodes')
//       .addEventListener('click', enableNodeSelectionMode);

//     document.getElementById('btnSaveGroupModal')
//       .addEventListener('click', saveNewGroup);
//   }

//   // Reset state every time modal opens
//   createGroupModal.style.display = 'block';
//   document.getElementById('newGroupName').value = '';
//   document.getElementById('groupNameError').style.display = 'none';
//   document.getElementById('btnSaveGroupModal').disabled = false;
//   document.getElementById('btnSaveGroupModal').style.opacity = '1';

//   selectedNodesForNewGroup.clear();
//   updateSelectedNodeList();
//   updateNodeHighlights();
//   disableNodeSelectionMode();

//   loadExistingGroupNames();
// }


// // ------------------------------
// // Node Selection Functions
// // ------------------------------
// function enableNodeSelectionMode() {
//   nodeSelectionMode = true;
//   alert('Node selection enabled. Click nodes to select.');
//   console.log('[NodeSelectionMode] ENABLED');

//   map.on('click', 'lantern-circle', (e) => {
//     if (!nodeSelectionMode) return;
//     const nodeId = e.features[0].properties.id;
//     if (!nodeId) return;

//     if (selectedNodesForNewGroup.has(nodeId)) {
//       selectedNodesForNewGroup.delete(nodeId);
//       console.log(`[NodeSelectionMode] DESELECTED ${nodeId}`);
//     } else {
//       selectedNodesForNewGroup.add(nodeId);
//       console.log(`[NodeSelectionMode] SELECTED ${nodeId}`);
//     }

//     updateSelectedNodeList();
//     updateNodeHighlights();
//   });
// }

// function disableNodeSelectionMode() {
//   nodeSelectionMode = false;
//   map.off('click', 'lantern-circle');
//   console.log('[NodeSelectionMode] DISABLED');
// }

// // ------------------------------
// // Update node highlights
// // ------------------------------
// function updateNodeHighlights() {
//   if (!map.getLayer('lantern-circle')) return;
//   const source = map.getSource('nodes');
//   if (!source || !source._data || !source._data.features) return;

//   source._data.features.forEach(f => {
//     map.setFeatureState(
//       { source: 'nodes', id: f.properties.id },
//       { highlight: selectedNodesForNewGroup.has(f.properties.id) }
//     );
//   });
// }

// // ------------------------------
// // Update selected node list
// // ------------------------------
// function updateSelectedNodeList() {
//   const ul = document.getElementById('selectedNodesList');
//   ul.innerHTML = '';
//   if (selectedNodesForNewGroup.size === 0) {
//     ul.innerHTML = '<li>(No nodes selected)</li>';
//     return;
//   }

//   Array.from(selectedNodesForNewGroup).sort().forEach(nodeId => {
//     const li = document.createElement('li');
//     li.style.display = 'flex';
//     li.style.justifyContent = 'space-between';
//     li.style.alignItems = 'center';
//     li.innerHTML = `<span>${nodeId}</span> <button style="margin-left:5px;">❌</button>`;
//     li.querySelector('button').addEventListener('click', () => {
//       selectedNodesForNewGroup.delete(nodeId);
//       updateSelectedNodeList();
//       updateNodeHighlights();
//       console.log(`[NodeSelectionMode] DESELECTED ${nodeId}`);
//     });
//     ul.appendChild(li);
//   });
// }

// // ------------------------------
// // Save new group
// // ------------------------------
// async function saveNewGroup() {
//   const name = document.getElementById('newGroupName').value.trim();
//   if (!name) return alert('Enter a group name');
//   if (selectedNodesForNewGroup.size === 0) return alert('Select at least one node');

//   try {
//     const res = await fetch(`${API_BASE}/api/groups`, {
//       method: 'POST',
//       headers: { 'Content-Type': 'application/json' },
//       body: JSON.stringify({ name, nodes: Array.from(selectedNodesForNewGroup) })
//     });
//     if (!res.ok) throw new Error('Failed to create group');
//     const group = await res.json();

//     groups.push({ id: group.id, name: group.name, nodes: group.nodes.map(n => ({ id: n, name: n })) });
//     console.log('[NodeSelectionMode] New group created', group);
    
    
//     renderGroupList();

//     selectedNodesForNewGroup.clear();
//     createGroupModal.style.display = 'none';
//     updateNodeHighlights();
//     disableNodeSelectionMode();
//   } catch (err) {
//     console.error(err);
//     alert('Failed to save group');
//   }
// }

// async function loadExistingGroupNames() {
//   try {
//     const res = await fetch(`${API_BASE}/api/groups`);
//     const groups = await res.json();

//     existingGroupNames = groups.map(g =>
//       g.name.trim().toLowerCase()
//     );
//   } catch (err) {
//     console.error('[Group] Failed to load group names', err);
//     existingGroupNames = [];
//   }
// }

// // ------------------------------
// // Add Node to Group mode
// // ------------------------------
// function enableAddNodeMode() {
//   addNodeMode = true;
//   selectedGroupForAdd = null;
//   selectedNodesForAdd.clear();

//   document.getElementById('btnConfirmAddNode').style.display = 'inline-block';
//   document.getElementById('btnCancelAddNode').style.display = 'inline-block';

//   console.log('[AddNodeMode] ENABLED');

//   alert('Add Node Mode:\n1) Select ONE group\n2) Select node(s) on map');
//   renderGroupList();
//   enableAddNodeMapSelection();
// }

// function enableAddNodeMapSelection() {
//   map.on('click', 'lantern-circle', (e) => {
//     if (!addNodeMode || !selectedGroupForAdd) {
//       console.log('[AddNodeMode] Click ignored: mode off or no group selected');
//       return;
//     }

//     const nodeId = e.features[0].properties.id;
//     if (!nodeId) return;

//     if (selectedNodesForAdd.has(nodeId)) {
//       selectedNodesForAdd.delete(nodeId);
//       console.log('[AddNodeMode] DESELECTED', nodeId);
//     } else {
//       selectedNodesForAdd.add(nodeId);
//       console.log('[AddNodeMode] SELECTED', nodeId);
//     }

//     console.log('[AddNodeMode] Current selection:', Array.from(selectedNodesForAdd));
//     updateAddNodeHighlights();
//   });
// }

// function updateAddNodeHighlights() {
//   if (!map.getLayer('lantern-circle')) return;
//   const source = map.getSource('nodes');
//   if (!source || !source._data) return;

//   source._data.features.forEach(f => {
//     map.setFeatureState(
//       { source: 'nodes', id: f.properties.id },
//       { highlight: selectedNodesForAdd.has(f.properties.id) }
//     );
//   });
// }

// async function confirmAddNodesToGroup() {
//   console.log('[AddNodeMode] Confirm clicked');
//   console.log('Selected Group:', selectedGroupForAdd);
//   console.log('Selected Nodes:', Array.from(selectedNodesForAdd));

//   if (!selectedGroupForAdd) {
//     alert('Select a group first');
//     return;
//   }

//   if (selectedNodesForAdd.size === 0) {
//     alert('Select at least one node');
//     return;
//   }

//   try {
//     const res = await fetch(
//       `${API_BASE}/api/groups/${selectedGroupForAdd}/nodes`,
//       {
//         method: 'POST',
//         headers: { 'Content-Type': 'application/json' },
//         body: JSON.stringify({ nodes: Array.from(selectedNodesForAdd) })
//       }
//     );

//     console.log('[AddNodeMode] API request sent');

//     if (!res.ok) throw new Error(`API failed: ${res.status}`);

//     const group = groups.find(g => g.id === selectedGroupForAdd);
//     if (group) {
//       Array.from(selectedNodesForAdd).forEach(id => {
//         if (!group.nodes.find(n => n.id === id)) {
//           group.nodes.push({ id, name: id });
//           console.log(`[AddNodeMode] Node added to local state: ${id}`);
//         }
//       });
//     }

//     exitAddNodeMode();
//     alert('Node(s) added to group successfully');
//     console.log('[AddNodeMode] Completed');

//   } catch (err) {
//     console.error('[AddNodeMode] Failed to add nodes', err);
//     alert('Failed to add nodes to group');
//   }
// }

// function exitAddNodeMode() {
//   addNodeMode = false;
//   selectedGroupForAdd = null;
//   selectedNodesForAdd.clear();

//   document.getElementById('btnConfirmAddNode').style.display = 'none';
//   document.getElementById('btnCancelAddNode').style.display = 'none';

//   map.off('click', 'lantern-circle');
//   resetNodeHighlight();
//   renderGroupList();
//   clearGroupHighlight(map);

//   console.log('[AddNodeMode] DISABLED');
// }

// // ------------------------------
// // Back to management
// // ------------------------------
// function backToManagement() {
//   window.location.hash = '#/management';
// }


//====================================================================
// File    : s5-web/assets/js/views/create-group.js
// code by : izat
// Date    : 20026-01-07
//====================================================================


// File: s5-web/assets/js/components/create-group.js
// DROP-IN PATCH (cleaned + hardened):
// - handler references (safe map.on/off)
// - mutually-exclusive modes (delete / create-select / add-node)
// - separate feature-state keys: groupHighlight, createSelect, addSelect (+ selected/flash/blink left untouched)
// - robust ID normalization (BIGINT group IDs + node IDs) across UI logic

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
let nodeToGroupsMap = {};

// Create Group modal selection
let selectedNodesForNewGroup = new Set();
let createGroupModal = null;
let existingGroupNames = [];

// Modes
let deleteMode = false;
let selectedGroupsForDelete = new Set();

// Add Node mode
let addNodeMode = false;
let selectedGroupForAdd = null; // normalized string
let selectedNodesForAdd = new Set();

// Handler references (critical to avoid event leaks)
let onLanternClickCreateSelect = null;
let onLanternClickAddNodes = null;

// Expose time helpers for popups
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// Feature-state keys (do not collide)
const FS = {
  GROUP: 'groupHighlight',
  CREATE: 'createSelect',
  ADD: 'addSelect'
};

// ------------------------------
// Helpers: normalization
// ------------------------------
function normGroupId(id) {
  // BIGINT may arrive as number or string; normalize to string
  if (id === null || id === undefined) return '';
  return String(id).trim();
}
function normNodeId(id) {
  // Node IDs are usually strings; normalize to trimmed uppercase for stable comparisons
  if (id === null || id === undefined) return '';
  return String(id).trim().toUpperCase();
}

// ------------------------------
// Helpers: layer readiness
// ------------------------------
function isLanternLayerReady() {
  return !!(map && map.getLayer('lantern-circle') && map.getSource('nodes'));
}
function requireLanternLayer() {
  if (!isLanternLayerReady()) {
    alert('Map not ready yet. Please wait until nodes are loaded.');
    return false;
  }
  return true;
}

// ------------------------------
// Helpers: feature-state setters
// ------------------------------
function getAllNodeFeatureIdsFromSource() {
  const src = map?.getSource('nodes');
  const data = src?._data;
  const feats = data?.features;
  if (!Array.isArray(feats)) return [];
  // IMPORTANT: This assumes your source supports feature-state id matching by properties.id.
  // If you are using promoteId:'id' OR feature.id, this should still work because id value matches.
  return feats
    .map(f => normNodeId(f?.properties?.id))
    .filter(Boolean);
}

// Helpers normalize node
function normalizeNodeKey(id) {
  if (!id) return null;
  return id.toString().replace(/^0x/i, '').toUpperCase();
}


function setNodeStateKey(nodeId, key, value) {
  if (!map) return;
  const id = normNodeId(nodeId);
  if (!id) return;
  map.setFeatureState({ source: 'nodes', id }, { [key]: !!value });
}

function clearNodeStateKeyForAll(key) {
  if (!requireLanternLayer()) return;
  const ids = getAllNodeFeatureIdsFromSource();
  ids.forEach(id => setNodeStateKey(id, key, false));
}

function applyCreateSelectionStates() {
  if (!requireLanternLayer()) return;
  const ids = getAllNodeFeatureIdsFromSource();
  const selected = new Set(Array.from(selectedNodesForNewGroup).map(normNodeId));

  ids.forEach(id => {
    setNodeStateKey(id, FS.CREATE, selected.has(id));
  });
}

function applyAddSelectionStates() {
  if (!requireLanternLayer()) return;
  const ids = getAllNodeFeatureIdsFromSource();
  const selected = new Set(Array.from(selectedNodesForAdd).map(normNodeId));

  ids.forEach(id => {
    setNodeStateKey(id, FS.ADD, selected.has(id));
  });
}

// If you want to proactively clear create/add states when modes exit:
function clearCreateSelectionStates() {
  if (!map) return;
  clearNodeStateKeyForAll(FS.CREATE);
}
function clearAddSelectionStates() {
  if (!map) return;
  clearNodeStateKeyForAll(FS.ADD);
}

// ------------------------------
// Mutual exclusion: mode management
// ------------------------------
function exitAllModes({ keepDelete = false } = {}) {
  // Turn off create selection handler
  disableCreateNodeSelectionMode({ clear: true });

  // Turn off add-node mode
  exitAddNodeMode({ silent: true });

  // Turn off delete mode unless asked to keep
  if (!keepDelete) toggleDeleteMode(false, { silent: true });
}

function disableCreateNodeSelectionMode({ clear = false } = {}) {
  // remove only the create-select handler (do not touch add handler)
  if (map && onLanternClickCreateSelect) {
    map.off('click', 'lantern-circle', onLanternClickCreateSelect);
  }
  onLanternClickCreateSelect = null;

  if (clear) {
    selectedNodesForNewGroup.clear();
    updateSelectedNodeList();
    clearCreateSelectionStates();
  }
}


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

        <!--<button id="btnAddNodeToGroup" class="btn btn-secondary">Add Node</button>-->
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
    loadParlimenGeoJSONAndSidebar();
    addParlimenLayersIfNeededSafe();
    hidePOIs();

    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();

    installLanternSourcesAndLayers(map);
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(new Set(['LAMP_ON', 'LAMP_OFF', 'LAMP_FAULT', 'LAMP_OFFLINE']));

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
  const btnCancelDelete = document.getElementById('btnCancelDelete');
  const btnConfirmAddNode = document.getElementById('btnConfirmAddNode');
  const btnCancelAddNode = document.getElementById('btnCancelAddNode');

  btnCancelDelete?.addEventListener('click', () => toggleDeleteMode(false));

  btnDeleteGroup.addEventListener('click', () => {
    // mutual exclusion: deleteMode disables create/add selections
    if (!deleteMode) {
      exitAllModes({ keepDelete: true });
      toggleDeleteMode(true);
      return;
    }

    // deleteMode already ON
    if (selectedGroupsForDelete.size > 0) deleteSelectedGroups();
    else alert('Tick groups to delete');
  });

  document.getElementById('btnCreateGroup').addEventListener('click', () => {
    // mutual exclusion: close delete/add
    exitAllModes();
    openCreateGroupModal();
  });
/*
  document.getElementById('btnAddNodeToGroup').addEventListener('click', () => {
    // mutual exclusion: close delete/create
    exitAllModes();
    enableAddNodeMode();
  });
*/
  btnConfirmAddNode.addEventListener('click', confirmAddNodesToGroup);
  btnCancelAddNode.addEventListener('click', () => exitAddNodeMode());

  document.getElementById('btnBack').addEventListener('click', backToManagement);

  renderGroupList();
}


// ------------------------------
// Render group sidebar
// ------------------------------
async function renderGroupList() {
  const ul = document.getElementById('groupList');
  if (!ul) return;

  // Fetch groups
  try {
    const res = await fetch(`${API_BASE}/api/groups`);
    if (!res.ok) throw new Error('Failed to fetch groups');

    const data = await res.json();
    groups = (data || []).map(g => ({
      id: normGroupId(g.id),
      group_id: g.group_id,
      name: g.group_id,
      nodes: (g.nodes || []).map(n => {
        const nid = normNodeId(n);
        return { id: nid, name: nid };
      })
    }));
  } catch (err) {
    console.error('[Sidebar] Failed to load groups:', err);
    groups = [];
  }

  ul.innerHTML = '';

  groups.forEach(group => {
    // --- Group container ---
    const li = document.createElement('li');
    li.style.marginBottom = '8px';
    li.style.borderRadius = '6px';
    li.style.padding = '6px 8px';
    li.style.cursor = 'pointer';
    li.style.background = '#f7f8fa';
    li.style.transition = 'background 0.2s, box-shadow 0.2s';
    li.dataset.groupId = group.id;

    li.addEventListener('mouseenter', () => (li.style.background = '#e2e6ea'));
    li.addEventListener('mouseleave', () => (li.style.background = '#f7f8fa'));

    // --- Group title ---
    const title = document.createElement('div');
    title.style.fontWeight = '600';
    title.style.display = 'flex';
    title.style.justifyContent = 'space-between';
    title.style.alignItems = 'center';

    // --- Delete Mode checkbox ---
    if (deleteMode) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.style.marginRight = '8px';
      checkbox.checked = selectedGroupsForDelete.has(group.id);

      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedGroupsForDelete.add(group.id);
        else selectedGroupsForDelete.delete(group.id);
      });

      title.prepend(checkbox);
    }

    // --- Group name ---
    const nameSpan = document.createElement('span');
    nameSpan.textContent = group.name;
    title.appendChild(nameSpan);

    // --- Add Node button ---
    const btnAddNode = document.createElement('button');
    btnAddNode.textContent = '+ NODE';
    btnAddNode.className = 'btn btn-secondary btn-sm';
    btnAddNode.style.display = 'none'; // hidden initially
    btnAddNode.addEventListener('click', e => {
      e.stopPropagation();
      openAddNodeModal(group.id);
    });
    title.appendChild(btnAddNode);

    li.appendChild(title);

    // --- Node list ---
    const nodeList = document.createElement('ul');
    nodeList.id = `nodes-${group.id}`;
    nodeList.style.listStyle = 'none';
    nodeList.style.paddingLeft = '15px';
    nodeList.style.marginTop = '5px';
    nodeList.style.display = 'none';

    group.nodes.forEach(node => {
      const nodeLi = document.createElement('li');
      nodeLi.style.display = 'flex';
      nodeLi.style.justifyContent = 'space-between';
      nodeLi.style.alignItems = 'center';
      nodeLi.style.padding = '4px 6px';
      nodeLi.style.borderRadius = '4px';
      nodeLi.style.marginBottom = '2px';
      nodeLi.style.fontSize = '0.95rem';
      nodeLi.dataset.nodeId = node.id;

      nodeLi.addEventListener('click', e => {
        e.stopPropagation();
        blinkNode(map, node.id, 400, 4);
      });

      nodeLi.addEventListener('mouseenter', () => {
        if (!nodeLi.classList.contains('node-active')) nodeLi.style.background = '#e9ecef';
      });
      nodeLi.addEventListener('mouseleave', () => {
        if (!nodeLi.classList.contains('node-active')) nodeLi.style.background = 'transparent';
      });

      const span = document.createElement('span');
      span.textContent = node.name;
      nodeLi.appendChild(span);

      // --- Node delete button ---
      if (!deleteMode && !addNodeMode) {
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

        btnX.addEventListener('mouseenter', () => (btnX.style.background = '#d9363e'));
        btnX.addEventListener('mouseleave', () => (btnX.style.background = '#ff4d4f'));
        btnX.addEventListener('click', e => {
          e.stopPropagation();
          deleteNodeFromGroup(group.id, node.id);
        });

        nodeLi.appendChild(btnX);
      }

      nodeList.appendChild(nodeLi);
    });

    li.appendChild(nodeList);

    // --- Toggle node list & show Add Node button ---
    title.addEventListener('click', () => {
      if (deleteMode) return; // don't toggle nodes in delete mode
      const isExpanded = nodeList.style.display === 'block';
      nodeList.style.display = isExpanded ? 'none' : 'block';
      btnAddNode.style.display = isExpanded ? 'none' : 'inline-block';
      highlightGroup(map, group.id, group.nodes.map(n => n.id));
    });

    ul.appendChild(li);
  });

  restoreGroupHighlight(map);
}

// --- Open Add Node Modal ---
function openAddNodeModal(groupId) {
  if (!groupId) return;

  selectedGroupForAdd = groupId;
  enableAddNodeMode();

  // Optional: highlight group in sidebar
  const li = document.querySelector(`[data-group-id='${groupId}']`);
  if (li) li.style.background = '#e2e6ea';
}



// ------------------------------
// Toggle node list
// ------------------------------
function toggleGroupNodes(groupId) {
  const gid = normGroupId(groupId);
  const nodeList = document.getElementById(`nodes-${gid}`);
  if (!nodeList) return;

  nodeList.style.display = nodeList.style.display === 'none' ? 'block' : 'none';

  // No longer using direct "highlightGroupNodes" that writes into generic "highlight".
  // Group highlighting is handled by group-highlights.js, and create/add selection uses separate keys.
}

// ------------------------------
// Node delete with backend
// ------------------------------
async function deleteNodeFromGroup(groupId, nodeId) {
  const gid = normGroupId(groupId);
  const nid = normNodeId(nodeId);

  if (!confirm(`Remove node ${nid} from this group?`)) return;

  try {
    const res = await fetch(`${API_BASE}/api/groups/${gid}/nodes/${encodeURIComponent(nid)}`, {
      method: 'DELETE'
    });
    if (!res.ok) throw new Error(`API failed with status ${res.status}`);

    const group = groups.find(g => g.id === gid);
    if (group) group.nodes = group.nodes.filter(n => n.id !== nid);

    await renderGroupList();
  } catch (err) {
    console.error('[DeleteNode] Failed', err);
    alert('Failed to remove node from group');
  }
}

// ------------------------------
// Delete Mode
// ------------------------------
function toggleDeleteMode(enable = null, opts = {}) {
  deleteMode = enable !== null ? enable : !deleteMode;

  const btnDeleteGroup = document.getElementById('btnDeleteGroup');
  const btnCancelDelete = document.getElementById('btnCancelDelete');

  if (deleteMode) {
    btnDeleteGroup.textContent = 'Delete Group';
    btnCancelDelete && (btnCancelDelete.style.display = 'inline-block');
    selectedGroupsForDelete.clear();

    // Enforce mutual exclusivity
    disableCreateNodeSelectionMode({ clear: true });
    exitAddNodeMode({ silent: true });
    clearCreateSelectionStates();
    clearAddSelectionStates();
  } else {
    btnDeleteGroup.textContent = 'Delete Mode';
    btnCancelDelete && (btnCancelDelete.style.display = 'none');
    selectedGroupsForDelete.clear();
  }

  if (!opts.silent) renderGroupList();
  else renderGroupList();
}

// Delete selected groups
async function deleteSelectedGroups() {
  if (!selectedGroupsForDelete.size) return;
  if (!confirm(`Delete ${selectedGroupsForDelete.size} group(s)?`)) return;

  try {
    for (let id of selectedGroupsForDelete) {
      const numericId = Number(id);
      if (isNaN(numericId)) continue;

      const res = await fetch(`${API_BASE}/api/groups/${numericId}`, { method: 'DELETE' });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Failed to delete group ${numericId}: ${errText}`);
      }
    }

    // remove from local state & UI
    groups = groups.filter(g => !selectedGroupsForDelete.has(g.id));
    selectedGroupsForDelete.clear();
    toggleDeleteMode(false);

    // optionally re-render list
    await renderGroupList();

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

    createGroupModal.innerHTML = `
      <h4 style="margin-top:0; margin-bottom:12px; font-weight:600; font-size:18px; color:#111;">Create Group</h4>

      <input id="newGroupName" placeholder="Group Name"
        style="width:100%; padding:8px 10px; margin-bottom:4px; border:1px solid #ccc; border-radius:6px; outline:none; transition:0.2s;">

      <small id="groupNameError" style="color:#d32f2f; display:none; margin-bottom:8px; font-size:12px;">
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
          style="padding:8px 12px; border:none; border-radius:6px; background:#ddd; cursor:pointer;">Cancel</button>
        <button id="btnSaveGroupModal"
          style="padding:8px 12px; border:none; border-radius:6px; background:#007BFF; color:white; cursor:pointer;">Save</button>
      </div>
    `;

    document.getElementById('mapContainer').appendChild(createGroupModal);

    const nameInput = document.getElementById('newGroupName');
    const errorEl = document.getElementById('groupNameError');
    const saveBtn = document.getElementById('btnSaveGroupModal');

    // Live uniqueness validation
    nameInput.addEventListener('input', () => {
      const value = (nameInput.value || '').trim().toLowerCase();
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

    document.getElementById('btnCancelGroup').addEventListener('click', () => {
      selectedNodesForNewGroup.clear();
      updateSelectedNodeList();
      clearCreateSelectionStates();
      disableCreateNodeSelectionMode({ clear: false });
      createGroupModal.style.display = 'none';
    });

    document.getElementById('btnClearSelection').addEventListener('click', () => {
      selectedNodesForNewGroup.clear();
      updateSelectedNodeList();
      applyCreateSelectionStates();
    });

    document.getElementById('btnSelectNodes').addEventListener('click', enableCreateNodeSelectionMode);
    document.getElementById('btnSaveGroupModal').addEventListener('click', saveNewGroup);
  }

  // Reset modal state on open
  createGroupModal.style.display = 'block';
  document.getElementById('newGroupName').value = '';
  document.getElementById('groupNameError').style.display = 'none';

  const saveBtn = document.getElementById('btnSaveGroupModal');
  saveBtn.disabled = false;
  saveBtn.style.opacity = '1';

  selectedNodesForNewGroup.clear();
  updateSelectedNodeList();
  clearCreateSelectionStates();

  // Ensure exclusivity
  toggleDeleteMode(false, { silent: true });
  exitAddNodeMode({ silent: true });

  loadExistingGroupNames();
}

// ------------------------------
// Create-group selection mode (with handler refs)
// ------------------------------
function enableCreateNodeSelectionMode() {
  if (!requireLanternLayer()) return;

  alert('Node selection enabled. Click nodes to select.');

  // Remove old handler if present
  if (onLanternClickCreateSelect) {
    map.off('click', 'lantern-circle', onLanternClickCreateSelect);
    onLanternClickCreateSelect = null;
  }

  // IMPORTANT: In create-selection mode, disable add-node mode handler
  if (onLanternClickAddNodes) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
    onLanternClickAddNodes = null;
  }

  // Ensure other modes are off
  toggleDeleteMode(false, { silent: true });
  exitAddNodeMode({ silent: true });

  onLanternClickCreateSelect = (e) => {
    const nodeId = normNodeId(e?.features?.[0]?.properties?.id);
    if (!nodeId) return;

    if (selectedNodesForNewGroup.has(nodeId)) selectedNodesForNewGroup.delete(nodeId);
    else selectedNodesForNewGroup.add(nodeId);

    updateSelectedNodeList();
    applyCreateSelectionStates();
  };

  map.on('click', 'lantern-circle', onLanternClickCreateSelect);
}

// ------------------------------
// Update selected node list (modal)
// ------------------------------
function updateSelectedNodeList() {
  const ul = document.getElementById('selectedNodesList');
  if (!ul) return;

  ul.innerHTML = '';
  if (selectedNodesForNewGroup.size === 0) {
    ul.innerHTML = '<li>(No nodes selected)</li>';
    return;
  }

  Array.from(selectedNodesForNewGroup)
    .map(normNodeId)
    .filter(Boolean)
    .sort()
    .forEach(nodeId => {
      const li = document.createElement('li');
      li.style.display = 'flex';
      li.style.justifyContent = 'space-between';
      li.style.alignItems = 'center';
      li.innerHTML = `<span>${nodeId}</span> <button style="margin-left:5px;">❌</button>`;

      li.querySelector('button').addEventListener('click', () => {
        selectedNodesForNewGroup.delete(nodeId);
        updateSelectedNodeList();
        applyCreateSelectionStates();
      });

      ul.appendChild(li);
    });
}

// ------------------------------
// Save new group and auto-update popup
// ------------------------------
async function saveNewGroup() {
  const name = document.getElementById('newGroupName').value.trim();
  if (!name) return alert('Enter a group name');
  if (selectedNodesForNewGroup.size === 0) return alert('Select at least one node');

  try {
    const payloadNodes = Array.from(selectedNodesForNewGroup)
      .map(normNodeId)
      .filter(Boolean);

    const res = await fetch(`${API_BASE}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group_id: name, nodes: payloadNodes }) // <-- fix here
    });

    if (!res.ok) {
      if (res.status === 409) {
        alert('Group already exists');
        return;
      }
      throw new Error(`Failed to create group: HTTP ${res.status}`);
    }

    const group = await res.json();

    groups.push({
      id: normGroupId(group.id),
      group_id: group.group_id,
      name: group.group_id,
      nodes: (group.nodes || []).map(n => {
        const nid = normNodeId(n);
        return { id: nid, name: nid };
      })
    });

    rebuildNodeToGroupMap();
    await renderGroupList();

    selectedNodesForNewGroup.clear();
    createGroupModal.style.display = 'none';
    clearCreateSelectionStates();
    disableCreateNodeSelectionMode({ clear: false });

    console.log(`Group "${name}" saved successfully ✅`);
  } catch (err) {
    console.error('Failed to save group:', err);
    alert('Failed to save group');
  }
}


// Rebuild mapping from node IDs to group names
function rebuildNodeToGroupMap() {
  nodeToGroupsMap = {};

  groups.forEach(group => {
    (group.nodes || []).forEach(n => {
      // Use EUI-64 as key if available
      const key = normalizeNodeKey(n.eui64 || n.id || n); // <-- important
      if (!key) return;

      if (!nodeToGroupsMap[key]) nodeToGroupsMap[key] = [];
      if (!nodeToGroupsMap[key].includes(group.name)) {
        nodeToGroupsMap[key].push(group.name);
      }
    });
  });

  console.log('[GroupMap rebuilt]', nodeToGroupsMap);
}


async function loadExistingGroupNames() {
  try {
    const res = await fetch(`${API_BASE}/api/groups`);
    const list = await res.json();
    existingGroupNames = (list || []).map(g => (g.name || '').trim().toLowerCase());
  } catch (err) {
    console.error('[Group] Failed to load group names', err);
    existingGroupNames = [];
  }
}

// ------------------------------
// Add Node to Group mode (with handler refs)
// ------------------------------
function enableAddNodeMode() {
  if (!requireLanternLayer()) return;

  addNodeMode = true;
  selectedGroupForAdd = null;
  selectedNodesForAdd.clear();

  document.getElementById('btnConfirmAddNode').style.display = 'inline-block';
  document.getElementById('btnCancelAddNode').style.display = 'inline-block';

  // Mutual exclusion: disable create selection + delete mode
  disableCreateNodeSelectionMode({ clear: true });
  toggleDeleteMode(false, { silent: true });
  clearCreateSelectionStates();

  alert('Add Node Mode:\n1) Select ONE group\n2) Select node(s) on map');
  renderGroupList();
  enableAddNodeMapSelection();
}

function enableAddNodeMapSelection() {
  if (!requireLanternLayer()) return;

  // Remove old handler if present
  if (onLanternClickAddNodes) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
    onLanternClickAddNodes = null;
  }

  // Ensure create handler is removed
  if (onLanternClickCreateSelect) {
    map.off('click', 'lantern-circle', onLanternClickCreateSelect);
    onLanternClickCreateSelect = null;
  }

  onLanternClickAddNodes = (e) => {
    if (!addNodeMode || !selectedGroupForAdd) return;

    const nodeId = normNodeId(e?.features?.[0]?.properties?.id);
    if (!nodeId) return;

    if (selectedNodesForAdd.has(nodeId)) selectedNodesForAdd.delete(nodeId);
    else selectedNodesForAdd.add(nodeId);

    applyAddSelectionStates();
  };

  map.on('click', 'lantern-circle', onLanternClickAddNodes);
}

async function confirmAddNodesToGroup() {
  const gid = normGroupId(selectedGroupForAdd);
  const nodes = Array.from(selectedNodesForAdd).map(normNodeId).filter(Boolean);

  if (!gid) return alert('Select a group first');
  if (nodes.length === 0) return alert('Select at least one node');

  try {
    const res = await fetch(`${API_BASE}/api/groups/${encodeURIComponent(gid)}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes })
    });

    if (!res.ok) throw new Error(`API failed: ${res.status}`);

    const group = groups.find(g => g.id === gid);
    if (group) {
      nodes.forEach(id => {
        if (!group.nodes.find(n => n.id === id)) group.nodes.push({ id, name: id });
      });
    }

    exitAddNodeMode();
    alert('Node(s) added to group successfully');
  } catch (err) {
    console.error('[AddNodeMode] Failed to add nodes', err);
    alert('Failed to add nodes to group');
  }
}

function exitAddNodeMode({ silent = false } = {}) {
  addNodeMode = false;
  selectedGroupForAdd = null;
  selectedNodesForAdd.clear();

  document.getElementById('btnConfirmAddNode') && (document.getElementById('btnConfirmAddNode').style.display = 'none');
  document.getElementById('btnCancelAddNode') && (document.getElementById('btnCancelAddNode').style.display = 'none');

  // Remove only add handler
  if (map && onLanternClickAddNodes) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
  }
  onLanternClickAddNodes = null;

  clearAddSelectionStates();

  // Do not clear group highlight entirely unless you want to; keep existing behavior:
  clearGroupHighlight(map);

  if (!silent) renderGroupList();
  else renderGroupList();
}

// ------------------------------
// Back to management
// ------------------------------
function backToManagement() {
  // Clean up modes before leaving
  exitAllModes();
  window.location.hash = '#/management';
}
