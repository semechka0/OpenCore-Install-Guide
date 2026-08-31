/** Инвентаризация: пересчёт остатков и автоматическая корректировка. */
import { api } from '../api.js';
import { esc, money, qty, kindBadge, toast, selectOptions, emptyRow, numVal, confirmBox, downloadCsv } from '../ui.js';

export async function inventory(root, ctx) {
  const storage = ctx.locations.find(l => l.kind === 'storage') || ctx.locations[0];

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Инвентаризация</h1>
        <div class="sub">Введите фактический остаток. Пустая ячейка — позицию не считали, она не изменится.</div></div>
    </div>
    <div class="card">
      <div class="row">
        <select id="loc" style="width:auto;min-width:170px">${selectOptions(ctx.locations, storage?.id)}</select>
        <div class="chips" id="kinds">
          <button class="chip active" data-kind="">Всё</button>
          <button class="chip" data-kind="raw">Сырьё</button>
          <button class="chip" data-kind="semi">ПФ</button>
          <button class="chip" data-kind="product">Изделия</button>
        </div>
        <input id="q" placeholder="Поиск" style="flex:1;min-width:150px">
        <button class="btn" id="blank">Бланк для печати</button>
      </div>
      <div class="divider"></div>
      <div id="sheet"><div class="empty">Загрузка…</div></div>
      <div class="field" style="margin-top:12px"><label>Комментарий</label><input id="comment" placeholder="Например: плановый пересчёт на конец месяца"></div>
      <div class="btn-row">
        <button class="btn btn--primary" id="save">Провести инвентаризацию</button>
        <div class="spacer"></div>
        <div id="summary" class="hint"></div>
      </div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  let rows = [], kind = '', search = '';

  async function load() {
    rows = await api.get('/api/inventory/sheet', { locationId: $('loc').value, kind });
    draw();
  }

  function draw() {
    const list = rows.filter(r => !search || r.name.toLowerCase().includes(search) || (r.category || '').toLowerCase().includes(search));
    $('sheet').innerHTML = `
      <div class="table-wrap"><table class="lines">
        <thead><tr>
          <th>Позиция</th><th>Вид</th><th class="num">Учёт</th><th class="num">Факт</th><th class="num">Расхождение</th>
          ${ctx.can('money.view') ? '<th class="num">Сумма</th>' : ''}
        </tr></thead>
        <tbody>${list.map(r => `
          <tr data-id="${r.item_id}">
            <td>${esc(r.name)}${r.category ? `<div class="t-small t-muted">${esc(r.category)}</div>` : ''}</td>
            <td>${kindBadge(r.kind)}</td>
            <td class="num t-muted">${qty(r.expected_qty, r.unit)}</td>
            <td class="num"><input type="number" step="0.001" data-actual placeholder="—"></td>
            <td class="num" data-diff>—</td>
            ${ctx.can('money.view') ? `<td class="num" data-money>—</td>` : ''}
          </tr>`).join('') || emptyRow(ctx.can('money.view') ? 6 : 5, 'Ничего не найдено')}
        </tbody>
      </table></div>`;
  }

  function recalc() {
    let plus = 0, minus = 0, counted = 0;
    $('sheet').querySelectorAll('tr[data-id]').forEach(tr => {
      const input = tr.querySelector('[data-actual]');
      const row = rows.find(r => r.item_id === Number(tr.dataset.id));
      const diffCell = tr.querySelector('[data-diff]');
      const moneyCell = tr.querySelector('[data-money]');
      if (input.value === '') { diffCell.textContent = '—'; diffCell.className = 'num'; if (moneyCell) moneyCell.textContent = '—'; return; }
      counted++;
      const diff = numVal(input) - row.expected_qty;
      const unitCost = row.expected_qty > 0 ? row.value / row.expected_qty : 0;
      diffCell.textContent = (diff > 0 ? '+' : '') + qty(Math.abs(diff) < 1e-9 ? 0 : diff, row.unit);
      diffCell.className = 'num ' + (Math.abs(diff) < 1e-9 ? 't-muted' : (diff > 0 ? 't-warn' : 't-danger'));
      if (moneyCell) moneyCell.textContent = unitCost > 0 ? money(diff * unitCost) : '—';
      if (diff > 0) plus += diff * unitCost; else minus += -diff * unitCost;
    });
    $('summary').innerHTML = counted
      ? `Посчитано позиций: <b>${counted}</b>${ctx.can('money.view')
        ? ` · излишки <span class="t-warn">${money(plus)}</span> · недостача <span class="t-danger">${money(minus)}</span>` : ''}`
      : 'Заполните фактические остатки';
  }

  $('sheet').addEventListener('input', recalc);
  $('loc').onchange = load;
  $('q').oninput = (e) => { search = e.target.value.trim().toLowerCase(); draw(); recalc(); };
  root.querySelectorAll('#kinds .chip').forEach(chip => {
    chip.onclick = () => {
      root.querySelectorAll('#kinds .chip').forEach(c => c.classList.toggle('active', c === chip));
      kind = chip.dataset.kind;
      load();
    };
  });

  $('blank').onclick = () => downloadCsv('inventarizaciya.csv', [
    ['Позиция', 'Вид', 'Ед', 'Учётный остаток', 'Факт'],
    ...rows.map(r => [r.name, r.kind, r.unit, r.expected_qty, ''])
  ]);

  $('save').onclick = async () => {
    const lines = [...$('sheet').querySelectorAll('tr[data-id]')]
      .map(tr => ({ itemId: Number(tr.dataset.id), actualQty: tr.querySelector('[data-actual]').value }))
      .filter(l => l.actualQty !== '');
    if (!lines.length) return toast('Не заполнено ни одной позиции', 'err');
    const ok = await confirmBox('Провести инвентаризацию?',
      `Будет скорректировано позиций: ${lines.length}. Расхождения спишутся или оприходуются автоматически.`, 'Провести');
    if (!ok) return;
    $('save').disabled = true;
    try {
      const doc = await api.post('/api/documents/inventory', {
        locationId: Number($('loc').value),
        comment: $('comment').value.trim(),
        lines
      });
      toast(`${doc.number} проведена`, 'ok');
      ctx.reload();
    } catch (e) {
      toast(e.message, 'err', 7000);
      $('save').disabled = false;
    }
  };

  await load();
}

export default inventory;
