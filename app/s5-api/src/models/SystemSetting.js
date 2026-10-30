import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A system-wide setting an administrator changes from the app, one row per
 * key, with who changed it last. The first is the Newly Installed highlight
 * period (assetLifecycleSettingsService).
 */
const SystemSetting = sequelize.define(
  'SystemSetting',
  {
    key: { type: DataTypes.STRING(64), primaryKey: true },
    value: { type: DataTypes.JSONB, allowNull: false },
    updated_by_id: { type: DataTypes.STRING, allowNull: true },
    updated_by_name: { type: DataTypes.STRING(120), allowNull: true },
  },
  {
    tableName: 'system_settings',
    timestamps: true,
    underscored: true,
  },
);

export default SystemSetting;
