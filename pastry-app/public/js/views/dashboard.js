/** Сводка смены. */
import { api } from '../api.js';
import { esc, money, qty, date, untilExpiry, emptyRow, plural } from '../ui.js';

export async function dashboard(root, ctx) {
  const d = await api.get('/api/dashboard');

  const kpi = (label, value, hint, mod = '') =>
    `<div class="kpi ${mod}"><div class="kpi__label">${esc(label)}</div>
     <div class="kpi__value">${value}</div><div class="kpi__hint">${hint || ''}</div></div>`;

  const productRows = d.products.map(p => `
    <tr>
      <td>${esc(p.name)}</td>
      <td class="num">${qty(p.qty, p.unit)}</td>
      <td class="num t-muted">${qty(p.par_stock, p.unit)}</td>
      <td class="num">${p.deficit > 0
        ? `<span class="badge badge--warn">−${qty(p.deficit)}</span>`
        : '<span class="badge badge--product">норма</span>'}</td>
    </tr>`).join('') || emptyRow(4, 'Изделия не заведены');

  const expiryRows = d.expiring.map(b => `
    <tr>
      <td>${esc(b.item_name)}<div class="t-small t-muted">${esc(b.location_name)}</div></td>
      <td class="num">${qty(b.qty_left, b.unit)}</td>
      <td class="num ${b.expired ? 't-danger' : 't-warn'}">${b.expired ? 'просрочено' : untilExpiry(b.hours_left)}</td>
      <td class="t-small t-muted nowrap">${date(b.expires_at)}</td>
    </tr>`).join('') || emptyRow(4, 'Всё в пределах срока');

  const lowRows = d.low.map(r => `
    <tr>
      <td>${esc(r.name)}</td>
      <td class="num ${r.qty < 0 ? 't-danger' : ''}">${qty(r.qty, r.unit)}</td>
      <td class="num t-muted">${qty(r.min_stock, r.unit)}</td>
    </tr>`).join('') || emptyRow(3, 'Всё в наличии');

  const semiRows = d.semiStock.map(r => `
    <tr><td>${esc(r.name)}</td><td class="num">${qty(r.qty, r.unit)}</td></tr>
  `).join('') || emptyRow(2, 'Полуфабрикатов нет');

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Сводка</h1>
        <div class="sub">${new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      </div>
      <div class="spacer"></div>
      <a class="btn btn--primary" href="#/production">Новая заготовка</a>
      <a class="btn" href="#/plan">План на смену</a>
    </div>

    <div class="grid grid--4">
      ${ctx.can('money.view') ? kpi('Склад в деньгах', money(d.stockValue), 'все склады') : ''}
      ${kpi('Заготовок сегодня', d.production.docs, ctx.can('money.view') ? `на ${money(d.production.cost)}` : '')}
      ${kpi('Сроки годности', d.expiringCount,
        d.expiredCount ? `${plural(d.expiredCount, 'партия', 'партии', 'партий')} просрочено` : 'истекают скоро',
        d.expiredCount ? 'kpi--danger' : (d.expiringCount ? 'kpi--warn' : ''))}
      ${kpi('Ниже минимума', d.lowCount, d.negative.length ? `${plural(d.negative.length, 'позиция', 'позиции', 'позиций')} в минусе` : 'позиций', d.lowCount ? 'kpi--warn' : 'kpi--ok')}
      ${ctx.can('money.view') ? kpi('Продажи сегодня', money(d.salesToday.revenue), `маржа ${money(d.salesToday.margin)}`, 'kpi--ok') : ''}
      ${ctx.can('money.view') ? kpi('Списания за 7 дней', money(d.writeoffWeek.cost), plural(d.writeoffWeek.docs, 'документ', 'документа', 'документов'), d.writeoffWeek.cost > 0 ? 'kpi--warn' : '') : ''}
    </div>

    <div class="grid grid--2" style="margin-top:14px">
      <div class="card">
        <h2>Витрина и склад изделий</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Изделие</th><th class="num">Остаток</th><th class="num">Цель</th><th class="num">Статус</th></tr></thead>
          <tbody>${productRows}</tbody>
        </table></div>
      </div>

      <div class="card">
        <h2>Сроки годности</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Партия</th><th class="num">Остаток</th><th class="num">Осталось</th><th>Годен до</th></tr></thead>
          <tbody>${expiryRows}</tbody>
        </table></div>
      </div>

      <div class="card">
        <h2>Заканчивается</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Позиция</th><th class="num">Остаток</th><th class="num">Минимум</th></tr></thead>
          <tbody>${lowRows}</tbody>
        </table></div>
        <div class="btn-row"><a class="btn btn--sm" href="#/plan">Собрать закупочный лист</a></div>
      </div>

      <div class="card">
        <h2>Полуфабрикаты</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>ПФ</th><th class="num">Остаток</th></tr></thead>
          <tbody>${semiRows}</tbody>
        </table></div>
      </div>
    </div>`;
}

export default dashboard;
