/** Номенклатура: список, карточка позиции, создание и правка. */
import { api } from '../api.js';
import {
  esc, money, qty, date, kindBadge, toast, modal, emptyRow, downloadCsv,
  untilExpiry, KIND, confirmBox
} from '../ui.js';

const FORM = (it = {}) => `
  <div class="fields">
    <div class="field"><label>Название *</label><input name="name" value="${esc(it.name || '')}"></div>
    <div class="field"><label>Вид *</label><select name="kind">
      <option value="raw" ${it.kind === 'raw' ? 'selected' : ''}>Сырьё</option>
      <option value="semi" ${it.kind === 'semi' ? 'selected' : ''}>Полуфабрикат</option>
      <option value="product" ${it.kind === 'product' ? 'selected' : ''}>Готовое изделие</option>
    </select></div>
    <div class="field"><label>Единица *</label><select name="unit">
      ${['г', 'мл', 'шт'].map(u => `<option ${it.unit === u ? 'selected' : ''}>${u}</option>`).join('')}
    </select></div>
    <div class="field"><label>Категория</label><input name="category" value="${esc(it.category || '')}"></div>
    <div class="field"><label>Срок годности, часов</label><input type="number" name="shelfLifeH" step="1" min="0" value="${it.shelf_life_h ?? ''}"></div>
    <div class="field"><label>Неснижаемый остаток</label><input type="number" name="minStock" step="0.001" value="${it.min_stock ?? 0}"></div>
    <div class="field"><label>Целевой остаток (для плана)</label><input type="number" name="parStock" step="0.001" value="${it.par_stock ?? 0}"></div>
    <div class="field"><label>Цена продажи</label><input type="number" name="salePrice" step="0.01" value="${it.sale_price ?? 0}"></div>
    <div class="field"><label>Закупочная цена за ед.</label><input type="number" name="lastCost" step="0.0001" value="${it.last_cost ?? 0}"></div>
    <div class="field"><label>Фасовка поставщика</label><input type="number" name="packSize" step="0.001" value="${it.pack_size ?? ''}"></div>
    <div class="field"><label>Артикул</label><input name="sku" value="${esc(it.sku || '')}"></div>
  </div>
  <div class="field"><label>Заметки</label><textarea name="notes">${esc(it.notes || '')}</textarea></div>`;

const readForm = (body) => {
  const out = {};
  body.querySelectorAll('[name]').forEach(i => { out[i.name] = i.value; });
  return out;
};

export async function items(root, ctx) {
  let kind = '', search = '', list = [];

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Номенклатура</h1><div class="sub">Сырьё, полуфабрикаты и изделия</div></div>
      <div class="spacer"></div>
      ${ctx.can('items.edit') ? `
        <button class="btn" id="import">Импорт CSV</button>
        <button class="btn" id="export">Экспорт</button>
        <button class="btn btn--primary" id="add">+ Позиция</button>` : ''}
    </div>
    <div class="card">
      <div class="row">
        <input id="q" placeholder="Поиск" style="flex:1;min-width:180px">
        <div class="chips" id="kinds">
          <button class="chip active" data-kind="">Все</button>
          <button class="chip" data-kind="raw">Сырьё</button>
          <button class="chip" data-kind="semi">ПФ</button>
          <button class="chip" data-kind="product">Изделия</button>
        </div>
      </div>
      <div class="divider"></div>
      <div id="list"><div class="empty">Загрузка…</div></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);
  const showMoney = ctx.can('money.view');

  async function load() {
    list = await api.get('/api/items', { kind, q: search });
    $('list').innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>Название</th><th>Вид</th><th>Категория</th><th class="num">Остаток</th>
          <th class="num">Мин.</th><th>Срок</th>${showMoney ? '<th class="num">Цена ед.</th>' : ''}<th>Техкарта</th></tr></thead>
        <tbody>${list.map(i => `
          <tr>
            <td><a href="#/item/${i.id}">${esc(i.name)}</a>${i.sku ? `<div class="t-small t-muted">${esc(i.sku)}</div>` : ''}</td>
            <td>${kindBadge(i.kind)}</td>
            <td class="t-small t-muted">${esc(i.category || '—')}</td>
            <td class="num ${i.qty < 0 ? 't-danger' : (i.qty < i.min_stock ? 't-warn' : '')}">${qty(i.qty, i.unit)}</td>
            <td class="num t-muted">${i.min_stock ? qty(i.min_stock) : '—'}</td>
            <td class="t-small t-muted">${i.shelf_life_h ? untilExpiry(i.shelf_life_h) : '—'}</td>
            ${showMoney ? `<td class="num">${money(i.last_cost)}</td>` : ''}
            <td>${i.has_recipe
              ? `<a class="badge badge--semi" href="#/recipe/${i.id}">есть</a>`
              : (i.kind === 'raw' ? '<span class="t-muted">—</span>'
                : (ctx.can('recipes.edit') ? `<a class="badge badge--warn" href="#/recipe/${i.id}">создать</a>` : '<span class="badge badge--warn">нет</span>'))}</td>
          </tr>`).join('') || emptyRow(showMoney ? 8 : 7, 'Ничего не найдено')}
        </tbody>
      </table></div>`;
  }

  $('q').oninput = (e) => { search = e.target.value.trim(); clearTimeout(root._t); root._t = setTimeout(load, 250); };
  root.querySelectorAll('#kinds .chip').forEach(chip => {
    chip.onclick = () => {
      root.querySelectorAll('#kinds .chip').forEach(c => c.classList.toggle('active', c === chip));
      kind = chip.dataset.kind;
      load();
    };
  });

  if (ctx.can('items.edit')) {
    $('add').onclick = async () => {
      const created = await modal('Новая позиция', FORM(), {
        wide: true,
        onOk: async (body) => api.post('/api/items', readForm(body))
      });
      if (created) { toast('Позиция добавлена', 'ok'); load(); }
    };
    $('export').onclick = () => downloadCsv('nomenklatura.csv', [
      ['Название', 'Вид', 'Ед', 'Категория', 'Срок,ч', 'Мин.остаток', 'Цель', 'Цена продажи', 'Себестоимость', 'Фасовка', 'Артикул'],
      ...list.map(i => [i.name, KIND[i.kind], i.unit, i.category || '', i.shelf_life_h ?? '', i.min_stock,
        i.par_stock, i.sale_price, showMoney ? i.last_cost : '', i.pack_size ?? '', i.sku || ''])
    ]);
    $('import').onclick = async () => {
      const res = await modal('Импорт номенклатуры', `
        <p class="hint">Вставьте CSV: <b>Название;Вид;Ед;Категория;Срок,ч;Мин.остаток;Цель;Цена продажи;Себестоимость;Фасовка;Артикул</b>.
        Вид: сырьё / ПФ / изделие. Совпадения по названию обновляются.</p>
        <textarea name="csv" style="min-height:180px" placeholder="Мука пшеничная в/с;сырьё;г;Бакалея;8760;5000;0;0;0.055;5000;"></textarea>`, {
        okText: 'Импортировать',
        onOk: async (body) => api.post('/api/items/import', { csv: body.querySelector('[name=csv]').value })
      });
      if (res) {
        toast(`Добавлено ${res.created}, обновлено ${res.updated}${res.errors.length ? `, ошибок ${res.errors.length}` : ''}`,
          res.errors.length ? 'err' : 'ok', 7000);
        if (res.errors.length) console.warn(res.errors);
        load();
      }
    };
  }

  await load();
}

export async function item(root, ctx, params) {
  const id = Number(params[0]);
  const it = await api.get('/api/items/' + id);
  const showMoney = ctx.can('money.view');
  const card = it.kind !== 'raw' && ctx.can('recipes.view') ? await api.get(`/api/items/${id}/costcard`).catch(() => null) : null;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>${esc(it.name)} ${kindBadge(it.kind)}</h1>
        <div class="sub">${esc(it.category || 'без категории')} · ${it.unit}${it.sku ? ' · ' + esc(it.sku) : ''}</div>
      </div>
      <div class="spacer"></div>
      ${it.kind !== 'raw' && ctx.can('recipes.edit') ? `<a class="btn" href="#/recipe/${it.id}">${it.recipe ? 'Техкарта' : 'Создать техкарту'}</a>` : ''}
      ${ctx.can('items.edit') ? '<button class="btn" id="edit">Изменить</button>' : ''}
      ${ctx.can('items.edit') ? '<button class="btn btn--danger" id="archive">В архив</button>' : ''}
    </div>

    <div class="grid grid--4">
      <div class="kpi"><div class="kpi__label">Общий остаток</div>
        <div class="kpi__value ${it.totalQty < 0 ? 't-danger' : ''}">${qty(it.totalQty, it.unit)}</div>
        <div class="kpi__hint">минимум ${qty(it.min_stock, it.unit)}</div></div>
      ${showMoney ? `<div class="kpi"><div class="kpi__label">Себестоимость ед.</div>
        <div class="kpi__value">${money(it.kind === 'raw' ? it.last_cost : it.calcCost)}</div>
        <div class="kpi__hint">${it.kind === 'raw' ? 'последняя закупка' : 'по техкарте'}</div></div>` : ''}
      ${showMoney && it.sale_price ? `<div class="kpi"><div class="kpi__label">Цена продажи</div>
        <div class="kpi__value">${money(it.sale_price)}</div>
        <div class="kpi__hint">фудкост ${card?.foodCostPct ?? '—'} %</div></div>` : ''}
      <div class="kpi"><div class="kpi__label">Срок годности</div>
        <div class="kpi__value">${it.shelf_life_h ? untilExpiry(it.shelf_life_h) : '—'}</div>
        <div class="kpi__hint">от изготовления</div></div>
    </div>

    <div class="grid grid--2" style="margin-top:14px">
      <div class="card">
        <h2>Остатки по складам</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Склад</th><th class="num">Количество</th>${showMoney ? '<th class="num">Сумма</th>' : ''}</tr></thead>
          <tbody>${it.stock.map(s => `<tr><td>${esc(s.location_name)}</td>
            <td class="num ${s.qty < 0 ? 't-danger' : ''}">${qty(s.qty, it.unit)}</td>
            ${showMoney ? `<td class="num">${money(s.value)}</td>` : ''}</tr>`).join('') || emptyRow(3, 'Остатков нет')}
          </tbody>
        </table></div>
      </div>

      <div class="card">
        <h2>Партии</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Партия</th><th>Склад</th><th class="num">Остаток</th><th>Годен до</th>${showMoney ? '<th class="num">Цена ед.</th>' : ''}</tr></thead>
          <tbody>${it.batches.map(b => `<tr>
            <td class="t-small">${esc(b.code || '#' + b.id)}<div class="t-muted">${date(b.produced_at, false)}</div></td>
            <td class="t-small">${esc(b.location_name)}</td>
            <td class="num ${b.qty_left < 0 ? 't-danger' : ''}">${qty(b.qty_left, it.unit)}</td>
            <td class="t-small">${b.expires_at ? date(b.expires_at) : '—'}</td>
            ${showMoney ? `<td class="num">${money(b.unit_cost)}</td>` : ''}</tr>`).join('') || emptyRow(5, 'Партий нет')}
          </tbody>
        </table></div>
      </div>

      ${card && card.recipe ? `
      <div class="card">
        <h2>Калькуляция</h2>
        <div class="hint">Выход ${qty(card.outputQty, it.unit)} за закладку</div>
        <div class="table-wrap" style="margin-top:8px"><table>
          <thead><tr><th>Компонент</th><th class="num">Брутто</th><th class="num">Нетто</th>${showMoney ? '<th class="num">Сумма</th>' : ''}</tr></thead>
          <tbody>${card.lines.map(l => `<tr>
            <td>${esc(l.name)}</td><td class="num">${qty(l.qty, l.unit)}</td>
            <td class="num t-muted">${qty(l.netQty, l.unit)}</td>
            ${showMoney ? `<td class="num">${money(l.cost)}</td>` : ''}</tr>`).join('')}</tbody>
          ${showMoney ? `<tfoot><tr><td colspan="3">Себестоимость закладки</td><td class="num">${money(card.batchCost)}</td></tr></tfoot>` : ''}
        </table></div>
      </div>` : ''}

      ${it.usedIn?.length ? `
      <div class="card">
        <h2>Входит в состав</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Позиция</th><th class="num">Расход на закладку</th></tr></thead>
          <tbody>${it.usedIn.map(u => `<tr><td><a href="#/item/${u.id}">${esc(u.name)}</a> ${kindBadge(u.kind)}</td>
            <td class="num">${qty(u.qty, it.unit)} / ${qty(u.output_qty, u.unit)}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>` : ''}
    </div>

    <div class="btn-row"><a class="btn" href="#/journal">Движения по складу</a></div>`;

  const editBtn = root.querySelector('#edit');
  if (editBtn) editBtn.onclick = async () => {
    const saved = await modal('Изменить позицию', FORM(it), {
      wide: true,
      onOk: async (body) => api.patch('/api/items/' + it.id, readForm(body))
    });
    if (saved) { toast('Сохранено', 'ok'); ctx.reload(); }
  };
  const archBtn = root.querySelector('#archive');
  if (archBtn) archBtn.onclick = async () => {
    if (!await confirmBox('Убрать в архив?', 'Позиция перестанет появляться в списках. История останется.', 'В архив')) return;
    try {
      await api.del('/api/items/' + it.id);
      toast('Позиция в архиве', 'ok');
      ctx.go('items');
    } catch (e) { toast(e.message, 'err', 7000); }
  };
}
