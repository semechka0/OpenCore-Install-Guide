/** REST API цеха. */
import { Router, sendJson, readBody, parseCookies } from './http.js';
import { getSettings, setSetting, audit } from './db.js';
import * as auth from './auth.js';
import * as cat from './catalog.js';
import * as ops from './operations.js';
import * as rep from './reports.js';
import { voidDocument, DOC_TITLES, calcCost } from './inventory.js';

const MONEY_KEYS = new Set([
  'value', 'unit_cost', 'total_cost', 'last_cost', 'sale_price', 'cost', 'revenue', 'margin',
  'avgCost', 'unitCost', 'stockValue', 'purchaseCost', 'planCost', 'batchCost', 'calcCost',
  'foodCostPct', 'salePrice', 'total_revenue', 'unit_price', 'surplus', 'shortage'
]);

/** Кондитеру не показываем деньги — вырезаем стоимостные поля из ответа. */
function stripMoney(data, depth = 0) {
  if (depth > 12 || data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data.map(v => stripMoney(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (MONEY_KEYS.has(k)) continue;
    out[k] = stripMoney(v, depth + 1);
  }
  return out;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const need = (user, perm) => {
  if (!auth.can(user, perm)) throw new HttpError(403, 'Недостаточно прав для этого действия');
};

export function buildRouter(db) {
  const r = new Router();
  const q = (ctx, name) => ctx.url.searchParams.get(name) || undefined;

  /* ------------------------------ Сессия ----------------------------- */

  r.get('/api/bootstrap', (ctx) => {
    const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    return {
      needsSetup: userCount === 0,
      users: db.prepare('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name').all()
        .map(u => ({ ...u, roleTitle: auth.ROLES[u.role]?.title })),
      settings: { company_name: getSettings(db).company_name, currency: getSettings(db).currency },
      user: ctx.user || null
    };
  });

  r.post('/api/setup', async (ctx) => {
    if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) throw new HttpError(400, 'Уже настроено');
    const body = await ctx.body();
    const user = auth.createUser(db, { name: body.name, role: 'admin', pin: body.pin });
    if (body.companyName) setSetting(db, 'company_name', body.companyName);
    ensureDefaults(db);
    const session = auth.login(db, user.id, body.pin);
    ctx.setSession(session.token);
    return session;
  });

  r.post('/api/login', async (ctx) => {
    const body = await ctx.body();
    const session = auth.login(db, Number(body.userId), String(body.pin || ''));
    if (!session) throw new HttpError(401, 'Неверный PIN');
    ctx.setSession(session.token);
    return session;
  });

  r.post('/api/logout', (ctx) => { auth.logout(db, ctx.token); ctx.setSession(null); return { ok: true }; });
  r.get('/api/me', (ctx) => { need(ctx.user, 'stock.view'); return ctx.user; });

  /* --------------------------- Пользователи -------------------------- */

  r.get('/api/users', (ctx) => {
    need(ctx.user, '*');
    return db.prepare('SELECT id, name, role, active, created_at FROM users ORDER BY name').all()
      .map(u => ({ ...u, roleTitle: auth.ROLES[u.role]?.title }));
  });

  r.post('/api/users', async (ctx) => {
    need(ctx.user, '*');
    const body = await ctx.body();
    const u = auth.createUser(db, body);
    audit(db, ctx.user.id, 'user.create', 'users', u.id, { name: u.name, role: u.role });
    return auth.publicUser(u);
  });

  r.patch('/api/users/:id', async (ctx) => {
    need(ctx.user, '*');
    const body = await ctx.body();
    const id = Number(ctx.params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'Пользователь не найден');
    if (body.pin) {
      if (!/^\d{4,8}$/.test(String(body.pin))) throw new HttpError(400, 'PIN — от 4 до 8 цифр');
      db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(auth.hashPin(body.pin), id);
    }
    if (body.name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.name, id);
    if (body.role && auth.ROLES[body.role]) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, id);
    if (body.active !== undefined) {
      if (!body.active && id === ctx.user.id) throw new HttpError(400, 'Нельзя отключить самого себя');
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(body.active ? 1 : 0, id);
    }
    audit(db, ctx.user.id, 'user.update', 'users', id);
    return auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  });

  /* --------------------------- Номенклатура -------------------------- */

  r.get('/api/items', (ctx) => {
    need(ctx.user, 'stock.view');
    return cat.listItems(db, { kind: q(ctx, 'kind'), q: q(ctx, 'q'), archived: q(ctx, 'archived') === 'all' ? 'all' : (q(ctx, 'archived') === '1' ? 1 : 0) });
  });

  r.get('/api/items/:id', (ctx) => {
    need(ctx.user, 'stock.view');
    const item = cat.getItem(db, ctx.params.id);
    if (!item) throw new HttpError(404, 'Позиция не найдена');
    item.usedIn = rep.usedIn(db, item.id);
    return item;
  });

  r.post('/api/items', async (ctx) => { need(ctx.user, 'items.edit'); return cat.createItem(db, ctx.user, await ctx.body()); });
  r.patch('/api/items/:id', async (ctx) => { need(ctx.user, 'items.edit'); return cat.updateItem(db, ctx.user, ctx.params.id, await ctx.body()); });
  r.delete('/api/items/:id', (ctx) => { need(ctx.user, 'items.edit'); return cat.archiveItem(db, ctx.user, ctx.params.id); });

  r.post('/api/items/import', async (ctx) => {
    need(ctx.user, 'items.edit');
    const body = await ctx.body();
    return cat.importItems(db, ctx.user, body.csv || body.raw || '');
  });

  /* ------------------------------ Техкарты --------------------------- */

  r.get('/api/items/:id/recipe', (ctx) => { need(ctx.user, 'recipes.view'); return cat.getRecipe(db, ctx.params.id); });
  r.put('/api/items/:id/recipe', async (ctx) => { need(ctx.user, 'recipes.edit'); return cat.saveRecipe(db, ctx.user, ctx.params.id, await ctx.body()); });
  r.delete('/api/items/:id/recipe', (ctx) => { need(ctx.user, 'recipes.edit'); return cat.deleteRecipe(db, ctx.user, ctx.params.id); });
  r.get('/api/items/:id/costcard', (ctx) => {
    need(ctx.user, 'recipes.view');
    const card = rep.costCard(db, ctx.params.id);
    if (!card) throw new HttpError(404, 'Позиция не найдена');
    return card;
  });

  r.get('/api/recipes', (ctx) => {
    need(ctx.user, 'recipes.view');
    return db.prepare(
      `SELECT i.id, i.name, i.kind, i.unit, i.category, r.output_qty, r.loss_pct, r.updated_at,
              (SELECT COUNT(*) FROM recipe_lines rl WHERE rl.recipe_id = r.id) AS lines
       FROM recipes r JOIN items i ON i.id = r.item_id WHERE i.archived = 0
       ORDER BY i.kind DESC, i.name`).all()
      .map(row => ({ ...row, unitCost: calcCost(db, row.id) }));
  });

  /* ------------------------- Склады, поставщики ---------------------- */

  r.get('/api/locations', (ctx) => { need(ctx.user, 'stock.view'); return cat.listLocations(db, q(ctx, 'all') === '1'); });
  r.post('/api/locations', async (ctx) => { need(ctx.user, 'items.edit'); return cat.saveLocation(db, ctx.user, null, await ctx.body()); });
  r.patch('/api/locations/:id', async (ctx) => { need(ctx.user, 'items.edit'); return cat.saveLocation(db, ctx.user, ctx.params.id, await ctx.body()); });

  r.get('/api/suppliers', (ctx) => { need(ctx.user, 'stock.view'); return cat.listSuppliers(db, q(ctx, 'all') === '1'); });
  r.post('/api/suppliers', async (ctx) => { need(ctx.user, 'suppliers.edit'); return cat.saveSupplier(db, ctx.user, null, await ctx.body()); });
  r.patch('/api/suppliers/:id', async (ctx) => { need(ctx.user, 'suppliers.edit'); return cat.saveSupplier(db, ctx.user, ctx.params.id, await ctx.body()); });

  /* ------------------------------ Остатки ---------------------------- */

  r.get('/api/stock', (ctx) => {
    need(ctx.user, 'stock.view');
    return rep.stockReport(db, {
      locationId: q(ctx, 'locationId'), kind: q(ctx, 'kind'),
      q: q(ctx, 'q'), lowOnly: q(ctx, 'lowOnly') === '1'
    });
  });

  r.get('/api/expiry', (ctx) => { need(ctx.user, 'stock.view'); return rep.expiryReport(db, q(ctx, 'hours')); });
  r.get('/api/dashboard', (ctx) => { need(ctx.user, 'stock.view'); return rep.dashboard(db); });
  r.get('/api/journal', (ctx) => {
    need(ctx.user, 'stock.view');
    return rep.journal(db, {
      from: q(ctx, 'from'), to: q(ctx, 'to'), itemId: q(ctx, 'itemId'),
      locationId: q(ctx, 'locationId'), type: q(ctx, 'type'), limit: q(ctx, 'limit') || 300
    });
  });

  /* ----------------------------- Документы --------------------------- */

  r.get('/api/documents', (ctx) => {
    need(ctx.user, 'stock.view');
    return rep.documentsList(db, {
      type: q(ctx, 'type'), from: q(ctx, 'from'), to: q(ctx, 'to'),
      status: q(ctx, 'status'), limit: q(ctx, 'limit') || 200
    });
  });

  r.get('/api/documents/:id', (ctx) => {
    need(ctx.user, 'stock.view');
    const doc = ops.getDocument(db, Number(ctx.params.id));
    if (!doc) throw new HttpError(404, 'Документ не найден');
    return doc;
  });

  r.post('/api/documents/:id/void', (ctx) => {
    need(ctx.user, 'doc.void');
    return voidDocument(db, Number(ctx.params.id), ctx.user.id);
  });

  const docHandlers = {
    receipt: ops.createReceipt,
    production: ops.createProduction,
    writeoff: ops.createWriteoff,
    transfer: ops.createTransfer,
    inventory: ops.createInventory,
    sale: ops.createSale
  };

  r.post('/api/documents/:type', async (ctx) => {
    const type = ctx.params.type;
    const handler = docHandlers[type];
    if (!handler) throw new HttpError(404, 'Неизвестный тип документа');
    need(ctx.user, 'doc.' + type);
    return handler(db, ctx.user, await ctx.body());
  });

  r.get('/api/production/preview', (ctx) => {
    need(ctx.user, 'doc.production');
    return ops.productionPreview(db, Number(q(ctx, 'itemId')), Number(q(ctx, 'batches') || 1), q(ctx, 'locationId'));
  });

  r.get('/api/inventory/sheet', (ctx) => {
    need(ctx.user, 'doc.inventory');
    return ops.inventorySheet(db, Number(q(ctx, 'locationId')), q(ctx, 'kind'));
  });

  /* --------------------------- Планирование -------------------------- */

  r.get('/api/plan', (ctx) => { need(ctx.user, 'plan.view'); return ops.productionPlan(db, { locationId: q(ctx, 'locationId') }); });
  r.post('/api/plan', async (ctx) => {
    need(ctx.user, 'plan.view');
    const body = await ctx.body();
    return ops.productionPlan(db, { targets: body.targets, locationId: body.locationId });
  });

  /* ------------------------------ Отчёты ----------------------------- */

  r.get('/api/reports/consumption', (ctx) => {
    need(ctx.user, 'reports.view');
    return rep.consumptionReport(db, { from: q(ctx, 'from'), to: q(ctx, 'to'), docType: q(ctx, 'docType') });
  });
  r.get('/api/reports/writeoff', (ctx) => { need(ctx.user, 'reports.view'); return rep.writeoffReport(db, { from: q(ctx, 'from'), to: q(ctx, 'to') }); });
  r.get('/api/reports/production', (ctx) => { need(ctx.user, 'reports.view'); return rep.productionReport(db, { from: q(ctx, 'from'), to: q(ctx, 'to') }); });
  r.get('/api/reports/sales', (ctx) => { need(ctx.user, 'reports.view'); return rep.salesReport(db, { from: q(ctx, 'from'), to: q(ctx, 'to') }); });

  /* ----------------------------- Настройки --------------------------- */

  r.get('/api/settings', (ctx) => { need(ctx.user, 'stock.view'); return { ...getSettings(db), docTitles: DOC_TITLES, roles: auth.ROLES }; });
  r.put('/api/settings', async (ctx) => {
    need(ctx.user, '*');
    const body = await ctx.body();
    for (const [k, v] of Object.entries(body)) setSetting(db, k, v);
    audit(db, ctx.user.id, 'settings.update', 'settings', null, body);
    return getSettings(db);
  });

  r.get('/api/audit', (ctx) => {
    need(ctx.user, '*');
    return db.prepare(
      `SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.id DESC LIMIT 200`).all();
  });

  return r;
}

/** Склады и настройки по умолчанию при первом запуске. */
export function ensureDefaults(db) {
  if (db.prepare('SELECT COUNT(*) c FROM locations').get().c === 0) {
    db.prepare(`INSERT INTO locations (name, kind) VALUES ('Склад', 'storage'), ('Цех', 'kitchen'), ('Витрина', 'display')`).run();
  }
}

const PUBLIC_ROUTES = ['/api/bootstrap', '/api/login', '/api/setup'];

export async function handleApi(db, router, req, res, url) {
  const match = router.match(req.method, url.pathname);
  if (!match) return sendJson(res, 404, { error: 'Метод не найден' });

  const cookies = parseCookies(req);
  const token = cookies.pastry_session;
  const user = auth.userFromToken(db, token);

  if (!user && !PUBLIC_ROUTES.includes(url.pathname)) {
    return sendJson(res, 401, { error: 'Нужно войти в систему' });
  }

  const ctx = {
    req, res, url, user, token, params: match.params,
    body: () => readBody(req),
    setSession(t) {
      if (t) {
        res.setHeader('Set-Cookie', `pastry_session=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
      } else {
        res.setHeader('Set-Cookie', 'pastry_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
      }
    }
  };

  try {
    const result = await match.handler(ctx);
    const payload = user && !user.canSeeMoney ? stripMoney(result) : result;
    sendJson(res, 200, payload);
  } catch (err) {
    const status = err.status || 400;
    if (!err.status) console.error('[api]', url.pathname, err.message);
    sendJson(res, status, { error: err.message || 'Ошибка' });
  }
}
