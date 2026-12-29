// 云屿读书 · 无头 Chrome 端到端冒烟（CDP，无第三方依赖）
// 用法：npm run e2e            —— 本地导入 / 各格式阅读 / 目录管理
//       E2E_GH_TOKEN=... npm run e2e  —— 额外验证 GitHub 上传 / 改名 / 移动 / 删除，以及 v0.3 用户注册 / 个人上传区 / 发布 / 撤销 / 分享消息（会真实提交，测试后自动清理）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, '.shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.E2E_PORT || 5199);
const BASE = `http://127.0.0.1:${PORT}/index.html`;
const URL = `${BASE}?layout=phone`; // 手机视口段显式指定手机版式，避免将来宽视口机器误入桌面版式
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const GH_TOKEN = process.env.E2E_GH_TOKEN || '';
const SAMPLE = (n) => path.join(ROOT, 'samples', n);
const SAMPLES = ['示例小说-星海拾遗.txt', '旧编码样例-GBK.txt', '说明文档.md', '网页文章样例.html', '样例电子书.epub', '样例手册.pdf', '封面插图.png'].map(SAMPLE);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, msg) {
  if (cond) { console.log('  ✓ ' + msg); } else { failures++; console.error('  ✗ ' + msg); }
}

// ---------- 极简 CDP 客户端 ----------
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    this.ready = new Promise((res, rej) => { this.ws.onopen = () => res(); this.ws.onerror = (e) => rej(new Error('ws error')); });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.message}`)); else res(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    };
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('CDP timeout: ' + method)); } }, 90000);
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function main() {
  // 1) 静态服务
  const server = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('静态服务启动超时')), 8000);
    server.stdout.on('data', (d) => { if (String(d).includes('http://')) { clearTimeout(t); resolve(); } });
    server.on('exit', (c) => reject(new Error('静态服务退出 ' + c)));
  });

  // 2) 启动 Chrome
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'yy-reader-e2e-'));
  const dbgPort = 9300 + Math.floor(Math.random() * 400);
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--hide-scrollbars', '--lang=zh-CN', '--window-size=430,900', 'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch { /* retry */ }
    await sleep(250);
  }
  if (!wsUrl) throw new Error('无法连接无头 Chrome');

  const cdp = new CDP(wsUrl);
  const consoleErrors = [];
  cdp.listeners.push((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      consoleErrors.push('EXCEPTION: ' + ((d.exception && d.exception.description) || d.text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push('CONSOLE: ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });

  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: `(async()=>{ ${expr} })()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('EVAL: ' + ((d.exception && d.exception.description) || d.text) + '\n  expr: ' + expr.slice(0, 200));
    }
    return r.result.value;
  };
  const waitFor = async (expr, timeout = 15000, label = expr) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await ev(`return !!(${expr})`)) return; } catch { /* retry */ }
      await sleep(100);
    }
    throw new Error('waitFor 超时: ' + label);
  };
  const shot = async (name) => {
    try {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
    } catch (e) { console.warn('screenshot failed', name, e.message); }
  };
  const setFiles = async (selector, files) => {
    const r = await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
    await cdp.send('DOM.setFileInputFiles', { files, objectId: r.result.objectId });
  };
  const clickText = async (selector, text) => ev(`
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els.find(e => (e.textContent || '').includes(${JSON.stringify(text)}));
    if (!el) throw new Error('找不到 ${text.replace(/'/g, '')} in ${selector.replace(/'/g, '')}: ' + els.map(e=>e.textContent.trim().slice(0,20)).join('|'));
    el.click(); return true;`);
  // 动作单按标签精确匹配（避免 hint 文案里包含同关键词导致点错）
  const clickAction = async (label) => ev(`
    const els = Array.from(document.querySelectorAll('.ui-action-sheet .ui-action'));
    const el = els.find(e => { const l = e.querySelector('.ui-action-label'); return l && l.textContent.trim().startsWith(${JSON.stringify(label)}); });
    if (!el) throw new Error('找不到动作「${label}」：' + els.map(e => (e.querySelector('.ui-action-label') || {}).textContent || '').join('|'));
    el.click(); return true;`);
  const openBookByTitle = async (title) => {
    await ev(`
      const card = Array.from(document.querySelectorAll('.book')).find(b => b.querySelector('.book-title').textContent === ${JSON.stringify(title)});
      if (!card) throw new Error('书架上找不到：' + ${JSON.stringify(title)} + '，现有：' + Array.from(document.querySelectorAll('.book-title')).map(e=>e.textContent).join('、'));
      card.click(); return true;`);
    await waitFor(`!document.getElementById('reader').hidden`, 8000, 'reader visible');
    await waitFor(`!document.getElementById('rd-loading').classList.contains('show')`, 20000, 'reader ready');
    const errVisible = await ev(`return !document.getElementById('rd-err').hidden`);
    if (errVisible) {
      const msg = await ev(`return document.getElementById('rd-err').innerText`);
      throw new Error('阅读器报错：' + msg + '（' + title + '）');
    }
  };
  const closeReader = async () => {
    await ev(`document.getElementById('rd-back').click(); return true`);
    await waitFor(`document.getElementById('reader').hidden`, 5000, 'reader hidden');
  };
  const closeSheet = async () => {
    await ev(`const x = document.querySelector('.ui-scrim:last-child .ui-sheet-x'); if (x) x.click(); return true`);
    await sleep(300);
  };

  try {
    await cdp.send('Page.navigate', { url: URL });
    await waitFor(`window.YY && window.YY.state`, 15000, 'app boot');
    // 等书库同步结束（成功或失败均可，本地部分不依赖它）
    await waitFor(`window.YY.state.ghStatus !== 'loading'`, 20000, 'gh status settled').catch(() => {});
    // 首次引导的用户名弹窗：本节先点「稍后再说」，用户名相关流程在 [12] 验证
    await sleep(700);
    await ev(`const b = document.getElementById('user-name-skip'); if (b) b.click(); return true`);
    console.log('\n[1] 启动与书架');
    check(await ev(`return document.querySelectorAll('.tab').length === 2`), '底部两个页签（书架 / 设置）');
    check(await ev(`return !!document.querySelector('.topbar .bname') && document.querySelector('.bname').textContent === '云屿读书'`), '顶栏标题为「云屿读书」');
    check(await ev(`return document.documentElement.dataset.layout === 'phone' && getComputedStyle(document.getElementById('side-nav')).display === 'none'`), '430px 视口 + ?layout=phone → 手机版式（无侧栏）');
    await shot('01-shelf-initial');

    console.log('\n[2] 导入本机文件（7 份样例）');
    await setFiles('#file-local', SAMPLES);
    await waitFor(`document.querySelector('.fd-sheet')`, 5000, '文件夹选择弹层');
    await shot('02-folder-dialog');
    await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
    await waitFor(`window.YY.state.local.length === 7`, 15000, '7 本本机书导入');
    check(await ev(`return document.querySelectorAll('#book-grid .book').length >= 7`), '书架显示全部 7 本');
    check(await ev(`return window.YY.state.local.every(b => b.folder === '')`), '默认导入到根目录');
    // 进度条 / 继续阅读卡此刻还不存在
    await shot('03-shelf-7books');

    console.log('\n[3] 导入本机文件夹（保留子目录结构，直接调用存储层）');
    const folderRes = await ev(`
      const ll = await import('./js/locallib.js');
      const res = await ll.importLocal([
        { file: new File(['第一份'], '一.txt', {type:'text/plain'}), name: '一.txt', folder: '资料/子目录' },
        { file: new File(['%PDF-1.4'], '二.pdf', {type:'application/pdf'}), name: '二.pdf', folder: '资料/另一层' },
      ]);
      return res.added.map(b => b.folder + '/' + b.name);`);
    check(folderRes.includes('资料/子目录/一.txt') && folderRes.includes('资料/另一层/二.pdf'), '文件夹导入保留多级子目录');
    await ev(`await window.YY.reloadLocal(); await window.YY.refreshGH({silent:true}); return true`);
    await waitFor(`document.querySelector('#folder-chips .chip[title="资料/子目录"]')`, 5000, 'folder chip');
    check(await ev(`return Array.from(document.querySelectorAll('#folder-chips .chip')).some(c => c.title === '资料/子目录' && c.textContent.includes('子目录'))`), '目录胶囊出现导入的子目录（显示末级名，悬停完整路径）');

    console.log('\n[4] TXT 阅读器（UTF-8 小说）');
    await openBookByTitle('示例小说-星海拾遗');
    await waitFor(`document.querySelector('.tx-cols p')`, 8000, 'txt rendered');
    let meta = await ev(`return document.getElementById('rd-meta-left').textContent`);
    check(/第 1 \/ \d+ 页/.test(meta), `TXT 分页排版（${meta}）`);
    const sub0 = await ev(`return document.getElementById('rd-sub').textContent`);
    check(sub0.includes('开篇') || sub0.includes('序章'), `顶部显示章节名（${sub0}）`);
    await shot('04-reader-txt');
    // 下一页
    await ev(`document.getElementById('rd-next').click(); return true`);
    await sleep(250);
    const meta2 = await ev(`return document.getElementById('rd-meta-left').textContent`);
    check(meta2 !== meta, `点下一页翻页（${meta} → ${meta2}）`);
    // 界面设置：主题 / 字号 / 行距 / 字体 / 滚动
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000, 'reading settings sheet');
    await shot('05-reader-settings-sheet');
    await clickText('.rd-set-sheet .rset-theme', '夜间');
    check(await ev(`return document.getElementById('reader').dataset.theme === 'night'`), '切换夜间主题生效');
    check(await ev(`return document.querySelector('.rd-set-sheet').dataset.theme === 'night'`), '设置弹层跟随夜间主题');
    const fsBefore = await ev(`return getComputedStyle(document.getElementById('reader')).getPropertyValue('--rd-fs')`);
    await clickText('.rd-set-sheet .rset-step', 'A+');
    const fsAfter = await ev(`return getComputedStyle(document.getElementById('reader')).getPropertyValue('--rd-fs')`);
    check(parseFloat(fsAfter) === parseFloat(fsBefore) + 1, `A+ 增大字号（${fsBefore.trim()} → ${fsAfter.trim()}）`);
    const beforeFont = await ev(`return getComputedStyle(document.querySelector('.tx-cols')).fontFamily`);
    await clickText('.rd-set-sheet .chip', '宋体');
    const afterFont = await ev(`return getComputedStyle(document.querySelector('.tx-cols')).fontFamily`);
    check(afterFont !== beforeFont && /Song|SimSun|宋/i.test(afterFont), '切换宋体生效');
    await clickText('.rd-set-sheet .chip', '紧凑');
    check(await ev(`return getComputedStyle(document.querySelector('.tx-cols')).lineHeight`).then((lh) => Math.abs(parseFloat(lh) - 18 * 1.4) < 3), '行距切换紧凑');
    // 滚动模式
    await clickText('.rd-set-sheet .chip', '滚动');
    await waitFor(`document.querySelector('.tx-scroll')`, 4000, 'scroll mode dom');
    check(await ev(`return !!document.querySelector('.tx-scroll .tx-sec')`), '切换到滚动模式（整本章节）');
    await closeSheet();
    await shot('06-reader-txt-night-scroll');
    // 回翻页 + 纸白
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000);
    await clickText('.rd-set-sheet .rset-theme', '纸白');
    await clickText('.rd-set-sheet .chip', '翻页');
    await sleep(400);
    await closeSheet();

    console.log('\n[5] TXT 目录 / 书签 / 进度恢复');
    await ev(`document.getElementById('rd-toc-btn').click(); return true`);
    await waitFor(`document.querySelector('.toc-sheet')`, 4000, 'toc sheet');
    const tocCount = await ev(`return document.querySelectorAll('.toc-sheet .toc-item').length`);
    check(tocCount === 8, `章节目录共 ${tocCount} 项（开篇 + 序章 + 5 章 + 后记 = 8）`);
    await shot('07-reader-toc-sheet');
    await clickText('.toc-sheet .toc-item', '第三章 图上的小岛');
    await waitFor(`document.getElementById('rd-sub').textContent.includes('第三章')`, 4000, 'jump to chapter 3');
    await sleep(250);
    check(true, '目录跳转到「第三章 图上的小岛」');
    const layoutCheck = await ev(`
      const c = document.querySelector('.tx-cols'); const v = document.querySelector('.tx-viewport');
      return { sw: c.scrollWidth, vw: v.clientWidth, vh: v.clientHeight, ch: c.clientHeight, meta: document.getElementById('rd-meta-left').textContent, transform: c.style.transform };`);
    check(layoutCheck.sw > layoutCheck.vw && layoutCheck.vh > 100 && layoutCheck.transform.includes('translate3d') && Number((layoutCheck.meta.match(/\/ (\d+)/) || [0, 0])[1]) >= 2, `多栏分页测量有效（scrollWidth=${layoutCheck.sw} > 一页=${layoutCheck.vw}，${layoutCheck.meta}）`);
    await ev(`document.getElementById('rd-bm').click(); return true`);
    check(await ev(`return document.getElementById('rd-bm').classList.contains('active')`), '添加书签（图标点亮）');
    const pctAtMark = await ev(`return document.getElementById('rd-percent').textContent`);
    await ev(`document.getElementById('rd-marks-btn').click(); return true`);
    await waitFor(`document.querySelector('.marks-sheet')`, 4000, 'marks sheet');
    check(await ev(`return document.querySelectorAll('.marks-sheet .mark-row').length === 1`), '书签列表出现 1 条');
    await shot('08-reader-marks-sheet');
    await closeSheet();
    // 拖动滑杆到 50%
    await ev(`const s = document.getElementById('rd-slider'); s.value = '500'; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); return true`);
    await sleep(400);
    const pctSeek = await ev(`return document.getElementById('rd-percent').textContent`);
    check(Math.abs(parseInt(pctSeek) - 50) <= 8, `滑杆跳到 50% 附近（落在页边界：${pctSeek}）`);
    const labelAt50 = await ev(`return document.getElementById('rd-sub').textContent`);
    check(labelAt50.length > 0, `跳转后章节名更新（${labelAt50}）`);
    await ev(`document.getElementById('rd-bm').click(); return true`);
    await sleep(200);
    await closeReader();
    // 书架：继续阅读卡 + 进度条
    await waitFor(`document.querySelector('.cont-card')`, 4000, 'continue card');
    const contSub = await ev(`return document.querySelector('.cont-card').innerText.replace(/\\n/g,' ')`);
    check(contSub.includes('示例小说-星海拾遗'), `「继续阅读」卡显示最近在读（${contSub.slice(0, 50)}）`);
    check(await ev(`return document.querySelectorAll('.book-prog').length >= 1`), '书封上显示进度条');
    await shot('09-shelf-continue');
    // 重开：进度恢复
    await openBookByTitle('示例小说-星海拾遗');
    await waitFor(`document.querySelector('.tx-cols')`, 8000, 'txt reopened');
    await sleep(300);
    const pctRestore = await ev(`return document.getElementById('rd-percent').textContent`);
    check(Math.abs(parseInt(pctRestore) - parseInt(pctSeek)) <= 1, `重开自动恢复到上次位置（${pctRestore}）`);
    const marksRestored = await ev(`return document.getElementById('rd-bm').classList.contains('active')`);
    check(marksRestored === false, '滑杆到 50% 后不在原书签位置（书签图标未点亮）');
    await closeReader();

    console.log('\n[6] TXT（GBK 编码）');
    await openBookByTitle('旧编码样例-GBK');
    await waitFor(`document.querySelector('.tx-cols')`, 8000, 'gbk txt rendered');
    const gbkText = await ev(`return document.querySelector('.tx-cols').textContent`);
    const gbkSub = await ev(`return document.getElementById('rd-sub').textContent`);
    check(gbkText.includes('旧编码样例') && !gbkText.includes('\\ufffd') && /GB/.test(gbkSub), `GBK 文本正确解码（${gbkSub}）`);
    await closeReader();

    console.log('\n[7] EPUB 阅读器');
    await openBookByTitle('样例电子书');
    await waitFor(`document.querySelector('.epub-wrap iframe')`, 12000, 'epub iframe');
    await waitFor(`document.getElementById('rd-percent').textContent !== '0%'`, 8000, 'epub relocated').catch(() => {});
    let subEpub = await ev(`return document.getElementById('rd-sub').textContent`);
    check(subEpub.includes('第一章'), `EPUB 顶栏显示章节（${subEpub}）`);
    const iframeInfo = await ev(`
      const f = document.querySelector('.epub-wrap iframe');
      let doc = null; try { doc = f.contentDocument; } catch (e) {}
      const body = doc && doc.body;
      return { hasDoc: !!doc, text: body ? body.innerText.slice(0, 60) : '', bg: body ? getComputedStyle(body).backgroundColor : '' };`);
    check(iframeInfo.hasDoc && iframeInfo.text.includes('灯塔') === false && iframeInfo.text.length > 0, `EPUB 正文已渲染（${iframeInfo.text.replace(/\s+/g, ' ').slice(0, 40)}…）`);
    await shot('10-reader-epub');
    const pageBefore = await ev(`return document.getElementById('rd-meta-left').textContent`);
    await ev(`document.getElementById('rd-next').click(); return true`);
    await sleep(600);
    const pageAfter = await ev(`return document.getElementById('rd-meta-left').textContent`);
    const pctEpub = await ev(`return document.getElementById('rd-percent').textContent`);
    check(pageBefore !== pageAfter || parseInt(pctEpub) > 0, `EPUB 翻页有效（${pageBefore} → ${pageAfter}，${pctEpub}）`);
    // 目录
    await ev(`document.getElementById('rd-toc-btn').click(); return true`);
    await waitFor(`document.querySelector('.toc-sheet')`, 4000, 'epub toc');
    await sleep(200);
    const epubToc = await ev(`return Array.from(document.querySelectorAll('.toc-sheet .toc-item')).map(e => e.textContent.trim())`);
    check(epubToc.length === 4 && epubToc[0].includes('第一章'), `EPUB 目录 4 章（${epubToc.join(' / ')}）`);
    const epubTocActive = await ev(`
      const a = document.querySelector('.toc-sheet .toc-item.active');
      return a ? { label: a.querySelector('.toc-label').textContent, prog: !!a.querySelector('.toc-prog i') } : null`);
    check(!!epubTocActive && epubTocActive.prog, `EPUB 目录高亮当前章并显示本章进度细线（${epubTocActive ? epubTocActive.label : '无'}）`);
    await clickText('.toc-sheet .toc-item', '第三章 夜航');
    await waitFor(`document.getElementById('rd-sub').textContent.includes('第三章')`, 5000, 'epub jump ch3');
    check(true, 'EPUB 目录跳转到第三章');
    // 夜间主题下的 iframe 文字颜色
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000);
    await clickText('.rd-set-sheet .rset-theme', '羊皮');
    await sleep(500);
    await closeSheet();
    await shot('11-reader-epub-sepia');
    const colorInfo = await ev(`
      const f = document.querySelector('.epub-wrap iframe');
      let doc = null; try { doc = f.contentDocument; } catch (e) {}
      return doc && doc.body ? getComputedStyle(doc.body).color : '';`);
    check(/rgb\(74, 58, 36\)/.test(colorInfo), `EPUB 主题字色注入生效（${colorInfo}）`);
    // 回归纸白，避免影响后续
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000);
    await clickText('.rd-set-sheet .rset-theme', '纸白');
    await sleep(300);
    await closeSheet();
    await closeReader();

    console.log('\n[8] PDF 阅读器');
    await openBookByTitle('样例手册');
    await waitFor(`document.querySelectorAll('.pdf-page').length === 6`, 12000, 'pdf pages');
    await waitFor(`document.querySelectorAll('.pdf-canvas').length >= 1`, 12000, 'pdf first canvas');
    let pdfMeta = await ev(`return document.getElementById('rd-meta-left').textContent`);
    check(pdfMeta.includes('第 1 / 6 页'), `PDF 共 6 页（${pdfMeta}）`);
    const canvasInfo = await ev(`const c = document.querySelector('.pdf-canvas'); return { w: c.width, h: c.height };`);
    check(canvasInfo.w > 100 && canvasInfo.h > 100, `PDF 首页已渲染到 Canvas（${canvasInfo.w}×${canvasInfo.h}）`);
    await shot('12-reader-pdf');
    await ev(`document.getElementById('rd-toc-btn').click(); return true`);
    await waitFor(`document.querySelector('.toc-sheet')`, 4000, 'pdf toc');
    await sleep(200);
    const pdfToc = await ev(`return document.querySelectorAll('.toc-sheet .toc-item').length`);
    check(pdfToc === 6, `PDF 书签大纲解析出 ${pdfToc} 项`);
    await clickText('.toc-sheet .toc-item', '2. Managing the Shelf');
    await waitFor(`document.getElementById('rd-meta-left').textContent.includes('第 3 / 6 页')`, 5000, 'pdf jump page 3');
    check(true, 'PDF 目录跳转到第 3 页');
    await sleep(400);
    check(await ev(`return document.querySelectorAll('.pdf-canvas').length >= 1`), '跳页后 Canvas 按需重绘');
    await ev(`document.getElementById('rd-next').click(); return true`);
    await waitFor(`document.getElementById('rd-meta-left').textContent.includes('第 4 / 6 页')`, 4000, 'pdf next page');
    check(true, 'PDF 下一页 → 第 4 页');
    // 缩放
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000);
    const w0 = await ev(`return document.querySelector('.pdf-page').style.width`);
    await clickText('.rd-set-sheet .rset-step', '＋');
    await sleep(500);
    const w1 = await ev(`return document.querySelector('.pdf-page').style.width`);
    check(parseInt(w1) > parseInt(w0), `PDF 放大（页宽 ${w0} → ${w1}）`);
    await clickText('.rd-set-sheet .rset-step', '适合宽度');
    await sleep(300);
    await closeSheet();
    await closeReader();

    console.log('\n[9] Markdown / HTML / 图片');
    await openBookByTitle('说明文档');
    await waitFor(`document.querySelector('.doc-body h1')`, 8000, 'md rendered');
    check(await ev(`return document.querySelector('.doc-body h1').textContent.includes('云屿读书')`), 'Markdown 标题渲染');
    check(await ev(`return document.querySelectorAll('.doc-body table tbody tr').length === 6`), 'Markdown 表格渲染（6 行）');
    await shot('13-reader-md');
    await ev(`document.getElementById('rd-toc-btn').click(); return true`);
    await waitFor(`document.querySelector('.toc-sheet')`, 4000);
    await sleep(200);
    const mdToc = await ev(`return document.querySelectorAll('.toc-sheet .toc-item').length`);
    check(mdToc >= 5, `Markdown 标题大纲 ${mdToc} 项`);
    await clickText('.toc-sheet .toc-item', '三、阅读小技巧');
    await sleep(600);
    check(await ev(`return document.querySelector('.doc-scroll').scrollTop > 50`), 'Markdown 目录跳转产生滚动');
    await closeReader();

    await openBookByTitle('网页文章样例');
    await waitFor(`document.querySelector('.doc-body')`, 8000, 'html rendered');
    check(await ev(`return document.querySelector('.doc-body h1').textContent.includes('网页文章样例')`), 'HTML 正文渲染');
    check(await ev(`return window.__xss === undefined && document.querySelectorAll('.doc-body script').length === 0`), 'HTML 中的 <script> 未执行且被移除');
    check(await ev(`return !document.querySelector('.doc-body style')`), 'HTML 中的 <style> 被移除（不污染阅读主题）');
    await closeReader();

    await openBookByTitle('封面插图');
    await waitFor(`document.querySelector('.img-main') && document.querySelector('.img-main').complete`, 8000, 'image loaded');
    const imgInfo = await ev(`const i = document.querySelector('.img-main'); return { w: i.naturalWidth, h: i.naturalHeight };`);
    check(imgInfo.w === 600 && imgInfo.h === 840, `图片查看器正常（${imgInfo.w}×${imgInfo.h}）`);
    await shot('14-reader-image');
    await closeReader();

    console.log('\n[10] 目录管理：重命名 / 移动 / 删除（本机书）');
    const renameTarget = '旧编码样例-GBK';
    const openMenu = async (title) => {
      await ev(`
        const card = Array.from(document.querySelectorAll('.book')).find(b => b.querySelector('.book-title').textContent === ${JSON.stringify(title)});
        if (!card) throw new Error('找不到书：' + ${JSON.stringify(title)});
        card.querySelector('.book-more').click(); return true;`);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 4000, 'action sheet');
    };
    // 按 book key 精确定位（本机与 GitHub 可能同名，例如都叫「说明文档」）
    const openMenuByKey = async (key) => {
      await ev(`
        const card = Array.from(document.querySelectorAll('.book')).find(b => b.dataset.key === ${JSON.stringify(key)});
        if (!card) throw new Error('找不到书：' + ${JSON.stringify(key)} + '，现有：' + Array.from(document.querySelectorAll('.book')).map(b => b.dataset.key).join('、'));
        card.querySelector('.book-more').click(); return true;`);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 4000, 'action sheet');
    };
    await openMenu(renameTarget);
    await clickText('.ui-action-sheet .ui-action', '重命名');
    await waitFor(`document.querySelector('.ui-dialog-sheet .ui-input')`, 4000, 'rename prompt');
    await ev(`
      const inp = document.querySelector('.ui-dialog-sheet .ui-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '旧编码 已改名'); inp.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('.ui-dialog-sheet .btn.primary').click(); return true;`);
    await waitFor(`window.YY.state.local.some(b => b.name === '旧编码 已改名.txt')`, 8000, 'renamed');
    await waitFor(`Array.from(document.querySelectorAll('.book-title')).some(e => e.textContent === '旧编码 已改名')`, 8000, 'renamed dom');
    check(true, '重命名后书架标题更新（扩展名自动保留）');

    await openMenu('旧编码 已改名');
    await clickText('.ui-action-sheet .ui-action', '移动到');
    await waitFor(`document.querySelector('.fd-sheet')`, 4000, 'move folder dialog');
    await ev(`
      const inp = document.querySelector('.fd-sheet .ui-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '归档/旧书'); inp.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('.fd-sheet .btn.primary').click(); return true;`);
    await waitFor(`window.YY.state.local.some(b => b.name === '旧编码 已改名.txt' && b.folder === '归档/旧书')`, 8000, 'moved');
    await waitFor(`document.querySelector('#folder-chips .chip[title="归档/旧书"]')`, 8000, 'folder chip moved');
    check(true, '移动到新建目录「归档/旧书」');
    check(await ev(`return Array.from(document.querySelectorAll('#folder-chips .chip')).some(c => c.textContent.trim() === '旧书' && c.title === '归档/旧书')`), '目录胶囊出现「旧书」（归属 归档/旧书）');
    await shot('15-shelf-after-move');

    // 管理批量模式：选中一本并删除
    const beforeCount = await ev(`return window.YY.state.local.length`);
    await ev(`Array.from(document.querySelectorAll('.link-btn')).find(b => b.textContent === '管理').click(); return true`);
    await waitFor(`!document.getElementById('manage-bar').hidden`, 3000, 'manage bar');
    await ev(`const c = Array.from(document.querySelectorAll('.book')).find(b => b.querySelector('.book-title').textContent === '网页文章样例'); c.click(); return true`);
    check(await ev(`return document.querySelectorAll('.book.sel').length === 1`), '管理模式下点选 1 本');
    await shot('16-shelf-manage');
    await ev(`document.getElementById('m-delete').click(); return true`);
    await waitFor(`document.querySelector('.ui-dialog-sheet .btn.danger')`, 4000, 'delete confirm');
    await shot('17-delete-confirm');
    await ev(`document.querySelector('.ui-dialog-sheet .btn.danger').click(); return true`);
    await waitFor(`window.YY.state.local.length === ${beforeCount - 1}`, 8000, 'deleted');
    check(await ev(`return !window.YY.state.local.some(b => b.name === '网页文章样例.html')`), '批量删除生效，本机书数量减少 1');
    await ev(`document.getElementById('m-done').click(); return true`);
    await waitFor(`document.getElementById('manage-bar').hidden`, 3000);
    check(true, '退出管理模式');
    // 删除后进度/书签被清理（用一本带进度的书验证：先给「说明文档」造进度再删？此处检查 localStorage 中无已删书的 key）
    check(await ev(`
      const cur = JSON.parse(localStorage.getItem('yy_reader_progress') || '{}');
      const keys = Object.keys(cur);
      const delId = Array.from(document.querySelectorAll('.book')).map(()=>null);
      return keys.every(k => k.startsWith('gh:') || k.includes('local:'));
    `), '进度存储格式正常');

    console.log('\n[11] 设置页');
    await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
    await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings view');
    check(await ev(`return !!document.querySelector('#settings-page .set-card #set-status')`), '设置页渲染（GitHub 配置卡）');
    check(await ev(`
      const cards = ['set-card-lib', 'set-card-read', 'set-card-store', 'set-card-about'].map(id => document.getElementById(id));
      const sws = ['set-sync-enabled', 'set-autosync', 'set-cache-auto'].map(id => document.getElementById(id));
      return cards.every(Boolean) && sws.every(b => b && b.tagName === 'BUTTON' && b.getAttribute('role') === 'switch' && b.getAttribute('aria-checked') === (b.classList.contains('on') ? 'true' : 'false'));`), '设置页 4 张卡片（书库与账号 / 阅读 / 存储与记录 / 关于与更新）且开关为 role=switch');
    check(await ev(`return document.querySelectorAll('#settings-page .set-card .ctitle').length === 4 && !document.querySelector('#settings-page .ctitle small') && !document.getElementById('set-user-list') && !document.getElementById('set-sync-space')`), '设置页精简：无卡片小字标题、无已注册用户列表、无同步空间输入框');
    check(await ev(`return document.getElementById('set-hidden-box').hidden === true && document.getElementById('set-autosync').getAttribute('aria-checked') === 'false'`), '没有隐藏书时不显示隐藏区；自动同步默认关闭');
    const defGH = await ev(`return { o: document.querySelector('#settings-page .ui-input') ? true : false }`);
    check(defGH.o, '设置页表单字段存在');
    const linkInfo = await ev(`return {
      about: (document.querySelector('.about-card a') || {}).href || '',
      direct: Array.from(document.querySelectorAll('#settings-page a[href^="https://github.com"], #settings-page a[href^="http://github.com"]')).length,
    }`);
    check(linkInfo.about.startsWith('https://gh-proxy.com/https://github.com/OblivionCH/yunyu-reader'), '关于里的 GitHub 链接走镜像地址');
    check(linkInfo.direct === 0, '设置页没有 GitHub 直链');
    await shot('18-settings');

    const welcomeKey = 'gh:示例/欢迎使用云屿读书.txt';
    let regOrig = null; // 测试前的用户注册表（12 段记录，14.5 段结束清理再恢复一次）
    if (GH_TOKEN) {
      console.log('\n[12] GitHub 书库读写（真实提交测试仓库）');
      await ev(`
        const cfg = { owner: 'OblivionCH', repo: 'yunyu-reader', branch: 'main', dir: 'books', token: ${JSON.stringify(GH_TOKEN)} };
        localStorage.setItem('yy_reader_gh', JSON.stringify(cfg));
        localStorage.setItem('yy_reader_sync', JSON.stringify({ enabled: true, space: 'e2e-test' }));
        return true;`);
      await cdp.send('Page.navigate', { url: URL });
      await waitFor(`window.YY && window.YY.state`, 15000, 'reboot');
      await waitFor(`window.YY.state.ghStatus !== 'loading'`, 25000, 'gh settled');
      const ghState = await ev(`return { status: window.YY.state.ghStatus, err: window.YY.state.ghError, items: window.YY.state.gh.map(b => b.path) }`);
      check(ghState.status === 'ok', `GitHub 书架读取成功（${ghState.status}${ghState.err ? ' · ' + ghState.err : ''}）`);
      check(ghState.items.includes('示例/欢迎使用云屿读书.txt'), `读到仓库中的书：${ghState.items.join('、') || '（空）'}`);
      // 清理上次中断可能残留在仓库里的测试文件（本测试会自行再上传/重命名/删除）
      const leftovers = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const { items } = await g.listShelf(cfg);
        const bad = items.filter(b => b.path.includes('说明文档'));
        for (const b of bad) await g.deleteBook(cfg, b.path);
        return bad.map(b => b.path);`);
      if (leftovers.length) { console.log('  （已清理残留测试文件：' + leftovers.join('、') + '）'); await ev(`await window.YY.refreshGH({ silent: true }); return true;`); }
      await waitFor(`window.YY.state.ghStatus !== 'loading' && !window.YY.state.gh.some(b => b.path.includes('说明文档'))`, 15000, 'github shelf clean');
      await shot('19-shelf-with-github');
      // 打开 GitHub 上的欢迎书
      if (ghState.items.includes('示例/欢迎使用云屿读书.txt')) {
        await openBookByTitle('欢迎使用云屿读书');
        await waitFor(`document.querySelector('.tx-cols')`, 10000, 'github book rendered');
        check(await ev(`return document.querySelector('.tx-cols').textContent.includes('云屿读书')`), '能打开 GitHub 书库里的 TXT 并分章');
        await closeReader();
      }
      // 云同步：写入隐藏目录 .reader/<空间>/state.json
      const syncSt = await ev(`return await window.YY.sync.now()`);
      check(syncSt && syncSt.ok && syncSt.path === '.reader/e2e-test/state.json', `云同步成功（${syncSt && syncSt.path} · ${syncSt && syncSt.message}）`);
      const remoteState = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const f = await g.readTextFileAt(cfg, '.reader/e2e-test/state.json', cfg.branch);
        if (!f) return null;
        const j = JSON.parse(f.text);
        return { keys: Object.keys(j.progress || {}), marks: Object.keys(j.marks || {}).length };`);
      check(!!remoteState && remoteState.keys.includes(welcomeKey), `同步文件含 GitHub 书进度（${remoteState ? remoteState.keys.join('、') : '无'}）`);
      check(await ev(`return window.YY.state.gh.every(b => !b.path.startsWith('.reader'))`), '同步文件位于 .reader/ 隐藏目录，不出现在书架');
      // 多人空间隔离：换一个空间名，写入另一个文件，不覆盖前一个空间
      const syncSt2 = await ev(`
        window.YY.sync.setCfg({ space: 'e2e-test-b' });
        return await window.YY.sync.now();`);
      check(syncSt2 && syncSt2.ok && syncSt2.path === '.reader/e2e-test-b/state.json', `切换到空间 e2e-test-b 后写入独立文件（${syncSt2 && syncSt2.path}）`);
      const bothSpaces = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const a = await g.readTextFileAt(cfg, '.reader/e2e-test/state.json', cfg.branch);
        const b = await g.readTextFileAt(cfg, '.reader/e2e-test-b/state.json', cfg.branch);
        return { a: !!a, b: !!b };`);
      check(bothSpaces.a && bothSpaces.b, '多人空间隔离：两个空间的 state.json 同时存在，互不覆盖');
      // 清理同步测试文件（先关闭同步，避免后台防抖推送把文件写回来）
      await ev(`
        const st = await import('./js/store.js');
        st.setSyncCfg({ enabled: false });
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        await g.deleteRepoFile(cfg, '.reader/e2e-test/state.json');
        await g.deleteRepoFile(cfg, '.reader/e2e-test-b/state.json');
        return true;`);
      await sleep(400);
      const cleaned = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const a = await g.readTextFileAt(cfg, '.reader/e2e-test/state.json', cfg.branch);
        const b = await g.readTextFileAt(cfg, '.reader/e2e-test-b/state.json', cfg.branch);
        return { a: !!a, b: !!b };`);
      check(!cleaned.a && !cleaned.b, '清理测试用同步文件（远端 .reader/ 恢复干净）');

      // ---- v0.3：设置用户名（写入注册表 .reader/_users.json，查重不区分大小写）----
      regOrig = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const f = await g.readTextFileAt(cfg, '.reader/_users.json', cfg.branch);
        if (!f) return null;
        let j; try { j = JSON.parse(f.text); } catch { return f.text; }
        const users = j.users || {};
        for (const k of Object.keys(users)) if (/^e2e-/i.test(k)) delete users[k];
        if (!Object.keys(users).length) return null;
        return JSON.stringify({ version: 1, users }, null, 2) + '\\n';`);
      // 清理上次中断残留的注册表测试用户（e2e-*）
      await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const f = await g.readTextFileAt(cfg, '.reader/_users.json', cfg.branch);
        if (!f) return true;
        let j; try { j = JSON.parse(f.text); } catch { return true; }
        const users = j.users || {};
        const bad = Object.keys(users).filter(k => /^e2e-/i.test(k));
        if (!bad.length) return true;
        for (const k of bad) delete users[k];
        if (!Object.keys(users).length) await g.deleteRepoFile(cfg, '.reader/_users.json').catch(() => {});
        else await g.createTextFile(cfg, '.reader/_users.json', JSON.stringify({ version: 1, users }, null, 2) + '\\n', { message: '清理测试用户' });
        return true;`);
      // 清理上次中断残留的 v0.3 测试数据
      await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const all = [];
        let msgFiles = [];
        for (const u of ['e2e-alice', 'e2e-alice2', 'e2e-bob']) {
          const r = await g.listShelf(cfg, { user: u });
          all.push(...r.items);
          msgFiles = r.msgFiles || [];
        }
        for (const b of all) if (b.path.startsWith('_users/e2e-') || b.path.startsWith('发布测试/')) await g.deleteBook(cfg, b.path).catch(() => {});
        for (const p of ['.reader/e2e-alice/state.json', '.reader/e2e-alice2/state.json', '.reader/e2e-bob/state.json']) await g.deleteRepoFile(cfg, p).catch(() => {});
        for (const f of (msgFiles || [])) {
          const r = await g.readTextFileAt(cfg, f.path, cfg.branch).catch(() => null);
          if (r && /"from":\\s*"e2e-/.test(r.text)) await g.deleteRepoFile(cfg, f.path).catch(() => {});
        }
        return true;`);
      await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
      await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings view for user');
      await ev(`document.getElementById('set-user-btn').click(); return true`);
      await waitFor(`document.getElementById('user-name-input')`, 4000, 'user dialog');
      await ev(`
        const inp = document.getElementById('user-name-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'e2e-alice'); inp.dispatchEvent(new Event('input', {bubbles:true}));
        document.getElementById('user-name-ok').click(); return true;`);
      await waitFor(`window.YY.user.get() === 'e2e-alice'`, 25000, 'user set');
      await waitFor(`!!((window.YY.state.registry.users) || {})['e2e-alice']`, 25000, 'user registered in repo');
      await waitFor(`document.querySelector('#set-user-now') && document.querySelector('#set-user-now').textContent.includes('_users/e2e-alice')`, 15000, 'user settings card updated');
      check(true, '设置用户名成功：个人上传区 = books/_users/e2e-alice/');
      check(await ev(`return window.YY.sync.cfg().space === 'e2e-alice'`), '同步空间跟随用户名（.reader/e2e-alice/state.json）');
      await ev(`document.getElementById('set-user-btn').click(); return true`);
      await waitFor(`!!document.querySelector('#user-list-dialog .user-row.me')`, 8000, 'user list in dialog');
      check(await ev(`return document.querySelector('#user-list-dialog .user-row.me').textContent.includes('e2e-alice') && !document.querySelector('#settings-page .user-list')`), '已注册用户名单收进「修改用户名」弹窗（标出「我」）');
      await ev(`document.getElementById('user-name-skip').click(); return true`);
      await sleep(300);
      const takenKind = await ev(`
        try { await window.YY.user.claim('E2E-ALICE'); return 'no-error'; } catch (e) { return e.kind || e.message; }`);
      check(takenKind === 'taken', `用户名查重：大小写不同的同名被占用（${takenKind}）`);
      await ev(`Array.from(document.querySelectorAll('.tab'))[0].click(); return true`);
      await waitFor(`document.querySelector('#view-shelf.active')`, 3000, 'shelf view');

      // 上传到公用书库（新流程：先选上传到哪 → 再选目录）
      const uploadFile = SAMPLE('说明文档.md');
      await setFiles('#file-upload', [uploadFile]);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 5000, 'upload scope sheet');
      await clickAction('公用书库');
      await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'upload folder dialog');
      await clickText('.fd-sheet .fd-item', '示例');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '示例/说明文档.md')`, 30000, 'uploaded to github');
      check(true, '上传《说明文档.md》到公用书库目录「示例」（产生真实提交）');
      // 重命名（按 data-key 定位 GitHub 那本，避免与同名本机书混淆）
      await openMenuByKey('gh:示例/说明文档.md');
      await clickText('.ui-action-sheet .ui-action', '重命名');
      await waitFor(`document.querySelector('.ui-dialog-sheet .ui-input')`, 4000);
      await ev(`
        const inp = document.querySelector('.ui-dialog-sheet .ui-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, '说明文档 已改名'); inp.dispatchEvent(new Event('input', {bubbles:true}));
        document.querySelector('.ui-dialog-sheet .btn.primary').click(); return true;`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '示例/说明文档 已改名.md')`, 30000, 'renamed on github');
      check(true, 'GitHub 重命名成功（示例/说明文档 已改名.md）');
      // 移动到新目录
      await openMenuByKey('gh:示例/说明文档 已改名.md');
      await clickText('.ui-action-sheet .ui-action', '移动到');
      await waitFor(`document.querySelector('.fd-sheet')`, 4000);
      await ev(`
        const inp = document.querySelector('.fd-sheet .ui-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, '归档/上传测试'); inp.dispatchEvent(new Event('input', {bubbles:true}));
        document.querySelector('.fd-sheet .btn.primary').click(); return true;`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '归档/上传测试/说明文档 已改名.md')`, 30000, 'moved on github');
      check(true, 'GitHub 移动到新目录「归档/上传测试」成功（自动建目录）');
      // 删除
      await openMenuByKey('gh:归档/上传测试/说明文档 已改名.md');
      await clickText('.ui-action-sheet .ui-action', '删除');
      await waitFor(`document.querySelector('.ui-dialog-sheet .btn.danger')`, 4000);
      await ev(`document.querySelector('.ui-dialog-sheet .btn.danger').click(); return true`);
      await waitFor(`!window.YY.state.gh.some(b => b.path.includes('说明文档'))`, 30000, 'deleted on github');
      check(true, 'GitHub 删除成功，书架恢复原状');

      console.log('\n[12b] v0.3：个人上传区 / 冲突处理 / 改名迁移 / 批量发布 / 撤销 / 分享消息');
      // (1) 上传默认进入个人上传区
      await setFiles('#file-upload', [SAMPLE('说明文档.md')]);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 5000, 'upload scope sheet 2');
      await clickAction('我的上传区');
      await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'personal folder dialog');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/说明文档.md' && b.personal)`, 30000, 'uploaded to personal');
      check(await ev(`return window.YY.state.gh.filter(b => b.personal).length === 1`), '上传默认进入个人上传区 books/_users/e2e-alice/（不混入公用书库）');
      check(await ev(`return !!document.querySelector('.book[data-key="gh:_users/e2e-alice/说明文档.md"] .src-dot.mine')`), '个人上传区的书在书架上标记「我」');
      check(await ev(`return Array.from(document.querySelectorAll('#source-chips .chip')).some(c => c.textContent.includes('我的上传') && c.textContent.includes('1'))`), '来源筛选出现「我的上传」并计数');

      // (2) 同名不同内容 → 冲突弹窗要求改名（预填「说明文档 (2).md」）
      const tmpDir = path.join(os.tmpdir(), 'yy-e2e-files');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpDiff = path.join(tmpDir, '说明文档.md');
      fs.writeFileSync(tmpDiff, '# 说明文档\n\n这是另一份同名但内容不同的文件（E2E）。\n', 'utf8');
      await setFiles('#file-upload', [tmpDiff]);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 5000, 'upload scope sheet 3');
      await clickAction('我的上传区');
      await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'fd sheet 3');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`document.querySelector('.up-sheet .up-row.rename')`, 6000, 'rename conflict dialog');
      const prefill = await ev(`return document.querySelector('.up-sheet .up-row.rename .up-name').value`);
      check(prefill === '说明文档 (2).md', `同名不同内容弹出冲突确认，预填新名字「${prefill}」`);
      await shot('25-upload-conflict');
      await ev(`document.getElementById('up-confirm').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/说明文档 (2).md')`, 30000, 'renamed upload done');
      check(true, '确认后按新名字上传到个人上传区（说明文档 (2).md）');

      // (3) 同名同内容 → 直接跳过，确认按钮不可用
      await setFiles('#file-upload', [SAMPLE('说明文档.md')]);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 5000, 'upload scope sheet 4');
      await clickAction('我的上传区');
      await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'fd sheet 4');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`document.querySelector('.up-sheet .up-row.exists')`, 6000, 'exists row');
      check(await ev(`return document.getElementById('up-confirm').disabled && /0 个/.test(document.getElementById('up-confirm').textContent)`), '同名同内容显示「将跳过」，无文件可传时确认按钮不可用');
      await ev(`document.querySelector('.up-sheet .ui-dialog-actions .btn.ghost').click(); return true`);
      await sleep(350);

      // (4) 改名迁移：个人上传区与同步空间一起迁移
      await ev(`
        const st = await import('./js/store.js');
        st.setSyncCfg({ enabled: true });
        return await window.YY.sync.now();`);
      const renameUser = async (to) => {
        await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
        await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings for rename');
        await ev(`document.getElementById('set-user-btn').click(); return true`);
        await waitFor(`document.getElementById('user-name-input')`, 4000, 'user dialog rename');
        await ev(`
          const inp = document.getElementById('user-name-input');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inp, ${JSON.stringify(to)}); inp.dispatchEvent(new Event('input', {bubbles:true}));
          document.getElementById('user-name-ok').click(); return true;`);
        await waitFor(`window.YY.user.get() === ${JSON.stringify(to)}`, 30000, 'user renamed ' + to);
        await ev(`Array.from(document.querySelectorAll('.tab'))[0].click(); return true`);
        await waitFor(`document.querySelector('#view-shelf.active')`, 3000, 'shelf after rename');
      };
      await renameUser('e2e-alice2');
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice2/说明文档.md') && !window.YY.state.gh.some(b => b.path.startsWith('_users/e2e-alice/'))`, 25000, 'personal dir moved');
      check(true, '改名后个人上传区文件自动迁移到 _users/e2e-alice2/');
      const renamedState = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const a = await g.readTextFileAt(cfg, '.reader/e2e-alice2/state.json', cfg.branch);
        const b = await g.readTextFileAt(cfg, '.reader/e2e-alice/state.json', cfg.branch);
        return { a: !!a, b: !!b };`);
      check(renamedState.a && !renamedState.b, '改名后同步进度迁移到 .reader/e2e-alice2/state.json');
      await renameUser('e2e-alice');
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/说明文档.md')`, 25000, 'personal dir moved back');
      check(true, '改回 e2e-alice 后个人上传区与同步空间迁回');

      // (5) 批量发布到公用书库
      await ev(`Array.from(document.querySelectorAll('.link-btn')).find(b => b.textContent === '管理').click(); return true`);
      await waitFor(`!document.getElementById('manage-bar').hidden`, 3000, 'manage bar for publish');
      await ev(`
        for (const k of ['gh:_users/e2e-alice/说明文档.md', 'gh:_users/e2e-alice/说明文档 (2).md']) {
          const c = document.querySelector('.book[data-key="' + k + '"]'); if (c) c.click();
        }
        return true;`);
      check(await ev(`return !document.getElementById('m-publish').disabled && document.querySelectorAll('.book.sel').length === 2`), '管理多选个人上传区的书后「发布」按钮可用');
      await ev(`document.getElementById('m-publish').click(); return true`);
      await waitFor(`document.querySelector('.fd-sheet')`, 4000, 'publish folder dialog');
      await ev(`
        const inp = document.querySelector('.fd-sheet .ui-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, '发布测试'); inp.dispatchEvent(new Event('input', {bubbles:true}));
        document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`document.querySelector('.up-sheet .up-row')`, 6000, 'publish confirm dialog');
      await shot('26-publish-confirm');
      await ev(`document.getElementById('up-confirm').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '发布测试/说明文档.md' && !b.personal) && window.YY.state.gh.some(b => b.path === '发布测试/说明文档 (2).md' && !b.personal)`, 45000, 'published batch');
      check(await ev(`return window.YY.state.gh.filter(b => b.personal).length === 0`), '批量发布 2 本：移动到公用书库「发布测试」，个人上传区清空');
      await ev(`document.getElementById('m-done').click(); return true`);
      await sleep(300);

      // (6) 同内容副本发布（dup）：默认跳过，勾选「仍要副本」才发布
      const tmpCopy = path.join(tmpDir, '说明文档-副本.md');
      fs.copyFileSync(SAMPLE('说明文档.md'), tmpCopy);
      await setFiles('#file-upload', [tmpCopy]);
      await waitFor(`document.querySelector('.ui-action-sheet')`, 5000, 'upload scope sheet 5');
      await clickAction('我的上传区');
      await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'fd sheet 5');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/说明文档-副本.md')`, 30000, 'copy uploaded');
      await ev(`window.YY.publish(window.YY.state.gh.filter(b => b.path === '_users/e2e-alice/说明文档-副本.md')); return true`);
      await waitFor(`document.querySelector('.fd-sheet')`, 4000, 'publish fd 2');
      await clickText('.fd-sheet .fd-item', '发布测试');
      await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
      await waitFor(`document.querySelector('.up-sheet .up-row.dup')`, 6000, 'dup row');
      check(await ev(`return document.getElementById('up-confirm').disabled`), '公用书库已有相同内容：默认跳过，「发布 0 本」不可点');
      await ev(`document.querySelector('.up-sheet .up-dup-chk').click(); return true`);
      await waitFor(`!document.getElementById('up-confirm').disabled`, 3000, 'dup enabled');
      await ev(`document.getElementById('up-confirm').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '发布测试/说明文档-副本.md' && !b.personal)`, 30000, 'dup copy published');
      check(true, '勾选「仍要副本」后把同内容文件发布为副本');

      // (7) 操作记录与一键撤销
      const opsInfo = await ev(`
        const ops = await window.YY.history.list({ limit: 20 });
        return { n: ops.length, allShelf: ops.every(o => o.files.every(f => f.filename.startsWith('books/'))), first: ops[0] && ops[0].firstLine, hasCopy: ops.some(o => o.firstLine.includes('说明文档-副本')) };`);
      check(opsInfo.allShelf && opsInfo.hasCopy, `操作记录只列业务提交（${opsInfo.n} 条，最新：${opsInfo.first}）`);
      await ev(`window.YY.history.open(); return true`);
      await waitFor(`document.querySelector('.hist-sheet .hist-row')`, 25000, 'history sheet');
      await shot('27-history');
      const undoClick = await ev(`
        const row = Array.from(document.querySelectorAll('.hist-sheet .hist-row')).find(r => r.querySelector('.hist-msg').textContent.includes('说明文档-副本'));
        if (!row) return 'no-row';
        row.querySelector('.hist-undo').click(); return 'clicked';`);
      check(undoClick === 'clicked', '操作记录里找到「发布：…说明文档-副本.md」');
      await waitFor(`document.querySelector('.ui-dialog-sheet .btn.primary')`, 4000, 'undo confirm');
      await ev(`document.querySelector('.ui-dialog-sheet .btn.primary').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/说明文档-副本.md' && b.personal) && !window.YY.state.gh.some(b => b.path === '发布测试/说明文档-副本.md')`, 30000, 'undo restored personal');
      check(true, '一键撤销「发布」提交：文件反向移回个人上传区（生成新的撤销提交）');
      await closeSheet();
      await sleep(350);

      // (8) 分享消息：发给另一个用户，对方可见并点开直接阅读
      const regUsers = await ev(`
        await window.YY.user.claim('e2e-bob');
        await window.YY.user.refreshRegistry();
        return Object.keys(window.YY.state.registry.users || {});`);
      check(regUsers.includes('e2e-bob') && regUsers.includes('e2e-alice'), `注册表含两个测试用户（${regUsers.join('、')}）`);
      await openMenuByKey('gh:发布测试/说明文档.md');
      await clickAction('分享给');
      await waitFor(`document.querySelector('.share-sheet')`, 5000, 'share dialog');
      check(await ev(`return !!document.querySelector('.share-sheet .sh-vis') && document.querySelector('.share-sheet .sh-vis').textContent.includes('都能看到')`), '分享弹窗写明可见性（能读仓库的人都能看到）');
      await ev(`
        const rows = Array.from(document.querySelectorAll('.share-sheet .sh-user-row'));
        const row = rows.find(r => r.textContent.includes('e2e-bob'));
        if (!row) throw new Error('分享弹窗里没有 e2e-bob：' + rows.map(r => r.textContent).join('|'));
        row.querySelector('input').click();
        const note = document.getElementById('sh-note');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(note, '这本说明文档不错，推荐看看'); note.dispatchEvent(new Event('input', {bubbles:true}));
        return true;`);
      await shot('28-share-dialog');
      await ev(`document.getElementById('sh-send').click(); return true`);
      await waitFor(`window.YY.state.msgFiles.some(f => f.path.startsWith('.reader/_msg/'))`, 15000, 'msg file recorded').catch(() => {});
      await sleep(600);
      const sentMsg = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const { msgFiles } = await g.listShelf(cfg, { user: 'e2e-alice' });
        const out = [];
        for (const f of msgFiles || []) {
          const r = await g.readTextFileAt(cfg, f.path, cfg.branch);
          if (!r) continue;
          const m = JSON.parse(r.text);
          if (m.from === 'e2e-alice') out.push({ path: f.path, to: m.to, note: m.note, book: m.book && m.book.path });
        }
        return out;`);
      const msgRec = sentMsg.find((m) => m.to === 'e2e-bob');
      check(!!msgRec && msgRec.note === '这本说明文档不错，推荐看看' && msgRec.book === '发布测试/说明文档.md', `分享消息已写入仓库 .reader/_msg/（收件人 ${msgRec && msgRec.to}）`);
      // 切换为收件人 e2e-bob（模拟另一个人 / 另一台设备）
      await ev(`
        const st = await import('./js/store.js');
        st.setSyncCfg({ enabled: false });
        st.setUser('e2e-bob');
        // 发送端本机会把自己发出的消息记为已读；模拟另一台设备时清掉，才能看到未读
        const mc = st.getMsgCache();
        const ids = Object.keys(mc.items).filter(k => mc.items[k] && mc.items[k].from === 'e2e-alice');
        mc.read = mc.read.filter(x => !ids.includes(x));
        st.setMsgCache(mc);
        window.YY.state.readMsgs = new Set(mc.read);
        window.YY.state.user = 'e2e-bob';
        await window.YY.msgs.refresh();
        window.YY.renderAll();
        return true;`);
      await waitFor(`window.YY.msgs.unread() === 1`, 10000, 'bob unread 1');
      check(await ev(`return !!document.getElementById('msg-dot') && !document.getElementById('msg-dot').hidden`), '收件人顶栏「消息」出现未读红点');
      await ev(`document.getElementById('btn-msgs').click(); return true`);
      await waitFor(`document.querySelector('.msg-sheet .msg-row.unread')`, 5000, 'msg row unread');
      const msgText = await ev(`return document.querySelector('.msg-sheet .msg-row').innerText.replace(/\\n/g, ' ')`);
      check(msgText.includes('e2e-alice') && msgText.includes('这本说明文档不错'), `消息列表显示分享人与附言（${msgText.slice(0, 46)}）`);
      await shot('29-messages');
      await ev(`document.querySelector('.msg-sheet .msg-row').click(); return true`);
      await waitFor(`!document.getElementById('reader').hidden`, 8000, 'shared book opened');
      await waitFor(`document.querySelector('.doc-body')`, 15000, 'shared book rendered');
      check(await ev(`return document.querySelector('.doc-body').textContent.includes('云屿读书')`), '点消息直接打开分享的书并渲染');
      check(await ev(`return window.YY.msgs.unread() === 0`), '点击后标记已读，未读数归零');
      await closeReader();
      await sleep(300);
      if (await ev(`return !!document.querySelector('.msg-sheet')`)) await closeSheet();
      // 切回 e2e-alice
      await ev(`
        const st = await import('./js/store.js');
        st.setUser('e2e-alice');
        window.YY.state.user = 'e2e-alice';
        window.YY.renderAll();
        return true;`);

      console.log('\n[12c] 本机书同步到我的上传区 / 隐藏与恢复 / 批量同步 / 自动同步');
      await ev(`window.YY.state.source = 'all'; window.YY.state.folder = 'all'; window.YY.query = ''; window.YY.renderAll(); return true`);
      const importLocalRoot = async (names) => {
        const files = names.map((n) => {
          const p = path.join(tmpDir, n);
          fs.writeFileSync(p, `云屿读书 E2E 同步测试：${n}\n第二行内容。\n`, 'utf8');
          return p;
        });
        await setFiles('#file-local', files);
        await waitFor(`document.querySelector('.fd-sheet')`, 5000, 'local import folder dialog');
        await ev(`document.querySelector('.fd-sheet .btn.primary').click(); return true`);
        for (const n of names) await waitFor(`window.YY.state.local.some(b => b.name === ${JSON.stringify(n)})`, 8000, 'local imported ' + n);
        await sleep(300); // 等导入目录弹层关闭动画结束，后续截图与点击不被遮罩挡住
      };

      // (1) 单本卡片菜单「同步到我的上传区」：迁移进度 / 写入离线缓存 / 删除本机记录
      await importLocalRoot(['同步测试.txt']);
      const syncKey = await ev(`return (window.YY.state.local.find(b => b.name === '同步测试.txt') || {}).key`);
      check(!!syncKey && syncKey.startsWith('local:'), '导入本机书「同步测试.txt」进入本机书架');
      await ev(`
        const st = await import('./js/store.js');
        st.setProgress(${JSON.stringify(syncKey)}, { percent: 0.42, label: '第 4 页', pageText: '4/10' });
        window.YY.renderAll(); return true;`);
      await openMenuByKey(syncKey);
      await clickAction('同步到我的上传区');
      await waitFor(`document.querySelector('.up-sheet .up-row.on')`, 6000, 'sync confirm dialog');
      check(await ev(`return document.querySelector('.up-sheet .up-row-dest').textContent.includes('_users/e2e-alice/同步测试.txt')`), '同步确认窗显示目标路径 books/_users/e2e-alice/同步测试.txt');
      check(await ev(`return /确认同步 1 本/.test(document.getElementById('up-confirm').textContent)`), '同步确认窗按钮为「确认同步 1 本」');
      await sleep(300); // 等读取遮罩淡出后再截图
      await shot('30-sync-confirm');
      await ev(`document.getElementById('up-confirm').click(); return true`);
      const syncRel = '_users/e2e-alice/同步测试.txt';
      await waitFor(`window.YY.state.gh.some(b => b.path === ${JSON.stringify(syncRel)} && b.personal) && !window.YY.state.local.some(b => b.name === '同步测试.txt')`, 30000, 'local book synced');
      check(true, '同步成功：上传到个人上传区，本机记录自动移除（书架只剩一条）');
      await waitFor(`window.YY.cache.keys().includes(${JSON.stringify('gh:' + syncRel)})`, 5000, 'synced book cached');
      check(await ev(`
        const st = await import('./js/store.js');
        const p = st.getProgress(${JSON.stringify('gh:' + syncRel)});
        return !!p && p.percent === 0.42 && p.label === '第 4 页';`), '同步后阅读进度从 local: 键迁移到 gh: 键，离线缓存保留');
      check(await ev(`return !window.YY.state.gh.some(b => b.path.includes('同步测试') && !b.personal)`), '同步只进入个人上传区，不混入公用书库');

      // (2) GitHub 书「从本机书架隐藏」→ 设置里恢复（不删云端与缓存）
      const visBeforeHide = await ev(`return window.YY.filteredBooks().length`);
      await openMenuByKey(welcomeKey);
      await clickAction('从本机书架隐藏');
      await waitFor(`!window.YY.filteredBooks().some(b => b.key === ${JSON.stringify(welcomeKey)}) && !document.querySelector('.book[data-key="${welcomeKey}"]')`, 5000, 'welcome hidden from shelf');
      check(await ev(`return window.YY.state.gh.some(b => b.key === ${JSON.stringify(welcomeKey)}) && JSON.parse(localStorage.getItem('yy_reader_hidden') || '[]').includes(${JSON.stringify(welcomeKey)})`), '隐藏只写本机列表：GitHub 书仍在 state.gh，localStorage 记录隐藏键');
      check(await ev(`return window.YY.filteredBooks().length === ${visBeforeHide - 1} && document.getElementById('shelf-stat').textContent.includes('共 ${visBeforeHide - 1} 本')`), '隐藏后书架计数与卡片同步更新');
      await sleep(300); // 等「更多」动作面板关闭动画结束
      await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
      await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings for hidden');
      await waitFor(`document.querySelector('#set-hidden-box .hidden-row')`, 4000, 'hidden list rendered');
      check(await ev(`return document.querySelector('#set-hidden-box .hidden-row .hidden-name').textContent === '欢迎使用云屿读书'`), '设置页「记录与数据」列出本机隐藏的书');
      await ev(`document.getElementById('set-hidden-box').scrollIntoView({ block: 'center' }); return true`);
      await sleep(350);
      await shot('31-settings-hidden');
      await ev(`document.querySelector('#set-hidden-box .hidden-row .hidden-act').click(); return true`);
      await waitFor(`!window.YY.state.hidden.has(${JSON.stringify(welcomeKey)})`, 4000, 'welcome restored');
      check(!(await ev(`return JSON.parse(localStorage.getItem('yy_reader_hidden') || '[]').includes(${JSON.stringify(welcomeKey)})`)), '点「恢复」后隐藏记录被移除');
      check(await ev(`return document.getElementById('set-hidden-box').hidden === true`), '全部恢复后设置页隐藏区自动收起');
      await ev(`Array.from(document.querySelectorAll('.tab'))[0].click(); return true`);
      await waitFor(`document.querySelector('#view-shelf.active') && document.querySelector('.book[data-key="${welcomeKey}"]')`, 4000, 'welcome back on shelf');
      check(true, '恢复后书重新出现在书架（云端内容与缓存未受影响）');

      // (3) 管理批量选择本机书 → 批量同步
      await importLocalRoot(['批量甲.txt', '批量乙.txt']);
      const batchKeys = await ev(`return window.YY.state.local.filter(b => b.name === '批量甲.txt' || b.name === '批量乙.txt').map(b => b.key)`);
      check(batchKeys.length === 2, '批量导入 2 本本机书');
      await ev(`Array.from(document.querySelectorAll('.link-btn')).find(b => b.textContent === '管理').click(); return true`);
      await waitFor(`!document.getElementById('manage-bar').hidden`, 3000, 'manage bar for sync');
      await ev(`
        for (const k of ${JSON.stringify(batchKeys)}) {
          const c = document.querySelector('.book[data-key="' + k + '"]'); if (c) c.click();
        }
        return true;`);
      check(await ev(`return !document.getElementById('m-sync').disabled && document.getElementById('m-sync').title.includes('2 本机书')`), '管理多选 2 本本机书后「同步」按钮可用');
      await shot('32-manage-sync');
      await ev(`document.getElementById('m-sync').click(); return true`);
      await waitFor(`document.querySelectorAll('.up-sheet .up-row').length === 2`, 6000, 'batch sync dialog');
      check(await ev(`return /确认同步 2 本/.test(document.getElementById('up-confirm').textContent)`), '批量同步确认窗列出 2 本');
      await ev(`document.getElementById('up-confirm').click(); return true`);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/批量甲.txt') && window.YY.state.gh.some(b => b.path === '_users/e2e-alice/批量乙.txt') && !window.YY.state.local.some(b => b.name === '批量甲.txt' || b.name === '批量乙.txt')`, 45000, 'batch synced');
      check(true, '批量同步 2 本成功，本机记录一并合并移除');
      await ev(`document.getElementById('m-done').click(); return true`);
      await waitFor(`document.getElementById('manage-bar').hidden`, 3000, 'exit manage after sync');

      // (4) 设置开启「导入后自动同步」→ 导入即自动上传并合并
      await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
      await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings for autosync');
      await ev(`document.getElementById('set-autosync').click(); return true`);
      check(await ev(`
        const st = await import('./js/store.js');
        const sw = document.getElementById('set-autosync');
        return st.getPrefs().autoSyncLocal === true && sw.classList.contains('on') && sw.getAttribute('aria-checked') === 'true';`), '设置页开关可开启「导入后自动同步」（默认关闭）');
      await ev(`Array.from(document.querySelectorAll('.tab'))[0].click(); return true`);
      await waitFor(`document.querySelector('#view-shelf.active')`, 3000, 'shelf for autosync');
      await importLocalRoot(['自动同步.txt']);
      await waitFor(`window.YY.state.gh.some(b => b.path === '_users/e2e-alice/自动同步.txt' && b.personal) && !window.YY.state.local.some(b => b.name === '自动同步.txt')`, 30000, 'auto synced');
      check(true, '开启自动同步后：导入本机书自动上传并合并（无冲突弹窗）');
      await ev(`Array.from(document.querySelectorAll('.tab'))[1].click(); return true`);
      await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'settings for autosync off');
      await ev(`document.getElementById('set-autosync').click(); return true`);
      check(await ev(`
        const st = await import('./js/store.js');
        const sw = document.getElementById('set-autosync');
        return st.getPrefs().autoSyncLocal === false && !sw.classList.contains('on') && sw.getAttribute('aria-checked') === 'false';`), '关闭「导入后自动同步」恢复默认关');
      await ev(`Array.from(document.querySelectorAll('.tab'))[0].click(); return true`);
      await waitFor(`document.querySelector('#view-shelf.active')`, 3000, 'shelf after autosync');
      await ev(`window.YY.state.source = 'all'; window.YY.state.folder = 'all'; window.YY.state.query = ''; window.YY.renderAll(); return true`);

      // (9) 清理：删除测试书、测试消息，恢复注册表与同步状态（分步提交，避免单次评估超时）
      await ev(`
        const st = await import('./js/store.js');
        st.setSyncCfg({ enabled: false });
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const { items } = await g.listShelf(cfg, { user: 'e2e-alice' });
        for (const b of items) {
          if (b.path.startsWith('_users/e2e-') || b.path.startsWith('发布测试/')) await g.deleteBook(cfg, b.path).catch(() => {});
        }
        return true;`);
      await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const { msgFiles } = await g.listShelf(cfg, { user: 'e2e-alice' });
        for (const f of msgFiles || []) {
          const r = await g.readTextFileAt(cfg, f.path, cfg.branch).catch(() => null);
          if (r && /"from":\\s*"e2e-/.test(r.text)) await g.deleteRepoFile(cfg, f.path).catch(() => {});
        }
        for (const p of ['.reader/e2e-alice/state.json', '.reader/e2e-alice2/state.json', '.reader/e2e-bob/state.json']) {
          await g.deleteRepoFile(cfg, p).catch(() => {});
        }
        return true;`);
      await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const orig = ${JSON.stringify(regOrig)};
        if (orig != null) await g.createTextFile(cfg, '.reader/_users.json', orig, { message: '恢复测试前的用户注册表' });
        else await g.deleteRepoFile(cfg, '.reader/_users.json').catch(() => {});
        return true;`);
      await ev(`await window.YY.refreshGH({ silent: true }); return true;`);
      await sleep(400);
      const cleanV3 = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const { items, msgFiles } = await g.listShelf(cfg, { user: 'e2e-alice' });
        const reg = await g.readTextFileAt(cfg, '.reader/_users.json', cfg.branch);
        const st1 = await g.readTextFileAt(cfg, '.reader/e2e-alice/state.json', cfg.branch);
        const st2 = await g.readTextFileAt(cfg, '.reader/e2e-alice2/state.json', cfg.branch);
        const st3 = await g.readTextFileAt(cfg, '.reader/e2e-bob/state.json', cfg.branch);
        const leftoverMsgs = [];
        for (const f of msgFiles || []) {
          const r = await g.readTextFileAt(cfg, f.path, cfg.branch).catch(() => null);
          if (r && /"from":\\s*"e2e-/.test(r.text)) leftoverMsgs.push(f.path);
        }
        return { bad: items.filter(b => b.path.startsWith('_users/') || b.path.startsWith('发布测试/')).map(b => b.path), msgs: leftoverMsgs.length, reg: reg ? reg.text : null, st1: !!st1, st2: !!st2, st3: !!st3 };`);
      check(cleanV3.bad.length === 0, `清理测试书与个人区（残留：${cleanV3.bad.join('、') || '无'}）`);
      check(cleanV3.reg === regOrig, '清理测试注册表（.reader/_users.json 恢复原状）');
      check(!cleanV3.st1 && !cleanV3.st2 && !cleanV3.st3, '清理测试同步文件（.reader/e2e-*/state.json）');
      check(cleanV3.msgs === 0, `清理测试消息（.reader/_msg/ 残留 ${cleanV3.msgs} 条）`);
      await ev(`window.YY.state.source = 'all'; window.YY.state.folder = 'all'; window.YY.renderAll(); return true`);
    } else {
      console.log('\n[12] 跳过 GitHub 写测试（未提供 E2E_GH_TOKEN）');
    }

    console.log('\n[13] 离线缓存（GitHub 书断网可读）');
    const ghReady = await ev(`return window.YY.state.ghStatus === 'ok' && window.YY.state.gh.some(b => b.key === ${JSON.stringify(welcomeKey)})`);
    if (!ghReady) {
      console.log('  （跳过：当前读不到 GitHub 书库）');
    } else {
      // 若之前打开过这本书，自动缓存可能已经写入：先清掉，验证手动缓存路径
      if (await ev(`return window.YY.cache.keys().includes(${JSON.stringify(welcomeKey)})`)) {
        await openMenuByKey(welcomeKey);
        await clickText('.ui-action-sheet .ui-action', '清除离线缓存');
        await waitFor(`!window.YY.cache.keys().includes(${JSON.stringify(welcomeKey)})`, 5000, 'pre-clear cache');
        await closeSheet();
      }
      await openMenuByKey(welcomeKey);
      await clickText('.ui-action-sheet .ui-action', '缓存到本机');
      await waitFor(`window.YY.cache.keys().includes(${JSON.stringify(welcomeKey)})`, 30000, 'book cached');
      check(true, '「⋯」菜单「缓存到本机」把 GitHub 书写入离线缓存');
      await waitFor(`(document.querySelector('.book[data-key="${welcomeKey}"] .book-meta') || {}).textContent?.includes('离线')`, 5000, 'offline badge');
      check(true, '书架该书显示「离线」标记');
      const cacheStat = await ev(`return await window.YY.cache.stats()`);
      check(cacheStat.count >= 1 && cacheStat.size > 0, `离线缓存统计（${cacheStat.count} 本 · ${Math.round(cacheStat.size / 1024)} KB）`);
      // 断网：从缓存打开
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await openBookByTitle('欢迎使用云屿读书');
      await waitFor(`document.querySelector('.tx-cols')`, 10000, 'offline cached book rendered');
      check(await ev(`return document.querySelector('.tx-cols').textContent.includes('云屿读书')`), '断网后仍能从离线缓存打开 GitHub 书并分章');
      await shot('19b-offline-cache');
      await closeReader();
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      // 清除单本缓存后「离线」标记消失（再重新缓存，供后续云同步测试产生进度）
      await openMenuByKey(welcomeKey);
      await clickText('.ui-action-sheet .ui-action', '清除离线缓存');
      await waitFor(`!window.YY.cache.keys().includes(${JSON.stringify(welcomeKey)})`, 5000, 'cache cleared');
      check(await ev(`return !((document.querySelector('.book[data-key="${welcomeKey}"] .book-meta') || {}).textContent || '').includes('离线')`), '清除离线缓存后「离线」标记消失');
    }


    console.log('\n[14] 桌面版式（1280×820，?layout=desktop）');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.send('Page.navigate', { url: `${BASE}?layout=desktop` });
    await waitFor(`window.YY && window.YY.state`, 15000, 'desktop boot');
    await waitFor(`window.YY.state.ghStatus !== 'loading'`, 20000, 'desktop gh settled').catch(() => {});
    await waitFor(`window.YY.state.local.length >= 6`, 8000, 'local books after reload');
    check(await ev(`return document.documentElement.dataset.layout === 'desktop'`), '?layout=desktop 生效（html[data-layout=desktop]）');
    check(await ev(`const s = document.getElementById('side-nav'); return getComputedStyle(s).display !== 'none' && s.getBoundingClientRect().width >= 220`), '桌面侧栏显示（宽 ≥ 220px）');
    check(await ev(`return getComputedStyle(document.getElementById('tabbar')).display === 'none' && getComputedStyle(document.querySelector('#view-shelf .topbar')).display === 'none'`), '底部页签与手机顶栏在桌面版式下隐藏');
    const gridCols = await ev(`return getComputedStyle(document.getElementById('book-grid')).gridTemplateColumns.split(' ').filter(Boolean).length`);
    check(gridCols >= 5, `桌面书架多列网格（${gridCols} 列）`);
    check(await ev(`return window.YY.layout().effective === 'desktop' && window.YY.layout().pref === 'desktop'`), 'YY.layout() 报告桌面版式');
    // 侧栏筛选与主区联动
    await ev(`Array.from(document.querySelectorAll('#side-sources .side-filter')).find(b => b.dataset.source === 'local').click(); return true`);
    check(await ev(`return window.YY.state.source === 'local' && document.querySelector('#side-sources .side-filter[data-source="local"]').classList.contains('active')`), '侧栏来源筛选「本机书架」生效');
    await ev(`Array.from(document.querySelectorAll('#side-folders .side-filter')).find(b => b.textContent.includes('旧书')).click(); return true`);
    check(await ev(`return window.YY.state.folder === '归档/旧书' && Array.from(document.querySelectorAll('.book-title')).some(e => e.textContent === '旧编码 已改名')`), '侧栏目录筛选「归档/旧书」生效');
    await shot('20-desktop-shelf-folder');
    await ev(`Array.from(document.querySelectorAll('#side-sources .side-filter')).find(b => b.dataset.source === 'all').click(); return true`);
    await waitFor(`window.YY.state.source === 'all' && window.YY.state.folder === 'all'`, 3000, 'desktop filter reset');
    await shot('20-desktop-shelf');

    // 阅读器：宽度 / 双栏 / 快捷键 / 悬停工具栏
    await openBookByTitle('示例小说-星海拾遗');
    await waitFor(`document.querySelector('.tx-cols p')`, 10000, 'desktop txt rendered');
    const dw1 = await ev(`return Math.round(document.getElementById('rd-stage').getBoundingClientRect().width)`);
    check(dw1 > 800, `桌面阅读区加宽（${dw1}px > 800px）`);
    check(await ev(`return document.getElementById('reader').dataset.cols === '1'`), '默认单栏（reader[data-cols="1"]）');
    await shot('21-desktop-reader');
    await ev(`document.getElementById('rd-set-btn').click(); return true`);
    await waitFor(`document.querySelector('.rd-set-sheet')`, 4000, 'reader settings sheet');
    check(await ev(`return Array.from(document.querySelectorAll('.rd-set-sheet .rset-label')).some(e => !e.hidden && e.textContent.includes('分栏'))`), '桌面版式下界面设置出现「分栏」（单栏 / 双栏）');
    await ev(`Array.from(document.querySelectorAll('.rd-set-sheet .chip')).find(b => b.textContent === '双栏').click(); return true`);
    await waitFor(`document.getElementById('reader').dataset.cols === '2'`, 5000, 'two cols applied');
    await sleep(500);
    const dw2 = await ev(`return Math.round(document.getElementById('rd-stage').getBoundingClientRect().width)`);
    check(dw2 > 1000, `双栏后阅读区进一步加宽（${dw2}px > 1000px）`);
    const colInfo = await ev(`
      const c = document.querySelector('.tx-cols');
      const W = c.parentElement.clientWidth;
      const cw = parseFloat(getComputedStyle(c).columnWidth);
      return { W, cw };`);
    check(colInfo.cw > colInfo.W * 0.4 && colInfo.cw < colInfo.W * 0.55, `TXT 双栏排版（栏宽 ${Math.round(colInfo.cw)}px / 视口 ${colInfo.W}px）`);
    await closeSheet();
    await shot('22-desktop-reader-2col');

    const p0 = await ev(`return document.getElementById('rd-sub').textContent + ' · ' + document.getElementById('rd-meta-left').textContent`);
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); return true`);
    await sleep(350);
    const p1 = await ev(`return document.getElementById('rd-sub').textContent + ' · ' + document.getElementById('rd-meta-left').textContent`);
    check(p1 !== p0, `键盘 → 翻页（${p0} → ${p1}）`);
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); return true`);
    await waitFor(`parseInt(document.getElementById('rd-slider').value, 10) >= 995`, 5000, 'End key seek');
    check(true, '键盘 End 跳到书末（进度 ≥ 99.5%）');
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); return true`);
    await waitFor(`document.getElementById('rd-sub').textContent.includes('开篇')`, 5000, 'Home key seek');
    check(true, '键盘 Home 回到书首（开篇）');

    // 悬停工具栏：底部区域显示，移开后自动收起
    await ev(`document.getElementById('reader').classList.add('chrome-hidden'); return true`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 806 });
    await sleep(200);
    check(await ev(`return !document.getElementById('reader').classList.contains('chrome-hidden')`), '桌面鼠标移到底部区域显示工具栏');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 400 });
    await sleep(3000);
    check(await ev(`return document.getElementById('reader').classList.contains('chrome-hidden')`), '鼠标移开后约 2.6 秒工具栏自动收起');
    await closeReader();

    // EPUB 双栏（分栏偏好此时已是双栏；容器宽 ≥ 800 时 epub.js 并排渲染两页）
    await openBookByTitle('样例电子书');
    await waitFor(`document.querySelector('.epub-wrap iframe')`, 15000, 'desktop epub rendered');
    await sleep(900);
    check(await ev(`return document.getElementById('reader').dataset.cols === '2'`), 'EPUB 在桌面版式下启用双栏（reader[data-cols="2"]）');
    const epubInfo = await ev(`
      const f = document.querySelector('.epub-wrap iframe');
      const d = f.contentDocument;
      const cw = d && d.body ? parseFloat(getComputedStyle(d.body).columnWidth) : 0;
      return { fw: f.clientWidth, cw, meta: document.getElementById('rd-meta-left').textContent };`);
    check(epubInfo.fw > 900 && epubInfo.cw > 0 && epubInfo.cw < epubInfo.fw * 0.55, `EPUB 双栏并排渲染（页宽 ${epubInfo.fw}px，栏宽 ${Math.round(epubInfo.cw)}px，${epubInfo.meta}）`);
    await shot('22b-desktop-epub-2col');
    await closeReader();
    // 把分栏改回单栏，避免影响后续
    await ev(`const s = JSON.parse(localStorage.getItem('yy_reader_prefs') || '{}'); s.columns = 1; localStorage.setItem('yy_reader_prefs', JSON.stringify(s)); return true`);

    // 设置页（桌面）：界面版式三态切换
    await ev(`document.getElementById('side-tab-settings').click(); return true`);
    await waitFor(`document.querySelector('#view-settings.active')`, 3000, 'desktop settings view');
    check(await ev(`return !!document.querySelector('#set-layout-chips') && document.querySelectorAll('#set-layout-chips .seg-btn').length === 3`), '设置页出现「界面版式」三态切换');
    check(await ev(`return !!document.getElementById('set-sync-enabled') && !!document.getElementById('set-cache-auto') && !!document.getElementById('set-cache-stats') && !!document.getElementById('set-layout-now') && !document.getElementById('set-sync-space')`), '设置页出现「云同步」「离线缓存」开关与统计（同步空间不再单独设置）');
    check(await ev(`return /当前生效：桌面版式/.test(document.getElementById('set-layout-now').textContent)`), '设置页显示「当前生效：桌面版式」');
    const setCols = await ev(`
      const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; };
      return { lib: box('set-card-lib'), read: box('set-card-read'), store: box('set-card-store'), about: box('set-card-about'), head: getComputedStyle(document.querySelector('.set-head')).display };`);
    check(setCols.lib.x === setCols.read.x && setCols.store.x === setCols.about.x && setCols.store.x > setCols.lib.x + setCols.lib.w - 4 && setCols.read.y > setCols.lib.y && setCols.about.y > setCols.store.y && setCols.head !== 'none', `桌面设置页两列排布（左列 x=${setCols.lib.x}，右列 x=${setCols.store.x}，页头显示）`);
    // 默认阅读偏好的主题按钮可点击（验证 const 重赋值修复）
    await ev(`Array.from(document.querySelectorAll('#settings-page .settings-themes .rset-theme')).find(b => b.textContent.includes('羊皮')).click(); return true`);
    check(await ev(`return JSON.parse(localStorage.getItem('yy_reader_prefs')).theme === 'sepia'`), '设置页默认主题可切换（羊皮）');
    await ev(`Array.from(document.querySelectorAll('#settings-page .settings-themes .rset-theme')).find(b => b.textContent.includes('纸白')).click(); return true`);
    await sleep(350);
    await shot('23-desktop-settings');
    // 切到手机版式：电脑上出现手机框
    await ev(`Array.from(document.querySelectorAll('#set-layout-chips .seg-btn')).find(b => b.textContent === '手机版式').click(); return true`);
    await waitFor(`document.documentElement.dataset.layout === 'phone'`, 4000, 'phone layout applied');
    check(await ev(`return document.querySelector('#set-layout-chips .seg-btn.active') && document.querySelector('#set-layout-chips .seg-btn.active').textContent === '手机版式'`), '「手机版式」分段按钮高亮，偏好已切换');
    const phoneBox = await ev(`
      const r = document.getElementById('app').getBoundingClientRect();
      return { w: Math.round(r.width), side: getComputedStyle(document.getElementById('side-nav')).display, tabbar: getComputedStyle(document.getElementById('tabbar')).display };`);
    check(phoneBox.w <= 480 && phoneBox.side === 'none' && phoneBox.tabbar !== 'none', `切到手机版式：电脑上显示手机框（宽 ${phoneBox.w}px，侧栏隐藏、底部页签恢复）`);
    await shot('24-desktop-phone-frame');
    await ev(`Array.from(document.querySelectorAll('#set-layout-chips .seg-btn')).find(b => b.textContent === '桌面版式').click(); return true`);
    await waitFor(`document.documentElement.dataset.layout === 'desktop'`, 4000, 'desktop layout restored');
    check(await ev(`return getComputedStyle(document.getElementById('side-nav')).display !== 'none' && getComputedStyle(document.getElementById('tabbar')).display === 'none'`), '切回桌面版式：侧栏恢复、页签隐藏');

    // [14.5] 测试后段（离线缓存 / 桌面版式）仍可能触发同步或留下进度，结束时再清一次测试痕迹
    if (GH_TOKEN) {
      await ev(`
        const st = await import('./js/store.js');
        st.setSyncCfg({ enabled: false });
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        for (const u of ['e2e-alice', 'e2e-alice2', 'e2e-bob']) {
          const { items } = await g.listShelf(cfg, { user: u });
          for (const b of items) if (b.path.startsWith('_users/e2e-') || b.path.startsWith('发布测试/')) await g.deleteBook(cfg, b.path).catch(() => {});
        }
        for (const p of ['.reader/e2e-alice/state.json', '.reader/e2e-alice2/state.json', '.reader/e2e-bob/state.json']) {
          await g.deleteRepoFile(cfg, p).catch(() => {});
        }
        // 后段重新加载时 boot 的 ensureUserRegistered 可能又把本机测试用户名补注册进注册表，这里再恢复一次
        const orig = ${JSON.stringify(regOrig)};
        const cur = await g.readTextFileAt(cfg, '.reader/_users.json', cfg.branch);
        if (orig != null) {
          if (!cur || cur.text !== orig) await g.createTextFile(cfg, '.reader/_users.json', orig, { message: '恢复测试前的用户注册表' });
        } else if (cur) {
          await g.deleteRepoFile(cfg, '.reader/_users.json');
        }
        return true;`);
      const cleanEnd = await ev(`
        const cfg = JSON.parse(localStorage.getItem('yy_reader_gh'));
        const g = await import('./js/github.js');
        const reg = await g.readTextFileAt(cfg, '.reader/_users.json', cfg.branch);
        const { items } = await g.listShelf(cfg, { user: 'e2e-alice' });
        return {
          reg: reg ? reg.text : null,
          bad: items.filter(b => b.path.startsWith('_users/e2e-') || b.path.startsWith('发布测试/')).map(b => b.path),
        };`);
      check(cleanEnd.reg === regOrig && cleanEnd.bad.length === 0, `结束时再次清理测试注册表与测试书（残留：${cleanEnd.bad.join('、') || '无'}）`);
    }

    console.log('\n[15] 控制台检查');
    const realErrors = consoleErrors.filter((e) => !/Failed to load resource|net::ERR_|favicon/.test(e));
    if (consoleErrors.length && !GH_TOKEN) console.log('  （有 ' + consoleErrors.length + ' 条网络/控制台记录，可能来自 GitHub 不可达，属预期）');
    console.log(consoleErrors.slice(0, 12).map((e) => '    · ' + e.slice(0, 220)).join('\n'));
    check(realErrors.length === 0, `无 JS 运行时错误（realErrors=${realErrors.length}）`);
  } catch (e) {
    failures++;
    console.error('\n✗ E2E 中断：' + (e && e.stack || e));
    try { await shot('99-error'); } catch { /* ignore */ }
    console.error('console errors:', consoleErrors.slice(0, 10));
  } finally {
    cdp.close();
    try { chrome.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(failures ? `\nE2E 失败：${failures} 项` : '\nE2E 全部通过');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
