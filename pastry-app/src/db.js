/**
 * Подключение к SQLite и схема базы.
 * Используется встроенный в Node 22 модуль node:sqlite — внешних зависимостей нет.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('admin','manager','cook')),
  pin_hash   TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS locations (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL UNIQUE,
  kind     TEXT NOT NULL DEFAULT 'storage' CHECK (kind IN ('storage','kitchen','display')),
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS suppliers (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL UNIQUE,
  phone    TEXT,
  note     TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);

-- Номенклатура: сырьё, полуфабрикаты (ПФ) и готовые изделия в одной таблице.
CREATE TABLE IF NOT EXISTS items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sku          TEXT UNIQUE,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('raw','semi','product')),
  unit         TEXT NOT NULL CHECK (unit IN ('г','мл','шт')),
  category     TEXT,
  shelf_life_h REAL,              -- срок годности в часах
  min_stock    REAL NOT NULL DEFAULT 0,  -- неснижаемый остаток
  par_stock    REAL NOT NULL DEFAULT 0,  -- целевой остаток (для планирования)
  sale_price   REAL NOT NULL DEFAULT 0,  -- цена продажи (для изделий)
  last_cost    REAL NOT NULL DEFAULT 0,  -- последняя известная себестоимость за единицу
  pack_size    REAL,              -- фасовка поставщика (для закупочного листа)
  barcode      TEXT,
  notes        TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_items_kind ON items(kind, archived);

-- Техкарта: одна на позицию (ПФ или изделие).
CREATE TABLE IF NOT EXISTS recipes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id      INTEGER NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
  output_qty   REAL NOT NULL CHECK (output_qty > 0), -- выход с одной закладки
  loss_pct     REAL NOT NULL DEFAULT 0,  -- плановая погрешность/потери выхода, %
  instructions TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS recipe_lines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id    INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id),
  qty          REAL NOT NULL CHECK (qty > 0), -- брутто: сколько уходит со склада
  loss_pct     REAL NOT NULL DEFAULT 0,       -- потери при обработке (зачистка и т.п.), %
  note         TEXT,
  sort         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_recipe_lines_recipe ON recipe_lines(recipe_id);

-- Документы движения товара.
CREATE TABLE IF NOT EXISTS documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  type            TEXT NOT NULL CHECK (type IN ('receipt','production','writeoff','transfer','inventory','sale')),
  number          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  doc_date        TEXT NOT NULL,
  location_id     INTEGER REFERENCES locations(id),
  dest_location_id INTEGER REFERENCES locations(id),
  supplier_id     INTEGER REFERENCES suppliers(id),
  user_id         INTEGER REFERENCES users(id),
  item_id         INTEGER REFERENCES items(id),   -- производство: что изготовили
  recipe_id       INTEGER REFERENCES recipes(id),
  batches         REAL,        -- производство: количество закладок
  expected_qty    REAL,        -- производство: плановый выход
  output_qty      REAL,        -- производство: фактический выход
  variance_pct    REAL,        -- отклонение факта от плана, %
  reason          TEXT,        -- списание: причина
  comment         TEXT,
  total_cost      REAL NOT NULL DEFAULT 0,
  total_revenue   REAL NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  voided_at       TEXT,
  voided_by       INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_documents_type_date ON documents(type, doc_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_number ON documents(type, number);

CREATE TABLE IF NOT EXISTS doc_lines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id       INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id),
  role         TEXT NOT NULL DEFAULT 'line' CHECK (role IN ('line','component','output')),
  qty          REAL NOT NULL,
  expected_qty REAL,   -- инвентаризация: учётный остаток на момент пересчёта
  unit_cost    REAL NOT NULL DEFAULT 0,
  total_cost   REAL NOT NULL DEFAULT 0,
  unit_price   REAL NOT NULL DEFAULT 0, -- продажа
  note         TEXT,
  sort         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_doc_lines_doc ON doc_lines(doc_id);

-- Партии (для FEFO-списания, себестоимости и контроля сроков годности).
CREATE TABLE IF NOT EXISTS batches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  code        TEXT,
  qty_initial REAL NOT NULL,
  qty_left    REAL NOT NULL,
  unit_cost   REAL NOT NULL DEFAULT 0,
  produced_at TEXT NOT NULL,
  expires_at  TEXT,
  doc_id      INTEGER REFERENCES documents(id),
  source      TEXT
);
CREATE INDEX IF NOT EXISTS idx_batches_pick ON batches(item_id, location_id, qty_left);

-- Журнал движений: единственный источник правды по остаткам.
CREATE TABLE IF NOT EXISTS movements (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id      INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  doc_type    TEXT NOT NULL,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  batch_id    INTEGER REFERENCES batches(id),
  qty         REAL NOT NULL,   -- со знаком: приход +, расход -
  value       REAL NOT NULL,   -- деньги со знаком
  user_id     INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_movements_item ON movements(item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_movements_doc ON movements(doc_id);

-- Кэш остатков (item + склад).
CREATE TABLE IF NOT EXISTS stock (
  item_id     INTEGER NOT NULL REFERENCES items(id),
  location_id INTEGER NOT NULL REFERENCES locations(id),
  qty         REAL NOT NULL DEFAULT 0,
  value       REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, location_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id),
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  INTEGER,
  details    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export const DEFAULT_SETTINGS = {
  company_name: 'Кондитерский цех',
  currency: '₽',
  yield_tolerance_pct: '5',      // допустимое отклонение выхода, %
  expiry_warn_hours: '24',       // за сколько часов предупреждать о сроке
  allow_negative_stock: '1',     // разрешить уход остатка в минус (с пометкой)
  writeoff_reasons: 'Брак,Порча,Истёк срок,Дегустация,Проливы и потери,Персонал,Прочее'
};

let _db = null;

export function openDb(file) {
  const path = file || process.env.PASTRY_DB || resolve(ROOT, 'data', 'pastry.db');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
  return db;
}

export function getDb() {
  if (!_db) _db = openDb();
  return _db;
}

export function setDb(db) {
  _db = db;
  return db;
}

/** Транзакция: любая ошибка внутри откатывает все изменения. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* уже откатилось */ }
    throw err;
  }
}

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}

export function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function audit(db, userId, action, entity, entityId, details) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)')
    .run(userId ?? null, action, entity ?? null, entityId ?? null, details ? JSON.stringify(details) : null);
}
