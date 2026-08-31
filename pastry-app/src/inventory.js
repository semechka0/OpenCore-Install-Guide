/**
 * Складское ядро: партии, FEFO-списание, себестоимость, остатки.
 *
 * Правила:
 *  - Любое изменение остатка проходит через движение (movements) и партию (batches).
 *  - Списание идёт по FEFO (first expired, first out): сначала уходит то, что раньше портится.
 *  - Себестоимость считается по фактической стоимости списанных партий.
 */
import { getSetting } from './db.js';

/**
 * Округление с поправкой на двоичную арифметику: 14.25 → 14.3, а не 14.2.
 * Половина всегда уходит от нуля, как принято в бухгалтерии.
 */
export const round = (n, p = 6) => {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  const f = 10 ** p;
  const scaled = x * f * (1 + Number.EPSILON);
  return (scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)) / f;
};
export const money = (n) => round(n, 4);

export const DOC_TITLES = {
  receipt: 'Приход',
  production: 'Производство',
  writeoff: 'Списание',
  transfer: 'Перемещение',
  inventory: 'Инвентаризация',
  sale: 'Продажа'
};

const NUM_PREFIX = {
  receipt: 'ПР', production: 'ЗАГ', writeoff: 'СП', transfer: 'ПМ', inventory: 'ИНВ', sale: 'РЕАЛ'
};

export function nextNumber(db, type, date) {
  const year = String(date || new Date().toISOString()).slice(0, 4);
  const row = db.prepare(
    `SELECT number FROM documents WHERE type = ? AND number LIKE ? ORDER BY id DESC LIMIT 1`
  ).get(type, `${NUM_PREFIX[type]}-${year}-%`);
  const last = row ? parseInt(String(row.number).split('-').pop(), 10) : 0;
  return `${NUM_PREFIX[type]}-${year}-${String(last + 1).padStart(4, '0')}`;
}

export function nowIso() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** Срок годности от даты изготовления и полки хранения в часах. */
export function computeExpiry(producedAt, shelfLifeHours) {
  if (!shelfLifeHours || shelfLifeHours <= 0) return null;
  const base = new Date(String(producedAt).replace(' ', 'T') + (String(producedAt).length <= 10 ? 'T00:00:00' : ''));
  const d = isNaN(base.getTime()) ? new Date() : base;
  return new Date(d.getTime() + shelfLifeHours * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}

export function applyStock(db, itemId, locationId, dQty, dValue) {
  db.prepare(`INSERT INTO stock (item_id, location_id, qty, value) VALUES (?, ?, ?, ?)
              ON CONFLICT(item_id, location_id) DO UPDATE SET
                qty = round(stock.qty + excluded.qty, 6),
                value = round(stock.value + excluded.value, 4)`)
    .run(itemId, locationId, round(dQty), money(dValue));
}

export function stockOf(db, itemId, locationId) {
  const row = db.prepare('SELECT qty, value FROM stock WHERE item_id = ? AND location_id = ?')
    .get(itemId, locationId);
  return row ? { qty: row.qty, value: row.value } : { qty: 0, value: 0 };
}

export function totalStockOf(db, itemId) {
  const row = db.prepare('SELECT COALESCE(SUM(qty),0) qty, COALESCE(SUM(value),0) value FROM stock WHERE item_id = ?')
    .get(itemId);
  return { qty: row.qty, value: row.value };
}

function addMovement(db, m) {
  db.prepare(`INSERT INTO movements (doc_id, doc_type, item_id, location_id, batch_id, qty, value, user_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(m.docId ?? null, m.docType, m.itemId, m.locationId, m.batchId ?? null,
      round(m.qty), money(m.value), m.userId ?? null, m.createdAt || nowIso());
  applyStock(db, m.itemId, m.locationId, m.qty, m.value);
}

/**
 * Приход количества на склад отдельной партией.
 * @returns {{batchId:number, cost:number}}
 */
export function receiveBatch(db, opts) {
  const { docId, docType, itemId, locationId, qty, unitCost = 0, userId } = opts;
  if (!(qty > 0)) throw new Error('Количество прихода должно быть больше нуля');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) throw new Error(`Позиция #${itemId} не найдена`);
  const producedAt = opts.producedAt || nowIso();
  const expiresAt = opts.expiresAt ?? computeExpiry(producedAt, item.shelf_life_h);
  const info = db.prepare(`INSERT INTO batches (item_id, location_id, code, qty_initial, qty_left, unit_cost, produced_at, expires_at, doc_id, source)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(itemId, locationId, opts.code ?? null, round(qty), round(qty), money(unitCost),
      producedAt, expiresAt, docId ?? null, opts.source || docType);
  const batchId = Number(info.lastInsertRowid);
  addMovement(db, { docId, docType, itemId, locationId, batchId, qty, value: qty * unitCost, userId, createdAt: opts.createdAt });
  if (unitCost > 0) db.prepare('UPDATE items SET last_cost = ? WHERE id = ?').run(money(unitCost), itemId);
  return { batchId, cost: money(qty * unitCost) };
}

/**
 * Списание количества со склада по FEFO.
 * Если партий не хватает — остаток уходит в минус по последней известной себестоимости
 * (когда это разрешено настройкой allow_negative_stock).
 * @returns {{cost:number, allocations:Array, shortage:number}}
 */
export function consumeFEFO(db, opts) {
  const { docId, docType, itemId, locationId, qty, userId } = opts;
  if (!(qty > 0)) throw new Error('Количество списания должно быть больше нуля');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) throw new Error(`Позиция #${itemId} не найдена`);

  const lots = db.prepare(
    `SELECT * FROM batches WHERE item_id = ? AND location_id = ? AND qty_left > 0
     ORDER BY COALESCE(expires_at, produced_at), id`
  ).all(itemId, locationId);

  let remaining = round(qty);
  let cost = 0;
  const allocations = [];

  for (const lot of lots) {
    if (remaining <= 1e-9) break;
    const take = Math.min(lot.qty_left, remaining);
    db.prepare('UPDATE batches SET qty_left = round(qty_left - ?, 6) WHERE id = ?').run(round(take), lot.id);
    addMovement(db, {
      docId, docType, itemId, locationId, batchId: lot.id,
      qty: -take, value: -take * lot.unit_cost, userId, createdAt: opts.createdAt
    });
    cost += take * lot.unit_cost;
    allocations.push({ batchId: lot.id, qty: round(take), unitCost: lot.unit_cost, expiresAt: lot.expires_at });
    remaining = round(remaining - take);
  }

  let shortage = 0;
  if (remaining > 1e-9) {
    if (getSetting(db, 'allow_negative_stock') !== '1') {
      const have = round(qty - remaining);
      throw new Error(`Недостаточно «${item.name}» на складе: нужно ${round(qty, 3)} ${item.unit}, есть ${round(have, 3)} ${item.unit}`);
    }
    shortage = remaining;
    const unitCost = item.last_cost || 0;
    // Партия с отрицательным остатком: остаток уходит в минус и будет закрыт ближайшим приходом.
    const info = db.prepare(`INSERT INTO batches (item_id, location_id, code, qty_initial, qty_left, unit_cost, produced_at, expires_at, doc_id, source)
                             VALUES (?, ?, 'ДЕФИЦИТ', 0, ?, ?, ?, NULL, ?, 'shortage')`)
      .run(itemId, locationId, round(-remaining), money(unitCost), opts.createdAt || nowIso(), docId ?? null);
    const batchId = Number(info.lastInsertRowid);
    addMovement(db, {
      docId, docType, itemId, locationId, batchId,
      qty: -remaining, value: -remaining * unitCost, userId, createdAt: opts.createdAt
    });
    cost += remaining * unitCost;
    allocations.push({ batchId, qty: round(remaining), unitCost, shortage: true });
  }

  return { cost: money(cost), allocations, shortage: round(shortage) };
}

/**
 * Отмена (распроведение) документа: движения разворачиваются в обратную сторону.
 * Приходную партию нельзя отменить, если из неё уже что-то списали.
 */
export function voidDocument(db, docId, userId) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc) throw new Error('Документ не найден');
  if (doc.status === 'void') throw new Error('Документ уже отменён');

  const movs = db.prepare('SELECT * FROM movements WHERE doc_id = ? ORDER BY id DESC').all(docId);
  for (const m of movs) {
    if (m.batch_id) {
      const lot = db.prepare('SELECT * FROM batches WHERE id = ?').get(m.batch_id);
      if (m.qty > 0) {
        // Отменяем приход: партия должна остаться нетронутой.
        if (lot.qty_left + 1e-9 < m.qty) {
          const item = db.prepare('SELECT name FROM items WHERE id = ?').get(m.item_id);
          throw new Error(`Нельзя отменить: из партии «${item?.name || m.item_id}» уже списано. Сделайте корректирующий документ.`);
        }
        db.prepare('UPDATE batches SET qty_left = round(qty_left - ?, 6) WHERE id = ?').run(round(m.qty), lot.id);
      } else {
        db.prepare('UPDATE batches SET qty_left = round(qty_left + ?, 6) WHERE id = ?').run(round(-m.qty), lot.id);
      }
    }
    addMovement(db, {
      docId, docType: doc.type + ':void', itemId: m.item_id, locationId: m.location_id,
      batchId: m.batch_id, qty: -m.qty, value: -m.value, userId
    });
  }
  db.prepare(`UPDATE documents SET status = 'void', voided_at = ?, voided_by = ? WHERE id = ?`)
    .run(nowIso(), userId ?? null, docId);
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
}

/** Разузлование техкарты до сырья: сколько чего нужно на qty готовой позиции. */
export function explode(db, itemId, qty, depth = 0, acc = null, path = []) {
  const out = acc || { raw: new Map(), semi: new Map(), missingRecipes: [] };
  if (depth > 12) throw new Error('Циклическая техкарта: ' + path.join(' → '));
  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(itemId);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return out;
  if (!recipe) {
    if (item.kind !== 'raw') out.missingRecipes.push({ id: item.id, name: item.name });
    const cur = out.raw.get(itemId) || { item, qty: 0 };
    cur.qty = round(cur.qty + qty);
    out.raw.set(itemId, cur);
    return out;
  }
  const factor = qty / recipe.output_qty;
  const lines = db.prepare('SELECT * FROM recipe_lines WHERE recipe_id = ? ORDER BY sort, id').all(recipe.id);
  for (const line of lines) {
    const child = db.prepare('SELECT * FROM items WHERE id = ?').get(line.item_id);
    const need = round(line.qty * factor);
    if (child.kind === 'raw') {
      const cur = out.raw.get(child.id) || { item: child, qty: 0 };
      cur.qty = round(cur.qty + need);
      out.raw.set(child.id, cur);
    } else {
      const cur = out.semi.get(child.id) || { item: child, qty: 0 };
      cur.qty = round(cur.qty + need);
      out.semi.set(child.id, cur);
      explode(db, child.id, need, depth + 1, out, [...path, item.name]);
    }
  }
  return out;
}

/** Расчётная себестоимость единицы позиции по техкарте (по последним ценам сырья). */
export function calcCost(db, itemId, depth = 0) {
  if (depth > 12) return 0;
  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(itemId);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return 0;
  if (!recipe) return item.last_cost || 0;
  const lines = db.prepare('SELECT * FROM recipe_lines WHERE recipe_id = ?').all(recipe.id);
  let sum = 0;
  for (const line of lines) sum += line.qty * calcCost(db, line.item_id, depth + 1);
  return money(sum / recipe.output_qty);
}
