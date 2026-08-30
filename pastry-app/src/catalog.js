/** Справочники: номенклатура, техкарты, склады, поставщики. */
import { audit } from './db.js';
import { round, calcCost } from './inventory.js';

const num = (v, def = 0) => {
  if (v === '' || v === null || v === undefined) return def;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : def;
};

export const UNITS = ['г', 'мл', 'шт'];
export const KINDS = ['raw', 'semi', 'product'];

const ITEM_FIELDS = ['sku', 'name', 'kind', 'unit', 'category', 'shelf_life_h', 'min_stock',
  'par_stock', 'sale_price', 'last_cost', 'pack_size', 'barcode', 'notes', 'archived'];

function normalizeItem(data, existing) {
  const out = { ...(existing || {}) };
  const map = {
    sku: 'sku', name: 'name', kind: 'kind', unit: 'unit', category: 'category',
    shelfLifeH: 'shelf_life_h', minStock: 'min_stock', parStock: 'par_stock',
    salePrice: 'sale_price', lastCost: 'last_cost', packSize: 'pack_size',
    barcode: 'barcode', notes: 'notes', archived: 'archived'
  };
  for (const [k, col] of Object.entries(map)) {
    const v = data[k] !== undefined ? data[k] : data[col];
    if (v === undefined) continue;
    if (['shelf_life_h', 'min_stock', 'par_stock', 'sale_price', 'last_cost', 'pack_size'].includes(col)) {
      out[col] = v === '' || v === null ? null : num(v);
    } else if (col === 'archived') out[col] = v ? 1 : 0;
    else out[col] = v === '' ? null : v;
  }
  if (!out.name) throw new Error('Укажите название позиции');
  if (!KINDS.includes(out.kind)) throw new Error('Укажите вид: сырьё, ПФ или изделие');
  if (!UNITS.includes(out.unit)) throw new Error('Единица измерения: г, мл или шт');
  for (const f of ['min_stock', 'par_stock', 'sale_price', 'last_cost']) out[f] = out[f] ?? 0;
  return out;
}

export function listItems(db, { kind, q, archived = 0, withStock = true } = {}) {
  const params = [];
  let sql = `SELECT i.*${withStock ? ', COALESCE((SELECT SUM(qty) FROM stock s WHERE s.item_id = i.id), 0) AS qty' : ''},
                    EXISTS(SELECT 1 FROM recipes r WHERE r.item_id = i.id) AS has_recipe
             FROM items i WHERE 1 = 1 `;
  if (archived !== 'all') { sql += ' AND i.archived = ? '; params.push(archived ? 1 : 0); }
  if (kind) { sql += ' AND i.kind = ? '; params.push(kind); }
  if (q) { sql += ' AND (i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR i.barcode LIKE ?) '; params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY i.kind, i.name ';
  return db.prepare(sql).all(...params).map(r => ({ ...r, qty: round(r.qty || 0, 3) }));
}

export function getItem(db, id) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id));
  if (!item) return null;
  item.stock = db.prepare(
    `SELECT l.id AS location_id, l.name AS location_name, s.qty, s.value
     FROM stock s JOIN locations l ON l.id = s.location_id
     WHERE s.item_id = ? AND (s.qty <> 0 OR s.value <> 0)`).all(item.id)
    .map(r => ({ ...r, qty: round(r.qty, 3) }));
  item.totalQty = round(item.stock.reduce((s, r) => s + r.qty, 0), 3);
  item.recipe = getRecipe(db, item.id);
  item.batches = db.prepare(
    `SELECT b.*, l.name AS location_name FROM batches b JOIN locations l ON l.id = b.location_id
     WHERE b.item_id = ? AND b.qty_left <> 0 ORDER BY COALESCE(b.expires_at, b.produced_at)`).all(item.id)
    .map(b => ({ ...b, qty_left: round(b.qty_left, 3) }));
  item.calcCost = calcCost(db, item.id);
  return item;
}

export function createItem(db, user, data) {
  const it = normalizeItem(data);
  const cols = ITEM_FIELDS.filter(f => it[f] !== undefined);
  const info = db.prepare(
    `INSERT INTO items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  ).run(...cols.map(c => it[c] ?? null));
  const id = Number(info.lastInsertRowid);
  audit(db, user?.id, 'item.create', 'items', id, { name: it.name });
  return getItem(db, id);
}

export function updateItem(db, user, id, data) {
  const existing = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id));
  if (!existing) throw new Error('Позиция не найдена');
  const it = normalizeItem(data, existing);
  const cols = ITEM_FIELDS;
  db.prepare(`UPDATE items SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...cols.map(c => it[c] ?? null), Number(id));
  audit(db, user?.id, 'item.update', 'items', Number(id), { name: it.name });
  return getItem(db, id);
}

export function archiveItem(db, user, id) {
  const stock = db.prepare('SELECT COALESCE(SUM(qty), 0) q FROM stock WHERE item_id = ?').get(Number(id)).q;
  if (Math.abs(stock) > 1e-6) throw new Error('Нельзя убрать позицию с ненулевым остатком — сначала спишите или обнулите её');
  db.prepare('UPDATE items SET archived = 1 WHERE id = ?').run(Number(id));
  audit(db, user?.id, 'item.archive', 'items', Number(id));
  return { ok: true };
}

/* ------------------------------ Техкарты ------------------------------ */

export function getRecipe(db, itemId) {
  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(Number(itemId));
  if (!recipe) return null;
  recipe.lines = db.prepare(
    `SELECT rl.*, i.name, i.unit, i.kind, i.last_cost
     FROM recipe_lines rl JOIN items i ON i.id = rl.item_id
     WHERE rl.recipe_id = ? ORDER BY rl.sort, rl.id`).all(recipe.id);
  return recipe;
}

export function saveRecipe(db, user, itemId, data) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(itemId));
  if (!item) throw new Error('Позиция не найдена');
  if (item.kind === 'raw') throw new Error('У сырья не может быть техкарты — смените вид позиции на ПФ или изделие');
  const outputQty = num(data.outputQty ?? data.output_qty);
  if (!(outputQty > 0)) throw new Error('Укажите выход по техкарте');
  const lines = (data.lines || []).filter(l => l.itemId && num(l.qty) > 0);
  if (!lines.length) throw new Error('Добавьте состав техкарты');
  for (const l of lines) {
    if (Number(l.itemId) === Number(itemId)) throw new Error('Позиция не может входить в собственную техкарту');
  }
  db.exec('BEGIN');
  try {
    let recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(item.id);
    if (recipe) {
      db.prepare(`UPDATE recipes SET output_qty = ?, loss_pct = ?, instructions = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(outputQty, num(data.lossPct ?? data.loss_pct), data.instructions ?? null, recipe.id);
      db.prepare('DELETE FROM recipe_lines WHERE recipe_id = ?').run(recipe.id);
    } else {
      const info = db.prepare('INSERT INTO recipes (item_id, output_qty, loss_pct, instructions) VALUES (?, ?, ?, ?)')
        .run(item.id, outputQty, num(data.lossPct ?? data.loss_pct), data.instructions ?? null);
      recipe = { id: Number(info.lastInsertRowid) };
    }
    const ins = db.prepare('INSERT INTO recipe_lines (recipe_id, item_id, qty, loss_pct, note, sort) VALUES (?, ?, ?, ?, ?, ?)');
    lines.forEach((l, i) => ins.run(recipe.id, Number(l.itemId), num(l.qty), num(l.lossPct ?? l.loss_pct), l.note || null, i));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  // Защита от циклов: разузлование бросит ошибку при рекурсии.
  checkCycles(db, item.id);
  audit(db, user?.id, 'recipe.save', 'items', item.id, { lines: lines.length });
  return getRecipe(db, item.id);
}

function checkCycles(db, itemId, seen = new Set()) {
  if (seen.has(itemId)) throw new Error('Техкарты зациклены — позиция ссылается сама на себя через состав');
  seen.add(itemId);
  const recipe = db.prepare('SELECT id FROM recipes WHERE item_id = ?').get(itemId);
  if (!recipe) return;
  for (const l of db.prepare('SELECT item_id FROM recipe_lines WHERE recipe_id = ?').all(recipe.id)) {
    checkCycles(db, l.item_id, new Set(seen));
  }
}

export function deleteRecipe(db, user, itemId) {
  db.prepare('DELETE FROM recipes WHERE item_id = ?').run(Number(itemId));
  audit(db, user?.id, 'recipe.delete', 'items', Number(itemId));
  return { ok: true };
}

/* ------------------------- Склады и поставщики ------------------------ */

export function listLocations(db, all) {
  return db.prepare(`SELECT * FROM locations ${all ? '' : 'WHERE archived = 0'} ORDER BY id`).all();
}

export function saveLocation(db, user, id, data) {
  if (!data.name) throw new Error('Укажите название склада');
  const kind = ['storage', 'kitchen', 'display'].includes(data.kind) ? data.kind : 'storage';
  if (id) {
    db.prepare('UPDATE locations SET name = ?, kind = ?, archived = ? WHERE id = ?')
      .run(data.name, kind, data.archived ? 1 : 0, Number(id));
    return db.prepare('SELECT * FROM locations WHERE id = ?').get(Number(id));
  }
  const info = db.prepare('INSERT INTO locations (name, kind) VALUES (?, ?)').run(data.name, kind);
  audit(db, user?.id, 'location.create', 'locations', Number(info.lastInsertRowid), { name: data.name });
  return db.prepare('SELECT * FROM locations WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function listSuppliers(db, all) {
  return db.prepare(`SELECT * FROM suppliers ${all ? '' : 'WHERE archived = 0'} ORDER BY name`).all();
}

export function saveSupplier(db, user, id, data) {
  if (!data.name) throw new Error('Укажите название поставщика');
  if (id) {
    db.prepare('UPDATE suppliers SET name = ?, phone = ?, note = ?, archived = ? WHERE id = ?')
      .run(data.name, data.phone || null, data.note || null, data.archived ? 1 : 0, Number(id));
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(id));
  }
  const info = db.prepare('INSERT INTO suppliers (name, phone, note) VALUES (?, ?, ?)')
    .run(data.name, data.phone || null, data.note || null);
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(info.lastInsertRowid));
}

/* ------------------------- Импорт номенклатуры ------------------------ */

export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const src = String(text).replace(/^﻿/, '');
  const delim = (src.split('\n')[0].match(/;/g) || []).length >= (src.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

const KIND_ALIASES = {
  'сырье': 'raw', 'сырьё': 'raw', 'raw': 'raw', 'продукт': 'raw',
  'пф': 'semi', 'полуфабрикат': 'semi', 'semi': 'semi',
  'изделие': 'product', 'десерт': 'product', 'product': 'product', 'готовое': 'product'
};

/**
 * Импорт номенклатуры из CSV.
 * Колонки: Название;Вид;Ед;Категория;Срок,ч;Мин.остаток;Цель;Цена продажи;Себестоимость;Фасовка;Артикул
 */
export function importItems(db, user, text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('Пустой файл');
  const header = rows[0].map(h => h.trim().toLowerCase());
  const hasHeader = header.some(h => ['название', 'наименование', 'name'].includes(h));
  const body = hasHeader ? rows.slice(1) : rows;
  const idx = (names, def) => {
    const i = header.findIndex(h => names.includes(h));
    return hasHeader && i >= 0 ? i : def;
  };
  const col = {
    name: idx(['название', 'наименование', 'name'], 0),
    kind: idx(['вид', 'тип', 'kind'], 1),
    unit: idx(['ед', 'ед.', 'единица', 'unit'], 2),
    category: idx(['категория', 'category'], 3),
    shelf: idx(['срок', 'срок,ч', 'срок годности', 'shelf'], 4),
    min: idx(['мин', 'мин.остаток', 'минимум', 'min'], 5),
    par: idx(['цель', 'целевой остаток', 'par'], 6),
    price: idx(['цена продажи', 'цена', 'price'], 7),
    cost: idx(['себестоимость', 'закупка', 'cost'], 8),
    pack: idx(['фасовка', 'pack'], 9),
    sku: idx(['артикул', 'sku'], 10)
  };
  const result = { created: 0, updated: 0, errors: [] };
  db.exec('BEGIN');
  try {
    body.forEach((r, n) => {
      const get = (i) => (i >= 0 && r[i] !== undefined ? String(r[i]).trim() : '');
      const name = get(col.name);
      if (!name) return;
      const kindRaw = get(col.kind).toLowerCase();
      const data = {
        name,
        kind: KIND_ALIASES[kindRaw] || (KINDS.includes(kindRaw) ? kindRaw : 'raw'),
        unit: UNITS.includes(get(col.unit)) ? get(col.unit) : 'г',
        category: get(col.category) || null,
        shelfLifeH: get(col.shelf) || null,
        minStock: get(col.min) || 0,
        parStock: get(col.par) || 0,
        salePrice: get(col.price) || 0,
        lastCost: get(col.cost) || 0,
        packSize: get(col.pack) || null,
        sku: get(col.sku) || null
      };
      try {
        const existing = db.prepare('SELECT id FROM items WHERE name = ? COLLATE NOCASE').get(name);
        if (existing) { updateItem(db, user, existing.id, { ...data }); result.updated++; }
        else { createItem(db, user, data); result.created++; }
      } catch (e) {
        result.errors.push(`Строка ${n + (hasHeader ? 2 : 1)}: ${e.message}`);
      }
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return result;
}
