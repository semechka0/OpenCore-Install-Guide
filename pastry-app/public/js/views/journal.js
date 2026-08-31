/** Журнал движений: каждая единица товара со ссылкой на документ. */
import { api } from '../api.js';
import { esc, money, qty, date, selectOptions, emptyRow, daysAgo, today, downloadCsv } from '../ui.js';

const TYPE_LABEL = {
  receipt: 'Приход', production: 'Заготовка', writeoff: 'Списание',
  transfer: 'Перемещение', inventory: 'Инвентаризация', sale: 'Реализация'
};
const label = (t) => (t || '').endsWith(':void')
  ? (TYPE_LABEL[t.replace(':void', '')] || t) + ' (отмена)'
  : (TYPE_LABEL[t] || t);

export async function journal(root, ctx) {
  const items = await api.get('/api/items', { archived: 'all' });

  root.innerHTML = `
    <div class="page-head"><div><h1>Журнал движений</h1>
      <div class="sub">Полная история: что, куда, сколько и по какому документу</div></div>
      <div class="spacer"></div><button class="btn" id="export">Выгрузить CSV</button></div>
    <div class="card">
      <div class="row">
        <label style="margin:0">с <input type="date" id="from" value="${daysAgo(14)}" style="width:auto;display:inline-block"></label>
        <label style="margin:0">по <input type="date" id="to" value="${today()}" style="width:auto;display:inline-block"></label>
        <select id="item" style="width:auto;max-width:260px">
          <option value="">Все позиции</option>${selectOptions(items, '')}
        </select>
        <select id="loc" style="width:auto"><option value="">Все склады</option>${selectOptions(ctx.locations, '')}</select>
        <button class="btn" id="apply">Показать</button>
      </div>
      <div class="divider"></div>
      <div id="list"><div class="empty">Загрузка…</div></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  const showMoney = ctx.can('money.view');
  let rows = [];

  async function load() {
    rows = await api.get('/api/journal', {
      from: $('from').value, to: $('to').value,
      itemId: $('item').value, locationId: $('loc').value, limit: 500
    });
    $('list').innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>Когда</th><th>Операция</th><th>Позиция</th><th>Склад</th>
          <th class="num">Кол-во</th>${showMoney ? '<th class="num">Сумма</th>' : ''}<th>Документ</th><th>Кто</th></tr></thead>
        <tbody>${rows.map(m => `
          <tr>
            <td class="t-small nowrap">${date(m.created_at)}</td>
            <td class="t-small">${esc(label(m.doc_type))}</td>
            <td>${esc(m.item_name)}</td>
            <td class="t-small t-muted">${esc(m.location_name)}</td>
            <td class="num ${m.qty < 0 ? 't-danger' : 't-ok'}">${m.qty > 0 ? '+' : ''}${qty(m.qty, m.unit)}</td>
            ${showMoney ? `<td class="num t-muted">${money(m.value)}</td>` : ''}
            <td class="t-small">${m.doc_id ? `<a href="#/document/${m.doc_id}">${esc(m.doc_number || '—')}</a>` : '—'}</td>
            <td class="t-small t-muted">${esc(m.user_name || '')}</td>
          </tr>`).join('') || emptyRow(showMoney ? 8 : 7, 'Движений за период нет')}
        </tbody>
      </table></div>`;
  }

  $('apply').onclick = load;
  $('item').onchange = load;
  $('loc').onchange = load;
  $('export').onclick = () => downloadCsv('zhurnal.csv', [
    ['Когда', 'Операция', 'Позиция', 'Склад', 'Количество', 'Ед', 'Сумма', 'Документ', 'Кто'],
    ...rows.map(m => [m.created_at, label(m.doc_type), m.item_name, m.location_name, m.qty, m.unit,
      showMoney ? m.value : '', m.doc_number || '', m.user_name || ''])
  ]);

  await load();
}

export default journal;
