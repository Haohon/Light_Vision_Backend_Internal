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
//====================================================================
// File    : s5-web/assets/js/views/create-group.js
// FIXED VERSION - Parliament filtering, highlighting, and UI improvements
// Date    : 2026-01-29
//====================================================================

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts,
  nodesGeoJSON,
  nodesById,
  otbrGeoJSON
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
  loadParlimenGeoJSONAndSidebar,
  populateParlimenList,
  refreshNetworkHeatmapSource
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
let addNodeModal = null;
let selectedGroupForAdd = null; // { id: numeric, group_id: string }
let selectedNodesForAdd = new Set();

// Handler references
let onLanternClickCreateSelect = null;
let onLanternClickAddNodes = null;

// Active parliament for filtering
let activeParliament = null;
let parlimenGroupsMap = {};
let parlimenNodesMap = {};
let parlimenOtbrMap = {};
let createGroupParlimenData = null;
let createGroupDeviceRows = [];
let createGroupOtbrRows = [];
let createGroupRows = [];
let pendingCreateGroupParliament = null;

/*
 * Create Group marker filtering state.
 * Important: an empty Set is interpreted by shared map-heartbeat helpers as
 * "no filter". Therefore, when a selected Parlimen has zero nodes/OTBRs we
 * insert a sentinel value so the filter becomes an intentional hard-deny.
 */
const CREATE_GROUP_EMPTY_NODE_SENTINEL = '__CREATE_GROUP_EMPTY_NODE_SELECTION__';
const CREATE_GROUP_EMPTY_OTBR_SENTINEL = '__CREATE_GROUP_EMPTY_OTBR_SELECTION__';
let createGroupSelectionSeq = 0;

function isCreateGroupSelectionCurrent(seq, parliamentName) {
  return (
    seq === createGroupSelectionSeq &&
    normalizeParlimenName(activeParliament || '') === normalizeParlimenName(parliamentName || '')
  );
}

// Track currently open group
let currentlyOpenGroupId = null;

// Expose time helpers for popups
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// Feature-state keys
const FS = {
  GROUP: 'groupHighlight',
  CREATE: 'createSelect',
  ADD: 'addSelect'
};

// ------------------------------
// Helpers: normalization
// ------------------------------
function normGroupId(id) {
  if (id === null || id === undefined) return '';
  return String(id).trim();
}

function normNodeId(id) {
  if (id === null || id === undefined) return '';
  return String(id).trim().toUpperCase();
}

function normalizeNodeKey(id) {
  if (!id) return null;
  return id.toString().replace(/^0x/i, '').toUpperCase();
}

function normalizeParlimenName(value) {
  const text = String(value || '').trim();
  if (!text) return 'Unknown';
  return text.toUpperCase();
}

function displayParlimenName(value) {
  const text = String(value || '').trim();
  return text || 'Unknown';
}

function findCaseInsensitiveKey(obj, keyName) {
  const target = normalizeParlimenName(keyName);
  return Object.keys(obj || {}).find(k => normalizeParlimenName(k) === target) || null;
}

function getParlimenNameFromFeature(feature) {
  return displayParlimenName(
    feature?.properties?.Parliament ||
    feature?.properties?.PARLIMEN ||
    feature?.properties?.parlimen ||
    feature?.properties?.name
  );
}

function getDeviceIdentityKeys(device = {}) {
  const keys = [
    device.eui64,
    device.node_id,
    device.id,
    device.lantern_id,
  ]
    .map(normNodeId)
    .filter(Boolean);

  return [...new Set(keys)];
}

function getDevicePrimaryId(device = {}) {
  return normNodeId(device.eui64) || normNodeId(device.node_id) || normNodeId(device.id);
}

function isNodeOtbrRow(row = {}) {
  const type = String(row.otbr_type || row.node_class || row.mode || '').trim().toUpperCase().replace(/-/g, '_');
  return (
    type === 'NODE_OTBR' ||
    type === 'NODE_OTBR_GATEWAY' ||
    type === 'NODE_OTBR_MQTT' ||
    type === 'OTBR_GATEWAY' ||
    type === 'GATEWAY'
  );
}

function getOtbrIdentityKeys(otbr = {}) {
  return [
    otbr.otbr_id,
    otbr.id,
    otbr.eui64,
    otbr.node_id,
    otbr.lantern_id,
  ]
    .map(normNodeId)
    .filter(Boolean);
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function buildCreateGroupIndexes({ otbrData = [], devicesData = [], groupsData = [] } = {}) {
  createGroupOtbrRows = safeArray(otbrData);
  createGroupDeviceRows = safeArray(devicesData);
  createGroupRows = safeArray(groupsData);

  const otbrParlimenById = {};
  parlimenOtbrMap = {};

  createGroupOtbrRows.forEach(o => {
    const id = String(o?.otbr_id || o?.id || '').trim();
    if (!id) return;

    const parliament = displayParlimenName(o?.parlimen || o?.parliament || o?.Parliament || 'Unknown');
    otbrParlimenById[id] = parliament;

    if (!parlimenOtbrMap[parliament]) parlimenOtbrMap[parliament] = [];
    const otbrInfo = {
      id,
      otbr_id: id,
      eui64: normNodeId(o?.eui64) || null,
      node_id: normNodeId(o?.node_id) || null,
      lantern_id: normNodeId(o?.lantern_id) || null,
      group_id: o?.group_id || null,
      parlimen: parliament,
      otbr_type: o?.otbr_type || o?.node_class || 'NODE_OTBR',
      is_node_otbr: isNodeOtbrRow(o),
      keys: getOtbrIdentityKeys(o),
    };

    parlimenOtbrMap[parliament].push(otbrInfo);
  });

  Object.keys(parlimenOtbrMap).forEach(parliament => {
    const seen = new Set();
    parlimenOtbrMap[parliament] = parlimenOtbrMap[parliament].filter(otbr => {
      const key = otbr.otbr_id || otbr.eui64 || otbr.id;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

  const deviceByKey = new Map();
  parlimenNodesMap = {};

  createGroupOtbrRows
    .filter(isNodeOtbrRow)
    .forEach(otbr => {
      const primaryId = normNodeId(otbr?.eui64) || normNodeId(otbr?.node_id) || normNodeId(otbr?.otbr_id);
      if (!primaryId) return;

      const parliament = displayParlimenName(otbr?.parlimen || otbr?.parliament || otbr?.Parliament || 'Unknown');
      const nodeInfo = {
        id: primaryId,
        name: normNodeId(otbr?.node_id) || primaryId,
        eui64: normNodeId(otbr?.eui64) || primaryId,
        node_id: normNodeId(otbr?.node_id) || primaryId,
        otbr_id: String(otbr?.otbr_id || '').trim() || null,
        group_id: otbr?.group_id || null,
        parlimen: parliament,
        node_class: 'NODE_OTBR',
        is_node_otbr: true,
        keys: getOtbrIdentityKeys(otbr),
      };

      nodeInfo.keys.forEach(key => deviceByKey.set(key, nodeInfo));
    });

  createGroupDeviceRows.forEach(device => {
    const primaryId = getDevicePrimaryId(device);
    if (!primaryId) return;

    const parentOtbrId = String(device?.otbr_id || '').trim();
    const parliament = displayParlimenName(
      device?.parlimen ||
      device?.parliament ||
      device?.Parliament ||
      otbrParlimenById[parentOtbrId] ||
      'Unknown'
    );

    const nodeInfo = {
      id: primaryId,
      name: normNodeId(device?.node_id) || primaryId,
      eui64: normNodeId(device?.eui64) || primaryId,
      node_id: normNodeId(device?.node_id) || null,
      otbr_id: parentOtbrId || null,
      parlimen: parliament,
      keys: getDeviceIdentityKeys(device),
    };

    nodeInfo.keys.forEach(key => deviceByKey.set(key, nodeInfo));

    if (!parlimenNodesMap[parliament]) parlimenNodesMap[parliament] = [];
    parlimenNodesMap[parliament].push(nodeInfo);
  });

  Object.keys(parlimenNodesMap).forEach(parliament => {
    const seen = new Set();
    parlimenNodesMap[parliament] = parlimenNodesMap[parliament].filter(node => {
      const key = node.eui64 || node.id;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

  parlimenGroupsMap = {};
  createGroupRows.forEach(group => {
    const rawNodes = safeArray(group?.nodes).map(normNodeId).filter(Boolean);
    const nodesWithInfo = rawNodes.map(nodeKey => {
      const found = deviceByKey.get(nodeKey);
      return found || { id: nodeKey, name: nodeKey, eui64: nodeKey, keys: [nodeKey], parlimen: 'Unknown' };
    });

    const firstKnownNode = nodesWithInfo.find(n => n?.parlimen && n.parlimen !== 'Unknown');
    const parliament = displayParlimenName(firstKnownNode?.parlimen || 'Unknown');

    if (!parlimenGroupsMap[parliament]) parlimenGroupsMap[parliament] = [];
    parlimenGroupsMap[parliament].push({
      id: group?.id || group?.group_id,
      group_id: group?.group_id || group?.name || String(group?.id || ''),
      name: group?.name || group?.group_id || String(group?.id || ''),
      nodes: nodesWithInfo,
    });
  });

  createGroupOtbrRows
    .filter(otbr => isNodeOtbrRow(otbr) && otbr?.group_id)
    .forEach(otbr => {
      const parliament = displayParlimenName(otbr?.parlimen || otbr?.parliament || otbr?.Parliament || 'Unknown');
      const groupId = String(otbr.group_id || '').trim();
      if (!groupId) return;

      if (!parlimenGroupsMap[parliament]) parlimenGroupsMap[parliament] = [];

      let group = parlimenGroupsMap[parliament].find(g => String(g.group_id || '').trim() === groupId);
      if (!group) {
        group = { id: groupId, group_id: groupId, name: groupId, nodes: [] };
        parlimenGroupsMap[parliament].push(group);
      }

      const primaryId = normNodeId(otbr?.eui64) || normNodeId(otbr?.otbr_id);
      if (!primaryId || group.nodes.some(node => normNodeId(node?.id || node?.eui64) === primaryId)) return;

      group.nodes.push({
        id: primaryId,
        name: normNodeId(otbr?.node_id) || primaryId,
        eui64: normNodeId(otbr?.eui64) || primaryId,
        node_id: normNodeId(otbr?.node_id) || primaryId,
        otbr_id: String(otbr?.otbr_id || '').trim() || null,
        group_id: groupId,
        parlimen: parliament,
        node_class: 'NODE_OTBR',
        is_node_otbr: true,
        keys: getOtbrIdentityKeys(otbr),
      });
    });

  console.log('[CreateGroup] Indexes built', {
    parlimenGroups: Object.fromEntries(Object.entries(parlimenGroupsMap).map(([k, v]) => [k, v.length])),
    parlimenNodes: Object.fromEntries(Object.entries(parlimenNodesMap).map(([k, v]) => [k, v.length])),
    parlimenOtbrs: Object.fromEntries(Object.entries(parlimenOtbrMap).map(([k, v]) => [k, v.length])),
  });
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
  return feats
    .map(f => normNodeId(f?.properties?.id))
    .filter(Boolean);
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
  disableCreateNodeSelectionMode({ clear: true });
  exitAddNodeMode({ silent: true });
  if (!keepDelete) toggleDeleteMode(false, { silent: true });
}

function disableCreateNodeSelectionMode({ clear = false } = {}) {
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
    <div id="parliamentSidebar" class="create-group-parliament-sidebar">
      <h3>PARLIAMENT <br> KUALA LUMPUR</h3>
      <ul id="treeParlimen" style="list-style:none;padding:0;"></ul>
    </div>

    <div id="groupSidebar" class="groupsidebar">
      <ul id="groupList" style="list-style:none;padding:15px;"></ul>
    </div>

    <div style="flex:1;display:flex;flex-direction:column;">
      <div id="mapToolbar" class="map-toolbar">
        <button id="btnCreateGroup" class="btn btn-primary">Create Group</button>
        <button id="btnDeleteGroup" class="btn btn-danger" style="display:none;">Delete Mode</button>
        <button id="btnBack" class="btn btn-outline" style="background:#265d73; color:#fff; border:none; border-radius:6px; padding:6px 12px; cursor:pointer;">← Back to Management</button>
      </div>

      <div id="mapContainer" style="flex:1;position:relative;">
        <div id="map" style="width:100%;height:100%;"></div>
      </div>
    </div>
  </div>
  `;
}
viewCreateGroup.afterRender = () => {
  bindCreateGroupParlimenEventBridge();
  primeCreateGroupParlimenSidebar();
  initMap();
  bindUI();
};


// ------------------------------
// Create-group Parlimen bootstrap + event bridge
// ------------------------------
async function primeCreateGroupParlimenSidebar() {
  const ul = document.getElementById('treeParlimen');
  if (!ul) return;

  ul.style.display = 'block';
  ul.innerHTML = '<li class="parlimen-item" style="cursor:default;opacity:.75;">Loading Parlimen...</li>';

  try {
    const res = await fetch('/assets/data/geojson/kuala-lumpur-parlimen.geojson', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!data || !Array.isArray(data.features)) throw new Error('Invalid Parlimen GeoJSON');

    data.features = data.features.map((f, i) => ({ ...f, id: f.id ?? i }));
    createGroupParlimenData = data;
    populateParlimenList(data);
    console.log('[CreateGroup] Parlimen sidebar primed independently:', data.features.length);
  } catch (err) {
    console.error('[CreateGroup] Failed to prime Parlimen sidebar:', err);
    ul.innerHTML = '<li class="parlimen-item" style="cursor:default;opacity:.75;">Failed to load Parlimen list</li>';
  }
}

function bindCreateGroupParlimenEventBridge() {
  if (window.__s5CreateGroupParlimenHandler) {
    window.removeEventListener('s5:parlimen-selected', window.__s5CreateGroupParlimenHandler);
  }

  window.__s5CreateGroupParlimenHandler = async (event) => {
    const name = event?.detail?.name;
    if (!document.getElementById('treeParlimen')) return;
    if (!name) return;

    await selectCreateGroupParliament(name, event?.detail || {});
  };

  window.addEventListener('s5:parlimen-selected', window.__s5CreateGroupParlimenHandler);
}

function setCreateGroupParlimenActive(parliamentName) {
  const ulParliament = document.getElementById('treeParlimen');
  if (!ulParliament) return;

  ulParliament.querySelectorAll('.parlimen-item').forEach(item => {
    const itemName = item.dataset.parlimen || item.textContent;
    const active = normalizeParlimenName(itemName) === normalizeParlimenName(parliamentName);
    item.classList.toggle('active', active);
    item.classList.toggle('selected', active);
  });
}

function renderCreateGroupGroups(groupsForParliament = []) {
  const ul = document.getElementById('groupList');
  if (!ul) return;

  ul.innerHTML = '';

  if (!groupsForParliament.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No groups yet for this Parlimen';
    empty.style.cssText = 'cursor:default;opacity:.75;background:#fff;';
    ul.appendChild(empty);
    return;
  }

  groupsForParliament.forEach(group => {
    ul.appendChild(createGroupElement(group));
  });

  restoreGroupHighlight(map);
}

function clearCreateGroupVisibleNodeMarkers(reason = 'parlimen-switch') {
  /*
   * Create Group must show exactly one Parlimen at a time.
   * When the operator selects a different Parlimen, clear the rendered node
   * source and the in-memory node index before loading the new Parlimen nodes.
   * This prevents markers from the previous Parlimen from staying visible while
   * /api/devices/nodes_locations and heartbeat cache reload.
   */
  try {
    selectedNodesForNewGroup.clear();
    selectedNodesForAdd.clear();
    selectedGroupForAdd = null;
    currentlyOpenGroupId = null;

    updateSelectedNodeList();

    nodesById.clear();
    nodesGeoJSON.features = [];
    otbrGeoJSON.features = [];

    if (map?.getSource?.('nodes')) {
      map.getSource('nodes').setData(nodesGeoJSON);
    }

    if (map?.getSource?.('otbrs')) {
      map.getSource('otbrs').setData(otbrGeoJSON);
    }

    // The network heatmap source is derived from nodesGeoJSON + otbrGeoJSON.
    // If we do not refresh it here, old Parlimen markers can stay visible even
    // after the base nodes source has already been cleared.
    refreshNetworkHeatmapSource();

    // Clear any visual feature-state left by group/create/add selection modes.
    clearGroupHighlight(map);
    refreshLegendCounts();

    console.log('[CreateGroup] Cleared visible node markers', { reason });
  } catch (err) {
    console.warn('[CreateGroup] Failed to clear visible node markers:', err);
  }
}

async function selectCreateGroupParliament(parliamentName, detail = {}) {
  const clickedParliament = displayParlimenName(parliamentName);
  if (!clickedParliament || clickedParliament === 'Unknown') return;

  const groupSidebar = document.getElementById('groupSidebar');
  const ulParliament = document.getElementById('treeParlimen');

  if (!groupSidebar || !ulParliament) return;

  console.log('[CreateGroup] Parliament selected:', clickedParliament, detail);

  // If the map/indexes are still loading, remember the user selection and apply it after init.
  if (!map || !map.getSource || !map.getSource('nodes')) {
    pendingCreateGroupParliament = clickedParliament;
    setCreateGroupParlimenActive(clickedParliament);
    return;
  }

  const previousParliament = activeParliament;
  const isDifferentParliament =
    previousParliament &&
    normalizeParlimenName(previousParliament) !== normalizeParlimenName(clickedParliament);

  activeParliament = clickedParliament;
  const selectionSeq = ++createGroupSelectionSeq;
  setCreateGroupParlimenActive(clickedParliament);

  if (isDifferentParliament) {
    clearCreateGroupVisibleNodeMarkers(`parlimen-switch:${previousParliament}->${clickedParliament}`);
  } else if (!previousParliament) {
    clearCreateGroupVisibleNodeMarkers(`parlimen-initial:${clickedParliament}`);
  }

  const titleEl = document.getElementById('groupSidebarTitle');
  if (titleEl) {
    titleEl.textContent = `GROUP LIST [${clickedParliament}]`;
  }

  groupSidebar.style.display = 'block';

  const matchingKey = findCaseInsensitiveKey(parlimenGroupsMap, clickedParliament);
  const nodeKey = findCaseInsensitiveKey(parlimenNodesMap, clickedParliament);
  const otbrKey = findCaseInsensitiveKey(parlimenOtbrMap, clickedParliament);
  const parliamentGroups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
  const parliamentNodes = nodeKey ? (parlimenNodesMap[nodeKey] || []) : [];
  const parliamentOtbrs = otbrKey ? (parlimenOtbrMap[otbrKey] || []) : [];

  console.log('[CreateGroup] Parliament data:', {
    parliament: clickedParliament,
    groupKey: matchingKey,
    nodeKey,
    otbrKey,
    groups: parliamentGroups.length,
    nodes: parliamentNodes.length,
    otbrs: parliamentOtbrs.length,
  });

  renderCreateGroupGroups(parliamentGroups);
  await loadNodesForParliament(clickedParliament, selectionSeq);
}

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
    console.log('[InitMap] Map loaded — waiting for Parlimen + node indexes');

    createGroupParlimenData = await loadParlimenGeoJSONAndSidebar();
    addParlimenLayersIfNeededSafe();
    hidePOIs();

    let otbrData = [], devicesData = [], groupsData = [];
    try {
      const [otbrRes, deviceRes, groupRes] = await Promise.all([
        fetch(`${API_BASE}/api/otbr`, { cache: 'no-store' }),
        fetch(`${API_BASE}/api/devices/nodes_locations`, { cache: 'no-store' }),
        fetch(`${API_BASE}/api/groups`, { cache: 'no-store' })
      ]);

      otbrData = otbrRes.ok ? await otbrRes.json() : [];
      devicesData = deviceRes.ok ? await deviceRes.json() : [];
      groupsData = groupRes.ok ? await groupRes.json() : [];
    } catch (err) {
      console.warn('[InitMap] Fetch failed, create-group indexes will be empty', err);
    }

    buildCreateGroupIndexes({ otbrData, devicesData, groupsData });
    initParliamentGroupsFromAPI();

    if (pendingCreateGroupParliament) {
      const pending = pendingCreateGroupParliament;
      pendingCreateGroupParliament = null;
      await selectCreateGroupParliament(pending, { source: 'pending-after-map-load' });
    }

    // No Parlimen selected yet. Keep node source empty until operator selects a Parlimen.
    window.currentParliamentName = '';
    window.currentParliamentNodes = new Set();
    window.currentParliamentOtbrIds = new Set();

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
// 🆕 Load Nodes On-Demand for Parliament
// ------------------------------
async function loadNodesForParliament(parliamentName, selectionSeq = createGroupSelectionSeq) {
  console.log('[Map] Loading nodes for parliament:', parliamentName, { selectionSeq });

  if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) {
    console.log('[Map] Skipped stale Parliament node load before start', { parliamentName, selectionSeq, activeParliament, currentSeq: createGroupSelectionSeq });
    return;
  }

  const matchingNodeKey = findCaseInsensitiveKey(parlimenNodesMap, parliamentName);
  const matchingGroupKey = findCaseInsensitiveKey(parlimenGroupsMap, parliamentName);
  const matchingOtbrKey = findCaseInsensitiveKey(parlimenOtbrMap, parliamentName);
  const nodes = matchingNodeKey ? (parlimenNodesMap[matchingNodeKey] || []) : [];
  const otbrs = matchingOtbrKey ? (parlimenOtbrMap[matchingOtbrKey] || []) : [];

  const allowedNodeKeys = new Set();

  // Node-FTD markers.
  nodes.forEach(node => {
    (node.keys || []).forEach(key => {
      const normalized = normNodeId(key);
      if (normalized) allowedNodeKeys.add(normalized);
    });
    [node.id, node.eui64, node.node_id].forEach(key => {
      const normalized = normNodeId(key);
      if (normalized) allowedNodeKeys.add(normalized);
    });
  });

  const allowedOtbrIds = new Set();

  // Node-OTBR markers. In Lantern/Create-Group view, NODE_OTBR is rendered in
  // the normal `nodes` source, not only in the `otbrs` gateway source. Therefore
  // its EUI64/OTBR ID must also be present in currentParliamentNodes.
  otbrs.forEach(otbr => {
    (otbr.keys || []).forEach(key => {
      const normalized = normNodeId(key);
      if (normalized) allowedNodeKeys.add(normalized);
    });

    [otbr.otbr_id, otbr.id].forEach(key => {
      const normalized = String(key || '').trim();
      if (normalized) allowedOtbrIds.add(normalized);
    });
  });

  nodes.forEach(node => {
    const normalized = String(node.otbr_id || '').trim();
    if (normalized) allowedOtbrIds.add(normalized);
  });

  if (allowedNodeKeys.size === 0) {
    allowedNodeKeys.add(`${CREATE_GROUP_EMPTY_NODE_SENTINEL}:${normalizeParlimenName(parliamentName)}`);
  }

  if (allowedOtbrIds.size === 0) {
    allowedOtbrIds.add(`${CREATE_GROUP_EMPTY_OTBR_SENTINEL}:${normalizeParlimenName(parliamentName)}`);
  }

  window.currentParliamentName = displayParlimenName(parliamentName);
  window.currentParliamentNodes = allowedNodeKeys;
  window.currentParliamentOtbrIds = allowedOtbrIds;

  console.log('[Map] Parliament node filter prepared:', {
    parliament: parliamentName,
    nodes: nodes.length,
    allowedNodeKeys: allowedNodeKeys.size,
    allowedOtbrIds: allowedOtbrIds.size,
    groups: matchingGroupKey ? (parlimenGroupsMap[matchingGroupKey] || []).length : 0,
    otbrs: otbrs.length,
  });

  try {
    clearCreateGroupVisibleNodeMarkers(`load-nodes:${parliamentName}`);

    if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;
    await loadInitialNodes();

    if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;
    hydrateLocalHeartbeatCache();

    if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;
    await loadHeartbeatCache();

    if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;
    await loadOtbr();

    if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;
    refreshLegendCounts();
    console.log('[Map] ✅ Nodes loaded for parliament:', parliamentName);
  } catch (err) {
    console.error('[Map] ❌ Failed to load node data:', err);
    return;
  }

  if (!isCreateGroupSelectionCurrent(selectionSeq, parliamentName)) return;

  const feature = createGroupParlimenData?.features?.find(f =>
    normalizeParlimenName(getParlimenNameFromFeature(f)) === normalizeParlimenName(parliamentName)
  );

  if (feature) {
    try {
      let coords = feature.geometry?.coordinates;
      if (feature.geometry?.type === 'MultiPolygon') coords = coords?.[0]?.[0];
      else if (feature.geometry?.type === 'Polygon') coords = coords?.[0];

      if (Array.isArray(coords) && coords.length) {
        const bounds = coords.reduce(
          (b, c) => b.extend([c[0], c[1]]),
          new mapboxgl.LngLatBounds([coords[0][0], coords[0][1]], [coords[0][0], coords[0][1]])
        );
        map.fitBounds(bounds, { padding: 40, duration: 800 });
      }
    } catch (err) {
      console.warn('[Map] Could not fly to parliament bounds:', err);
    }
  } else {
    console.warn('[Map] Parliament feature not found:', parliamentName);
  }
}
// ------------------------------
// Bind toolbar buttons
// ------------------------------
function bindUI() {
  const btnDeleteGroup = document.getElementById('btnDeleteGroup');
  const btnCancelDelete = document.getElementById('btnCancelDelete');

  btnCancelDelete?.addEventListener('click', () => toggleDeleteMode(false));

  btnDeleteGroup?.addEventListener('click', () => {
    if (!deleteMode) {
      exitAllModes({ keepDelete: true });
      toggleDeleteMode(true);
      return;
    }

    if (selectedGroupsForDelete.size > 0) deleteSelectedGroups();
    else alert('Tick groups to delete');
  });

  document.getElementById('btnCreateGroup')?.addEventListener('click', () => {
    exitAllModes();
    openCreateGroupModal();
  });

  document.getElementById('btnBack')?.addEventListener('click', backToManagement);
}

// ------------------------------
// ✅ FIXED: Add Node Modal (uses numeric ID for API)
// ------------------------------
function openAddNodeModalForExistingGroup(group) {
  console.log('[AddNodeModal] 🔵 Opening for group:', group);
  
  if (!requireLanternLayer()) return;

  exitAllModes();

  selectedGroupForAdd = {
    id: group.id,
    group_id: group.group_id || group.name
  };
  selectedNodesForAdd.clear();

  if (!addNodeModal) {
    addNodeModal = document.createElement('div');
    addNodeModal.style.cssText = `
      position: absolute;
      top: 50px;
      right: 10px;
      width: 380px;
      background: rgba(255,255,255,0.98);
      border: 1px solid #dcdcdc;
      border-radius: 12px;
      padding: 20px;
      z-index: 999;
      box-shadow: 0 8px 20px rgba(0,0,0,0.3);
      display: none;
      font-family: Arial, sans-serif;
      color: #333;
    `;

    addNodeModal.innerHTML = `
      <h4 style="margin-top:0; margin-bottom:12px; font-weight:600; font-size:18px; color:#111;">
        Add Nodes to Group: <span id="addNodeModalGroupId" style="color:#007BFF;"></span>
      </h4>
      
      <div style="margin-bottom:12px; padding:8px; background:#f0f4ff; border-radius:4px; font-size:13px;">
        Click nodes on the map to select them
      </div>

      <ul id="addNodeSelectedList"
        style="list-style:none; padding:8px; margin:0 0 12px 0; font-size:14px; color:#444; 
               background:#f9f9f9; border-radius:4px; min-height:60px; max-height:200px; overflow-y:auto;">
        <li style="color:#999;">(No nodes selected)</li>
      </ul>

      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button id="btnCancelAddNodeModal"
          style="padding:8px 16px; border:none; border-radius:6px; background:#ddd; cursor:pointer; font-weight:600;">
          Cancel
        </button>
        <button id="btnConfirmAddNodeModal"
          style="padding:8px 16px; border:none; border-radius:6px; background:#27ae60; color:white; cursor:pointer; font-weight:600;">
          Add to Group
        </button>
      </div>
    `;

    document.getElementById('mapContainer').appendChild(addNodeModal);

    document.getElementById('btnCancelAddNodeModal').onclick = closeAddNodeModal;
    document.getElementById('btnConfirmAddNodeModal').onclick = confirmAddNodesToGroup;
  }

  const titleEl = document.getElementById('addNodeModalGroupId');
  if (titleEl) titleEl.textContent = selectedGroupForAdd.group_id;

  updateAddNodeSelectedList();
  clearAddSelectionStates();
  addNodeModal.style.display = 'block';

  enableAddNodeMapSelection();
}

function closeAddNodeModal() {
  console.log('[AddNodeModal] 🔴 Closing');
  
  if (addNodeModal) {
    addNodeModal.style.display = 'none';
  }
  
  selectedNodesForAdd.clear();
  selectedGroupForAdd = null;
  
  if (onLanternClickAddNodes && map) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
    onLanternClickAddNodes = null;
  }
  
  clearAddSelectionStates();
  updateAddNodeSelectedList();
}

function updateAddNodeSelectedList() {
  const ul = document.getElementById('addNodeSelectedList');
  if (!ul) return;

  ul.innerHTML = '';

  if (selectedNodesForAdd.size === 0) {
    const li = document.createElement('li');
    li.style.color = '#999';
    li.textContent = '(No nodes selected)';
    ul.appendChild(li);
    return;
  }

  Array.from(selectedNodesForAdd).forEach(nodeId => {
    const li = document.createElement('li');
    li.style.cssText = `
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px;
      margin-bottom: 4px;
      background: #fff;
      border-radius: 4px;
      border: 1px solid #e0e0e0;
    `;
    
    const span = document.createElement('span');
    span.textContent = nodeId;
    
    const btnRemove = document.createElement('button');
    btnRemove.textContent = '✕';
    btnRemove.style.cssText = `
      background: #ff4d4f;
      color: #fff;
      border: none;
      border-radius: 3px;
      padding: 2px 6px;
      cursor: pointer;
      font-size: 12px;
    `;
    btnRemove.onclick = () => {
      selectedNodesForAdd.delete(nodeId);
      updateAddNodeSelectedList();
      applyAddSelectionStates();
    };
    
    li.appendChild(span);
    li.appendChild(btnRemove);
    ul.appendChild(li);
  });
}

function enableAddNodeMapSelection() {
  if (!requireLanternLayer()) return;

  if (onLanternClickAddNodes && map) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
  }

  onLanternClickAddNodes = (e) => {
    const nodeId = normNodeId(e?.features?.[0]?.properties?.id);
    if (!nodeId) return;

    if (selectedNodesForAdd.has(nodeId)) {
      selectedNodesForAdd.delete(nodeId);
      console.log('[AddNodeModal] ❌ Deselected:', nodeId);
    } else {
      selectedNodesForAdd.add(nodeId);
      console.log('[AddNodeModal] ✅ Selected:', nodeId);
    }

    updateAddNodeSelectedList();
    applyAddSelectionStates();
  };

  map.on('click', 'lantern-circle', onLanternClickAddNodes);
  console.log('[AddNodeModal] 🎯 Map selection enabled');
}

async function confirmAddNodesToGroup() {
  console.log('[AddNodeModal] 🟢 Confirming addition');
  console.log('  Group:', selectedGroupForAdd);
  console.log('  Nodes:', Array.from(selectedNodesForAdd));

  if (!selectedGroupForAdd) {
    alert('No group selected');
    return;
  }

  if (selectedNodesForAdd.size === 0) {
    alert('Please select at least one node');
    return;
  }

  try {
    const nodes = Array.from(selectedNodesForAdd);
    
    const res = await fetch(
      `${API_BASE}/api/groups/${selectedGroupForAdd.id}/nodes`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes })
      }
    );

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`API failed: ${res.status} - ${errorText}`);
    }

    console.log('[AddNodeModal] ✅ Nodes added successfully');
    
    await fetchGroupsAndRender();
    closeAddNodeModal();
    
    alert(`Successfully added ${nodes.length} node(s) to ${selectedGroupForAdd.group_id}`);

  } catch (err) {
    console.error('[AddNodeModal] ❌ Failed to add nodes:', err);
    alert('Failed to add nodes to group: ' + err.message);
  }
}

function exitAddNodeMode({ silent = false } = {}) {
  closeAddNodeModal();
}

// ------------------------------
// ✅ UPDATED: Parliament + Group Sidebar with Node Loading
// ------------------------------
async function initParliamentGroupsFromAPI() {
  const ulParliament = document.getElementById('treeParlimen');
  const groupSidebar = document.getElementById('groupSidebar');
  if (!ulParliament || !groupSidebar) return;

  // Setup sidebar header
  let sidebarHeader = groupSidebar.querySelector('.sidebar-header');
  if (!sidebarHeader) {
    sidebarHeader = document.createElement('div');
    sidebarHeader.className = 'sidebar-header';
    sidebarHeader.style.cssText = `
      display:flex; align-items:center; justify-content:space-between;
      padding:8px 10px; border-bottom:1px solid #e5e7eb;
      background:#f9fafb; font-weight:600;
    `;

    const title = document.createElement('span');
    title.id = 'groupSidebarTitle';
    title.textContent = 'GROUP LIST';
    title.style.fontSize = '16px';

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '6px';

    sidebarHeader.appendChild(title);
    sidebarHeader.appendChild(actions);
    groupSidebar.prepend(sidebarHeader);
  }

  const actions = sidebarHeader.lastChild;
  const deleteBtn = document.getElementById('btnDeleteGroup');

  if (deleteBtn && !actions.contains(deleteBtn)) {
    actions.appendChild(deleteBtn);
    deleteBtn.style.cssText = 'display:inline-block; padding:4px 8px; font-size:12px';
  }

  let cancelBtn = actions.querySelector('.btn-cancel-delete');
  if (!cancelBtn) {
    cancelBtn = document.createElement('button');
    cancelBtn.id = 'btnCancelDelete';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.className = 'btn-cancel-delete';
    cancelBtn.style.cssText = `
      background:#d9d9d9; color:#000; border:none; border-radius:4px;
      padding:4px 8px; cursor:pointer; font-weight:bold; display:none;
    `;
    cancelBtn.addEventListener('click', () => toggleDeleteMode(false));
    actions.insertBefore(cancelBtn, deleteBtn.nextSibling);
  }

  if (!actions.querySelector('.sidebar-close-btn')) {
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.className = 'sidebar-close-btn';
    closeBtn.style.cssText = `
      background:#ff4d4f; color:#fff; border:none; border-radius:4px;
      padding:4px 8px; cursor:pointer; font-weight:bold;
    `;
    closeBtn.onclick = () => {
      groupSidebar.style.display = 'none';
      toggleDeleteMode(false);
      activeParliament = null;
      createGroupSelectionSeq += 1;
      window.currentParliamentName = '';
      window.currentParliamentNodes = new Set([CREATE_GROUP_EMPTY_NODE_SENTINEL]);
      window.currentParliamentOtbrIds = new Set([CREATE_GROUP_EMPTY_OTBR_SENTINEL]);
      clearCreateGroupVisibleNodeMarkers('close-parliament-sidebar');
      
      ulParliament.querySelectorAll('.parlimen-item').forEach(li => {
        li.classList.remove('active');
      });
    };
    actions.appendChild(closeBtn);
  }

  // Render groups function
  const renderGroups = (groups) => {
    const ul = document.getElementById('groupList');
    if (!ul) return;
    ul.innerHTML = '';

    groups.forEach(group => {
      const li = createGroupElement(group);
      ul.appendChild(li);
    });

    restoreGroupHighlight(map);
  };

  // Fetch groups
  async function fetchGroups() {
    try {
      const res = await fetch(`${API_BASE}/api/groups`);
      if (!res.ok) throw new Error('Failed to fetch groups');

      const data = await res.json();
      return (data || []).map(g => ({
        id: g.id || g.group_id,
        group_id: g.group_id,
        name: g.group_id,
        nodes: (g.nodes || []).map(n => ({ id: normNodeId(n), name: normNodeId(n) }))
      }));
    } catch (err) {
      console.error('[Sidebar] ❌ Failed to load groups:', err);
      return [];
    }
  }

  // ✅ Parliament click binding with filtering AND node loading.
  // Use delegation because populateParlimenList() is async and may recreate the LI nodes.
  if (ulParliament.dataset.createGroupBound !== '1') {
    ulParliament.dataset.createGroupBound = '1';

    ulParliament.addEventListener('click', async e => {
      const li = e.target.closest('.parlimen-item');
      if (!li || !ulParliament.contains(li)) return;
      const clickedParliament = li.dataset.parlimen || li.textContent.trim();
      await selectCreateGroupParliament(clickedParliament, { source: 'create-group-sidebar-delegated-click' });
    });
  }
}

// ❌ REMOVED: Orphaned function no longer needed
// function onParliamentClick(parliamentName) {
//   console.log('[UI] Parliament clicked → loading nodes');
//   loadNodesForParliament(parliamentName);
// }

function createGroupElement(group) {
  const li = document.createElement('li');
  li.style.cssText = `
    margin-bottom: 8px; border-radius: 6px; padding: 6px 8px;
    cursor: pointer; background: #f7f8fa; transition: background 0.2s;
  `;
  li.dataset.groupId = group.group_id || group.id;

  li.addEventListener('mouseenter', () => (li.style.background = '#e2e6ea'));
  li.addEventListener('mouseleave', () => (li.style.background = '#f7f8fa'));

  // Title row
  const title = document.createElement('div');
  title.style.cssText = `
    display: flex; align-items: center; justify-content: space-between;
    font-weight: 600; gap: 8px;
  `;

  // Left: checkbox + name
  const leftWrap = document.createElement('div');
  leftWrap.style.cssText = 'display: flex; align-items: center; gap: 6px;';

  if (deleteMode) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selectedGroupsForDelete.has(group.id);
    checkbox.addEventListener('change', () => {
      checkbox.checked ? selectedGroupsForDelete.add(group.id) : selectedGroupsForDelete.delete(group.id);
    });
    leftWrap.appendChild(checkbox);
  }

  const nameSpan = document.createElement('span');
  nameSpan.textContent = group.name;
  nameSpan.style.cssText = 'cursor: pointer; transition: color 0.2s;';
  nameSpan.title = 'Click to view group location on map';
  
  const locationIcon = document.createElement('span');
  locationIcon.textContent = ' 📍';
  locationIcon.style.cssText = 'font-size: 0.9em; opacity: 0.6;';
  nameSpan.appendChild(locationIcon);
  
  nameSpan.addEventListener('mouseenter', () => {
    nameSpan.style.color = '#2f80ed';
    locationIcon.style.opacity = '1';
  });
  nameSpan.addEventListener('mouseleave', () => {
    nameSpan.style.color = '';
    locationIcon.style.opacity = '0.6';
  });
  
  leftWrap.appendChild(nameSpan);
  title.appendChild(leftWrap);

  // + NODE Button
  const btnAddNode = document.createElement('button');
  btnAddNode.textContent = '+ NODE';
  btnAddNode.style.cssText = `
    display: none; background: #1e3a5f; color: #fff;
    border: 1px solid #16324f; border-radius: 4px;
    padding: 4px 10px; font-weight: 600; cursor: pointer;
  `;
  btnAddNode.addEventListener('mouseenter', () => (btnAddNode.style.background = '#254b7c'));
  btnAddNode.addEventListener('mouseleave', () => (btnAddNode.style.background = '#1e3a5f'));
  
  btnAddNode.addEventListener('click', e => {
    e.stopPropagation();
    openAddNodeModalForExistingGroup(group);
  });

  title.appendChild(btnAddNode);
  li.appendChild(title);

  // Node list
  const nodeList = document.createElement('ul');
  nodeList.id = `nodes-${group.group_id || group.id}`;
  nodeList.style.cssText = `
    list-style: none; padding-left: 24px; margin-top: 6px;
    display: none;
  `;

  (group.nodes || []).forEach(node => {
    const nodeLi = document.createElement('li');
    nodeLi.style.cssText = `
      display: flex; justify-content: space-between; align-items: center;
      padding: 4px 6px; border-radius: 4px; margin-bottom: 2px;
      font-size: 0.95rem;
    `;
    nodeLi.dataset.nodeId = node.id;

    nodeLi.addEventListener('click', e => {
      e.stopPropagation();
      blinkNode(map, node.id, 400, 4);
    });

    const span = document.createElement('span');
    span.textContent = node.name;
    nodeLi.appendChild(span);

    if (!deleteMode) {
      const btnX = document.createElement('button');
      btnX.textContent = '✕';
      btnX.style.cssText = `
        margin-left: 8px; background: #ff4d4f; color: #fff;
        border: none; border-radius: 3px; padding: 0 6px;
        cursor: pointer; font-size: 0.85rem;
      `;
      btnX.addEventListener('click', e => {
        e.stopPropagation();
        deleteNodeFromGroup(group.group_id || group.id, node.id);
      });
      nodeLi.appendChild(btnX);
    }

    nodeList.appendChild(nodeLi);
  });

  li.appendChild(nodeList);

  // ✅ Toggle expand/collapse with accordion behavior
  title.addEventListener('click', () => {
    if (deleteMode) return;
    
    const groupId = group.group_id || group.id;
    const isExpanded = nodeList.style.display === 'block';
    
    // Close previously open group
    if (currentlyOpenGroupId && currentlyOpenGroupId !== groupId) {
      const prevNodeList = document.getElementById(`nodes-${currentlyOpenGroupId}`);
      if (prevNodeList) {
        prevNodeList.style.display = 'none';
        const prevLi = prevNodeList.closest('li');
        if (prevLi) {
          const prevAddBtn = prevLi.querySelector('.btn-add-node');
          if (prevAddBtn) prevAddBtn.style.display = 'none';
        }
      }
    }
    
    // Toggle current group
    nodeList.style.display = isExpanded ? 'none' : 'block';
    btnAddNode.style.display = isExpanded ? 'none' : 'inline-block';
    
    if (!isExpanded) {
      currentlyOpenGroupId = groupId;
      
      const nodeIds = (group.nodes || []).map(n => n.id);
      highlightGroup(map, groupId, nodeIds);
      flyToGroup(groupId, nodeIds);
    } else {
      currentlyOpenGroupId = null;
    }
  });

  return li;
}

async function fetchGroupsAndRender() {
  try {
    const res = await fetch(`${API_BASE}/api/groups`);
    if (!res.ok) throw new Error('Failed to fetch groups');

    const data = await res.json();
    groups = (data || []).map(g => ({
      id: g.id || g.group_id,
      group_id: g.group_id,
      name: g.group_id,
      nodes: (g.nodes || []).map(n => ({ id: normNodeId(n), name: normNodeId(n) }))
    }));

    buildCreateGroupIndexes({
      otbrData: createGroupOtbrRows,
      devicesData: createGroupDeviceRows,
      groupsData: data || [],
    });

    // ✅ Re-render only groups for the active parliament (case-insensitive)
    if (activeParliament) {
      const matchingKey = findCaseInsensitiveKey(parlimenGroupsMap, activeParliament);
      const parliamentGroups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
      const ul = document.getElementById('groupList');
      if (ul) {
        ul.innerHTML = '';
        parliamentGroups.forEach(g => ul.appendChild(createGroupElement(g)));
      }
    }

    restoreGroupHighlight(map);
  } catch (err) {
    console.error('[Fetch] ❌ Failed to load groups:', err);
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

    disableCreateNodeSelectionMode({ clear: true });
    exitAddNodeMode({ silent: true });
    clearCreateSelectionStates();
    clearAddSelectionStates();
  } else {
    btnDeleteGroup.textContent = 'Delete Mode';
    btnCancelDelete && (btnCancelDelete.style.display = 'none');
    selectedGroupsForDelete.clear();
  }

  if (!opts.silent) fetchGroupsAndRender();
}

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

    groups = groups.filter(g => !selectedGroupsForDelete.has(g.id));
    selectedGroupsForDelete.clear();
    toggleDeleteMode(false);

    await fetchGroupsAndRender();
  } catch (err) {
    console.error(err);
    alert('Failed to delete selected groups');
  }
}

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

    await fetchGroupsAndRender();
  } catch (err) {
    console.error('[DeleteNode] Failed', err);
    alert('Failed to remove node from group');
  }
}

// ------------------------------
// Create Group Modal
// ------------------------------
function openCreateGroupModal() {
  if (!createGroupModal) {
    createGroupModal = document.createElement('div');
    createGroupModal.style.cssText = `
      position: absolute; top: 50px; right: 10px; width: 380px;
      background: #fff; border-radius: 12px; padding: 20px; z-index: 999;
      box-shadow: 0 8px 20px rgba(0,0,0,0.2); display: none;
      font-family: Arial, sans-serif; color: #333;
    `;

    createGroupModal.innerHTML = `
      <h4 style="margin-top:0; margin-bottom:12px; font-weight:600; font-size:18px; color:#111;">Create Group</h4>

      <input id="newGroupName" placeholder="Group Name"
        style="width:100%; padding:8px 10px; margin-bottom:4px; border:1px solid #ccc; border-radius:6px; outline:none;">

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

  createGroupModal.style.display = 'block';
  document.getElementById('newGroupName').value = '';
  document.getElementById('groupNameError').style.display = 'none';

  const saveBtn = document.getElementById('btnSaveGroupModal');
  saveBtn.disabled = false;
  saveBtn.style.opacity = '1';

  selectedNodesForNewGroup.clear();
  updateSelectedNodeList();
  clearCreateSelectionStates();

  toggleDeleteMode(false, { silent: true });
  exitAddNodeMode({ silent: true });

  loadExistingGroupNames();
}

function enableCreateNodeSelectionMode() {
  if (!requireLanternLayer()) return;

  alert('Node selection enabled. Click nodes to select.');

  if (onLanternClickCreateSelect) {
    map.off('click', 'lantern-circle', onLanternClickCreateSelect);
    onLanternClickCreateSelect = null;
  }

  if (onLanternClickAddNodes) {
    map.off('click', 'lantern-circle', onLanternClickAddNodes);
    onLanternClickAddNodes = null;
  }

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
      li.style.cssText = 'display: flex; justify-content: space-between; align-items: center;';
      li.innerHTML = `<span>${nodeId}</span> <button style="margin-left:5px;">❌</button>`;

      li.querySelector('button').addEventListener('click', () => {
        selectedNodesForNewGroup.delete(nodeId);
        updateSelectedNodeList();
        applyCreateSelectionStates();
      });

      ul.appendChild(li);
    });
}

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
      body: JSON.stringify({ group_id: name, nodes: payloadNodes })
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
      id: group.id || group.group_id,
      group_id: group.group_id,
      name: group.group_id,
      nodes: (group.nodes || []).map(n => {
        const nid = normNodeId(n);
        return { id: nid, name: nid };
      })
    });

    await fetchGroupsAndRender();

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

function backToManagement() {
  exitAllModes();
  window.location.hash = '#/management';
}

// ------------------------------
// Fly to Group Location
// ------------------------------
function flyToGroup(groupId, nodeIds) {
  if (!map || !nodeIds || nodeIds.length === 0) {
    console.warn('[FlyToGroup] No map or no nodes for group:', groupId);
    return;
  }

  const source = map.getSource('nodes');
  if (!source || !source._data || !source._data.features) {
    console.warn('[FlyToGroup] Node source not ready');
    return;
  }

  const coordinates = [];
  nodeIds.forEach(nodeId => {
    const normalizedId = normNodeId(nodeId);
    const feature = source._data.features.find(f => 
      normNodeId(f.properties.id) === normalizedId
    );
    
    if (feature && feature.geometry && feature.geometry.coordinates) {
      coordinates.push(feature.geometry.coordinates);
    }
  });

  if (coordinates.length === 0) {
    console.warn('[FlyToGroup] No valid coordinates found for group:', groupId);
    return;
  }

  let minLng = coordinates[0][0];
  let maxLng = coordinates[0][0];
  let minLat = coordinates[0][1];
  let maxLat = coordinates[0][1];

  coordinates.forEach(coord => {
    const [lng, lat] = coord;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  });

  const lngDiff = maxLng - minLng;
  const latDiff = maxLat - minLat;
  const isSinglePoint = lngDiff < 0.001 && latDiff < 0.001;

  if (isSinglePoint) {
    map.flyTo({
      center: coordinates[0],
      zoom: 17,
      speed: 1.2,
      curve: 1.5,
      essential: true
    });
  } else {
    const bounds = new mapboxgl.LngLatBounds(
      [minLng, minLat],
      [maxLng, maxLat]
    );

    map.fitBounds(bounds, {
      padding: { top: 100, bottom: 100, left: 100, right: 100 },
      maxZoom: 16,
      speed: 1.2,
      curve: 1.5,
      essential: true
    });
  }

  setTimeout(() => {
    nodeIds.forEach(nodeId => {
      if (typeof flashNode === 'function') {
        flashNode(map, nodeId);
      }
    });
  }, 1500);

  console.log(`[FlyToGroup] Flying to group ${groupId} with ${coordinates.length} nodes`);
}
