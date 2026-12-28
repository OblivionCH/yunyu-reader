// 云屿读书 · 图片查看器（单张图片，适合宽度、跟随主题背景）
import { extOf } from '../core.js';

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export async function createImage(ctx) {
  const { host, bytes, callbacks: cb, item } = ctx;
  let destroyed = false;
  let url = '';
  let loaded = false;
  host.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'img-view';
  const img = document.createElement('img');
  img.className = 'img-main';
  img.alt = item.title || item.name || '图片';
  img.draggable = false;
  box.appendChild(img);
  host.appendChild(box);

  cb.onToc(null);

  const done = () => {
    if (destroyed || loaded) return;
    loaded = true;
    cb.onReady((extOf(item.name || '') || 'image').toUpperCase());
    cb.onProgress({ percent: 1, label: item.title || '', pageText: '图片', locator: {} });
  };
  img.addEventListener('load', done);
  img.addEventListener('error', () => { if (!destroyed) cb.onError(new Error('图片无法显示（文件可能已损坏）')); });

  try {
    const type = MIME[extOf(item.name || '')] || 'application/octet-stream';
    url = URL.createObjectURL(new Blob([bytes], { type }));
    img.src = url;
  } catch (e) {
    cb.onError(new Error('图片读取失败：' + (e.message || e)));
  }

  return {
    applyPrefs() {},
    next() {}, prev() {}, goTo() {}, goPercent() {}, goLocator() {},
    current() { return { percent: 1, locator: {} }; },
    destroy() {
      destroyed = true;
      if (url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
      host.innerHTML = '';
    },
  };
}
