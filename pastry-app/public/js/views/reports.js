/** Отчёты: списания, расход, производство, реализация. */
import { api } from '../api.js';
import { esc, money, qty, pct, date, emptyRow, downloadCsv, daysAgo, today, KIND } from '../ui.js';

const TABS = [
  { id: 'sales', title: 'Реализация и маржа' },
  { id: 'writeoff', title: 'Списания' },
  { id: 'production', title: 'Производство' },
  { id: 'consumption', title: 'Расход сырья' }
];

export async function reports(root, ctx) {
  let tab = 'sales';
  let last = null;

  root.innerHTML = `
    <div class="page-head"><div><h1>Отчёты</h1><div class="sub">Куда уходят продукты и сколько это стоит</div></div>
      <div class="spacer"></div><button class="btn" id="export">Выгрузить CSV</button></div>
    <div class="card">
      <div class="row">
        <div class="chips" id="tabs">
          ${TABS.map(t => `<button class="chip ${t.id === tab ? 'active' : ''}" data-tab="${t.id}">${t.title}</button>`).join('')}
        </div>
        <div class="spacer"></div>
        <label style="margin:0">с <input type="date" id="from" value="${daysAgo(30)}" style="width:auto;display:inline-block"></label>
        <label style="margin:0">по <input type="date" id="to" value="${today()}" style="width:auto;display:inline-block"></label>
        <button class="btn" id="apply">Показать</button>
      </div>
      <div class="divider"></div>
      <div id="body"><div class="empty">Загрузка…</div></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);

  const renderers = {
    sales(d) {
      last = { name: 'realizaciya.csv', rows: [['Изделие', 'Продано', 'Выручка', 'Себестоимость', 'Маржа', 'Фудкост %'],
        ...d.byItem.map(r => [r.name, r.qty, r.revenue, r.cost, r.margin, r.foodCostPct])] };
      return `
        <div class="grid grid--4">
          <div class="kpi"><div class="kpi__label">Выручка</div><div class="kpi__value">${money(d.revenue)}</div></div>
          <div class="kpi"><div class="kpi__label">Себестоимость</div><div class="kpi__value">${money(d.cost)}</div></div>
          <div class="kpi kpi--ok"><div class="kpi__label">Маржа</div><div class="kpi__value">${money(d.margin)}</div></div>
          <div class="kpi ${d.foodCostPct > 35 ? 'kpi--warn' : ''}"><div class="kpi__label">Фудкост</div>
            <div class="kpi__value">${d.foodCostPct} %</div><div class="kpi__hint">ориентир 25–35 %</div></div>
        </div>
        <div class="table-wrap" style="margin-top:14px"><table>
          <thead><tr><th>Изделие</th><th class="num">Продано</th><th class="num">Выручка</th>
            <th class="num">Себестоимость</th><th class="num">Маржа</th><th class="num">Фудкост</th></tr></thead>
          <tbody>${d.byItem.map(r => `<tr>
            <td>${esc(r.name)}</td><td class="num">${qty(r.qty, r.unit)}</td>
            <td class="num">${money(r.revenue)}</td><td class="num t-muted">${money(r.cost)}</td>
            <td class="num t-ok">${money(r.margin)}</td>
            <td class="num ${r.foodCostPct > 40 ? 't-danger' : ''}">${r.foodCostPct} %</td></tr>`).join('') || emptyRow(6, 'Продаж за период не было')}</tbody>
        </table></div>`;
    },

    writeoff(d) {
      last = { name: 'spisaniya.csv', rows: [['Позиция', 'Количество', 'Сумма'], ...d.byItem.map(r => [r.name, r.qty, r.cost])] };
      return `
        <div class="grid grid--3">
          <div class="kpi kpi--warn"><div class="kpi__label">Списано за период</div><div class="kpi__value">${money(d.total)}</div></div>
          ${d.byReason.slice(0, 3).map(r => `<div class="kpi"><div class="kpi__label">${esc(r.reason)}</div>
            <div class="kpi__value">${money(r.cost)}</div><div class="kpi__hint">${r.docs} документов</div></div>`).join('')}
        </div>
        <div class="grid grid--2" style="margin-top:14px">
          <div><h3>По причинам</h3><div class="table-wrap"><table>
            <thead><tr><th>Причина</th><th class="num">Документов</th><th class="num">Сумма</th></tr></thead>
            <tbody>${d.byReason.map(r => `<tr><td>${esc(r.reason)}</td><td class="num">${r.docs}</td>
              <td class="num">${money(r.cost)}</td></tr>`).join('') || emptyRow(3, 'Списаний не было')}</tbody>
          </table></div></div>
          <div><h3>По позициям</h3><div class="table-wrap"><table>
            <thead><tr><th>Позиция</th><th class="num">Количество</th><th class="num">Сумма</th></tr></thead>
            <tbody>${d.byItem.map(r => `<tr><td>${esc(r.name)}</td><td class="num">${qty(r.qty, r.unit)}</td>
              <td class="num">${money(r.cost)}</td></tr>`).join('') || emptyRow(3, 'Пусто')}</tbody>
          </table></div></div>
        </div>`;
    },

    production(d) {
      last = { name: 'proizvodstvo.csv', rows: [['Позиция', 'Заготовок', 'План', 'Факт', 'Отклонение %', 'Себестоимость', 'Себест. ед.'],
        ...d.byItem.map(r => [r.name, r.runs, r.expected, r.produced, r.variance, r.cost, r.unitCost])] };
      return `
        ${d.outOfTolerance.length ? `<div class="card" style="border-color:var(--danger);margin-bottom:14px">
          <h3 class="t-danger">Выход вне допуска ±${d.tolerance} %</h3>
          <div class="table-wrap"><table>
            <thead><tr><th>Документ</th><th>Позиция</th><th class="num">План</th><th class="num">Факт</th><th class="num">Отклонение</th><th>Кто</th></tr></thead>
            <tbody>${d.outOfTolerance.map(x => `<tr>
              <td><a href="#/document/${x.id}">${esc(x.number)}</a><div class="t-small t-muted">${date(x.doc_date, false)}</div></td>
              <td>${esc(x.item_name)}</td><td class="num t-muted">${qty(x.expected_qty, x.unit)}</td>
              <td class="num">${qty(x.output_qty, x.unit)}</td>
              <td class="num t-danger">${pct(x.variance_pct)}</td>
              <td class="t-small t-muted">${esc(x.user_name || '')}</td></tr>`).join('')}</tbody>
          </table></div></div>` : ''}
        <div class="table-wrap"><table>
          <thead><tr><th>Позиция</th><th class="num">Заготовок</th><th class="num">План</th><th class="num">Факт</th>
            <th class="num">Отклонение</th><th class="num">Себестоимость</th><th class="num">Себест. ед.</th></tr></thead>
          <tbody>${d.byItem.map(r => `<tr>
            <td>${esc(r.name)}</td><td class="num">${r.runs}</td>
            <td class="num t-muted">${qty(r.expected, r.unit)}</td><td class="num">${qty(r.produced, r.unit)}</td>
            <td class="num ${Math.abs(r.variance) > d.tolerance ? 't-danger' : 't-muted'}">${pct(r.variance)}</td>
            <td class="num">${money(r.cost)}</td><td class="num">${money(r.unitCost)}</td></tr>`).join('') || emptyRow(7, 'Заготовок не было')}</tbody>
        </table></div>`;
    },

    consumption(d) {
      last = { name: 'rashod.csv', rows: [['Позиция', 'Вид', 'Расход', 'Сумма'], ...d.map(r => [r.name, KIND[r.kind], r.qty, r.cost])] };
      const total = d.reduce((s, r) => s + r.cost, 0);
      return `
        <div class="table-wrap"><table>
          <thead><tr><th>Позиция</th><th>Вид</th><th>Категория</th><th class="num">Расход</th><th class="num">Сумма</th></tr></thead>
          <tbody>${d.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(KIND[r.kind])}</td>
            <td class="t-small t-muted">${esc(r.category || '')}</td>
            <td class="num">${qty(r.qty, r.unit)}</td><td class="num">${money(r.cost)}</td></tr>`).join('') || emptyRow(5, 'Расхода за период не было')}</tbody>
          <tfoot><tr><td colspan="4">Итого</td><td class="num">${money(total)}</td></tr></tfoot>
        </table></div>`;
    }
  };

  async function load() {
    $('body').innerHTML = '<div class="empty">Загрузка…</div>';
    const data = await api.get('/api/reports/' + tab, { from: $('from').value, to: $('to').value });
    $('body').innerHTML = renderers[tab](data);
  }

  root.querySelectorAll('#tabs .chip').forEach(chip => {
    chip.onclick = () => {
      root.querySelectorAll('#tabs .chip').forEach(c => c.classList.toggle('active', c === chip));
      tab = chip.dataset.tab;
      load();
    };
  });
  $('apply').onclick = load;
  $('export').onclick = () => last && downloadCsv(last.name, last.rows);

  await load();
}

export default reports;
