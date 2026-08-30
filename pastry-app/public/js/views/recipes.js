/** Техкарты: список и редактор состава. */
import { api } from '../api.js';
import { esc, money, qty, date, kindBadge, toast, itemOptions, emptyRow, numVal, confirmBox } from '../ui.js';

export async function recipes(root, ctx) {
  const [list, items] = await Promise.all([api.get('/api/recipes'), api.get('/api/items')]);
  const showMoney = ctx.can('money.view');
  const without = items.filter(i => i.kind !== 'raw' && !i.has_recipe);

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Техкарты</h1><div class="sub">Состав, выход и плановая погрешность</div></div>
    </div>
    ${without.length && ctx.can('recipes.edit') ? `
      <div class="card" style="border-color:var(--warn)">
        <b>Без техкарты:</b>
        ${without.map(i => `<a class="badge badge--warn" href="#/recipe/${i.id}" style="margin:2px">${esc(i.name)}</a>`).join(' ')}
        <div class="hint" style="margin-top:6px">Без техкарты позиция не участвует в расчёте плана и себестоимости.</div>
      </div>` : ''}
    <div class="card" style="margin-top:14px">
      <div class="table-wrap"><table>
        <thead><tr><th>Позиция</th><th>Вид</th><th class="num">Выход</th><th class="num">Погрешность</th>
          <th class="num">Компонентов</th>${showMoney ? '<th class="num">Себест. ед.</th>' : ''}<th>Обновлена</th></tr></thead>
        <tbody>${list.map(r => `
          <tr>
            <td><a href="#/recipe/${r.id}">${esc(r.name)}</a></td>
            <td>${kindBadge(r.kind)}</td>
            <td class="num">${qty(r.output_qty, r.unit)}</td>
            <td class="num t-muted">${r.loss_pct ? r.loss_pct + ' %' : '—'}</td>
            <td class="num">${r.lines}</td>
            ${showMoney ? `<td class="num">${money(r.unitCost)}</td>` : ''}
            <td class="t-small t-muted">${date(r.updated_at, false)}</td>
          </tr>`).join('') || emptyRow(showMoney ? 7 : 6, 'Техкарт пока нет')}
        </tbody>
      </table></div>
    </div>`;
}

export async function recipe(root, ctx, params) {
  const itemId = Number(params[0]);
  const [it, allItems] = await Promise.all([api.get('/api/items/' + itemId), api.get('/api/items')]);
  const components = allItems.filter(i => i.id !== itemId);
  const showMoney = ctx.can('money.view');
  const editable = ctx.can('recipes.edit');
  let lines = it.recipe?.lines?.map(l => ({
    itemId: l.item_id, qty: l.qty, lossPct: l.loss_pct, note: l.note || ''
  })) || [];

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Техкарта: ${esc(it.name)}</h1>
        <div class="sub">${kindBadge(it.kind)} выход измеряется в «${it.unit}»</div></div>
      <div class="spacer"></div>
      <a class="btn" href="#/item/${it.id}">К позиции</a>
      <button class="btn" onclick="window.print()">Печать</button>
    </div>

    <div class="card">
      <div class="fields">
        <div class="field"><label>Выход за закладку (${it.unit})</label>
          <input type="number" id="output" step="0.001" min="0.001" value="${it.recipe?.output_qty ?? ''}" ${editable ? '' : 'readonly'}></div>
        <div class="field"><label>Плановая погрешность выхода, %</label>
          <input type="number" id="loss" step="0.1" min="0" max="90" value="${it.recipe?.loss_pct ?? 0}" ${editable ? '' : 'readonly'}>
          <div class="hint">Усушка, остатки в деже, обрезка. Плановый выход = выход − погрешность.</div></div>
      </div>

      <div class="table-wrap"><table class="lines">
        <thead><tr><th>Компонент</th><th class="num">Расход (брутто)</th><th class="num">Потери, %</th>
          <th class="num">Нетто</th>${showMoney ? '<th class="num">Сумма</th>' : ''}<th>Примечание</th>${editable ? '<th></th>' : ''}</tr></thead>
        <tbody id="lines"></tbody>
        ${showMoney ? `<tfoot>
          <tr><td colspan="4">Себестоимость закладки</td><td class="num" id="total">—</td><td colspan="2"></td></tr>
          <tr><td colspan="4">Себестоимость 1 ${esc(it.unit)}</td><td class="num" id="unit" ></td><td colspan="2"></td></tr>
        </tfoot>` : ''}
      </table></div>

      ${editable ? '<div class="btn-row"><button class="btn" id="add">+ Компонент</button></div>' : ''}

      <div class="field" style="margin-top:12px"><label>Технология приготовления</label>
        <textarea id="instructions" ${editable ? '' : 'readonly'} placeholder="Порядок операций, температуры, время">${esc(it.recipe?.instructions || '')}</textarea></div>

      ${editable ? `<div class="btn-row">
        <button class="btn btn--primary" id="save">Сохранить техкарту</button>
        ${it.recipe ? '<button class="btn btn--danger" id="del">Удалить техкарту</button>' : ''}
      </div>` : ''}
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  const costOf = (id) => {
    const c = components.find(x => x.id === Number(id));
    return c ? (c.kind === 'raw' ? c.last_cost : c.calc_cost ?? c.last_cost) : 0;
  };

  function draw() {
    $('lines').innerHTML = lines.map((l, i) => {
      const comp = components.find(c => c.id === Number(l.itemId));
      const net = (Number(l.qty) || 0) * (1 - (Number(l.lossPct) || 0) / 100);
      return `<tr data-i="${i}">
        <td>${editable
          ? `<select data-f="itemId">${itemOptions(components, l.itemId)}</select>`
          : esc(comp?.name || '—')}</td>
        <td class="num">${editable
          ? `<input type="number" step="0.001" min="0" data-f="qty" value="${l.qty ?? ''}">`
          : qty(l.qty, comp?.unit)}</td>
        <td class="num">${editable
          ? `<input type="number" step="0.1" min="0" max="90" data-f="lossPct" value="${l.lossPct ?? 0}">`
          : (l.lossPct || 0) + ' %'}</td>
        <td class="num t-muted">${qty(Number(net.toFixed(3)), comp?.unit)}</td>
        ${showMoney ? `<td class="num" data-cost>${money((Number(l.qty) || 0) * costOf(l.itemId))}</td>` : ''}
        <td>${editable ? `<input type="text" data-f="note" value="${esc(l.note || '')}">` : esc(l.note || '')}</td>
        ${editable ? '<td><button class="btn btn--sm btn--icon" data-del>✕</button></td>' : ''}
      </tr>`;
    }).join('') || emptyRow(editable ? 7 : 6, 'Добавьте компоненты');
    recalc();
  }

  function recalc() {
    if (!showMoney) return;
    const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * costOf(l.itemId), 0);
    const out = numVal($('output')) || 1;
    if ($('total')) $('total').textContent = money(total);
    if ($('unit')) $('unit').textContent = money(total / out);
  }

  function readLines() {
    [...$('lines').querySelectorAll('tr[data-i]')].forEach(tr => {
      const i = Number(tr.dataset.i);
      tr.querySelectorAll('[data-f]').forEach(inp => {
        lines[i][inp.dataset.f] = inp.dataset.f === 'note' || inp.dataset.f === 'itemId' ? inp.value : numVal(inp);
      });
    });
    return lines;
  }

  if (editable) {
    $('lines').addEventListener('input', () => { readLines(); draw(); });
    $('lines').addEventListener('change', () => { readLines(); draw(); });
    $('lines').addEventListener('click', (e) => {
      if (e.target.dataset.del !== undefined) {
        readLines();
        lines.splice(Number(e.target.closest('tr').dataset.i), 1);
        draw();
      }
    });
    $('output').oninput = recalc;
    $('add').onclick = () => { readLines(); lines.push({ itemId: '', qty: '', lossPct: 0, note: '' }); draw(); };

    $('save').onclick = async () => {
      readLines();
      try {
        await api.put(`/api/items/${itemId}/recipe`, {
          outputQty: numVal($('output')),
          lossPct: numVal($('loss')),
          instructions: $('instructions').value,
          lines: lines.filter(l => l.itemId && Number(l.qty) > 0)
        });
        toast('Техкарта сохранена', 'ok');
        ctx.reload();
      } catch (e) { toast(e.message, 'err', 7000); }
    };

    const delBtn = $('del');
    if (delBtn) delBtn.onclick = async () => {
      if (!await confirmBox('Удалить техкарту?', 'История производства сохранится, но позицию нельзя будет заготовить.', 'Удалить')) return;
      await api.del(`/api/items/${itemId}/recipe`);
      toast('Техкарта удалена', 'ok');
      ctx.go('recipes');
    };
  }

  if (!lines.length && editable) lines.push({ itemId: '', qty: '', lossPct: 0, note: '' });
  draw();
}
