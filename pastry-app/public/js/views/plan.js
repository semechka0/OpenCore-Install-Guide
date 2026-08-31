/** План производства на смену и закупочный лист. */
import { api } from '../api.js';
import { esc, money, qty, emptyRow, toast, downloadCsv, itemOptions, numVal, KIND } from '../ui.js';

export async function plan(root, ctx) {
  const items = await api.get('/api/items');
  const products = items.filter(i => i.kind === 'product');
  let data = null;
  let targets = [];

  root.innerHTML = `
    <div class="page-head">
      <div><h1>План и закупка</h1>
        <div class="sub">Сколько изделий нужно → сколько ПФ заготовить → чего не хватает на складе</div></div>
      <div class="spacer"></div>
      <button class="btn" id="auto">Заполнить по целевым остаткам</button>
    </div>

    <div class="grid grid--2">
      <div class="card">
        <h2>Что нужно выпустить</h2>
        <div class="table-wrap"><table class="lines">
          <thead><tr><th>Изделие</th><th class="num">Нужно</th><th class="num">Есть</th><th></th></tr></thead>
          <tbody id="targets"></tbody>
        </table></div>
        <div class="btn-row">
          <button class="btn" id="add">+ Изделие</button>
          <button class="btn btn--primary" id="calc">Рассчитать</button>
        </div>
      </div>
      <div class="card" id="totals"><div class="empty">Задайте план и нажмите «Рассчитать»</div></div>
    </div>

    <div class="card" style="margin-top:14px">
      <h2>Нужно заготовить (ПФ)</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Полуфабрикат</th><th class="num">Нужно всего</th><th class="num">Есть</th><th class="num">Заготовить</th><th></th></tr></thead>
        <tbody id="semi">${emptyRow(5, '—')}</tbody>
      </table></div>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row row--between">
        <h2 style="margin:0">Закупочный лист</h2>
        <button class="btn btn--sm" id="export">Выгрузить CSV</button>
      </div>
      <div class="table-wrap" style="margin-top:10px"><table>
        <thead><tr><th>Сырьё</th><th>Категория</th><th class="num">Нужно</th><th class="num">Есть</th><th class="num">Купить</th>
          ${ctx.can('money.view') ? '<th class="num">Ориентир. сумма</th>' : ''}</tr></thead>
        <tbody id="raw">${emptyRow(6, '—')}</tbody>
      </table></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);

  function drawTargets() {
    $('targets').innerHTML = targets.map((t, i) => {
      const item = items.find(x => x.id === Number(t.itemId));
      return `<tr data-i="${i}">
        <td><select data-f="itemId">${itemOptions(products, t.itemId)}</select></td>
        <td><input type="number" step="0.001" min="0" data-f="qty" value="${t.qty ?? ''}"></td>
        <td class="num t-muted">${item ? qty(item.qty, item.unit) : '—'}</td>
        <td><button class="btn btn--sm btn--icon" data-del>✕</button></td>
      </tr>`;
    }).join('') || emptyRow(4, 'Добавьте изделия или заполните по целевым остаткам');
  }

  function readTargets() {
    targets = [...$('targets').querySelectorAll('tr[data-i]')].map(tr => ({
      itemId: Number(tr.querySelector('[data-f="itemId"]').value),
      qty: numVal(tr.querySelector('[data-f="qty"]'))
    })).filter(t => t.itemId && t.qty > 0);
    return targets;
  }

  function draw() {
    const showMoney = ctx.can('money.view');
    $('semi').innerHTML = data.semi.map(s => `
      <tr>
        <td>${esc(s.name)}</td>
        <td class="num">${qty(s.need, s.unit)}</td>
        <td class="num t-muted">${qty(s.onHand, s.unit)}</td>
        <td class="num ${s.deficit > 0 ? 't-warn' : 't-muted'}">${s.deficit > 0 ? qty(s.deficit, s.unit) : '—'}</td>
        <td>${s.deficit > 0 ? `<button class="btn btn--sm" data-make="${s.itemId}" data-qty="${s.deficit}">Заготовить</button>` : ''}</td>
      </tr>`).join('') || emptyRow(5, 'Полуфабрикаты не требуются');

    $('raw').innerHTML = data.raw.map(r => `
      <tr>
        <td>${esc(r.name)}</td>
        <td class="t-small t-muted">${esc(r.category || '')}</td>
        <td class="num">${qty(r.need, r.unit)}</td>
        <td class="num t-muted">${qty(r.onHand, r.unit)}</td>
        <td class="num ${r.deficit > 0 ? 't-danger' : 't-ok'}">${r.deficit > 0 ? qty(r.toBuy, r.unit) : 'хватает'}</td>
        ${showMoney ? `<td class="num">${r.deficit > 0 ? money(r.toBuy * (r.unitCost || 0)) : '—'}</td>` : ''}
      </tr>`).join('') || emptyRow(6, 'Сырьё не требуется');

    $('totals').innerHTML = `
      <h2>Итоги плана</h2>
      <div class="grid grid--2">
        <div class="kpi"><div class="kpi__label">Изделий в плане</div>
          <div class="kpi__value">${data.products.reduce((s, p) => s + p.qty, 0)}</div>
          <div class="kpi__hint">${data.products.length} наименований</div></div>
        ${showMoney ? `<div class="kpi"><div class="kpi__label">Себестоимость плана</div>
          <div class="kpi__value">${money(data.planCost)}</div>
          <div class="kpi__hint">по текущим ценам сырья</div></div>` : ''}
        <div class="kpi ${data.purchase.length ? 'kpi--warn' : 'kpi--ok'}">
          <div class="kpi__label">Не хватает сырья</div>
          <div class="kpi__value">${data.purchase.length}</div>
          <div class="kpi__hint">${data.purchase.length ? 'позиций к закупке' : 'всё есть на складе'}</div></div>
        ${showMoney ? `<div class="kpi"><div class="kpi__label">Закупка</div>
          <div class="kpi__value">${money(data.purchaseCost)}</div>
          <div class="kpi__hint">ориентировочно</div></div>` : ''}
      </div>
      ${data.missingRecipes.length ? `<div class="divider"></div>
        <div class="t-warn t-small">Нет техкарты: ${data.missingRecipes.map(m => esc(m.name)).join(', ')} — расчёт по ним неполный.</div>` : ''}`;
  }

  async function calc() {
    const t = readTargets();
    data = t.length ? await api.post('/api/plan', { targets: t }) : await api.get('/api/plan');
    if (!t.length) {
      targets = data.products.map(p => ({ itemId: p.itemId, qty: p.qty }));
      drawTargets();
    }
    draw();
  }

  $('add').onclick = () => { targets.push({ itemId: '', qty: '' }); drawTargets(); };
  $('auto').onclick = async () => { targets = []; drawTargets(); await calc(); };
  $('calc').onclick = calc;
  $('targets').addEventListener('click', (e) => {
    if (e.target.dataset.del !== undefined) {
      readTargets();
      targets.splice(Number(e.target.closest('tr').dataset.i), 1);
      drawTargets();
    }
  });
  $('semi').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-make]');
    if (!btn) return;
    sessionStorage.setItem('prefillProduction', JSON.stringify({ itemId: Number(btn.dataset.make), qty: Number(btn.dataset.qty) }));
    location.hash = '#/production';
  });
  $('export').onclick = () => {
    if (!data) return toast('Сначала рассчитайте план', 'err');
    downloadCsv('zakupka.csv', [
      ['Сырьё', 'Категория', 'Ед', 'Нужно', 'Есть', 'Купить', 'Сумма'],
      ...data.raw.filter(r => r.deficit > 0).map(r => [r.name, r.category || '', r.unit, r.need, r.onHand, r.toBuy,
        ctx.can('money.view') ? (r.toBuy * (r.unitCost || 0)).toFixed(2) : ''])
    ]);
  };

  await calc();
}

export default plan;
