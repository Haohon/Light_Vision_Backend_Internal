'use strict';

const rawColumns = {
  ack_code: { type: 'VARCHAR(255)' },
  raw_reported_at: { type: 'TIMESTAMPTZ' },
  vrms: { type: 'DOUBLE PRECISION' },
  irms: { type: 'DOUBLE PRECISION' },
  pwr: { type: 'DOUBLE PRECISION' },
  pf: { type: 'DOUBLE PRECISION' },
  on_ctrl: { type: 'DOUBLE PRECISION' },
  off_ctrl: { type: 'DOUBLE PRECISION' },
  dim_ctrl: { type: 'DOUBLE PRECISION' },
  ctrl_mode: { type: 'DOUBLE PRECISION' },
  lamp_ctrl: { type: 'DOUBLE PRECISION' },
  ac_status: { type: 'DOUBLE PRECISION' },
  dc_status: { type: 'DOUBLE PRECISION' },
  msg_id: { type: 'VARCHAR(255)' },
  siv: { type: 'VARCHAR(255)' },
  hdop: { type: 'VARCHAR(255)' },
  gps_timefix: { type: 'DOUBLE PRECISION' },
  zcd: { type: 'DOUBLE PRECISION' },
  vsensor: { type: 'DOUBLE PRECISION' },
  auto_profile: { type: 'DOUBLE PRECISION' },
  queue_msg: { type: 'DOUBLE PRECISION' },
  raw_payload: { type: 'JSONB' },
  raw_source: { type: 'VARCHAR(32)' },
  raw_synced_at: { type: 'TIMESTAMPTZ' },
};

module.exports = {
  async up(queryInterface) {
    for (const table of ['selmos_node_statuses', 'selmos_heartbeats']) {
      for (const [column, definition] of Object.entries(rawColumns)) {
        await queryInterface.sequelize.query(
          `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition.type}`
        );
      }
    }
  },

  async down(queryInterface) {
    for (const table of ['selmos_node_statuses', 'selmos_heartbeats']) {
      for (const column of Object.keys(rawColumns)) {
        await queryInterface.removeColumn(table, column);
      }
    }
  },
};
