/** Документы со списком строк: приход, списание, перемещение, реализация. */
import { api } from '../api.js';
import { esc, money, qty, date, toast, itemOptions, selectOptions, emptyRow, numVal } from '../ui.js';

const CONFIG = {
  receipt: {
    title: 'Приход',
    sub: 'Поставка на склад: количество и цена формируют себестоимость партии',
    endpoint: 'receipt',
    cols: [
      { key: 'qty', label: 'Количество', type: 'number' },
      { key: 'unitCost', label: 'Цена за ед.', type: 'number', money: true },
      { key: 'sum', label: 'Сумма', type: 'computed', money: true },
      { key: 'expiresAt', label: 'Годен до', type: 'date' }
    ],
    itemFilter: () => true,
    prefill: (item) => ({ unitCost: item.last_cost || '' })
  },
  writeoff: {
    title: 'Списание',
    sub: 'Брак, порча, просрочка, дегустация — всё, что ушло не в продукт',
    endpoint: 'writeoff',
    cols: [
      { key: 'qty', label: 'Количество', type: 'number' },
      { key: 'note', label: 'Комментарий', type: 'text' }
    ],
    needReason: true,
    itemFilter: () => true
  },
  transfer: {
    title: 'Перемещение',
    sub: 'Между складом, цехом и витриной. Себестоимость и срок годности переезжают вместе с партией',
    endpoint: 'transfer',
    cols: [{ key: 'qty', label: 'Количество', type: 'number' }],
    needDest: true,
    itemFilter: () => true
  },
  sale: {
    title: 'Реализация',
    sub: 'Продажа или отгрузка: списывает изделия и считает маржу',
    endpoint: 'sale',
    cols: [
      { key: 'qty', label: 'Количество', type: 'number' },
      { key: 'unitPrice', label: 'Цена', type: 'number', money: true },
      { key: 'sum', label: 'Сумма', type: 'computed', money: true }
    ],
    itemFilter: (i) => i.kind === 'product' || i.kind === 'semi',
    prefill: (item) => ({ unitPrice: item.sale_price || '' })
  }
};

async function renderDocForm(root, ctx, type) {
  const cfg = CONFIG[type];
  const [items, suppliers, recent] = await Promise.all([
    api.get('/api/items'),
    type === 'receipt' ? api.get('/api/suppliers') : Promise.resolve([]),
    api.get('/api/documents', { type, limit: 12 })
  ]);
  const pool = items.filter(cfg.itemFilter);
  const reasons = String(ctx.settings.writeoff_reasons || '').split(',').map(s => s.trim()).filter(Boolean);
  const defaultLoc = (type === 'sale'
    ? ctx.locations.find(l => l.kind === 'display')
    : ctx.locations.find(l => l.kind === 'storage')) || ctx.locations[0];
  const destLoc = ctx.locations.find(l => l.id !== defaultLoc?.id) || ctx.locations[0];
  const showMoney = ctx.can('money.view');
  const cols = cfg.cols.filter(c => !c.money || showMoney);

  root.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(cfg.title)}</h1><div class="sub">${esc(cfg.sub)}</div></div>
    </div>

    <div class="card">
      <div class="fields">
        <div class="field">
          <label>${cfg.needDest ? 'Откуда' : 'Склад'}</label>
          <select id="loc">${selectOptions(ctx.locations, defaultLoc?.id)}</select>
        </div>
        ${cfg.needDest ? `<div class="field"><label>Куда</label>
          <select id="dst">${selectOptions(ctx.locations, destLoc?.id)}</select></div>` : ''}
        ${type === 'receipt' ? `<div class="field"><label>Поставщик</label>
          <select id="supplier">${selectOptions(suppliers, '', { placeholder: '— не указан —' })}</select></div>` : ''}
        ${cfg.needReason ? `<div class="field"><label>Причина</label>
          <select id="reason">${reasons.map(r => `<option>${esc(r)}</option>`).join('')}</select></div>` : ''}
        <div class="field"><label>Дата</label>
          <input type="datetime-local" id="date" value="${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}"></div>
      </div>

      <div class="table-wrap"><table class="lines">
        <thead><tr>
          <th>Позиция</th>
          ${cols.map(c => `<th class="num">${esc(c.label)}</th>`).join('')}
          <th></th>
        </tr></thead>
        <tbody id="lines"></tbody>
        ${showMoney && cols.some(c => c.key === 'sum') ? `<tfoot><tr>
          <td colspan="${cols.length}">Итого</td><td class="num" id="total">—</td><td></td></tr></tfoot>` : ''}
      </table></div>

      <div class="btn-row">
        <button class="btn" id="add">+ Строка</button>
        <div class="spacer"></div>
        <button class="btn btn--primary" id="save">Провести ${esc(cfg.title.toLowerCase())}</button>
      </div>
      <div class="field" style="margin-top:12px"><label>Комментарий к документу</label><input id="comment"></div>
    </div>

    <div class="card" style="margin-top:14px">
      <h2>Последние документы</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Номер</th><th>Дата</th><th>Склад</th><th class="num">Строк</th>
          ${showMoney ? `<th class="num">${type === 'sale' ? 'Выручка' : 'Сумма'}</th>` : ''}<th>Кто</th></tr></thead>
        <tbody>${recent.map(d => `
          <tr>
            <td><a href="#/document/${d.id}">${esc(d.number)}</a> ${d.status === 'void' ? '<span class="badge badge--void">отменён</span>' : ''}</td>
            <td class="t-small">${date(d.doc_date)}</td>
            <td class="t-small">${esc(d.location_name || '—')}${d.dest_location_name ? ' → ' + esc(d.dest_location_name) : ''}
              ${d.reason ? `<div class="t-small t-muted">${esc(d.reason)}</div>` : ''}</td>
            <td class="num">${d.line_count}</td>
            ${showMoney ? `<td class="num">${money(type === 'sale' ? d.total_revenue : d.total_cost)}</td>` : ''}
            <td class="t-small t-muted">${esc(d.user_name || '')}</td>
          </tr>`).join('') || emptyRow(showMoney ? 6 : 5, 'Пока пусто')}
        </tbody>
      </table></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  const tbody = $('lines');
  const itemById = new Map(pool.map(i => [i.id, i]));

  function lineHtml() {
    return `<tr>
      <td><select data-f="itemId">${itemOptions(pool, '')}</select></td>
      ${cols.map(c => {
        if (c.type === 'computed') return `<td class="num t-muted" data-sum>—</td>`;
        if (c.type === 'date') return `<td><input type="date" data-f="${c.key}"></td>`;
        if (c.type === 'text') return `<td><input type="text" data-f="${c.key}"></td>`;
        return `<td><input type="number" step="0.001" min="0" data-f="${c.key}"></td>`;
      }).join('')}
      <td><button class="btn btn--sm btn--icon" data-del title="Удалить строку">✕</button></td>
    </tr>`;
  }

  const addLine = () => {
    tbody.insertAdjacentHTML('beforeend', lineHtml());
    recalc();
  };

  function recalc() {
    let total = 0;
    tbody.querySelectorAll('tr').forEach(tr => {
      const q = numVal(tr.querySelector('[data-f="qty"]'));
      const priceEl = tr.querySelector('[data-f="unitCost"]') || tr.querySelector('[data-f="unitPrice"]');
      const sumCell = tr.querySelector('[data-sum]');
      if (priceEl && sumCell) {
        const sum = q * numVal(priceEl);
        sumCell.textContent = money(sum);
        total += sum;
      }
      const sel = tr.querySelector('[data-f="itemId"]');
      const item = itemById.get(Number(sel.value));
      const hint = tr.querySelector('[data-hint]');
      if (item && hint) hint.textContent = `${item.unit}, остаток ${item.qty}`;
    });
    if ($('total')) $('total').textContent = money(total);
  }

  tbody.addEventListener('input', recalc);
  tbody.addEventListener('change', (e) => {
    if (e.target.dataset.f === 'itemId' && cfg.prefill) {
      const item = itemById.get(Number(e.target.value));
      if (item) {
        const pre = cfg.prefill(item);
        for (const [k, v] of Object.entries(pre)) {
          const input = e.target.closest('tr').querySelector(`[data-f="${k}"]`);
          if (input && !input.value) input.value = v;
        }
      }
    }
    recalc();
  });
  tbody.addEventListener('click', (e) => {
    if (e.target.dataset.del !== undefined) {
      e.target.closest('tr').remove();
      if (!tbody.children.length) addLine();
      recalc();
    }
  });

  $('add').onclick = addLine;
  addLine();

  $('save').onclick = async () => {
    const lines = [...tbody.querySelectorAll('tr')].map(tr => {
      const line = { itemId: Number(tr.querySelector('[data-f="itemId"]').value) };
      tr.querySelectorAll('[data-f]').forEach(inp => {
        if (inp.dataset.f !== 'itemId') line[inp.dataset.f] = inp.value;
      });
      return line;
    }).filter(l => l.itemId && Number(String(l.qty).replace(',', '.')) > 0);

    if (!lines.length) return toast('Заполните хотя бы одну строку', 'err');

    const payload = {
      locationId: Number($('loc').value),
      destLocationId: cfg.needDest ? Number($('dst').value) : undefined,
      supplierId: $('supplier')?.value ? Number($('supplier').value) : undefined,
      reason: $('reason')?.value,
      date: $('date').value.replace('T', ' ') + ':00',
      comment: $('comment').value.trim(),
      lines
    };
    $('save').disabled = true;
    try {
      const doc = await api.post('/api/documents/' + cfg.endpoint, payload);
      toast(`${doc.number} проведён`, 'ok');
      ctx.reload();
    } catch (e) {
      toast(e.message, 'err', 7000);
      $('save').disabled = false;
    }
  };
}

export const receipt = (root, ctx) => renderDocForm(root, ctx, 'receipt');
export const writeoff = (root, ctx) => renderDocForm(root, ctx, 'writeoff');
export const transfer = (root, ctx) => renderDocForm(root, ctx, 'transfer');
export const sale = (root, ctx) => renderDocForm(root, ctx, 'sale');
