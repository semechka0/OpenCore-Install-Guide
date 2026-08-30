/** Оболочка приложения: вход, навигация, роутер. */
import { api } from './api.js';
import { el, esc, toast, state, modal } from './ui.js';

const NAV = [
  { group: 'Работа' },
  { route: 'dashboard', title: 'Сводка', icon: '📊', perm: 'stock.view' },
  { route: 'stock', title: 'Остатки', icon: '📦', perm: 'stock.view' },
  { route: 'production', title: 'Заготовка', icon: '🧑‍🍳', perm: 'doc.production' },
  { route: 'plan', title: 'План и закупка', icon: '🗒️', perm: 'plan.view' },
  { group: 'Документы' },
  { route: 'receipt', title: 'Приход', icon: '🚚', perm: 'doc.receipt' },
  { route: 'writeoff', title: 'Списание', icon: '🗑️', perm: 'doc.writeoff' },
  { route: 'transfer', title: 'Перемещение', icon: '↔️', perm: 'doc.transfer' },
  { route: 'sale', title: 'Реализация', icon: '💰', perm: 'doc.sale' },
  { route: 'inventory', title: 'Инвентаризация', icon: '🧮', perm: 'doc.inventory' },
  { route: 'documents', title: 'Все документы', icon: '📄', perm: 'stock.view' },
  { group: 'Справочники' },
  { route: 'recipes', title: 'Техкарты', icon: '📖', perm: 'recipes.view' },
  { route: 'items', title: 'Номенклатура', icon: '🏷️', perm: 'stock.view' },
  { group: 'Контроль' },
  { route: 'reports', title: 'Отчёты', icon: '📈', perm: 'reports.view' },
  { route: 'journal', title: 'Журнал движений', icon: '🧾', perm: 'stock.view' },
  { route: 'settings', title: 'Настройки', icon: '⚙️', perm: '*' }
];

const VIEW_MODULES = {
  dashboard: () => import('./views/dashboard.js'),
  stock: () => import('./views/stock.js'),
  items: () => import('./views/items.js'),
  item: () => import('./views/items.js'),
  recipes: () => import('./views/recipes.js'),
  recipe: () => import('./views/recipes.js'),
  production: () => import('./views/production.js'),
  receipt: () => import('./views/docs.js'),
  writeoff: () => import('./views/docs.js'),
  transfer: () => import('./views/docs.js'),
  sale: () => import('./views/docs.js'),
  inventory: () => import('./views/inventory.js'),
  documents: () => import('./views/documents.js'),
  document: () => import('./views/documents.js'),
  plan: () => import('./views/plan.js'),
  reports: () => import('./views/reports.js'),
  journal: () => import('./views/journal.js'),
  settings: () => import('./views/settings.js')
};

const PERMS = {
  admin: ['*'],
  manager: ['stock.view', 'money.view', 'items.edit', 'recipes.edit', 'recipes.view', 'doc.receipt',
    'doc.production', 'doc.writeoff', 'doc.transfer', 'doc.inventory', 'doc.sale', 'doc.void',
    'reports.view', 'plan.view', 'suppliers.edit'],
  cook: ['stock.view', 'recipes.view', 'doc.production', 'doc.writeoff', 'doc.transfer', 'plan.view']
};

export const ctx = {
  user: null,
  settings: {},
  locations: [],
  can(perm) {
    const list = PERMS[this.user?.role] || [];
    return list.includes('*') || list.includes(perm);
  },
  go(route) { location.hash = '#/' + route; },
  reload() { render(); },
  locationName(id) { return this.locations.find(l => l.id === Number(id))?.name || '—'; }
};

const appEl = () => document.getElementById('app');

/* -------------------------------- Вход -------------------------------- */

async function renderLogin(boot) {
  const root = appEl();
  root.className = '';
  if (boot.needsSetup) return renderSetup();

  let selected = boot.users[0]?.id;
  root.innerHTML = `
    <div class="login"><div class="login__box card">
      <h1>${esc(boot.settings.company_name || 'Кондитерский цех')}</h1>
      <p class="hint">Выберите себя и введите PIN-код.</p>
      <div class="login__users">
        ${boot.users.map(u => `
          <button class="login__user ${u.id === selected ? 'active' : ''}" data-id="${u.id}">
            <b>${esc(u.name)}</b><span class="badge">${esc(u.roleTitle || u.role)}</span>
          </button>`).join('') || '<div class="empty">Пользователей нет</div>'}
      </div>
      <div class="field">
        <label>PIN-код</label>
        <input type="password" inputmode="numeric" autocomplete="off" class="pin" id="pin" maxlength="8" placeholder="••••">
      </div>
      <button class="btn btn--primary" id="enter" style="width:100%">Войти</button>
    </div></div>`;

  root.querySelectorAll('.login__user').forEach(btn => {
    btn.onclick = () => {
      selected = Number(btn.dataset.id);
      root.querySelectorAll('.login__user').forEach(b => b.classList.toggle('active', b === btn));
      root.querySelector('#pin').focus();
    };
  });

  const submit = async () => {
    const pin = root.querySelector('#pin').value;
    if (!selected) return toast('Выберите пользователя', 'err');
    try {
      const res = await api.login(selected, pin);
      ctx.user = res.user;
      await start();
    } catch (e) {
      toast(e.message, 'err');
      root.querySelector('#pin').value = '';
    }
  };
  root.querySelector('#enter').onclick = submit;
  root.querySelector('#pin').onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  root.querySelector('#pin').focus();
}

async function renderSetup() {
  const root = appEl();
  root.innerHTML = `
    <div class="login"><div class="login__box card">
      <h1>Первый запуск</h1>
      <p class="hint">Создайте администратора — шеф-кондитера. Остальных сотрудников добавите в настройках.</p>
      <div class="field"><label>Название цеха</label><input id="company" value="Кондитерский цех"></div>
      <div class="field"><label>Ваше имя</label><input id="name" placeholder="Например: Анна, шеф"></div>
      <div class="field"><label>PIN-код (4–8 цифр)</label><input id="pin" type="password" inputmode="numeric" class="pin" maxlength="8"></div>
      <button class="btn btn--primary" id="create" style="width:100%">Создать и войти</button>
    </div></div>`;
  root.querySelector('#create').onclick = async () => {
    try {
      const res = await api.setup({
        companyName: root.querySelector('#company').value.trim(),
        name: root.querySelector('#name').value.trim(),
        pin: root.querySelector('#pin').value.trim()
      });
      ctx.user = res.user;
      await start();
    } catch (e) { toast(e.message, 'err'); }
  };
}

/* ------------------------------ Каркас -------------------------------- */

function renderShell() {
  const root = appEl();
  root.className = '';
  const navItems = NAV.map(item => {
    if (item.group) return `<div class="nav__group">${esc(item.group)}</div>`;
    if (item.perm && !ctx.can(item.perm)) return '';
    return `<a href="#/${item.route}" data-route="${item.route}">
              <span class="nav__ico">${item.icon}</span><span>${esc(item.title)}</span>
            </a>`;
  }).join('');

  root.innerHTML = `
    <div class="shell">
      <nav class="nav" id="nav">
        <div class="nav__brand"><span>🧁</span><span>${esc(ctx.settings.company_name || 'Кондитерский цех')}</span></div>
        ${navItems}
        <div class="nav__user">
          <b>${esc(ctx.user.name)}</b>
          ${esc(ctx.user.roleTitle || ctx.user.role)}
          <button class="btn btn--sm" id="logout" style="margin-top:8px;width:100%">Выйти</button>
        </div>
      </nav>
      <div style="flex:1;min-width:0;display:flex;flex-direction:column">
        <div class="topbar">
          <button class="btn btn--icon" id="burger" aria-label="Меню">☰</button>
          <b>${esc(ctx.settings.company_name || 'Кондитерский цех')}</b>
          <div class="spacer"></div>
          <span class="badge">${esc(ctx.user.name)}</span>
        </div>
        <main class="main" id="view"></main>
      </div>
    </div>`;

  root.querySelector('#logout').onclick = async () => {
    await api.logout();
    ctx.user = null;
    boot();
  };
  const nav = root.querySelector('#nav');
  root.querySelector('#burger').onclick = () => {
    nav.classList.add('open');
    const bd = el('<div class="nav-backdrop"></div>');
    bd.onclick = () => { nav.classList.remove('open'); bd.remove(); };
    root.querySelector('.shell').appendChild(bd);
  };
  nav.addEventListener('click', (e) => {
    if (e.target.closest('a')) {
      nav.classList.remove('open');
      root.querySelector('.nav-backdrop')?.remove();
    }
  });
}

function markActive(route) {
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', a.dataset.route === route));
}

/* ------------------------------- Роутер ------------------------------- */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [route, ...rest] = raw.split('/');
  return { route, params: rest, query: Object.fromEntries(new URLSearchParams(raw.split('?')[1] || '')) };
}

let currentRender = 0;

async function render() {
  if (!ctx.user) return;
  const { route, params } = parseHash();
  const view = document.getElementById('view');
  if (!view) return;
  markActive(route);
  const token = ++currentRender;
  view.innerHTML = '<div class="empty">Загрузка…</div>';
  const loader = VIEW_MODULES[route];
  if (!loader) { view.innerHTML = '<div class="empty">Раздел не найден</div>'; return; }
  try {
    const mod = await loader();
    if (token !== currentRender) return;
    const fn = mod[route] || mod.default;
    if (!fn) { view.innerHTML = '<div class="empty">Раздел не готов</div>'; return; }
    await fn(view, ctx, params);
  } catch (e) {
    if (token !== currentRender) return;
    console.error(e);
    view.innerHTML = `<div class="card"><h2>Не получилось открыть раздел</h2><p class="t-danger">${esc(e.message)}</p></div>`;
  }
}

async function start() {
  const settings = await api.get('/api/settings');
  ctx.settings = settings;
  state.currency = settings.currency || '₽';
  state.canSeeMoney = !!ctx.user.canSeeMoney;
  ctx.locations = await api.get('/api/locations');
  renderShell();
  if (!location.hash) location.hash = '#/dashboard';
  await render();
}

async function boot() {
  try {
    const b = await api.bootstrap();
    if (b.user) { ctx.user = b.user; await start(); }
    else await renderLogin(b);
  } catch (e) {
    appEl().innerHTML = `<div class="card" style="margin:24px"><h2>Сервер недоступен</h2><p>${esc(e.message)}</p></div>`;
  }
}

window.addEventListener('hashchange', render);
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.status === 401) { ctx.user = null; boot(); }
});

boot();

export { modal };
