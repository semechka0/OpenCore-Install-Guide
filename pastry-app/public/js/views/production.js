/** Заготовка: списание сырья/ПФ и оприходование готового с контролем выхода. */
import { api } from '../api.js';
import { esc, money, qty, pct, date, toast, itemOptions, selectOptions, emptyRow, numVal, today } from '../ui.js';

export async function production(root, ctx) {
  const [items, recent] = await Promise.all([
    api.get('/api/items'),
    api.get('/api/documents', { type: 'production', limit: 15 })
  ]);
  const producible = items.filter(i => i.has_recipe && i.kind !== 'raw');
  const kitchen = ctx.locations.find(l => l.kind === 'kitchen') || ctx.locations[0];
  const storage = ctx.locations.find(l => l.kind === 'storage') || ctx.locations[0];

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Заготовка</h1><div class="sub">Списывает сырьё по техкарте и приходует готовое с учётом фактического выхода</div></div>
    </div>

    <div class="grid grid--2">
      <div class="card">
        <div class="fields">
          <div class="field">
            <label>Что готовим</label>
            <select id="item">${itemOptions(producible, '', { placeholder: '— выберите позицию с техкартой —' })}</select>
          </div>
          <div class="field">
            <label>Закладок (раз по техкарте)</label>
            <input type="number" id="batches" value="1" min="0.01" step="0.5">
          </div>
          <div class="field">
            <label>Сырьё списываем со склада</label>
            <select id="src">${selectOptions(ctx.locations, storage?.id)}</select>
          </div>
          <div class="field">
            <label>Готовое приходуем на</label>
            <select id="dst">${selectOptions(ctx.locations, kitchen?.id)}</select>
          </div>
          <div class="field">
            <label>Дата и время</label>
            <input type="datetime-local" id="date" value="${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}">
          </div>
        </div>
        <div id="plan"></div>
      </div>

      <div class="card">
        <h2>Состав по техкарте</h2>
        <div class="hint">Колонку «факт» можно править — списывается именно она.</div>
        <div class="table-wrap" style="margin-top:10px"><table class="lines">
          <thead><tr><th>Компонент</th><th class="num">По карте</th><th class="num">Факт</th><th class="num">На складе</th></tr></thead>
          <tbody id="components">${emptyRow(4, 'Выберите позицию')}</tbody>
        </table></div>
        <div class="divider"></div>
        <div class="fields">
          <div class="field"><label>Плановый выход</label><input id="expected" readonly></div>
          <div class="field"><label>Фактический выход</label><input type="number" id="output" step="0.001" min="0"></div>
        </div>
        <div id="variance" class="hint" style="margin:2px 0 14px"></div>
        <div class="field"><label>Комментарий</label><input id="comment" placeholder="Например: замена шоколада, новая партия сливок"></div>
        <div class="btn-row">
          <button class="btn btn--primary" id="save" disabled>Провести заготовку</button>
          <button class="btn" id="recalc">Пересчитать по карте</button>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <h2>Последние заготовки</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Документ</th><th>Позиция</th><th class="num">План</th><th class="num">Факт</th><th class="num">Отклонение</th>
        ${ctx.can('money.view') ? '<th class="num">Себестоимость</th>' : ''}<th>Кто</th></tr></thead>
        <tbody>${recent.map(d => `
          <tr>
            <td><a href="#/document/${d.id}">${esc(d.number)}</a><div class="t-small t-muted">${date(d.doc_date)}</div></td>
            <td>${esc(d.item_name || '—')} ${d.status === 'void' ? '<span class="badge badge--void">отменён</span>' : ''}</td>
            <td class="num t-muted">${qty(d.expected_qty, d.item_unit)}</td>
            <td class="num">${qty(d.output_qty, d.item_unit)}</td>
            <td class="num ${Math.abs(d.variance_pct || 0) > Number(ctx.settings.yield_tolerance_pct || 5) ? 't-danger' : 't-muted'}">${pct(d.variance_pct)}</td>
            ${ctx.can('money.view') ? `<td class="num">${money(d.total_cost)}</td>` : ''}
            <td class="t-small t-muted">${esc(d.user_name || '')}</td>
          </tr>`).join('') || emptyRow(ctx.can('money.view') ? 7 : 6, 'Заготовок пока не было')}
        </tbody>
      </table></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  let preview = null;

  async function loadPreview() {
    const itemId = $('item').value;
    if (!itemId) {
      $('components').innerHTML = emptyRow(4, 'Выберите позицию');
      $('plan').innerHTML = '';
      $('save').disabled = true;
      return;
    }
    try {
      preview = await api.get('/api/production/preview', {
        itemId, batches: numVal($('batches')) || 1, locationId: $('src').value
      });
    } catch (e) {
      toast(e.message, 'err');
      return;
    }
    renderComponents();
    $('expected').value = preview.expectedQty;
    $('output').value = preview.expectedQty;
    $('save').disabled = false;
    const r = preview.recipe;
    $('plan').innerHTML = `
      <div class="hint">Выход по карте — ${qty(r.output_qty, preview.item.unit)} за закладку.
      ${r.loss_pct ? `Плановая погрешность ${r.loss_pct} %.` : ''}
      ${preview.item.shelf_life_h ? ` Срок годности ${Math.round(preview.item.shelf_life_h)} ч.` : ''}</div>
      ${r.instructions ? `<details style="margin-top:8px"><summary class="hint">Технология</summary>
        <div class="t-small" style="margin-top:6px;white-space:pre-wrap">${esc(r.instructions)}</div></details>` : ''}`;
    updateVariance();
  }

  function renderComponents() {
    $('components').innerHTML = preview.components.map((c, i) => {
      const short = c.available !== null && c.available < c.qty;
      return `<tr>
        <td>${esc(c.name)}${c.lossPct ? `<div class="t-small t-muted">потери ${c.lossPct} % → нетто ${qty(c.netQty, c.unit)}</div>` : ''}</td>
        <td class="num t-muted">${qty(c.qty, c.unit)}</td>
        <td class="num"><input type="number" step="0.001" min="0" data-i="${i}" value="${c.qty}"></td>
        <td class="num ${short ? 't-danger' : 't-muted'}">${c.available === null ? '—' : qty(c.available, c.unit)}${short ? '<div class="t-small">не хватает</div>' : ''}</td>
      </tr>`;
    }).join('');
  }

  function updateVariance() {
    const expected = Number($('expected').value) || 0;
    const actual = numVal($('output'));
    if (!expected) { $('variance').textContent = ''; return; }
    const v = (actual - expected) / expected * 100;
    const tol = Number(ctx.settings.yield_tolerance_pct || 5);
    const cls = Math.abs(v) > tol ? 't-danger' : 't-ok';
    $('variance').innerHTML = `<span class="${cls}">Отклонение выхода: ${pct(v)}</span>
      <span class="t-muted"> (допуск ±${tol} %)</span>${Math.abs(v) > tol ? ' — укажите причину в комментарии' : ''}`;
  }

  // Переход из плана: подставляем позицию и число закладок.
  const prefill = (() => {
    try { return JSON.parse(sessionStorage.getItem('prefillProduction') || 'null'); } catch { return null; }
  })();
  if (prefill?.itemId) {
    sessionStorage.removeItem('prefillProduction');
    $('item').value = String(prefill.itemId);
    const target = producible.find(i => i.id === prefill.itemId);
    if (target && prefill.qty) {
      const r = await api.get('/api/production/preview', { itemId: prefill.itemId, batches: 1 });
      const perBatch = r.expectedQty || 1;
      $('batches').value = Math.max(1, Math.ceil((prefill.qty / perBatch) * 100) / 100);
    }
  }

  $('item').onchange = loadPreview;
  $('batches').oninput = loadPreview;
  $('src').onchange = loadPreview;
  $('recalc').onclick = loadPreview;
  $('output').oninput = updateVariance;
  $('components').addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) preview.components[i].qty = numVal(e.target);
  });

  if ($('item').value) await loadPreview();

  $('save').onclick = async () => {
    const btn = $('save');
    btn.disabled = true;
    try {
      const doc = await api.post('/api/documents/production', {
        itemId: Number($('item').value),
        batches: numVal($('batches')) || 1,
        locationId: Number($('src').value),
        destLocationId: Number($('dst').value),
        date: $('date').value.replace('T', ' ') + ':00',
        expectedQty: Number($('expected').value),
        outputQty: numVal($('output')),
        comment: $('comment').value.trim(),
        components: preview.components.map(c => ({ itemId: c.itemId, qty: c.qty }))
      });
      toast(`${doc.number} проведён${doc.outOfTolerance ? ` — отклонение ${pct(doc.variance_pct)} вне допуска` : ''}`,
        doc.outOfTolerance ? 'err' : 'ok', 6000);
      ctx.reload();
    } catch (e) {
      toast(e.message, 'err', 7000);
      btn.disabled = false;
    }
  };
}

export default production;
