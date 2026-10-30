import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

// Session JWTs ended before their expiry (sign-out), by token id (`jti`).
// A row is only needed until `expires_at`: past that the token is refused for
// being expired anyway, so old rows are pruned.
const AccountRevokedToken = sequelize.define(
  'AccountRevokedToken',
  {
    jti: { type: DataTypes.STRING(64), primaryKey: true },
    account_user_id: { type: DataTypes.STRING(64), allowNull: true },
    expires_at: { type: DataTypes.DATE, allowNull: false },
  },
  {
    tableName: 'account_revoked_tokens',
    timestamps: true,
    underscored: true,
    // Named explicitly: see sequelize-long-index-name-breaks-startup.
    indexes: [{ name: 'account_revoked_tokens_expires_at', fields: ['expires_at'] }],
  },
);

export default AccountRevokedToken;
