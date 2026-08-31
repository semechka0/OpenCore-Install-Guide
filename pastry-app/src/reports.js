/** Отчёты и сводки. */
import { getSetting } from './db.js';
import { round, money, calcCost, explode } from './inventory.js';

const KIND_TITLES = { raw: 'Сырьё', semi: 'Полуфабрикат', product: 'Изделие' };
export const kindTitle = (k) => KIND_TITLES[k] || k;

export function stockReport(db, { locationId, kind, q, lowOnly } = {}) {
  const params = [];
  let sql = `SELECT i.id, i.sku, i.name, i.kind, i.unit, i.category, i.min_stock, i.par_stock,
                    i.last_cost, i.sale_price, i.shelf_life_h,
                    COALESCE(SUM(s.qty), 0) AS qty, COALESCE(SUM(s.value), 0) AS value
             FROM items i
             LEFT JOIN stock s ON s.item_id = i.id `;
  if (locationId) { sql += ' AND s.location_id = ? '; params.push(Number(locationId)); }
  sql += ' WHERE i.archived = 0 ';
  if (kind) { sql += ' AND i.kind = ? '; params.push(kind); }
  if (q) { sql += ' AND (i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ?) '; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' GROUP BY i.id ';
  if (lowOnly) sql += ' HAVING COALESCE(SUM(s.qty), 0) < i.min_stock ';
  sql += ' ORDER BY i.kind, i.category, i.name ';
  const rows = db.prepare(sql).all(...params);
  const byLoc = db.prepare(
    `SELECT s.item_id, l.id AS location_id, l.name AS location_name, s.qty
     FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.qty <> 0`).all();
  const map = new Map();
  for (const r of byLoc) {
    if (!map.has(r.item_id)) map.set(r.item_id, []);
    map.get(r.item_id).push({ locationId: r.location_id, name: r.location_name, qty: round(r.qty, 3) });
  }
  return rows.map(r => ({
    ...r,
    qty: round(r.qty, 3),
    value: money(r.value),
    avgCost: r.qty > 0 ? money(r.value / r.qty) : r.last_cost,
    low: r.qty < r.min_stock,
    negative: r.qty < 0,
    locations: map.get(r.id) || []
  }));
}

/** Партии с истекающим или истёкшим сроком годности. */
export function expiryReport(db, hours) {
  const warn = Number(hours ?? getSetting(db, 'expiry_warn_hours') ?? 24);
  return db.prepare(
    `SELECT b.id, b.code, b.qty_left, b.unit_cost, b.produced_at, b.expires_at,
            i.name AS item_name, i.unit, i.kind, l.name AS location_name, l.id AS location_id, i.id AS item_id,
            CAST((julianday(b.expires_at) - julianday('now')) * 24 AS REAL) AS hours_left
     FROM batches b JOIN items i ON i.id = b.item_id JOIN locations l ON l.id = b.location_id
     WHERE b.qty_left > 0 AND b.expires_at IS NOT NULL
       AND julianday(b.expires_at) - julianday('now') < ?
     ORDER BY b.expires_at`).all(warn / 24)
    .map(r => ({ ...r, qty_left: round(r.qty_left, 3), hours_left: round(r.hours_left, 1), expired: r.hours_left <= 0, value: money(r.qty_left * r.unit_cost) }));
}

export function journal(db, { from, to, itemId, locationId, type, limit = 300 } = {}) {
  const params = [];
  let sql = `SELECT m.*, i.name AS item_name, i.unit, l.name AS location_name,
                    d.number AS doc_number, d.type AS doc_kind, d.status AS doc_status, u.name AS user_name
             FROM movements m
             JOIN items i ON i.id = m.item_id
             JOIN locations l ON l.id = m.location_id
             LEFT JOIN documents d ON d.id = m.doc_id
             LEFT JOIN users u ON u.id = m.user_id
             WHERE 1 = 1 `;
  if (from) { sql += ' AND m.created_at >= ? '; params.push(from); }
  if (to) { sql += ' AND m.created_at <= ? '; params.push(to + ' 23:59:59'); }
  if (itemId) { sql += ' AND m.item_id = ? '; params.push(Number(itemId)); }
  if (locationId) { sql += ' AND m.location_id = ? '; params.push(Number(locationId)); }
  if (type) { sql += ' AND m.doc_type = ? '; params.push(type); }
  sql += ' ORDER BY m.id DESC LIMIT ? ';
  params.push(Number(limit));
  return db.prepare(sql).all(...params);
}

export function documentsList(db, { type, from, to, status, limit = 200 } = {}) {
  const params = [];
  let sql = `SELECT d.*, l.name AS location_name, dl.name AS dest_location_name,
                    u.name AS user_name, i.name AS item_name, i.unit AS item_unit, s.name AS supplier_name,
                    (SELECT COUNT(*) FROM doc_lines x WHERE x.doc_id = d.id) AS line_count
             FROM documents d
             LEFT JOIN locations l ON l.id = d.location_id
             LEFT JOIN locations dl ON dl.id = d.dest_location_id
             LEFT JOIN users u ON u.id = d.user_id
             LEFT JOIN items i ON i.id = d.item_id
             LEFT JOIN suppliers s ON s.id = d.supplier_id
             WHERE 1 = 1 `;
  if (type) { sql += ' AND d.type = ? '; params.push(type); }
  if (status) { sql += ' AND d.status = ? '; params.push(status); }
  if (from) { sql += ' AND d.doc_date >= ? '; params.push(from); }
  if (to) { sql += ' AND d.doc_date <= ? '; params.push(to + ' 23:59:59'); }
  sql += ' ORDER BY d.id DESC LIMIT ? ';
  params.push(Number(limit));
  return db.prepare(sql).all(...params);
}

/** Расход сырья и ПФ за период (по всем документам расхода). */
export function consumptionReport(db, { from, to, docType } = {}) {
  const params = [];
  let sql = `SELECT i.id, i.name, i.unit, i.kind, i.category,
                    -SUM(m.qty) AS qty, -SUM(m.value) AS cost
             FROM movements m JOIN items i ON i.id = m.item_id
             WHERE m.qty < 0 AND m.doc_type NOT LIKE '%:void' `;
  if (docType) { sql += ' AND m.doc_type = ? '; params.push(docType); }
  if (from) { sql += ' AND m.created_at >= ? '; params.push(from); }
  if (to) { sql += ' AND m.created_at <= ? '; params.push(to + ' 23:59:59'); }
  sql += ' GROUP BY i.id ORDER BY cost DESC ';
  return db.prepare(sql).all(...params).map(r => ({ ...r, qty: round(r.qty, 3), cost: money(r.cost) }));
}

export function writeoffReport(db, { from, to } = {}) {
  const params = [];
  let where = ` WHERE d.type = 'writeoff' AND d.status = 'posted' `;
  if (from) { where += ' AND d.doc_date >= ? '; params.push(from); }
  if (to) { where += ' AND d.doc_date <= ? '; params.push(to + ' 23:59:59'); }
  const byReason = db.prepare(
    `SELECT COALESCE(d.reason, 'Без причины') AS reason, COUNT(*) AS docs, SUM(d.total_cost) AS cost
     FROM documents d ${where} GROUP BY d.reason ORDER BY cost DESC`).all(...params);
  const byItem = db.prepare(
    `SELECT i.name, i.unit, i.kind, SUM(dl.qty) AS qty, SUM(dl.total_cost) AS cost
     FROM doc_lines dl JOIN documents d ON d.id = dl.doc_id JOIN items i ON i.id = dl.item_id
     ${where} GROUP BY i.id ORDER BY cost DESC LIMIT 50`).all(...params);
  return {
    byReason: byReason.map(r => ({ ...r, cost: money(r.cost) })),
    byItem: byItem.map(r => ({ ...r, qty: round(r.qty, 3), cost: money(r.cost) })),
    total: money(byReason.reduce((s, r) => s + r.cost, 0))
  };
}

/** Производство за период с контролем отклонения выхода. */
export function productionReport(db, { from, to } = {}) {
  const params = [];
  let where = ` WHERE d.type = 'production' AND d.status = 'posted' `;
  if (from) { where += ' AND d.doc_date >= ? '; params.push(from); }
  if (to) { where += ' AND d.doc_date <= ? '; params.push(to + ' 23:59:59'); }
  const rows = db.prepare(
    `SELECT i.id, i.name, i.unit, COUNT(*) AS runs, SUM(d.output_qty) AS produced,
            SUM(d.expected_qty) AS expected, SUM(d.total_cost) AS cost
     FROM documents d JOIN items i ON i.id = d.item_id ${where}
     GROUP BY i.id ORDER BY cost DESC`).all(...params);
  const tolerance = Number(getSetting(db, 'yield_tolerance_pct') || 5);
  const docs = db.prepare(
    `SELECT d.id, d.number, d.doc_date, d.output_qty, d.expected_qty, d.variance_pct, d.total_cost,
            i.name AS item_name, i.unit, u.name AS user_name
     FROM documents d JOIN items i ON i.id = d.item_id LEFT JOIN users u ON u.id = d.user_id
     ${where} AND ABS(COALESCE(d.variance_pct, 0)) > ?
     ORDER BY ABS(d.variance_pct) DESC LIMIT 50`).all(...params, tolerance);
  return {
    tolerance,
    byItem: rows.map(r => ({
      ...r,
      produced: round(r.produced, 3),
      expected: round(r.expected, 3),
      cost: money(r.cost),
      unitCost: r.produced > 0 ? money(r.cost / r.produced) : 0,
      variance: r.expected > 0 ? round((r.produced - r.expected) / r.expected * 100, 2) : 0
    })),
    outOfTolerance: docs
  };
}

/** Реализация: выручка, себестоимость, маржа, фудкост. */
export function salesReport(db, { from, to } = {}) {
  const params = [];
  let where = ` WHERE d.type = 'sale' AND d.status = 'posted' `;
  if (from) { where += ' AND d.doc_date >= ? '; params.push(from); }
  if (to) { where += ' AND d.doc_date <= ? '; params.push(to + ' 23:59:59'); }
  const rows = db.prepare(
    `SELECT i.id, i.name, i.unit, SUM(dl.qty) AS qty,
            SUM(dl.qty * dl.unit_price) AS revenue, SUM(dl.total_cost) AS cost
     FROM doc_lines dl JOIN documents d ON d.id = dl.doc_id JOIN items i ON i.id = dl.item_id
     ${where} GROUP BY i.id ORDER BY revenue DESC`).all(...params);
  const byItem = rows.map(r => ({
    ...r,
    qty: round(r.qty, 3), revenue: money(r.revenue), cost: money(r.cost),
    margin: money(r.revenue - r.cost),
    foodCostPct: r.revenue > 0 ? round(r.cost / r.revenue * 100, 1) : 0
  }));
  const revenue = money(byItem.reduce((s, r) => s + r.revenue, 0));
  const cost = money(byItem.reduce((s, r) => s + r.cost, 0));
  return { byItem, revenue, cost, margin: money(revenue - cost), foodCostPct: revenue > 0 ? round(cost / revenue * 100, 1) : 0 };
}

/** Калькуляционная карта изделия. */
export function costCard(db, itemId) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(itemId));
  if (!item) return null;
  const recipe = db.prepare('SELECT * FROM recipes WHERE item_id = ?').get(item.id);
  const lines = recipe ? db.prepare(
    `SELECT rl.*, i.name, i.unit, i.kind FROM recipe_lines rl JOIN items i ON i.id = rl.item_id
     WHERE rl.recipe_id = ? ORDER BY rl.sort, rl.id`).all(recipe.id) : [];
  const rows = lines.map(l => {
    const unitCost = calcCost(db, l.item_id);
    return {
      itemId: l.item_id, name: l.name, unit: l.unit, kind: l.kind,
      qty: l.qty, lossPct: l.loss_pct, netQty: round(l.qty * (1 - l.loss_pct / 100), 3),
      unitCost, cost: money(l.qty * unitCost), note: l.note
    };
  });
  const batchCost = money(rows.reduce((s, r) => s + r.cost, 0));
  const outputQty = recipe?.output_qty || 1;
  const unitCost = money(batchCost / outputQty);
  const raw = recipe ? explode(db, item.id, outputQty) : null;
  return {
    item, recipe, lines: rows, batchCost, outputQty, unitCost,
    salePrice: item.sale_price,
    margin: money(item.sale_price - unitCost),
    foodCostPct: item.sale_price > 0 ? round(unitCost / item.sale_price * 100, 1) : 0,
    rawBreakdown: raw ? [...raw.raw.values()].map(({ item: it, qty }) => ({
      name: it.name, unit: it.unit, qty: round(qty, 3), cost: money(qty * (it.last_cost || 0))
    })) : []
  };
}

/** Где используется позиция (обратная связь по техкартам). */
export function usedIn(db, itemId) {
  return db.prepare(
    `SELECT i.id, i.name, i.kind, i.unit, rl.qty, r.output_qty
     FROM recipe_lines rl JOIN recipes r ON r.id = rl.recipe_id JOIN items i ON i.id = r.item_id
     WHERE rl.item_id = ? ORDER BY i.name`).all(Number(itemId));
}

export function dashboard(db) {
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const stockValue = money(db.prepare('SELECT COALESCE(SUM(value), 0) v FROM stock').get().v);

  const low = stockReport(db, { lowOnly: true }).slice(0, 40);
  const expiring = expiryReport(db);
  const negative = stockReport(db).filter(r => r.qty < 0);

  const prodToday = db.prepare(
    `SELECT COUNT(*) docs, COALESCE(SUM(total_cost), 0) cost FROM documents
     WHERE type = 'production' AND status = 'posted' AND doc_date >= ?`).get(today);
  const writeoffWeek = db.prepare(
    `SELECT COUNT(*) docs, COALESCE(SUM(total_cost), 0) cost FROM documents
     WHERE type = 'writeoff' AND status = 'posted' AND doc_date >= ?`).get(weekAgo);
  const salesToday = db.prepare(
    `SELECT COALESCE(SUM(total_revenue), 0) revenue, COALESCE(SUM(total_cost), 0) cost FROM documents
     WHERE type = 'sale' AND status = 'posted' AND doc_date >= ?`).get(today);

  const products = db.prepare(
    `SELECT i.id, i.name, i.unit, i.par_stock, i.min_stock, COALESCE(SUM(s.qty), 0) qty
     FROM items i LEFT JOIN stock s ON s.item_id = i.id
     WHERE i.archived = 0 AND i.kind = 'product'
     GROUP BY i.id ORDER BY (COALESCE(SUM(s.qty),0) - i.par_stock), i.name`).all()
    .map(r => ({ ...r, qty: round(r.qty, 3), deficit: round(Math.max(0, r.par_stock - r.qty), 3) }));

  const semiStock = db.prepare(
    `SELECT i.id, i.name, i.unit, COALESCE(SUM(s.qty), 0) qty, i.min_stock
     FROM items i LEFT JOIN stock s ON s.item_id = i.id
     WHERE i.archived = 0 AND i.kind = 'semi' GROUP BY i.id ORDER BY i.name`).all()
    .map(r => ({ ...r, qty: round(r.qty, 3) }));

  return {
    stockValue,
    lowCount: low.length,
    low,
    negative,
    expiring: expiring.slice(0, 40),
    expiringCount: expiring.length,
    expiredCount: expiring.filter(e => e.expired).length,
    production: { docs: prodToday.docs, cost: money(prodToday.cost) },
    writeoffWeek: { docs: writeoffWeek.docs, cost: money(writeoffWeek.cost) },
    salesToday: {
      revenue: money(salesToday.revenue), cost: money(salesToday.cost),
      margin: money(salesToday.revenue - salesToday.cost)
    },
    products,
    semiStock
  };
}
