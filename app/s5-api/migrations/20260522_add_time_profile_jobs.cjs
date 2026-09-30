'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('time_profile_jobs', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      target_mode: { type: Sequelize.STRING, allowNull: false, defaultValue: 'single' },
      target_type: { type: Sequelize.STRING, allowNull: false },
      target_value: { type: Sequelize.STRING, allowNull: false },
      profile_index: { type: Sequelize.INTEGER, allowNull: true },
      scope: { type: Sequelize.STRING, allowNull: false, defaultValue: 'single' },
      scheduled_time: { type: Sequelize.DATE, allowNull: true },
      gap_seconds: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 2 },
      profile_snapshot: { type: Sequelize.JSONB, allowNull: true },
      target_snapshot: { type: Sequelize.JSONB, allowNull: true },
      status: { type: Sequelize.ENUM('created', 'scheduled', 'running', 'completed', 'partial', 'failed', 'cancelled'), allowNull: false, defaultValue: 'created' },
      detail: { type: Sequelize.TEXT, allowNull: true },
      started_at: { type: Sequelize.DATE, allowNull: true },
      completed_at: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.createTable('time_profile_attempts', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      job_id: { type: Sequelize.INTEGER, allowNull: false },
      profile_index: { type: Sequelize.INTEGER, allowNull: false },
      lantern_id: { type: Sequelize.STRING, allowNull: true },
      eui64: { type: Sequelize.STRING, allowNull: true },
      otbr_id: { type: Sequelize.STRING, allowNull: true },
      node_id: { type: Sequelize.STRING, allowNull: true },
      node_class: { type: Sequelize.STRING, allowNull: true },
      group_id: { type: Sequelize.STRING, allowNull: true },
      payload_snapshot: { type: Sequelize.JSONB, allowNull: true },
      status: { type: Sequelize.ENUM('pending', 'sending', 'sent', 'failed', 'skipped', 'cancelled'), allowNull: false, defaultValue: 'pending' },
      detail: { type: Sequelize.TEXT, allowNull: true },
      sent_at: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.addIndex('time_profile_jobs', ['status']);
    await queryInterface.addIndex('time_profile_jobs', ['target_type', 'target_value']);
    await queryInterface.addIndex('time_profile_jobs', ['scheduled_time']);
    await queryInterface.addIndex('time_profile_attempts', ['job_id']);
    await queryInterface.addIndex('time_profile_attempts', ['status']);
    await queryInterface.addIndex('time_profile_attempts', ['eui64']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('time_profile_attempts');
    await queryInterface.dropTable('time_profile_jobs');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_time_profile_attempts_status";');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_time_profile_jobs_status";');
  },
};
