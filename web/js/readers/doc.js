// 云屿读书 · Markdown / HTML 文档渲染器：清洗后滚动排版，标题作目录
import { decodeText, clamp } from '../core.js';
import { debounce } from '../util.js';

const FORBID_TAGS = ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'frame', 'frameset', 'object', 'embed', 'script', 'link', 'meta', 'base', 'template'];

export async function createDoc(ctx) {
  const { host, bytes, callbacks: cb, item } = ctx;
  let destroyed = false;
  const { text } = decodeText(bytes);
  const fmt = item.format === 'md' ? 'md' : 'html';
  let raw = '';
  if (fmt === 'md') {
    if (!window.marked) throw new Error('Markdown 引擎未加载（vendor/marked.min.js）');
    raw = window.marked.parse(text, { gfm: true, breaks: false });
  } else {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    doc.querySelectorAll('script, style, noscript, iframe, frame, object, embed, form, input, button, select, textarea, link, meta, base').forEach((n) => n.remove());
    raw = doc.body ? doc.body.innerHTML : text;
  }
  if (!window.DOMPurify) throw new Error('HTML 清洗库未加载（vendor/purify.min.js）');
  const clean = window.DOMPurify.sanitize(raw, {
    FORBID_TAGS,
    FORBID_ATTR: ['style', 'srcset', 'formaction', 'xlink:href'],
    ALLOW_DATA_ATTR: false,
  });

  host.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'doc-scroll';
  const body = document.createElement('div');
  body.className = 'doc-body';
  body.innerHTML = clean;
  body.querySelectorAll('a[href]').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  body.querySelectorAll('img').forEach((img) => { img.setAttribute('loading', 'lazy'); img.setAttribute('alt', img.getAttribute('alt') || ''); });
  box.appendChild(body);
  host.appendChild(box);

  const heads = Array.from(body.querySelectorAll('h1, h2, h3, h4'));
  const toc = [];
  heads.forEach((h, i) => {
    const id = 'doc-h-' + i;
    h.id = id;
    const label = (h.textContent || '').replace(/\s+/g, ' ').trim();
    if (label) toc.push({ label: label.slice(0, 80), depth: Math.max(0, Number(h.tagName[1]) - 1), target: id });
  });
  cb.onToc(toc.length ? toc : null);

  let headTops = [];
  function measure() {
    headTops = heads.map((h) => ({ top: h.offsetTop, label: (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) })).filter((h) => h.label);
  }

  function ratioNow() {
    const max = box.scrollHeight - box.clientHeight;
    return max > 0 ? clamp(box.scrollTop / max, 0, 1) : 1;
  }

  function emit() {
    if (destroyed) return;
    const ratio = ratioNow();
    let label = '';
    const y = box.scrollTop + 28;
    for (const h of headTops) { if (h.top <= y) label = h.label; else break; }
    cb.onProgress({
      percent: ratio,
      label: label || item.title || '',
      pageText: `${Math.round(ratio * 100)}%`,
      locator: { ratio },
    });
  }

  function restore(ratio) {
    box.scrollTop = clamp(ratio, 0, 1) * Math.max(0, box.scrollHeight - box.clientHeight);
    emit();
  }

  let raf = 0;
  box.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; emit(); });
  }, { passive: true });

  measure();
  if (ctx.initial) {
    const r = ctx.initial.locator && ctx.initial.locator.ratio != null ? ctx.initial.locator.ratio : ctx.initial.percent;
    if (r != null) restore(Number(r) || 0); else emit();
  } else emit();

  const onResize = debounce(() => { if (!destroyed) measure(); }, 140);
  let obs = null;
  if (typeof ResizeObserver !== 'undefined') {
    obs = new ResizeObserver(() => onResize());
    obs.observe(host);
  }

  cb.onReady(fmt === 'md' ? 'Markdown' : 'HTML');

  return {
    applyPrefs() {
      const r = ratioNow();
      requestAnimationFrame(() => { if (!destroyed) { measure(); restore(r); } });
    },
    next() { box.scrollBy({ top: box.clientHeight * 0.85, behavior: 'smooth' }); },
    prev() { box.scrollBy({ top: -box.clientHeight * 0.85, behavior: 'smooth' }); },
    goTo(target) {
      const el = target ? body.querySelector('#' + (window.CSS && CSS.escape ? CSS.escape(target) : target)) : null;
      if (!el) return;
      measure();
      box.scrollTo({ top: Math.max(0, el.offsetTop - 6), behavior: 'smooth' });
    },
    goPercent(p) { box.scrollTop = clamp(p, 0, 1) * Math.max(0, box.scrollHeight - box.clientHeight); },
    goLocator(loc) { if (loc && loc.ratio != null) restore(loc.ratio); },
    current() { return { percent: ratioNow() }; },
    destroy() {
      destroyed = true;
      if (obs) { try { obs.disconnect(); } catch { /* ignore */ } }
      if (raf) cancelAnimationFrame(raf);
      if (onResize.cancel) onResize.cancel();
      host.innerHTML = '';
    },
  };
}
