// 云屿读书 · 轻量 UI 组件：toast / 底部弹层 / 确认 / 输入 / 动作单 / 目录选择 / 加载遮罩
import { h, icon } from './util.js';
import { normalizeFolder } from './core.js';

let layer = null;
function getLayer() {
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'ui-layer';
    document.body.appendChild(layer);
  }
  return layer;
}

// ---------- toast ----------
let toastBox = null;
export function toast(msg, { duration = 2400, type = 'info' } = {}) {
  if (!toastBox) {
    toastBox = h('div', { class: 'ui-toasts', 'aria-live': 'polite' });
    document.body.appendChild(toastBox);
  }
  // 只保留最新一条：多条叠放会盖住弹层按钮（尤其确认对话框）
  toastBox.querySelectorAll('.ui-toast').forEach((n) => n.remove());
  // 有弹层打开时移到屏幕顶部，避免遮住底部主按钮
  toastBox.classList.toggle('top', hasOpenSheet());
  const el = h('div', { class: `ui-toast ${type}` }, msg);
  toastBox.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, duration);
}

// ---------- 弹层栈 ----------
const stack = [];
export function hasOpenSheet() { return stack.length > 0; }

export function closeTopSheet() {
  const top = stack[stack.length - 1];
  if (top) top.close();
}

function pushSheet(entry) { stack.push(entry); syncToastPos(); }
function popSheet(entry) {
  const i = stack.indexOf(entry);
  if (i >= 0) stack.splice(i, 1);
  syncToastPos();
}
/** 弹层增减时同步已有 toast 的位置（顶部 / 底部），避免 toast 生成后才开弹层遮挡按钮 */
function syncToastPos() {
  if (toastBox) toastBox.classList.toggle('top', stack.length > 0);
}

/**
 * 打开底部弹层。返回 { el, bodyEl, close }
 * opts: { title, subtitle, body(Node|string), className, onClose, dismissible=true, foot(Node) }
 */
export function openSheet({ title = '', subtitle = '', body = null, className = '', onClose, dismissible = true, foot = null } = {}) {
  const root = getLayer();
  const scrim = h('div', { class: 'ui-scrim' });
  const sheet = h('div', { class: `ui-sheet ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '面板' });
  const bodyEl = h('div', { class: 'ui-sheet-body' });
  if (body && body.nodeType) bodyEl.appendChild(body); else bodyEl.innerHTML = body || '';
  let closed = false;
  const entry = {
    close() {
      if (closed) return;
      closed = true;
      popSheet(entry);
      sheet.classList.remove('in');
      scrim.classList.remove('in');
      setTimeout(() => { scrim.remove(); }, 240);
      if (typeof onClose === 'function') onClose();
    },
  };
  const head = h('div', { class: 'ui-sheet-head' },
    h('div', { class: 'ui-sheet-titles' }, title ? h('div', { class: 'ui-sheet-title', text: title }) : null, subtitle ? h('div', { class: 'ui-sheet-sub', text: subtitle }) : null),
    dismissible ? h('button', { class: 'ui-sheet-x', type: 'button', 'aria-label': '关闭', html: icon('x', 18), onclick: () => entry.close() }) : null,
  );
  if (title || subtitle || dismissible) sheet.appendChild(head);
  sheet.appendChild(bodyEl);
  if (foot && foot.nodeType) { sheet.appendChild(h('div', { class: 'ui-sheet-foot' })).appendChild(foot); }
  scrim.appendChild(sheet);
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim && dismissible) entry.close(); });
  root.appendChild(scrim);
  pushSheet(entry);
  requestAnimationFrame(() => { scrim.classList.add('in'); sheet.classList.add('in'); });
  return { el: sheet, bodyEl, close: entry.close, scrim };
}

// 全局 Esc 关闭最上层弹层
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stack.length) {
    e.preventDefault();
    e.stopPropagation();
    closeTopSheet();
  }
}, true);

// ---------- 确认对话框 ----------
export function confirmDialog({ title = '确认', message = '', confirmText = '确定', cancelText = '取消', danger = false, iconName = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const body = h('div', { class: 'ui-dialog' },
      iconName ? h('div', { class: `ui-dialog-ic ${danger ? 'danger' : ''}`, html: icon(iconName, 24) }) : null,
      message ? h('div', { class: 'ui-dialog-msg', text: message }) : null,
      h('div', { class: 'ui-dialog-actions' },
        h('button', { class: 'btn ghost', type: 'button', text: cancelText, onclick: () => finish(false) }),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', text: confirmText, onclick: () => finish(true) }),
      ),
    );
    const s = openSheet({ title, body, className: 'ui-dialog-sheet compact', onClose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

// ---------- 提示对话框（只有一个按钮） ----------
export function infoDialog({ title = '提示', message = '', confirmText = '知道了', iconName = 'info' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(true); s.close(); };
    const body = h('div', { class: 'ui-dialog' },
      iconName ? h('div', { class: 'ui-dialog-ic', html: icon(iconName, 24) }) : null,
      message ? h('div', { class: 'ui-dialog-msg', text: message }) : null,
      h('div', { class: 'ui-dialog-actions single' },
        h('button', { class: 'btn primary', type: 'button', text: confirmText, onclick: finish }),
      ),
    );
    const s = openSheet({ title, body, className: 'ui-dialog-sheet compact', onClose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

// ---------- 输入对话框 ----------
export function promptDialog({ title = '', message = '', label = '', value = '', placeholder = '', confirmText = '确定', maxLength = 120, hint = '', validate = null, inputType = 'text', suffix = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const input = h('input', { class: 'ui-input', type: inputType, value, placeholder, maxlength: String(maxLength), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'ui-field-err' });
    const box = h('div', { class: 'ui-input-wrap' }, input, suffix ? h('span', { class: 'ui-input-suffix', text: suffix }) : null);
    const submit = () => {
      const v = input.value.trim();
      if (!v) { err.textContent = '请输入内容'; input.focus(); return; }
      if (typeof validate === 'function') {
        const r = validate(v);
        if (r) { err.textContent = r; input.focus(); return; }
      }
      finish(v);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => { err.textContent = ''; });
    const body = h('div', { class: 'ui-dialog' },
      message ? h('div', { class: 'ui-dialog-msg', text: message }) : null,
      label ? h('label', { class: 'ui-label', text: label }) : null,
      box,
      hint ? h('div', { class: 'ui-hint', text: hint }) : null,
      err,
      h('div', { class: 'ui-dialog-actions' },
        h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: () => finish(null) }),
        h('button', { class: 'btn primary', type: 'button', text: confirmText, onclick: submit }),
      ),
    );
    const s = openSheet({ title, body, className: 'ui-dialog-sheet compact', onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => { try { input.focus(); const len = input.value.length; input.setSelectionRange(len, len); } catch { /* ignore */ } }, 260);
  });
}

// ---------- 动作单 ----------
export function actionSheet({ title = '', subtitle = '', actions = [] } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const list = h('div', { class: 'ui-actions' });
    for (const a of actions) {
      list.appendChild(h('button', { class: `ui-action ${a.danger ? 'danger' : ''}`, type: 'button', onclick: () => finish(a.value) },
        h('span', { class: 'ui-action-ic', html: icon(a.icon || 'chevron-right', 20) }),
        h('span', { class: 'ui-action-text' }, h('span', { class: 'ui-action-label', text: a.label }), a.hint ? h('span', { class: 'ui-action-hint', text: a.hint }) : null),
      ));
    }
    list.appendChild(h('button', { class: 'ui-action cancel', type: 'button', onclick: () => finish(null) }, h('span', { class: 'ui-action-text' }, h('span', { class: 'ui-action-label', text: '取消' }))));
    const s = openSheet({ title, subtitle, body: list, className: 'ui-action-sheet', onClose: () => { if (!done) { done = true; resolve(null); } } });
  });
}

// ---------- 目录选择 ----------
/**
 * folders: 已有目录数组；current: 当前所在目录；返回 '' 表示根目录；取消返回 null
 * opts: { title, message, folders, current, confirmText, exclude }
 */
export function chooseFolderDialog({ title = '选择目录', message = '', folders = [], current = null, confirmText = '放到这里', exclude = [] } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let selected = current == null ? '' : normalizeFolder(current);
    let useCustom = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const list = h('div', { class: 'fd-list' });
    const uniq = Array.from(new Set(folders.map((f) => normalizeFolder(f)).filter((f) => f && !exclude.includes(f)))).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    const options = ['', ...uniq];
    const buttons = [];
    const renderSel = () => {
      buttons.forEach((b, i) => {
        const active = !useCustom && options[i] === selected;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    options.forEach((f) => {
      const depth = f ? f.split('/').length - 1 : 0;
      const b = h('button', { class: 'fd-item', type: 'button', style: { paddingLeft: `${14 + depth * 16}px` }, onclick: () => { selected = f; useCustom = false; custom.value = ''; err.textContent = ''; renderSel(); } },
        h('span', { class: 'fd-ic', html: icon('folder', 18) }),
        h('span', { class: 'fd-name', text: f || '根目录（书库最外层）' }),
        h('span', { class: 'fd-check', html: icon('check', 16) }),
      );
      buttons.push(b);
      list.appendChild(b);
    });
    const custom = h('input', { class: 'ui-input', type: 'text', placeholder: '新建目录：输入路径，如 小说/科幻', maxlength: '160', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'ui-field-err' });
    custom.addEventListener('input', () => { useCustom = custom.value.trim().length > 0; err.textContent = ''; renderSel(); });
    custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const submit = () => {
      let target;
      if (useCustom) {
        target = normalizeFolder(custom.value);
        if (!target) { err.textContent = '目录名无效'; return; }
        if (target.split('/').some((seg) => seg.startsWith('.') || seg.startsWith('_'))) { err.textContent = '目录名不能以 . 或 _ 开头（这类目录在书库中会被忽略）'; return; }
        if (target.length > 120) { err.textContent = '目录路径过长'; return; }
        if (target.split('/').some((seg) => /[\\:*?"<>|]/.test(seg))) { err.textContent = '目录名不能包含 : * ? " < > | 等字符'; return; }
      } else {
        target = selected;
      }
      if (target === normalizeFolder(current == null ? '' : current)) { finish(target); return; }
      finish(target);
    };
    renderSel();
    const body = h('div', { class: 'ui-dialog fd' },
      message ? h('div', { class: 'ui-dialog-msg', text: message }) : null,
      list,
      h('div', { class: 'ui-label', text: '或新建目录' }),
      custom,
      err,
      h('div', { class: 'ui-dialog-actions' },
        h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: () => finish(null) }),
        h('button', { class: 'btn primary', type: 'button', text: confirmText, onclick: submit }),
      ),
    );
    const s = openSheet({ title, body, className: 'ui-dialog-sheet fd-sheet', onClose: () => { if (!done) { done = true; resolve(null); } } });
  });
}

// ---------- 加载遮罩 ----------
export function loadingOverlay(text = '处理中…') {
  const root = getLayer();
  const txt = h('div', { class: 'ui-loading-text', text });
  const el = h('div', { class: 'ui-loading' }, h('div', { class: 'ui-loading-box' }, h('div', { class: 'spinner' }), txt));
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  let closed = false;
  return {
    update(t) { txt.textContent = t; },
    close() { if (closed) return; closed = true; el.classList.remove('in'); setTimeout(() => el.remove(), 200); },
  };
}
