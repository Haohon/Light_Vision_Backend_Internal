'use strict';

/*
 * A lantern's own parliament on its devices row (models/Device.js).
 *
 * Until now a devices row took its parliament from its gateway's otbrs row.
 * A gateway can serve lanterns across a parliament boundary: on 12 Oct
 * s3-gw-53 and s3-gw-56 (both Seputeh rows) carried 107 lanterns standing in
 * Lembah Pantai, and s3-gw-55 carried 9D7F (Bandar Tun Razak). The node
 * adoption service could not give them a devices row without moving them into
 * Seputeh, so they stayed on SELMOS. Empty still means "the gateway's".
 *
 * server.js adds the column at startup (ensurePreSyncCompatibilitySchema);
 * this records the same change.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS parlimen VARCHAR(255)'
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE devices DROP COLUMN IF EXISTS parlimen');
  },
};
