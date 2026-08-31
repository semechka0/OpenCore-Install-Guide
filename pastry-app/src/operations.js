/**
 * Операции цеха: приход, производство (заготовка), списание, перемещение,
 * инвентаризация, реализация. Каждый документ проводится атомарно.
 */
import { tx, getSetting, audit } from './db.js';
import {
  consumeFEFO, receiveBatch, nextNumber, nowIso, computeExpiry, round, money,
  stockOf, explode, calcCost
} from './inventory.js';

const num = (v, def = 0) => {
  const n = Number(String(v ?? '').toString().replace(',', '.'));
  return Number.isFinite(n) ? n : def;
};

function createDoc(db, type, data) {
  const doc_date = data.date || nowIso();
  const number = data.number || nextNumber(db, type, doc_date);
  const info = db.prepare(
    `INSERT INTO documents (type, number, doc_date, location_id, dest_location_id, supplier_id, user_id,
        item_id, recipe_id, batches, expected_qty, output_qty, variance_pct, reason, comment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(type, number, doc_date, data.locationId ?? null, data.destLocationId ?? null, data.supplierId ?? null,
    data.userId ?? null, data.itemId ?? null, data.recipeId ?? null, data.batches ?? null,
    data.expectedQty ?? null, data.outputQty ?? null, data.variancePct ?? null,
    data.reason ?? null, data.comment ?? null);
  return Number(info.lastInsertRowid);
}

function addLine(db, docId, line) {
  db.prepare(`INSERT INTO doc_lines (doc_id, item_id, role, qty, expected_qty, unit_cost, total_cost, unit_price, note, sort)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(docId, line.itemId, line.role || 'line', round(line.qty), line.expectedQty ?? null,
      money(line.unitCost || 0), money(line.totalCost || 0), money(line.unitPrice || 0),
      line.note ?? null, line.sort ?? 0);
}

function finishDoc(db, docId, totals) {
  db.prepare('UPDATE documents SET total_cost = ?, total_revenue = ? WHERE id = ?')
    .run(money(totals.cost || 0), money(totals.revenue || 0), docId);
  return getDocument(db, docId);
}

export function getDocument(db, id) {
  const doc = db.prepare(
    `SELECT d.*, l.name AS location_name, dl.name AS dest_location_name, s.name AS supplier_name,
            u.name AS user_name, i.name AS item_name, i.unit AS item_unit
     FROM documents d
     LEFT JOIN locations l ON l.id = d.location_id
     LEFT JOIN locations dl ON dl.id = d.dest_location_id
     LEFT JOIN suppliers s ON s.id = d.supplier_id
     LEFT JOIN users u ON u.id = d.user_id
     LEFT JOIN items i ON i.id = d.item_id
     WHERE d.id = ?`).get(id);
  if (!doc) return null;
  doc.lines = db.prepare(
    `SELECT dl.*, i.name AS item_name, i.unit, i.kind
     FROM doc_lines dl JOIN items i ON i.id = dl.item_id
     WHERE dl.doc_id = ? ORDER BY dl.role DESC, dl.sort, dl.id`).all(id);
  return doc;
}

/* ------------------------------- Приход ------------------------------- */

export function createReceipt(db, user, data) {
  const lines = (data.lines || []).filter(l => l.itemId && num(l.qty) > 0);
  if (!lines.length) throw new Error('Добавьте хотя бы одну строку прихода');
  if (!data.locationId) throw new Error('Укажите склад');
  return tx(db, () => {
    const docId = createDoc(db, 'receipt', { ...data, userId: user?.id });
    let cost = 0;
    lines.forEach((l, idx) => {
      const qty = num(l.qty);
      // Цена может быть введена за единицу или суммой по строке.
      const unitCost = num(l.unitCost) > 0 ? num(l.unitCost) : (num(l.totalCost) > 0 ? num(l.totalCost) / qty : 0);
      receiveBatch(db, {
        docId, docType: 'receipt', itemId: l.itemId, locationId: data.locationId,
        qty, unitCost, userId: user?.id, code: l.code || null,
        producedAt: data.date || nowIso(), expiresAt: l.expiresAt || undefined
      });
      addLine(db, docId, { itemId: l.itemId, qty, unitCost, totalCost: qty * unitCost, note: l.note, sort: idx });
      cost += qty * unitCost;
    });
    audit(db, user?.id, 'receipt.create', 'documents', docId, { lines: lines.length, cost: money(cost) });
    return finishDoc(db, docId, { cost });
  });
}

/* ---------------------------- Производство ---------------------------- */

/** Предзаполнение формы заготовки по техкарте. */
export function productionPreview(db, itemId, batches, locationId) {
  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(itemId);
  if (!recipe) throw new Error('У позиции нет техкарты');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  const k = num(batches, 1);
  const lines = db.prepare(
    `SELECT rl.*, i.name AS item_name, i.unit, i.kind, i.last_cost
     FROM recipe_lines rl JOIN items i ON i.id = rl.item_id
     WHERE rl.recipe_id = ? ORDER BY rl.sort, rl.id`).all(recipe.id);
  return {
    item,
    recipe,
    expectedQty: round(recipe.output_qty * k * (1 - recipe.loss_pct / 100), 3),
    grossQty: round(recipe.output_qty * k, 3),
    components: lines.map(l => ({
      itemId: l.item_id,
      name: l.item_name,
      unit: l.unit,
      kind: l.kind,
      qty: round(l.qty * k, 3),
      netQty: round(l.qty * k * (1 - l.loss_pct / 100), 3),
      lossPct: l.loss_pct,
      available: locationId ? stockOf(db, l.item_id, Number(locationId)).qty : null,
      note: l.note
    }))
  };
}

/**
 * Заготовка: сырьё/ПФ уходят со склада, на склад приходит ПФ или изделие.
 * Фактический выход вводится вручную — расхождение с планом фиксируется как погрешность.
 */
export function createProduction(db, user, data) {
  const itemId = Number(data.itemId);
  if (!itemId) throw new Error('Укажите, что изготавливаем');
  const outputQty = num(data.outputQty);
  if (!(outputQty > 0)) throw new Error('Укажите фактический выход');
  const srcLoc = Number(data.locationId);
  if (!srcLoc) throw new Error('Укажите склад списания сырья');
  const destLoc = Number(data.destLocationId) || srcLoc;

  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(itemId);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) throw new Error('Позиция не найдена');

  const k = num(data.batches, 1) || 1;
  let components = (data.components || []).filter(c => c.itemId && num(c.qty) > 0);
  if (!components.length) {
    if (!recipe) throw new Error('Нет техкарты и не переданы компоненты');
    components = productionPreview(db, itemId, k).components.map(c => ({ itemId: c.itemId, qty: c.qty }));
  }

  const expectedQty = data.expectedQty != null ? num(data.expectedQty)
    : (recipe ? round(recipe.output_qty * k * (1 - recipe.loss_pct / 100), 3) : outputQty);
  const variance = expectedQty > 0 ? round((outputQty - expectedQty) / expectedQty * 100, 2) : 0;

  return tx(db, () => {
    const docId = createDoc(db, 'production', {
      ...data, userId: user?.id, locationId: srcLoc, destLocationId: destLoc,
      itemId, recipeId: recipe?.id ?? null, batches: k,
      expectedQty, outputQty, variancePct: variance
    });

    let cost = 0;
    components.forEach((c, idx) => {
      const qty = num(c.qty);
      const res = consumeFEFO(db, {
        docId, docType: 'production', itemId: Number(c.itemId), locationId: srcLoc,
        qty, userId: user?.id, createdAt: data.date
      });
      cost += res.cost;
      addLine(db, docId, {
        itemId: Number(c.itemId), role: 'component', qty, unitCost: qty ? res.cost / qty : 0,
        totalCost: res.cost, note: c.note, sort: idx
      });
    });

    const unitCost = outputQty > 0 ? cost / outputQty : 0;
    receiveBatch(db, {
      docId, docType: 'production', itemId, locationId: destLoc, qty: outputQty, unitCost,
      userId: user?.id, producedAt: data.date || nowIso(),
      expiresAt: data.expiresAt || computeExpiry(data.date || nowIso(), item.shelf_life_h),
      code: data.batchCode || null, source: 'production'
    });
    addLine(db, docId, { itemId, role: 'output', qty: outputQty, unitCost, totalCost: cost, sort: 999 });

    audit(db, user?.id, 'production.create', 'documents', docId, { item: item.name, outputQty, variance });
    const doc = finishDoc(db, docId, { cost });
    doc.tolerance = num(getSetting(db, 'yield_tolerance_pct'), 5);
    doc.outOfTolerance = Math.abs(variance) > doc.tolerance;
    return doc;
  });
}

/* ------------------------------ Списание ------------------------------ */

export function createWriteoff(db, user, data) {
  const lines = (data.lines || []).filter(l => l.itemId && num(l.qty) > 0);
  if (!lines.length) throw new Error('Добавьте хотя бы одну строку списания');
  if (!data.locationId) throw new Error('Укажите склад');
  if (!data.reason) throw new Error('Укажите причину списания');
  return tx(db, () => {
    const docId = createDoc(db, 'writeoff', { ...data, userId: user?.id });
    let cost = 0;
    lines.forEach((l, idx) => {
      const qty = num(l.qty);
      const res = consumeFEFO(db, {
        docId, docType: 'writeoff', itemId: Number(l.itemId), locationId: Number(data.locationId),
        qty, userId: user?.id, createdAt: data.date
      });
      cost += res.cost;
      addLine(db, docId, { itemId: Number(l.itemId), qty, unitCost: qty ? res.cost / qty : 0, totalCost: res.cost, note: l.note, sort: idx });
    });
    audit(db, user?.id, 'writeoff.create', 'documents', docId, { reason: data.reason, cost: money(cost) });
    return finishDoc(db, docId, { cost });
  });
}

/* ---------------------------- Перемещение ----------------------------- */

export function createTransfer(db, user, data) {
  const lines = (data.lines || []).filter(l => l.itemId && num(l.qty) > 0);
  if (!lines.length) throw new Error('Добавьте хотя бы одну строку');
  const src = Number(data.locationId), dst = Number(data.destLocationId);
  if (!src || !dst) throw new Error('Укажите склад-источник и склад-получатель');
  if (src === dst) throw new Error('Склады должны отличаться');
  return tx(db, () => {
    const docId = createDoc(db, 'transfer', { ...data, userId: user?.id });
    let cost = 0;
    lines.forEach((l, idx) => {
      const qty = num(l.qty);
      const res = consumeFEFO(db, {
        docId, docType: 'transfer', itemId: Number(l.itemId), locationId: src, qty, userId: user?.id, createdAt: data.date
      });
      // На принимающем складе восстанавливаем партии: сохраняются и себестоимость, и срок годности.
      for (const a of res.allocations) {
        receiveBatch(db, {
          docId, docType: 'transfer', itemId: Number(l.itemId), locationId: dst, qty: a.qty,
          unitCost: a.unitCost, userId: user?.id, producedAt: data.date || nowIso(),
          expiresAt: a.expiresAt ?? null, source: 'transfer'
        });
      }
      cost += res.cost;
      addLine(db, docId, { itemId: Number(l.itemId), qty, unitCost: qty ? res.cost / qty : 0, totalCost: res.cost, note: l.note, sort: idx });
    });
    audit(db, user?.id, 'transfer.create', 'documents', docId, { from: src, to: dst });
    return finishDoc(db, docId, { cost });
  });
}

/* --------------------------- Инвентаризация --------------------------- */

/** Ведомость для пересчёта: учётные остатки склада. */
export function inventorySheet(db, locationId, kind) {
  const params = [Number(locationId)];
  let sql = `SELECT i.id AS item_id, i.name, i.unit, i.kind, i.category,
                    COALESCE(s.qty, 0) AS expected_qty, COALESCE(s.value, 0) AS value
             FROM items i
             LEFT JOIN stock s ON s.item_id = i.id AND s.location_id = ?
             WHERE i.archived = 0`;
  if (kind) { sql += ' AND i.kind = ?'; params.push(kind); }
  sql += ' ORDER BY i.kind, i.category, i.name';
  return db.prepare(sql).all(...params);
}

/** Проведение инвентаризации: расхождения превращаются в приход/списание. */
export function createInventory(db, user, data) {
  const locationId = Number(data.locationId);
  if (!locationId) throw new Error('Укажите склад');
  const lines = (data.lines || []).filter(l => l.itemId && l.actualQty !== '' && l.actualQty != null);
  if (!lines.length) throw new Error('Заполните фактические остатки');
  return tx(db, () => {
    const docId = createDoc(db, 'inventory', { ...data, userId: user?.id });
    let cost = 0, surplus = 0, shortage = 0;
    lines.forEach((l, idx) => {
      const itemId = Number(l.itemId);
      const actual = num(l.actualQty);
      const expected = stockOf(db, itemId, locationId).qty;
      const diff = round(actual - expected);
      let unitCost = 0, lineCost = 0;
      if (Math.abs(diff) > 1e-9) {
        if (diff < 0) {
          const res = consumeFEFO(db, { docId, docType: 'inventory', itemId, locationId, qty: -diff, userId: user?.id, createdAt: data.date });
          lineCost = -res.cost; shortage += res.cost;
          unitCost = res.cost / -diff;
        } else {
          const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
          const lot = db.prepare(`SELECT unit_cost FROM batches WHERE item_id = ? AND location_id = ? AND qty_left > 0
                                  ORDER BY id DESC LIMIT 1`).get(itemId, locationId);
          unitCost = lot?.unit_cost ?? item.last_cost ?? 0;
          receiveBatch(db, {
            docId, docType: 'inventory', itemId, locationId, qty: diff, unitCost, userId: user?.id,
            producedAt: data.date || nowIso(), source: 'inventory', code: 'ИЗЛИШЕК'
          });
          lineCost = diff * unitCost; surplus += lineCost;
        }
        cost += lineCost;
      }
      addLine(db, docId, {
        itemId, qty: diff, expectedQty: expected, unitCost, totalCost: lineCost, note: l.note, sort: idx
      });
    });
    audit(db, user?.id, 'inventory.create', 'documents', docId, { surplus: money(surplus), shortage: money(shortage) });
    const doc = finishDoc(db, docId, { cost });
    doc.surplus = money(surplus);
    doc.shortage = money(shortage);
    return doc;
  });
}

/* ----------------------------- Реализация ----------------------------- */

export function createSale(db, user, data) {
  const lines = (data.lines || []).filter(l => l.itemId && num(l.qty) > 0);
  if (!lines.length) throw new Error('Добавьте хотя бы одну позицию');
  const locationId = Number(data.locationId);
  if (!locationId) throw new Error('Укажите склад/точку');
  return tx(db, () => {
    const docId = createDoc(db, 'sale', { ...data, userId: user?.id });
    let cost = 0, revenue = 0;
    lines.forEach((l, idx) => {
      const itemId = Number(l.itemId);
      const qty = num(l.qty);
      const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
      const price = l.unitPrice != null && l.unitPrice !== '' ? num(l.unitPrice) : (item?.sale_price || 0);
      const res = consumeFEFO(db, { docId, docType: 'sale', itemId, locationId, qty, userId: user?.id, createdAt: data.date });
      cost += res.cost; revenue += qty * price;
      addLine(db, docId, {
        itemId, qty, unitCost: qty ? res.cost / qty : 0, totalCost: res.cost,
        unitPrice: price, note: l.note, sort: idx
      });
    });
    audit(db, user?.id, 'sale.create', 'documents', docId, { revenue: money(revenue) });
    return finishDoc(db, docId, { cost, revenue });
  });
}

/* ---------------------- Планирование производства --------------------- */

/**
 * План на смену: что производить и чего не хватает на складе.
 * targets — [{itemId, qty}]; если не переданы, берём дефицит до целевого остатка (par_stock).
 */
export function productionPlan(db, { targets, locationId, displayLocationId } = {}) {
  const loc = Number(locationId) || db.prepare(`SELECT id FROM locations WHERE archived = 0 ORDER BY id LIMIT 1`).get()?.id;
  let list = (targets || []).filter(t => t.itemId && num(t.qty) > 0)
    .map(t => ({ itemId: Number(t.itemId), qty: num(t.qty) }));

  if (!list.length) {
    const rows = db.prepare(
      `SELECT i.id, i.par_stock, COALESCE(SUM(s.qty), 0) AS qty
       FROM items i LEFT JOIN stock s ON s.item_id = i.id
       WHERE i.archived = 0 AND i.kind = 'product' AND i.par_stock > 0
       GROUP BY i.id HAVING COALESCE(SUM(s.qty), 0) < i.par_stock`).all();
    list = rows.map(r => ({ itemId: r.id, qty: round(r.par_stock - r.qty, 3) }));
  }

  const acc = { raw: new Map(), semi: new Map(), missingRecipes: [] };
  const products = [];
  for (const t of list) {
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(t.itemId);
    if (!item) continue;
    explode(db, t.itemId, t.qty, 0, acc);
    products.push({
      itemId: item.id, name: item.name, unit: item.unit, qty: t.qty,
      inStock: round(db.prepare('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE item_id = ?').get(item.id).q, 3),
      cost: money(calcCost(db, item.id) * t.qty)
    });
  }

  const mapRows = (m) => [...m.values()].map(({ item, qty }) => {
    const onHand = round(db.prepare('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE item_id = ?').get(item.id).q, 3);
    const atLoc = loc ? round(stockOf(db, item.id, loc).qty, 3) : onHand;
    const deficit = round(Math.max(0, qty - onHand), 3);
    return {
      itemId: item.id, name: item.name, unit: item.unit, kind: item.kind, category: item.category,
      need: round(qty, 3), onHand, atLoc, deficit,
      unitCost: item.kind === 'raw' ? item.last_cost : calcCost(db, item.id),
      packSize: item.pack_size,
      toBuy: item.pack_size > 0 ? round(Math.ceil(deficit / item.pack_size) * item.pack_size, 3) : deficit
    };
  }).sort((a, b) => b.deficit - a.deficit || a.name.localeCompare(b.name, 'ru'));

  const raw = mapRows(acc.raw);
  const semi = mapRows(acc.semi);
  return {
    products,
    semi,
    raw,
    purchase: raw.filter(r => r.deficit > 0),
    purchaseCost: money(raw.reduce((s, r) => s + (r.deficit > 0 ? r.toBuy * (r.unitCost || 0) : 0), 0)),
    planCost: money(products.reduce((s, p) => s + p.cost, 0)),
    missingRecipes: acc.missingRecipes
  };
}
