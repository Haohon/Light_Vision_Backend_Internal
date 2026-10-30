import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const AccountUser = sequelize.define(
  'AccountUser',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    username: {
      type: DataTypes.STRING(32),
      allowNull: true,
      unique: true,
      validate: {
        len: [3, 32],
        is: /^[a-z0-9._-]+$/,
      },
    },
    password_hash: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    email: {
      type: DataTypes.STRING(254),
      allowNull: false,
      unique: true,
      validate: { isEmail: true },
    },
    display_name: {
      type: DataTypes.STRING(120),
      allowNull: false,
    },
    title: {
      type: DataTypes.STRING(120),
      allowNull: true,
    },
    department: {
      type: DataTypes.STRING(120),
      allowNull: true,
    },
    phone: {
      type: DataTypes.STRING(40),
      allowNull: true,
    },
    role: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'viewer',
    },
    status: {
      type: DataTypes.STRING(24),
      allowNull: false,
      defaultValue: 'active',
    },
    permissions: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    preferences: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    last_active_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    created_by: {
      type: DataTypes.UUID,
      allowNull: true,
    },
  },
  {
    tableName: 'account_users',
    underscored: true,
    timestamps: true,
    indexes: [{ unique: true, fields: ['email'] }, { fields: ['role'] }, { fields: ['status'] }],
  },
);

export default AccountUser;
