/** Остатки по складам. */
import { api } from '../api.js';
import { esc, money, qty, kindBadge, emptyRow, downloadCsv, selectOptions, KIND } from '../ui.js';

export async function stock(root, ctx) {
  const filters = { kind: '', locationId: '', q: '', lowOnly: false };

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Остатки</h1><div class="sub">Что и где лежит прямо сейчас</div></div>
      <div class="spacer"></div>
      <button class="btn" id="export">Выгрузить CSV</button>
    </div>
    <div class="card">
      <div class="row">
        <div style="flex:1;min-width:200px">
          <input id="q" placeholder="Поиск по названию, категории, артикулу">
        </div>
        <select id="loc" style="width:auto;min-width:160px">
          <option value="">Все склады</option>
          ${selectOptions(ctx.locations, '')}
        </select>
        <div class="chips" id="kinds">
          <button class="chip active" data-kind="">Все</button>
          <button class="chip" data-kind="raw">Сырьё</button>
          <button class="chip" data-kind="semi">ПФ</button>
          <button class="chip" data-kind="product">Изделия</button>
        </div>
        <button class="chip" id="low">Только дефицит</button>
      </div>
      <div class="divider"></div>
      <div id="list"><div class="empty">Загрузка…</div></div>
    </div>`;

  const list = root.querySelector('#list');
  let rows = [];

  async function load() {
    const data = await api.get('/api/stock', {
      kind: filters.kind, locationId: filters.locationId, q: filters.q, lowOnly: filters.lowOnly ? '1' : ''
    });
    rows = data;
    const total = data.reduce((s, r) => s + (r.value || 0), 0);
    list.innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr>
          <th>Позиция</th><th>Вид</th><th class="num">Остаток</th>
          <th>По складам</th>
          ${ctx.can('money.view') ? '<th class="num">Себест. ед.</th><th class="num">Сумма</th>' : ''}
          <th class="num">Мин.</th>
        </tr></thead>
        <tbody>${data.map(r => `
          <tr>
            <td><a href="#/item/${r.id}">${esc(r.name)}</a>${r.category ? `<div class="t-small t-muted">${esc(r.category)}</div>` : ''}</td>
            <td>${kindBadge(r.kind)}</td>
            <td class="num ${r.negative ? 't-danger' : (r.low ? 't-warn' : '')}">${qty(r.qty, r.unit)}</td>
            <td class="t-small t-muted">${r.locations.map(l => `${esc(l.name)}: ${qty(l.qty)}`).join(' · ') || '—'}</td>
            ${ctx.can('money.view') ? `<td class="num">${money(r.avgCost)}</td><td class="num">${money(r.value)}</td>` : ''}
            <td class="num t-muted">${r.min_stock ? qty(r.min_stock) : '—'}</td>
          </tr>`).join('') || emptyRow(ctx.can('money.view') ? 7 : 5, 'Ничего не найдено')}
        </tbody>
        ${ctx.can('money.view') ? `<tfoot><tr><td colspan="5">Итого по складу</td><td class="num">${money(total)}</td><td></td></tr></tfoot>` : ''}
      </table></div>`;
  }

  root.querySelector('#q').oninput = (e) => {
    filters.q = e.target.value.trim();
    clearTimeout(root._t);
    root._t = setTimeout(load, 250);
  };
  root.querySelector('#loc').onchange = (e) => { filters.locationId = e.target.value; load(); };
  root.querySelectorAll('#kinds .chip').forEach(chip => {
    chip.onclick = () => {
      root.querySelectorAll('#kinds .chip').forEach(c => c.classList.toggle('active', c === chip));
      filters.kind = chip.dataset.kind;
      load();
    };
  });
  root.querySelector('#low').onclick = (e) => {
    filters.lowOnly = !filters.lowOnly;
    e.target.classList.toggle('active', filters.lowOnly);
    load();
  };
  root.querySelector('#export').onclick = () => {
    downloadCsv('ostatki.csv', [
      ['Позиция', 'Вид', 'Ед', 'Остаток', 'Минимум', 'Себестоимость', 'Сумма', 'Склады'],
      ...rows.map(r => [r.name, KIND[r.kind], r.unit, r.qty, r.min_stock,
        ctx.can('money.view') ? r.avgCost : '', ctx.can('money.view') ? r.value : '',
        r.locations.map(l => `${l.name}: ${l.qty}`).join(', ')])
    ]);
  };

  await load();
}

export default stock;
