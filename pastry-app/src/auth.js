/** Пользователи, вход по PIN-коду, роли и права. */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const ROLES = {
  admin:   { title: 'Шеф-кондитер',  money: true },
  manager: { title: 'Су-шеф',        money: true },
  cook:    { title: 'Кондитер',      money: false }
};

/** Что кому можно. '*' — всё. */
const PERMISSIONS = {
  admin: ['*'],
  manager: [
    'stock.view', 'money.view', 'items.edit', 'recipes.edit', 'recipes.view',
    'doc.receipt', 'doc.production', 'doc.writeoff', 'doc.transfer', 'doc.inventory', 'doc.sale',
    'doc.void', 'reports.view', 'plan.view', 'suppliers.edit'
  ],
  cook: ['stock.view', 'recipes.view', 'doc.production', 'doc.writeoff', 'doc.transfer', 'plan.view']
};

export function can(user, perm) {
  if (!user) return false;
  const list = PERMISSIONS[user.role] || [];
  return list.includes('*') || list.includes(perm);
}

export function hashPin(pin) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(String(pin), salt, 32).toString('hex')}`;
}

export function verifyPin(pin, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(String(pin), salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

const SESSION_DAYS = 30;

export function login(db, userId, pin) {
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(userId);
  if (!user || !verifyPin(pin, user.pin_hash)) return null;
  const token = randomBytes(24).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, expires);
  db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
  return { token, user: publicUser(user) };
}

export function logout(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function userFromToken(db, token) {
  if (!token) return null;
  const row = db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > datetime('now') AND u.active = 1`
  ).get(token);
  return row ? publicUser(row) : null;
}

export function publicUser(u) {
  return { id: u.id, name: u.name, role: u.role, roleTitle: ROLES[u.role]?.title || u.role, canSeeMoney: !!ROLES[u.role]?.money };
}

export function createUser(db, { name, role, pin }) {
  if (!name || !role || !pin) throw new Error('Нужны имя, роль и PIN');
  if (!ROLES[role]) throw new Error('Неизвестная роль');
  if (!/^\d{4,8}$/.test(String(pin))) throw new Error('PIN — от 4 до 8 цифр');
  const info = db.prepare('INSERT INTO users (name, role, pin_hash) VALUES (?, ?, ?)').run(name, role, hashPin(pin));
  return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
}
