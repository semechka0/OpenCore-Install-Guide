/** Список документов и карточка документа. */
import { api } from '../api.js';
import { esc, money, qty, pct, date, toast, selectOptions, emptyRow, confirmBox, daysAgo, today } from '../ui.js';

const TYPES = {
  receipt: 'Приход', production: 'Заготовка', writeoff: 'Списание',
  transfer: 'Перемещение', inventory: 'Инвентаризация', sale: 'Реализация'
};

export async function documents(root, ctx) {
  root.innerHTML = `
    <div class="page-head"><div><h1>Документы</h1><div class="sub">Все проведённые операции</div></div></div>
    <div class="card">
      <div class="row">
        <select id="type" style="width:auto">
          <option value="">Все типы</option>
          ${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
        </select>
        <label style="margin:0">с <input type="date" id="from" value="${daysAgo(30)}" style="width:auto;display:inline-block"></label>
        <label style="margin:0">по <input type="date" id="to" value="${today()}" style="width:auto;display:inline-block"></label>
        <button class="btn" id="apply">Показать</button>
      </div>
      <div class="divider"></div>
      <div id="list"><div class="empty">Загрузка…</div></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  const showMoney = ctx.can('money.view');

  async function load() {
    const list = await api.get('/api/documents', {
      type: $('type').value, from: $('from').value, to: $('to').value, limit: 300
    });
    $('list').innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>Номер</th><th>Тип</th><th>Дата</th><th>Содержание</th>
          ${showMoney ? '<th class="num">Сумма</th>' : ''}<th>Кто</th></tr></thead>
        <tbody>${list.map(d => `
          <tr>
            <td><a href="#/document/${d.id}">${esc(d.number)}</a>
              ${d.status === 'void' ? '<span class="badge badge--void">отменён</span>' : ''}</td>
            <td>${esc(TYPES[d.type] || d.type)}</td>
            <td class="t-small nowrap">${date(d.doc_date)}</td>
            <td class="t-small">
              ${d.item_name ? esc(d.item_name) + ' — ' + qty(d.output_qty, d.item_unit) : `${d.line_count} строк`}
              <div class="t-muted">${esc(d.location_name || '')}${d.dest_location_name ? ' → ' + esc(d.dest_location_name) : ''}${d.reason ? ' · ' + esc(d.reason) : ''}</div>
            </td>
            ${showMoney ? `<td class="num">${money(d.type === 'sale' ? d.total_revenue : d.total_cost)}</td>` : ''}
            <td class="t-small t-muted">${esc(d.user_name || '')}</td>
          </tr>`).join('') || emptyRow(showMoney ? 6 : 5, 'Документов за период нет')}
        </tbody>
      </table></div>`;
  }

  $('apply').onclick = load;
  $('type').onchange = load;
  await load();
}

export async function document_(root, ctx, params) {
  const id = Number(params[0]);
  const doc = await api.get('/api/documents/' + id);
  const showMoney = ctx.can('money.view');
  const isProduction = doc.type === 'production';
  const isInventory = doc.type === 'inventory';

  const lineRows = doc.lines.map(l => `
    <tr>
      <td>${esc(l.item_name)} ${l.role === 'output' ? '<span class="badge badge--product">выход</span>' : ''}</td>
      ${isInventory ? `<td class="num t-muted">${qty(l.expected_qty, l.unit)}</td>` : ''}
      <td class="num ${isInventory && l.qty < 0 ? 't-danger' : ''}">${isInventory && l.qty > 0 ? '+' : ''}${qty(l.qty, l.unit)}</td>
      ${showMoney ? `<td class="num t-muted">${money(l.unit_cost)}</td><td class="num">${money(l.total_cost)}</td>` : ''}
      ${doc.type === 'sale' && showMoney ? `<td class="num">${money(l.unit_price)}</td>` : ''}
      <td class="t-small t-muted">${esc(l.note || '')}</td>
    </tr>`).join('') || emptyRow(6, 'Строк нет');

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>${esc(TYPES[doc.type] || doc.type)} ${esc(doc.number)}
          ${doc.status === 'void' ? '<span class="badge badge--void">отменён</span>' : ''}</h1>
        <div class="sub">${date(doc.doc_date)} · ${esc(doc.user_name || '—')}</div>
      </div>
      <div class="spacer"></div>
      <button class="btn" onclick="window.print()">Печать</button>
      ${doc.status === 'posted' && ctx.can('doc.void') ? '<button class="btn btn--danger" id="void">Отменить документ</button>' : ''}
    </div>

    <div class="card">
      <div class="grid grid--3">
        <div><div class="kpi__label">Склад</div><div>${esc(doc.location_name || '—')}${doc.dest_location_name ? ' → ' + esc(doc.dest_location_name) : ''}</div></div>
        ${doc.supplier_name ? `<div><div class="kpi__label">Поставщик</div><div>${esc(doc.supplier_name)}</div></div>` : ''}
        ${doc.reason ? `<div><div class="kpi__label">Причина</div><div>${esc(doc.reason)}</div></div>` : ''}
        ${showMoney ? `<div><div class="kpi__label">${doc.type === 'sale' ? 'Выручка' : 'Сумма'}</div>
          <div>${money(doc.type === 'sale' ? doc.total_revenue : doc.total_cost)}</div></div>` : ''}
        ${doc.type === 'sale' && showMoney ? `<div><div class="kpi__label">Маржа</div>
          <div class="t-ok">${money(doc.total_revenue - doc.total_cost)}</div></div>` : ''}
      </div>
      ${isProduction ? `
        <div class="divider"></div>
        <div class="grid grid--4">
          <div><div class="kpi__label">Закладок</div><div>${qty(doc.batches)}</div></div>
          <div><div class="kpi__label">Плановый выход</div><div>${qty(doc.expected_qty, doc.item_unit)}</div></div>
          <div><div class="kpi__label">Фактический выход</div><div>${qty(doc.output_qty, doc.item_unit)}</div></div>
          <div><div class="kpi__label">Отклонение</div>
            <div class="${Math.abs(doc.variance_pct || 0) > Number(ctx.settings.yield_tolerance_pct || 5) ? 't-danger' : 't-ok'}">${pct(doc.variance_pct)}</div></div>
          ${showMoney && doc.output_qty ? `<div><div class="kpi__label">Себестоимость ед.</div>
            <div>${money(doc.total_cost / doc.output_qty)}</div></div>` : ''}
        </div>` : ''}
      ${doc.comment ? `<div class="divider"></div><div class="hint">${esc(doc.comment)}</div>` : ''}
    </div>

    <div class="card" style="margin-top:14px">
      <h2>Строки</h2>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>Позиция</th>
          ${isInventory ? '<th class="num">Учёт</th>' : ''}
          <th class="num">${isInventory ? 'Расхождение' : 'Количество'}</th>
          ${showMoney ? '<th class="num">Цена ед.</th><th class="num">Сумма</th>' : ''}
          ${doc.type === 'sale' && showMoney ? '<th class="num">Цена продажи</th>' : ''}
          <th>Комментарий</th>
        </tr></thead>
        <tbody>${lineRows}</tbody>
      </table></div>
    </div>`;

  const voidBtn = root.querySelector('#void');
  if (voidBtn) voidBtn.onclick = async () => {
    const ok = await confirmBox('Отменить документ?',
      'Все движения по документу будут развёрнуты обратно. Это действие видно в журнале.', 'Отменить документ');
    if (!ok) return;
    try {
      await api.post(`/api/documents/${id}/void`);
      toast('Документ отменён', 'ok');
      ctx.reload();
    } catch (e) { toast(e.message, 'err', 8000); }
  };
}

export { document_ as document };
