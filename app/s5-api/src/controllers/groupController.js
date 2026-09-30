import Group from '../models/Group.js';
import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';
import sequelize from '../config/db.js';

function normalizeNodeId(value) {
  return String(value || '').trim().replace(/^0x/i, '').toUpperCase();
}

function normalizeNodeList(nodes = []) {
  return [...new Set(nodes.map(normalizeNodeId).filter(Boolean))];
}

async function syncGroupMembership(groupId, nodes = [], transaction) {
  const normalizedNodes = normalizeNodeList(nodes);

  await Promise.all([
    Device.update(
      { group_id: null },
      { where: { group_id: groupId }, transaction }
    ),
    OTBR.update(
      { group_id: null },
      { where: { group_id: groupId }, transaction }
    ),
  ]);

  if (!normalizedNodes.length) return;

  await Promise.all([
    Device.update(
      { group_id: groupId },
      { where: { eui64: normalizedNodes }, transaction }
    ),
    OTBR.update(
      { group_id: groupId },
      { where: { eui64: normalizedNodes, otbr_type: 'NODE_OTBR' }, transaction }
    ),
  ]);
}

async function addNodesToGroupMembership(groupId, nodes = [], transaction) {
  const normalizedNodes = normalizeNodeList(nodes);
  if (!normalizedNodes.length) return;

  await Promise.all([
    Device.update(
      { group_id: groupId },
      { where: { eui64: normalizedNodes }, transaction }
    ),
    OTBR.update(
      { group_id: groupId },
      { where: { eui64: normalizedNodes, otbr_type: 'NODE_OTBR' }, transaction }
    ),
  ]);
}

async function clearNodeGroupMembership(nodeId, transaction) {
  const normalizedNode = normalizeNodeId(nodeId);
  if (!normalizedNode) return;

  await Promise.all([
    Device.update(
      { group_id: null },
      { where: { eui64: normalizedNode }, transaction }
    ),
    OTBR.update(
      { group_id: null },
      { where: { eui64: normalizedNode, otbr_type: 'NODE_OTBR' }, transaction }
    ),
  ]);
}

/* =====================================================
   CREATE GROUP
   - Save group
   - Auto update devices.group_id
===================================================== */
export const createGroup = async (req, res) => {
  const t = await sequelize.transaction();

  try {
    const { group_id, nodes } = req.body;

    if (!group_id || !Array.isArray(nodes)) {
      return res.status(400).json({
        error: 'group_id and nodes array are required'
      });
    }

    const normalizedNodes = normalizeNodeList(nodes);

    const group = await Group.create(
      {
        group_id: group_id.trim(),
        nodes: normalizedNodes
      },
      { transaction: t }
    );

    await syncGroupMembership(group.group_id, normalizedNodes, t);

    await t.commit();
    return res.status(201).json(group);

  } catch (err) {
    await t.rollback();
    console.error('[CreateGroup]', err);

    if (err.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({
        error: 'Group already exists'
      });
    }

    return res.status(500).json({
      error: 'Failed to create group'
    });
  }
};

/* =====================================================
   GET ALL GROUPS
===================================================== */
export const getGroups = async (req, res) => {
  try {
    const groups = await Group.findAll({
      attributes: ['id', 'group_id', 'name', 'eui64', 'nodes', 'created_at'],
      order: [['created_at', 'DESC']],
    });

    // Shape response so UI is stable
    const out = groups.map(g => {
      const j = g.toJSON();
      return {
        id: String(j.id),
        group_id: j.group_id ?? j.name,      // ensure group_id always present
        name: j.name ?? j.group_id,          // keep legacy
        eui64: j.eui64 ?? null,
        nodes: Array.isArray(j.nodes) ? j.nodes : (j.nodes ?? []),
        created_at: j.created_at,
      };
    });

    return res.json(out);
  } catch (err) {
    console.error('[getGroups] Sequelize error:', err);
    return res.status(500).json({ error: 'Failed to fetch groups' });
  }
};


/* =====================================================
   GET ALL GROUPS
===================================================== */
// export const getGroups = async (req, res) => {
//   try {
//     const groups = await Group.findAll({
//       order: [['created_at', 'DESC']],
//     });

//     // Log raw data for debugging
//     console.log('Groups fetched from DB:', groups.map(g => g.toJSON()));

//     return res.json(groups);
//   } catch (err) {
//     console.error('[getGroups] Sequelize error:', err);  // <-- log full error
//     return res.json(groups.map(g => ({
//       id: String(g.id),
//       group_id: g.group_id,
//       name: g.group_id,     // alias for UI compatibility
//       nodes: g.nodes ?? [],
//       created_at: g.created_at,
//     })));

//   }
// };

/* =====================================================
   UPDATE GROUP (nodes change)
   - Sync devices table
===================================================== */
export const updateGroup = async (req, res) => {
  const t = await sequelize.transaction();

  try {
    const { id } = req.params;
    const { nodes } = req.body;

    if (!Array.isArray(nodes)) {
      return res.status(400).json({
        error: 'Nodes array required'
      });
    }

    const group = await Group.findByPk(id);
    if (!group) {
      return res.status(404).json({
        error: 'Group not found'
      });
    }

    const normalizedNodes = normalizeNodeList(nodes);

    group.nodes = normalizedNodes;
    group.changed('nodes', true);
    await group.save({ transaction: t });

    await syncGroupMembership(group.group_id, normalizedNodes, t);

    await t.commit();
    return res.json(group);

  } catch (err) {
    await t.rollback();
    console.error('[UpdateGroup]', err);
    return res.status(500).json({
      error: 'Failed to update group'
    });
  }
};

/* =====================================================
   DELETE GROUP
   - Clear devices.group_id
===================================================== */
export const deleteGroup = async (req, res) => {
  const t = await sequelize.transaction();

  try {
    const id = Number(req.params.id);
    if (isNaN(id)) {
      console.error('[DeleteGroup] Invalid group ID:', req.params.id);
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    // Fetch the group
    const group = await Group.findByPk(id);
    if (!group) {
      console.error('[DeleteGroup] Group not found for ID:', id);
      return res.status(404).json({ error: 'Group not found' });
    }

    console.log('[DeleteGroup] Found group:', group.toJSON());

    await Promise.all([
      Device.update(
        { group_id: null },
        { where: { group_id: group.group_id }, transaction: t }
      ),
      OTBR.update(
        { group_id: null },
        { where: { group_id: group.group_id }, transaction: t }
      ),
    ]);

    // Delete group
    console.log('[DeleteGroup] Deleting group...');
    await group.destroy({ transaction: t });
    console.log('[DeleteGroup] Group deleted successfully');

    await t.commit();
    return res.json({ message: 'Group deleted', id });

  } catch (err) {
    await t.rollback();
    console.error('[DeleteGroup] ERROR:', err);
    return res.status(500).json({ error: 'Failed to delete group', details: err.message });
  }
};

/* =====================================================
   ADD NODES TO GROUP
===================================================== */
export const addNodeToGroup = async (req, res) => {
  const t = await sequelize.transaction();

  try {
    const { id } = req.params;
    const { nodes } = req.body;

    if (!Array.isArray(nodes) || nodes.length === 0) {
      return res.status(400).json({
        error: 'Nodes array required'
      });
    }

    const group = await Group.findByPk(id);
    if (!group) {
      return res.status(404).json({
        error: 'Group not found'
      });
    }

    const currentNodes = normalizeNodeList(Array.isArray(group.nodes) ? group.nodes : []);
    const newNodes = normalizeNodeList(nodes);
    const updatedNodes = [...new Set([...currentNodes, ...newNodes])];

    group.nodes = updatedNodes;
    group.changed('nodes', true);
    await group.save({ transaction: t });

    await addNodesToGroupMembership(group.group_id, newNodes, t);

    await t.commit();
    return res.json({
      message: 'Nodes added',
      group
    });

  } catch (err) {
    await t.rollback();
    console.error('[AddNodeToGroup]', err);
    return res.status(500).json({
      error: 'Internal server error'
    });
  }
};

/* =====================================================
   REMOVE NODE FROM GROUP
===================================================== */
export const removeNodeFromGroup = async (req, res) => {
  const t = await sequelize.transaction();

  try {
    const { groupId, nodeId } = req.params;

    const group = await Group.findByPk(groupId);
    if (!group) {
      return res.status(404).json({
        error: 'Group not found'
      });
    }

    const normalizedNode = normalizeNodeId(nodeId);
    group.nodes = normalizeNodeList(group.nodes).filter(n => n !== normalizedNode);
    group.changed('nodes', true);
    await group.save({ transaction: t });

    await clearNodeGroupMembership(normalizedNode, t);

    await t.commit();
    return res.json({
      message: 'Node removed',
      group
    });

  } catch (err) {
    await t.rollback();
    console.error('[RemoveNodeFromGroup]', err);
    return res.status(500).json({
      error: 'Internal server error'
    });
  }
};



/*// src/controllers/groupController.js
import Group from '../models/Group.js';


export const createGroup = async (req, res) => {
  try {
    const { name, nodes } = req.body;

    if (!name || !Array.isArray(nodes)) {
      return res.status(400).json({ error: 'Name and nodes are required' });
    }

    const group = await Group.create({
      name: name.trim(), // keep original casing
      nodes
    });

    return res.status(201).json(group);

  } catch (err) {
    console.error(err);

    if (err.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({
        error: 'Group name already exists'
      });
    }

    return res.status(500).json({ error: 'Failed to create group' });
  }
};

/*
// Create a new group
export const createGroup = async (req, res) => {
  try {
    const { name, nodes } = req.body;
    if (!name || !Array.isArray(nodes)) {
      return res.status(400).json({ error: 'Name and nodes are required' });
    }

    const group = await Group.create({ name, nodes });
    return res.status(201).json(group);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to create group' });
  }
};

// Get all groups
export const getGroups = async (req, res) => {
  try {
    const groups = await Group.findAll({ order: [['created_at', 'DESC']] });
    return res.json(groups);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to fetch groups' });
  }
};

// Update a group
export const updateGroup = async (req, res) => {
  try {
    const { id } = req.params;
    const { nodes } = req.body;
    if (!Array.isArray(nodes)) return res.status(400).json({ error: 'Nodes array required' });

    const group = await Group.findByPk(id);
    if (!group) return res.status(404).json({ error: 'Group not found' });

    group.nodes = nodes;
    await group.save();

    return res.json(group);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to update group' });
  }
};


// Delete a group
export const deleteGroup = async (req, res) => {
  try {
    const { id } = req.params; // numeric ID
    const group = await Group.findByPk(id);
    if (!group) return res.status(404).json({ error: 'Group not found' });

    await group.destroy();
    return res.json({ message: 'Group deleted', id });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to delete group' });
  }
};

// Add multiple nodes to a group

export const addNodeToGroup = async (req, res) => {
  try {
    const { id } = req.params;
    const { nodes } = req.body;

    if (!Array.isArray(nodes) || nodes.length === 0)
      return res.status(400).json({ error: "Missing nodes array" });

    const group = await Group.findByPk(id);
    if (!group) return res.status(404).json({ error: "Group not found" });

    const currentNodes = Array.isArray(group.nodes) ? group.nodes : [];

    // Add only new nodes
    const updatedNodes = [...new Set([...currentNodes, ...nodes])];

    // Persist to DB
    group.nodes = updatedNodes;
    group.changed('nodes', true); // ← ensure JSONB update
    await group.save();

    res.json({ message: "Nodes added", group });
  } catch (err) {
    console.error("Error adding nodes:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};



// Remove node using groupId
export const removeNodeFromGroup = async (req, res) => {
  try {
    const { groupId, nodeId } = req.params; // <-- get both from URL

    const group = await Group.findByPk(groupId);  // find by ID
    if (!group) return res.status(404).json({ error: "Group not found" });

    // Remove node from group's nodes array
    group.nodes = group.nodes.filter(n => n !== nodeId);
    await group.save();

    res.json({ message: "Node removed", group });
  } catch (err) {
    console.error("Error removing node:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};

*/
