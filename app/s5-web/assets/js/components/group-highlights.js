// File: s5-web/assets/js/components/group-highlights.js

let activeGroupId = null;
let highlightedNodeIds = new Set();
let selectedNodeId = null; // currently clicked node

/* =========================================================
 * CLEAR ALL HIGHLIGHTS (SIDEBAR + MAP)
 * ========================================================= */
export function clearGroupHighlight(map) {
  console.log('[Highlight] clearGroupHighlight()');

  // Sidebar - groups
  document.querySelectorAll('[data-group-id]').forEach(el =>
    el.classList.remove('group-active')
  );

  // Sidebar - nodes
  document.querySelectorAll('[data-node-id]').forEach(el => {
    el.classList.remove('node-active');
    el.classList.remove('node-selected');
  });

  // Map
  if (map?.getSource('nodes')?._data?.features) {
    map.getSource('nodes')._data.features.forEach(f => {
      map.setFeatureState(
        { source: 'nodes', id: f.properties.id },
        { highlight: false, selected: false, flash: false }
      );
    });
  }

  activeGroupId = null;
  highlightedNodeIds.clear();
  selectedNodeId = null;
}

/* =========================================================
 * HIGHLIGHT GROUP (SIDEBAR + MAP)
 * ========================================================= */
export function highlightGroup(map, groupId, nodeIds = []) {
  console.log('[Highlight] highlightGroup →', groupId, nodeIds);

  clearGroupHighlight(map);

  activeGroupId = groupId;
  highlightedNodeIds = new Set(nodeIds);

  // Sidebar - group
  const groupEl = document.querySelector(`[data-group-id="${groupId}"]`);
  if (groupEl) groupEl.classList.add('group-active');

  // Sidebar - nodes
  nodeIds.forEach(id => {
    const nodeEl = document.querySelector(`[data-node-id="${id}"]`);
    if (nodeEl) nodeEl.classList.add('node-active');
  });

  // Map - highlight nodes
  nodeIds.forEach(id => {
    map.setFeatureState(
      { source: 'nodes', id },
      { highlight: true }
    );
  });
}

/* =========================================================
 * FLASH SINGLE NODE (MAP ONLY)
 * ========================================================= */
export function flashNode(map, nodeId, duration = 1500) { // 1.5s default
  if (!map) return;

  console.log('[Highlight] flashNode ON →', nodeId);

  // Set both flash and highlight
  map.setFeatureState({ source: 'nodes', id: nodeId }, { flash: true, highlight: true });

  setTimeout(() => {
    map.setFeatureState({ source: 'nodes', id: nodeId }, { flash: false });
    console.log('[Highlight] flashNode OFF →', nodeId);
  }, duration);
}


//Blink a node on the map
export function blinkNode(map, nodeId, interval = 400, times = 4) {
  if (!map) return;

  let count = 0;
  const blinkInterval = setInterval(() => {
    const state = count % 2 === 0; // toggle true/false
    map.setFeatureState({ source: 'nodes', id: nodeId }, { blink: state });
    count++;

    if (count >= times * 2) {
      clearInterval(blinkInterval);
      map.setFeatureState({ source: 'nodes', id: nodeId }, { blink: false });
    }
  }, interval);
}


/* =========================================================
 * RESTORE ACTIVE GROUP (AFTER RERENDER)
 * ========================================================= */
export function restoreGroupHighlight(map) {
  if (!activeGroupId || highlightedNodeIds.size === 0) return;

  console.log('[Highlight] restoreGroupHighlight()', activeGroupId);

  // Sidebar - group
  const groupEl = document.querySelector(`[data-group-id="${activeGroupId}"]`);
  if (groupEl) groupEl.classList.add('group-active');

  // Sidebar - nodes
  highlightedNodeIds.forEach(id => {
    const nodeEl = document.querySelector(`[data-node-id="${id}"]`);
    if (nodeEl) nodeEl.classList.add('node-active');
  });

  // Map
  if (!map?.getSource('nodes')?._data?.features) return;

  map.getSource('nodes')._data.features.forEach(f => {
    const isSelected = f.properties.id === selectedNodeId;
    const isHighlighted = highlightedNodeIds.has(f.properties.id);

    map.setFeatureState(
      { source: 'nodes', id: f.properties.id },
      { highlight: isHighlighted, selected: isSelected }
    );
  });
}

/* =========================================================
 * HIGHLIGHT SINGLE NODE (SIDEBAR + MAP)
 * ========================================================= */
export function highlightSingleNode(map, nodeId) {
  console.log('[Highlight] highlightSingleNode →', nodeId);
  selectedNodeId = nodeId;

  // Sidebar - remove previous selection
  document.querySelectorAll('[data-node-id]').forEach(el => {
    el.classList.remove('node-selected');
  });

  const nodeEl = document.querySelector(`[data-node-id="${nodeId}"]`);
  if (nodeEl) nodeEl.classList.add('node-selected');

  // Map - keep group highlights, emphasize selected node
  if (!map?.getSource('nodes')?._data?.features) return;

  map.getSource('nodes')._data.features.forEach(f => {
    const isSelected = f.properties.id === nodeId;
    const isGroupHighlighted = highlightedNodeIds.has(f.properties.id);

    map.setFeatureState(
      { source: 'nodes', id: f.properties.id },
      { highlight: isGroupHighlighted, selected: isSelected }
    );
  });
}

/* =========================================================
 * UTIL
 * ========================================================= */
export function getActiveGroupId() {
  return activeGroupId;
}
