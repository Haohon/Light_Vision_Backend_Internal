// Ending a session JWT before it expires.
//
// A JWT is valid until `exp` by itself, so signing out used to clear only the
// cookie in that one browser: a copied token kept working for up to 12 hours
// (30 days for the control-room display). Sign-out now records the token's
// `jti` here, and every request checks it.
//
// The revoked ids are held in memory, loaded once from the table: the API runs
// as one process and every sign-out goes through it, so the per-request check
// costs no database query. The table is what survives a restart.
import { Op } from 'sequelize';
import AccountRevokedToken from '../models/AccountRevokedToken.js';

let revoked = null; // Map<jti, expiresAtMs>
let loading = null;

async function loadRevoked() {
  if (revoked) return revoked;
  if (!loading) {
    loading = AccountRevokedToken.findAll({
      where: { expires_at: { [Op.gt]: new Date() } },
      attributes: ['jti', 'expires_at'],
      raw: true,
    })
      .then((rows) => {
        revoked = new Map(rows.map((row) => [row.jti, new Date(row.expires_at).getTime()]));
        return revoked;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

export async function isSessionRevoked(jti) {
  if (!jti) return true;
  const map = await loadRevoked();
  const expiresAt = map.get(jti);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    map.delete(jti);
    return false;
  }
  return true;
}

// `exp` is the token's own expiry in seconds since the epoch.
export async function revokeSession({ jti, exp, accountUserId = null }) {
  if (!jti || !exp) return;
  const expiresAt = new Date(Number(exp) * 1000);
  const map = await loadRevoked();
  map.set(jti, expiresAt.getTime());
  await AccountRevokedToken.upsert({ jti, account_user_id: accountUserId, expires_at: expiresAt });
  // Rows past their token's expiry are never consulted again.
  await AccountRevokedToken.destroy({ where: { expires_at: { [Op.lte]: new Date() } } });
}
