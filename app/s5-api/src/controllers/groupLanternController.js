// s5-api/src/controllers/groupLanternController.js
import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';
import Group from '../models/Group.js';
import { Op, fn, col, where as sqlWhere } from 'sequelize';

const norm = (value) => String(value || '').trim();
const normUpper = (value) => norm(value).toUpperCase();
const normHex = (value) => norm(value).replace(/^0x/i, '').toUpperCase();

function groupEquals(value) {
  return sqlWhere(fn('upper', col('group_id')), normUpper(value));
}

export async function getGroupEui64s(req, res) {
  const requestedGroupId = norm(req.params.groupId);

  try {
    const group = await Group.findOne({ where: groupEquals(requestedGroupId) });
    const groupId = group?.group_id || requestedGroupId;
    const savedNodes = Array.isArray(group?.nodes) ? group.nodes.map(normHex).filter(Boolean) : [];
    const memberWhere = savedNodes.length
      ? { [Op.or]: [groupEquals(groupId), { eui64: { [Op.in]: savedNodes } }] }
      : groupEquals(groupId);

    const devices = await Device.findAll({
      where: memberWhere,
      attributes: ['lantern_id', 'eui64', 'otbr_id'],
      order: [['lantern_id', 'ASC']],
    });

    const otbrs = await OTBR.findAll({
      where: memberWhere,
      attributes: ['lantern_id', 'eui64', 'otbr_id'],
      order: [['lantern_id', 'ASC']],
    });

    const combined = [
      ...devices.map((d) => ({ ...(d.toJSON ? d.toJSON() : d), node_class: 'NODE_FTD' })),
      ...otbrs.map((o) => ({ ...(o.toJSON ? o.toJSON() : o), node_class: 'NODE_OTBR' })),
    ];
    const seen = new Set();
    const rows = combined.filter((row) => {
      const key = normHex(row.eui64 || row.lantern_id || row.otbr_id);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (!rows.length) {
      return res.status(404).json({ message: `No lanterns found for group ${groupId}` });
    }

    return res.json(rows); // returns objects, not strings
  } catch (err) {
    // requestedGroupId: groupId is scoped to the try block, so naming it here
    // would throw a ReferenceError and the request would never be answered.
    console.error(`[API] GET /group/${requestedGroupId}/eui64s error:`, err);
    return res.status(500).json({ message: 'Server error' });
  }
}
