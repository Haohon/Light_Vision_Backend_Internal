'use strict';

const crypto = require('crypto');

function compact(value) {
  return String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .replace(/[^0-9a-zA-Z]/g, '')
    .toUpperCase();
}

function randomSuffix() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function poleQrId(poleId) {
  const id = compact(poleId);
  return `POL-${id || randomSuffix()}`;
}

function assetPrefix(assetType) {
  const type = String(assetType || '').toLowerCase();
  if (type === 'lantern') return 'LAN';
  if (type === 'node') return 'NOD';
  if (type === 'otbr') return 'OTB';
  if (type === 'driver') return 'DRV';
  if (type === 'sensor') return 'SNS';
  if (type === 'spare_part') return 'SPR';
  return 'AST';
}

function assetQrId(asset) {
  const identity = compact(asset.lantern_id || asset.eui64 || asset.serial_number || asset.id);
  return `${assetPrefix(asset.asset_type)}-${identity || randomSuffix()}`;
}

async function assignUniqueQr(queryInterface, table, id, desired) {
  let qr = desired;
  let attempt = 0;

  while (attempt < 20) {
    const [matches] = await queryInterface.sequelize.query(
      `
        SELECT 1 FROM inventory_poles WHERE qr_code_id = :qr
        UNION ALL
        SELECT 1 FROM inventory_assets WHERE qr_code_id = :qr
        LIMIT 1
      `,
      { replacements: { qr } }
    );

    if (!matches.length) {
      await queryInterface.sequelize.query(
        `UPDATE ${table} SET qr_code_id = :qr, qr_payload_url = :url WHERE id = :id`,
        {
          replacements: {
            id,
            qr,
            url: `/qr/${encodeURIComponent(qr)}`,
          },
        }
      );
      return;
    }

    attempt += 1;
    qr = `${desired}-${attempt + 1}`;
  }

  throw new Error(`Unable to generate unique QR id for ${table}:${id}`);
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const fields = {
      qr_code_id: { type: Sequelize.STRING, allowNull: true },
      qr_payload_url: { type: Sequelize.STRING, allowNull: true },
      qr_printed_at: { type: Sequelize.DATE, allowNull: true },
      last_scanned_at: { type: Sequelize.DATE, allowNull: true },
      last_scanned_by: { type: Sequelize.STRING, allowNull: true },
    };

    for (const [name, definition] of Object.entries(fields)) {
      await queryInterface.addColumn('inventory_poles', name, definition);
      await queryInterface.addColumn('inventory_assets', name, definition);
    }

    const [poles] = await queryInterface.sequelize.query(
      'SELECT id, pole_id FROM inventory_poles WHERE qr_code_id IS NULL ORDER BY id ASC'
    );
    for (const pole of poles) {
      await assignUniqueQr(queryInterface, 'inventory_poles', pole.id, poleQrId(pole.pole_id));
    }

    const [assets] = await queryInterface.sequelize.query(
      'SELECT id, asset_type, lantern_id, eui64, serial_number FROM inventory_assets WHERE qr_code_id IS NULL ORDER BY id ASC'
    );
    for (const asset of assets) {
      await assignUniqueQr(queryInterface, 'inventory_assets', asset.id, assetQrId(asset));
    }

    await queryInterface.addIndex('inventory_poles', ['qr_code_id'], { unique: true });
    await queryInterface.addIndex('inventory_assets', ['qr_code_id'], { unique: true });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_assets', ['qr_code_id']);
    await queryInterface.removeIndex('inventory_poles', ['qr_code_id']);

    for (const name of ['last_scanned_by', 'last_scanned_at', 'qr_printed_at', 'qr_payload_url', 'qr_code_id']) {
      await queryInterface.removeColumn('inventory_assets', name);
      await queryInterface.removeColumn('inventory_poles', name);
    }
  },
};
