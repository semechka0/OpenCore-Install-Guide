/** Настройки: параметры учёта, сотрудники, склады, поставщики, аудит. */
import { api } from '../api.js';
import { esc, date, toast, modal, emptyRow, confirmBox } from '../ui.js';

export async function settings(root, ctx) {
  const [s, users, locations, suppliers, audit] = await Promise.all([
    api.get('/api/settings'),
    api.get('/api/users'),
    api.get('/api/locations', { all: '1' }),
    api.get('/api/suppliers', { all: '1' }),
    api.get('/api/audit')
  ]);

  root.innerHTML = `
    <div class="page-head"><div><h1>Настройки</h1><div class="sub">Параметры учёта и доступы</div></div></div>

    <div class="grid grid--2">
      <div class="card">
        <h2>Учёт</h2>
        <div class="fields">
          <div class="field"><label>Название цеха</label><input id="company_name" value="${esc(s.company_name)}"></div>
          <div class="field"><label>Валюта</label><input id="currency" value="${esc(s.currency)}"></div>
          <div class="field"><label>Допустимое отклонение выхода, %</label>
            <input type="number" id="yield_tolerance_pct" step="0.1" min="0" value="${esc(s.yield_tolerance_pct)}">
            <div class="hint">Заготовки с бо́льшим отклонением попадают в отчёт «Производство».</div></div>
          <div class="field"><label>Предупреждать о сроке за, часов</label>
            <input type="number" id="expiry_warn_hours" step="1" min="0" value="${esc(s.expiry_warn_hours)}"></div>
          <div class="field"><label>Разрешить отрицательный остаток</label>
            <select id="allow_negative_stock">
              <option value="1" ${s.allow_negative_stock === '1' ? 'selected' : ''}>Да — списывать в минус и подсвечивать</option>
              <option value="0" ${s.allow_negative_stock === '0' ? 'selected' : ''}>Нет — запрещать списание сверх остатка</option>
            </select>
            <div class="hint">В цеху обычно «да»: сначала работа, потом исправление остатков инвентаризацией.</div></div>
        </div>
        <div class="field"><label>Причины списания (через запятую)</label>
          <input id="writeoff_reasons" value="${esc(s.writeoff_reasons)}"></div>
        <div class="btn-row"><button class="btn btn--primary" id="saveSettings">Сохранить</button></div>
      </div>

      <div class="card">
        <div class="row row--between"><h2 style="margin:0">Сотрудники</h2>
          <button class="btn btn--sm" id="addUser">+ Сотрудник</button></div>
        <div class="table-wrap" style="margin-top:10px"><table>
          <thead><tr><th>Имя</th><th>Роль</th><th>Статус</th><th></th></tr></thead>
          <tbody>${users.map(u => `<tr>
            <td>${esc(u.name)}</td><td>${esc(u.roleTitle || u.role)}</td>
            <td>${u.active ? '<span class="badge badge--product">активен</span>' : '<span class="badge">отключён</span>'}</td>
            <td class="nowrap">
              <button class="btn btn--sm" data-pin="${u.id}">PIN</button>
              <button class="btn btn--sm" data-toggle="${u.id}" data-active="${u.active}">${u.active ? 'Отключить' : 'Включить'}</button>
            </td></tr>`).join('')}</tbody>
        </table></div>
        <div class="hint" style="margin-top:8px">
          <b>Шеф-кондитер</b> — всё. <b>Су-шеф</b> — операции, отчёты, закупки. <b>Кондитер</b> — заготовка,
          списание и перемещение, без цен и отчётов.
        </div>
      </div>

      <div class="card">
        <div class="row row--between"><h2 style="margin:0">Склады</h2>
          <button class="btn btn--sm" id="addLoc">+ Склад</button></div>
        <div class="table-wrap" style="margin-top:10px"><table>
          <thead><tr><th>Название</th><th>Тип</th><th>Статус</th></tr></thead>
          <tbody>${locations.map(l => `<tr><td>${esc(l.name)}</td>
            <td>${({ storage: 'Склад', kitchen: 'Цех', display: 'Витрина' })[l.kind] || l.kind}</td>
            <td>${l.archived ? '<span class="badge">архив</span>' : '<span class="badge badge--product">рабочий</span>'}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>

      <div class="card">
        <div class="row row--between"><h2 style="margin:0">Поставщики</h2>
          <button class="btn btn--sm" id="addSup">+ Поставщик</button></div>
        <div class="table-wrap" style="margin-top:10px"><table>
          <thead><tr><th>Название</th><th>Телефон</th></tr></thead>
          <tbody>${suppliers.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.phone || '—')}</td></tr>`).join('') || emptyRow(2, 'Поставщиков нет')}</tbody>
        </table></div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <h2>Действия сотрудников</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Объект</th></tr></thead>
        <tbody>${audit.slice(0, 60).map(a => `<tr>
          <td class="t-small nowrap">${date(a.created_at)}</td>
          <td class="t-small">${esc(a.user_name || '—')}</td>
          <td class="t-small">${esc(a.action)}</td>
          <td class="t-small t-muted">${esc(a.entity || '')} ${a.entity_id || ''}</td></tr>`).join('') || emptyRow(4, 'Пусто')}</tbody>
      </table></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);

  $('saveSettings').onclick = async () => {
    const keys = ['company_name', 'currency', 'yield_tolerance_pct', 'expiry_warn_hours', 'allow_negative_stock', 'writeoff_reasons'];
    try {
      await api.put('/api/settings', Object.fromEntries(keys.map(k => [k, $(k).value])));
      toast('Настройки сохранены', 'ok');
      ctx.reload();
    } catch (e) { toast(e.message, 'err'); }
  };

  $('addUser').onclick = async () => {
    const res = await modal('Новый сотрудник', `
      <div class="fields">
        <div class="field"><label>Имя</label><input name="name"></div>
        <div class="field"><label>Роль</label><select name="role">
          <option value="cook">Кондитер</option><option value="manager">Су-шеф</option><option value="admin">Шеф-кондитер</option>
        </select></div>
        <div class="field"><label>PIN (4–8 цифр)</label><input name="pin" inputmode="numeric"></div>
      </div>`, {
      onOk: async (body) => {
        const d = {};
        body.querySelectorAll('[name]').forEach(i => { d[i.name] = i.value; });
        return api.post('/api/users', d);
      }
    });
    if (res) { toast('Сотрудник добавлен', 'ok'); ctx.reload(); }
  };

  root.querySelectorAll('[data-pin]').forEach(btn => {
    btn.onclick = async () => {
      const res = await modal('Новый PIN', '<div class="field"><label>PIN (4–8 цифр)</label><input name="pin" inputmode="numeric"></div>', {
        onOk: async (body) => api.patch('/api/users/' + btn.dataset.pin, { pin: body.querySelector('[name=pin]').value })
      });
      if (res) toast('PIN изменён', 'ok');
    };
  });

  root.querySelectorAll('[data-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const active = btn.dataset.active === '1';
      try {
        await api.patch('/api/users/' + btn.dataset.toggle, { active: !active });
        ctx.reload();
      } catch (e) { toast(e.message, 'err'); }
    };
  });

  $('addLoc').onclick = async () => {
    const res = await modal('Новый склад', `
      <div class="fields">
        <div class="field"><label>Название</label><input name="name"></div>
        <div class="field"><label>Тип</label><select name="kind">
          <option value="storage">Склад</option><option value="kitchen">Цех</option><option value="display">Витрина / точка</option>
        </select></div>
      </div>`, {
      onOk: async (body) => {
        const d = {};
        body.querySelectorAll('[name]').forEach(i => { d[i.name] = i.value; });
        return api.post('/api/locations', d);
      }
    });
    if (res) { toast('Склад добавлен', 'ok'); ctx.reload(); }
  };

  $('addSup').onclick = async () => {
    const res = await modal('Новый поставщик', `
      <div class="fields">
        <div class="field"><label>Название</label><input name="name"></div>
        <div class="field"><label>Телефон</label><input name="phone"></div>
      </div>`, {
      onOk: async (body) => {
        const d = {};
        body.querySelectorAll('[name]').forEach(i => { d[i.name] = i.value; });
        return api.post('/api/suppliers', d);
      }
    });
    if (res) { toast('Поставщик добавлен', 'ok'); ctx.reload(); }
  };
}

export default settings;
