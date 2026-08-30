/** Мелкие помощники интерфейса: разметка, форматирование, диалоги. */

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export const state = { currency: '₽', canSeeMoney: true };

/** Деньги. Для кондитера скрыты — возвращаем прочерк. */
export function money(v, opts = {}) {
  if (!state.canSeeMoney && !opts.force) return '—';
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + state.currency;
}

/** Количество: без хвоста нулей, с тысячными разделителями. */
export function qty(v, unit) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const s = n.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return unit ? `${s} ${unit}` : s;
}

export function pct(v, digits = 1) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  return (n > 0 ? '+' : '') + n.toFixed(digits) + ' %';
}

export function date(v, withTime = true) {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T'));
  if (isNaN(d)) return String(v);
  const day = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
  return withTime ? `${day} ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : day;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

/** Срок годности человеческим языком. */
export function untilExpiry(hours) {
  if (hours === null || hours === undefined) return '—';
  const h = Number(hours);
  if (h <= 0) return `просрочено ${Math.abs(Math.round(h))} ч`;
  if (h < 48) return `${Math.round(h)} ч`;
  return `${Math.round(h / 24)} дн`;
}

/** Склонение: plural(3, 'документ', 'документа', 'документов'). */
export function plural(n, one, few, many) {
  const abs = Math.abs(Math.round(Number(n) || 0));
  const mod10 = abs % 10, mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return `${abs} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${abs} ${few}`;
  return `${abs} ${many}`;
}

export const KIND = { raw: 'Сырьё', semi: 'ПФ', product: 'Изделие' };
export const kindBadge = (k) => `<span class="badge badge--${k}">${KIND[k] || k}</span>`;

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function toast(message, type = 'ok', ms = 4000) {
  const box = document.getElementById('toasts');
  const node = el(`<div class="toast toast--${type}">${esc(message)}</div>`);
  box.appendChild(node);
  setTimeout(() => { node.style.opacity = '0'; setTimeout(() => node.remove(), 250); }, ms);
}

/** Модальное окно. Возвращает промис: значение из resolve(...) или null при отмене. */
export function modal(title, bodyHtml, { okText = 'Сохранить', cancelText = 'Отмена', onOk, wide } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const node = el(`
      <div class="modal-bg">
        <div class="modal" ${wide ? 'style="width:min(980px,100%)"' : ''}>
          <h2>${esc(title)}</h2>
          <div class="modal__body">${bodyHtml}</div>
          <div class="btn-row">
            <button class="btn btn--primary" data-ok>${esc(okText)}</button>
            <button class="btn" data-cancel>${esc(cancelText)}</button>
          </div>
        </div>
      </div>`);
    const close = (v) => { node.remove(); resolve(v); };
    node.querySelector('[data-cancel]').onclick = () => close(null);
    node.addEventListener('click', (e) => { if (e.target === node) close(null); });
    node.querySelector('[data-ok]').onclick = async () => {
      try {
        const v = onOk ? await onOk(node.querySelector('.modal__body')) : true;
        if (v !== undefined && v !== null && v !== false) close(v);
      } catch (e) { toast(e.message, 'err'); }
    };
    root.appendChild(node);
    const first = node.querySelector('input, select, textarea');
    if (first) setTimeout(() => first.focus(), 50);
  });
}

export function confirmBox(title, text, okText = 'Подтвердить') {
  return modal(title, `<p>${esc(text)}</p>`, { okText, onOk: () => true });
}

/** Выпадающий список позиций, сгруппированный по виду. */
export function itemOptions(items, selectedId, { placeholder = '— выберите позицию —' } = {}) {
  const groups = { raw: [], semi: [], product: [] };
  for (const it of items) (groups[it.kind] || groups.raw).push(it);
  let html = `<option value="">${placeholder}</option>`;
  for (const [kind, list] of Object.entries(groups)) {
    if (!list.length) continue;
    html += `<optgroup label="${KIND[kind]}">`;
    for (const it of list) {
      html += `<option value="${it.id}" ${Number(selectedId) === it.id ? 'selected' : ''}>${esc(it.name)}${it.unit ? ` (${it.unit})` : ''}</option>`;
    }
    html += '</optgroup>';
  }
  return html;
}

export function selectOptions(list, selectedId, { valueKey = 'id', labelKey = 'name', placeholder } = {}) {
  let html = placeholder ? `<option value="">${esc(placeholder)}</option>` : '';
  for (const o of list) {
    html += `<option value="${esc(o[valueKey])}" ${String(o[valueKey]) === String(selectedId) ? 'selected' : ''}>${esc(o[labelKey])}</option>`;
  }
  return html;
}

/** Выгрузка таблицы в CSV (Excel открывает по двойному клику). */
export function downloadCsv(filename, rows) {
  const esc2 = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = '﻿' + rows.map(r => r.map(esc2).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const numVal = (input) => {
  const n = Number(String(input?.value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

/** Строка «нет данных» для таблиц. */
export const emptyRow = (cols, text = 'Пусто') => `<tr><td colspan="${cols}" class="empty">${esc(text)}</td></tr>`;
