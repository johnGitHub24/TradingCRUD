/**
 * 【職責】依 flows.mjs 劇本自動操作真瀏覽器、截圖＋編號紅框，產出操作手冊（HTML＋Markdown）。
 * 【技巧】
 *   - 紅框為暫時注入的絕對定位 div，截完移除；callout 的 sel 找不到就讓產生失敗（畫面改版手冊不悄悄過期）。
 *   - 任一步失敗存 shots/_fail-<id>.png 並以非 0 結束，不輸出半套手冊。
 *   - 通用執行器：不綁 code-trace.json；專案差異（埠、等待元素、帳號）全放 flows.mjs 的 config／meta。
 * 【概念】EOS 機制 5（Minimal 版）；真開埠 ≠ gradlew check。金樣：FinTechDemo（Vite）／TradingWebSocket（同埠）。
 * 執行：docs/run-manual.ps1（puppeteer 優先 docs/ui-smoke/node_modules，其次專案根 node_modules）
 *
 * flows.mjs 契約：
 *   export const config   = { baseUrl, readySelector? }      // 選用
 *   export const meta     = { title, subtitle, prereq[], accounts?[], home? }
 *   export const chapters = [{ id, title }]
 *   export const outcomes = [{ key, label, step, tone }]     // 選用，可空
 *   export const steps    = [{ id, chapter, title, shot, run({ui,state}), callouts[{sel,text,optional?}],
 *                              purpose, ops, expect, cases, api, scrollTo?, keepScroll? }]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as flows from './flows.mjs';

const { meta, chapters, steps } = flows;
const outcomes = flows.outcomes ?? [];
const config = flows.config ?? {};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

function loadPuppeteer() {
  const candidates = [
    path.resolve(__dirname, '../ui-smoke/package.json'),
    path.resolve(projectRoot, 'package.json'),
    path.resolve(projectRoot, 'frontend/package.json')
  ];
  for (const pkg of candidates) {
    try {
      const mod = createRequire(pkg)('puppeteer');
      return mod.default ?? mod;
    } catch { /* try next */ }
  }
  throw new Error('puppeteer not found. Run: .\\docs\\run-manual.ps1 -InstallDeps');
}
const puppeteer = loadPuppeteer();

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const baseUrl = (arg('baseUrl') || process.env.MANUAL_BASE_URL || config.baseUrl || 'http://localhost:8080').replace(/\/$/, '');
const headed = process.argv.includes('--headed');
const outDir = __dirname;
const shotsDir = path.join(outDir, 'shots');
const htmlFile = path.join(outDir, '操作手冊.html');
const mdFile = path.join(outDir, '操作手冊.md');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resolve = (v, s) => (typeof v === 'function' ? v(s) : v);

// ---------- 瀏覽器操作 ----------

/**
 * 【職責】劇本可用的共用動作；每個動作都等「看得到的結果」才返回，劇本不必自己處理時序。
 */
function createUi(page, state) {
  const ui = {
    page,
    sleep,
    async goto(p = '/') {
      await page.goto(`${baseUrl}${p}`, { waitUntil: 'networkidle2', timeout: 30000 });
      await page.addStyleTag({ content: 'html{scroll-behavior:auto !important}' });
    },
    /** 開首頁（或指定路徑）並等 config.readySelector 出現。 */
    async open(p = '/', readySelector = config.readySelector) {
      await ui.goto(p);
      if (readySelector) await page.waitForSelector(readySelector, { visible: true, timeout: 20000 });
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 10000 }).catch(() => {});
    },
    /** 開名詞小辭典（public/docs 或 static/docs 的 glossary.html）；EOS C8 劇本常用。 */
    async openGlossary() {
      await ui.open('/docs/glossary.html', 'h1, table, .wrap');
    },
    async clearStorage() {
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    },
    async fill(sel, value) {
      await page.waitForSelector(sel, { visible: true, timeout: 15000 });
      await page.$eval(sel, (el) => {
        const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.type(sel, String(value));
    },
    async click(sel) {
      await page.waitForSelector(sel, { visible: true, timeout: 15000 });
      await page.click(sel);
    },
    /** 點擊並等待符合條件的 XHR 回應；回傳 { status, body }。 */
    async clickAndWait(sel, urlTest, timeout = 20000) {
      const [resp] = await Promise.all([
        page.waitForResponse((r) => urlTest(r.url(), r.request().method()), { timeout }),
        ui.click(sel)
      ]);
      const body = await resp.json().catch(() => ({}));
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 10000 }).catch(() => {});
      return { status: resp.status(), body };
    },
    async waitText(sel, text, timeout = 15000) {
      await page.waitForFunction((s, t) => (document.querySelector(s)?.textContent || '').includes(t), { timeout }, sel, text);
    },
    async hover(sel) {
      const el = await page.waitForSelector(sel, { visible: true });
      await el.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await el.hover();
      await sleep(250);
    }
  };
  return ui;
}

/**
 * 【職責】畫編號紅框（截完即移除）。座標＝getBoundingClientRect＋scroll；pointer-events:none 不影響 hover。
 * 【技巧】items[i].optional=true 且找不到時略過（教學選配元素），其餘找不到列入 missing。
 */
function drawCallouts(items, viewportOnly) {
  document.getElementById('__manual_anno')?.remove();
  const layer = document.createElement('div');
  layer.id = '__manual_anno';
  layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
  document.body.appendChild(layer);
  const missing = [];
  const outside = [];
  items.forEach((item, i) => {
    const el = document.querySelector(item.sel);
    const r = el?.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) {
      if (!item.optional) missing.push(item.sel);
      return;
    }
    if (viewportOnly && (r.top < 0 || r.bottom > window.innerHeight)) outside.push(item.sel);
    const x = r.left + window.scrollX;
    const y = r.top + window.scrollY;
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:${x - 4}px;top:${y - 4}px;width:${r.width + 8}px;height:${r.height + 8}px;`
      + 'border:3px solid #ff3b30;border-radius:8px;box-shadow:0 0 0 2px rgba(255,255,255,.65),0 0 14px rgba(255,59,48,.55)';
    const badge = document.createElement('div');
    badge.textContent = String(i + 1);
    badge.style.cssText = `position:absolute;left:${Math.max(2, x - 16)}px;top:${Math.max(2, y - 16)}px;width:28px;height:28px;`
      + 'border-radius:50%;background:#ff3b30;color:#fff;font:700 15px/28px system-ui,sans-serif;text-align:center;'
      + 'box-shadow:0 1px 4px rgba(0,0,0,.5);border:2px solid #fff';
    layer.append(box, badge);
  });
  return { missing, outside };
}

async function capture(page, step, file) {
  if (!step.keepScroll) await page.mouse.move(2, 2);
  if (step.scrollTo) {
    await page.$eval(step.scrollTo, (e) => {
      e.scrollIntoView({ block: 'start' });
      window.scrollBy(0, -70);
    });
  } else if (!step.keepScroll) {
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await sleep(150);
  const items = step.callouts.map((c) => ({ sel: c.sel, optional: !!c.optional }));
  const { missing, outside } = await page.evaluate(drawCallouts, items, step.shot === 'viewport');
  if (missing.length) throw new Error(`標註元素找不到（畫面改版？）：${missing.join(' | ')}`);
  if (outside.length) throw new Error(`標註元素在截圖範圍外（改 shot: 'full' 或 scrollTo）：${outside.join(' | ')}`);
  await page.screenshot({ path: file, fullPage: step.shot !== 'viewport' });
  await page.evaluate(() => document.getElementById('__manual_anno')?.remove());
}

// ---------- 輸出：HTML ----------

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫';

function stepNo(st) {
  const ci = chapters.findIndex((c) => c.id === st.chapter);
  const si = steps.filter((x) => x.chapter === st.chapter).indexOf(st);
  return `${ci + 1}.${si + 1}`;
}
const stepOf = (id) => steps.find((x) => x.id === id);

function overviewHtml(results, s) {
  const rows = chapters.map((c, ci) => {
    const nodes = steps.filter((x) => x.chapter === c.id).map((x) => {
      const r = results[x.id];
      return `<a class="ov-node" href="#step-${x.id}"><img src="shots/${r.file}" alt=""><span><b>${stepNo(x)}</b> ${esc(x.title)}</span></a>`;
    }).join('<span class="ov-arrow">→</span>');
    return `<div class="ov-chapter"><div class="ov-ch-title">${ci + 1}. ${esc(c.title)}</div><div class="ov-steps">${nodes}</div></div>`;
  }).join('<div class="ov-down">↓</div>');
  const ends = outcomes.map((o) => `<a class="oc oc-${o.tone || 'ok'}" href="#step-${o.step}"><b>${esc(o.label)}</b><span>${esc(resolve(o.detail, s) ?? '')}</span></a>`).join('');
  const state = outcomes.length
    ? `<div class="ov-state"><div class="ov-ch-title">本次實測結局（點卡片跳步驟）</div><div class="oc-ends">${ends}</div></div>` : '';
  return `<section id="overview"><h2>導覽圖</h2><p class="muted">依畫面使用順序排列；點任一縮圖跳到該步驟說明。</p>${rows}${state}</section>`;
}

function stepHtml(st, r, s) {
  const callouts = st.callouts.map((c, i) => `<li><span class="num">${i + 1}</span>${inline(resolve(c.text, s))}</li>`).join('');
  const ops = resolve(st.ops, s).map((o) => `<li>${inline(o)}</li>`).join('');
  const cases = (st.cases || []).length ? st.cases.map((c) => `<span class="case">${esc(c)}</span>`).join(' ') : '<span class="muted">—</span>';
  return `<article class="step" id="step-${st.id}">
  <h3><span class="no">${stepNo(st)}</span>${esc(st.title)}</h3>
  <p class="purpose">${inline(resolve(st.purpose, s))}</p>
  <a class="shot" href="shots/${r.file}" target="_blank"><img src="shots/${r.file}" alt="${esc(st.title)}" loading="lazy"></a>
  <div class="cols">
    <div><h4>畫面標註</h4><ol class="callouts">${callouts}</ol></div>
    <div><h4>操作步驟</h4><ol>${ops}</ol><h4>預期結果</h4><p>${inline(resolve(st.expect, s))}</p>
      <h4>API／驗收案例</h4><p><code>${esc(st.api)}</code></p><p>${cases}</p></div>
  </div>
</article>`;
}

function renderHtml(results, s, info) {
  const toc = chapters.map((c, ci) => `<li><a href="#ch-${c.id}">${ci + 1}. ${esc(c.title)}</a><ol>${steps.filter((x) => x.chapter === c.id)
    .map((x) => `<li><a href="#step-${x.id}">${stepNo(x)} ${esc(x.title)}</a></li>`).join('')}</ol></li>`).join('');
  const body = chapters.map((c, ci) => `<section class="chapter" id="ch-${c.id}"><h2>${ci + 1}. ${esc(c.title)}</h2>
    ${steps.filter((x) => x.chapter === c.id).map((x) => stepHtml(x, results[x.id], s)).join('\n')}</section>`).join('\n');
  const prereq = (meta.prereq || []).map((p) => `<tr><td>${esc(p.item)}</td><td><code>${esc(p.value)}</code></td><td>${inline(p.note)}</td></tr>`).join('');
  const accounts = (meta.accounts || []).length
    ? `<h2>帳號</h2><table class="acc"><tr><th>帳號</th><th>密碼</th><th>角色</th><th>說明</th></tr>${meta.accounts
      .map((a) => `<tr><td><code>${esc(a.user)}</code></td><td><code>${esc(a.password)}</code></td><td>${esc(a.role)}</td><td>${esc(a.note)}</td></tr>`).join('')}</table>` : '';
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)}</title>
<style>
:root{--bg:#0f1720;--card:#16212d;--line:#26384a;--fg:#e6edf3;--muted:#8b9cb3;--acc:#4da3ff;--red:#ff3b30}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.7 "Microsoft JhengHei","Noto Sans TC",system-ui,sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:24px}a{color:var(--acc)}code{background:#0b1218;border:1px solid var(--line);border-radius:4px;padding:0 5px;font-size:.88em}
header.cover{border-bottom:1px solid var(--line);margin-bottom:16px}header.cover h1{margin:.2em 0 0}.muted{color:var(--muted)}
nav.toc{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 20px;margin:16px 0}nav.toc ol ol{font-size:.92em}
table.acc{border-collapse:collapse;width:100%;margin:8px 0 20px}table.acc td,table.acc th{border:1px solid var(--line);padding:6px 10px;text-align:left}
#overview{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px;margin:20px 0}
.ov-chapter{border:1px dashed var(--line);border-radius:10px;padding:10px 12px}.ov-ch-title{font-weight:700;margin-bottom:8px}
.ov-steps{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.ov-arrow,.ov-down{color:var(--acc);font-weight:700;font-size:20px}.ov-down{text-align:center;line-height:1.6}
.ov-node{display:flex;flex-direction:column;width:170px;background:#0b1218;border:1px solid var(--line);border-radius:8px;overflow:hidden;text-decoration:none;color:var(--fg);font-size:13px}
.ov-node:hover{border-color:var(--acc)}.ov-node img{width:100%;height:96px;object-fit:cover;object-position:top}.ov-node span{padding:4px 8px}
.ov-state{margin-top:14px;border:1px dashed var(--line);border-radius:10px;padding:10px 12px}
.oc-ends{display:flex;gap:10px;flex-wrap:wrap}.oc{display:flex;flex-direction:column;min-width:190px;padding:8px 14px;border-radius:10px;text-decoration:none;color:#fff;font-size:13px}
.oc b{font-size:15px}.oc-ok{background:#2f855a}.oc-warn{background:#b45309}
.chapter>h2{border-left:5px solid var(--acc);padding-left:10px;margin-top:40px}
.step{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px;margin:18px 0}
.step h3{margin:0 0 4px}.step .no{display:inline-block;background:var(--acc);color:#04111f;border-radius:6px;padding:0 8px;margin-right:8px;font-size:.9em}
.purpose{color:#c9d6e3}.shot img{width:100%;border:1px solid var(--line);border-radius:8px;display:block}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:20px}@media(max-width:860px){.cols{grid-template-columns:1fr}}
h4{margin:12px 0 4px;color:var(--acc)}ol.callouts{list-style:none;padding-left:0}ol.callouts li{margin:6px 0;display:flex;gap:8px}
.num{flex:none;width:24px;height:24px;border-radius:50%;background:var(--red);color:#fff;font-weight:700;font-size:13px;text-align:center;line-height:24px}
.case{display:inline-block;background:#0b1218;border:1px solid var(--line);border-radius:999px;padding:0 10px;font-size:12px;margin:2px 0}
footer{color:var(--muted);font-size:13px;border-top:1px solid var(--line);margin-top:40px;padding-top:12px}
</style></head><body><div class="wrap">
<header class="cover"><h1>${esc(meta.title)}</h1><p class="muted">${esc(meta.subtitle)}</p>
<p class="muted">產生時間 ${esc(info.when)} · 環境 <code>${esc(baseUrl)}</code> · 截圖由 <code>docs/run-manual.ps1</code> 自動操作瀏覽器取得${meta.home ? ` · <a href="${esc(meta.home)}">回首頁</a>` : ''}</p></header>
<h2>前置條件</h2><table class="acc"><tr><th>項目</th><th>值</th><th>說明</th></tr>${prereq}</table>
${accounts}
${overviewHtml(results, s)}
<nav class="toc"><h2>目錄</h2><ol>${toc}</ol></nav>
${body}
<footer><p>重新產生：先啟動服務（見前置條件），再執行 <code>.\\docs\\run-manual.ps1</code>。劇本在 <code>docs/manual/flows.mjs</code>；畫面元素改名時產生會失敗並留下 <code>shots/_fail-*.png</code>。</p>
<p>ID、數字是本次執行時抓到的值，每次重跑會不同。</p></footer>
</div></body></html>`;
}

// ---------- 輸出：Markdown ----------

function anchor(text) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
}

function renderMd(results, s, info) {
  const L = [];
  L.push(`# ${meta.title}`, '', `> ${meta.subtitle}`, '', `產生時間 ${info.when} · 環境 \`${baseUrl}\` · 由 \`docs/run-manual.ps1\` 自動截圖產生（HTML 版：[操作手冊.html](操作手冊.html)）`, '');
  L.push('## 前置條件', '', '| 項目 | 值 | 說明 |', '|------|----|------|');
  (meta.prereq || []).forEach((p) => L.push(`| ${p.item} | \`${p.value}\` | ${p.note} |`));
  if ((meta.accounts || []).length) {
    L.push('', '## 帳號', '', '| 帳號 | 密碼 | 角色 | 說明 |', '|------|------|------|------|');
    meta.accounts.forEach((a) => L.push(`| \`${a.user}\` | \`${a.password}\` | ${a.role} | ${a.note} |`));
  }
  L.push('', '## 導覽圖', '', '![導覽圖](shots/00-overview.png)', '', '```mermaid', 'flowchart LR');
  chapters.forEach((c, ci) => {
    L.push(`  subgraph C${ci + 1}["${ci + 1}. ${c.title}"]`);
    const ids = steps.filter((x) => x.chapter === c.id);
    ids.forEach((x) => L.push(`    ${x.id.replace(/-/g, '_')}["${stepNo(x)} ${x.title}"]`));
    if (ids.length > 1) L.push(`    ${ids.map((x) => x.id.replace(/-/g, '_')).join(' --> ')}`);
    L.push('  end');
  });
  L.push(`  ${chapters.map((_, ci) => `C${ci + 1}`).join(' --> ')}`, '```', '');
  if (outcomes.length) {
    L.push('**實測結局**', '', '| 劇情 | 細節 | 步驟 |', '|------|------|------|');
    outcomes.forEach((o) => {
      const st = stepOf(o.step);
      L.push(`| ${o.label} | \`${resolve(o.detail, s) ?? ''}\` | [${stepNo(st)}](#${anchor(`${stepNo(st)} ${st.title}`)}) |`);
    });
    L.push('');
  }
  L.push('## 目錄', '');
  chapters.forEach((c, ci) => {
    L.push(`${ci + 1}. ${c.title}`);
    steps.filter((x) => x.chapter === c.id).forEach((x) => L.push(`   - [${stepNo(x)} ${x.title}](#${anchor(`${stepNo(x)} ${x.title}`)})`));
  });
  chapters.forEach((c, ci) => {
    L.push('', `## ${ci + 1}. ${c.title}`);
    steps.filter((x) => x.chapter === c.id).forEach((st) => {
      L.push('', `### ${stepNo(st)} ${st.title}`, '', resolve(st.purpose, s), '', `![${st.title}](shots/${results[st.id].file})`, '', '**畫面標註**', '');
      st.callouts.forEach((cl, i) => L.push(`${CIRCLED[i]} ${resolve(cl.text, s)}  `));
      L.push('', '**操作步驟**', '');
      resolve(st.ops, s).forEach((o, i) => L.push(`${i + 1}. ${o}`));
      L.push('', `**預期結果**：${resolve(st.expect, s)}`, '', `**API**：\`${st.api}\`　**驗收案例**：${(st.cases || []).length ? st.cases.map((x) => `\`${x}\``).join(' ') : '—'}`);
    });
  });
  L.push('', '---', '', '重新產生：先啟動服務，再 `.\\docs\\run-manual.ps1`。劇本：`docs/manual/flows.mjs`。', '');
  return L.join('\n');
}

// ---------- 主流程 ----------

const browser = await puppeteer.launch({
  headless: !headed,
  args: ['--no-sandbox', '--disable-setuid-sandbox'],
  defaultViewport: { width: 1440, height: 900 },
  slowMo: headed ? 40 : 0
});
const state = {};
const results = {};
let current = null;
try {
  fs.mkdirSync(shotsDir, { recursive: true });
  for (const f of fs.readdirSync(shotsDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotsDir, f));
  // 無痕 context：避免登入後 Chrome 儲存密碼提示吃掉後續滑鼠事件
  const page = await (await browser.createBrowserContext()).newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('  BROWSER:', m.text()); });
  const ui = createUi(page, state);
  let n = 1;
  for (const st of steps) {
    current = { st, page };
    const file = `${String(n).padStart(2, '0')}-${st.id}.png`;
    await st.run({ ui, state });
    await capture(page, st, path.join(shotsDir, file));
    results[st.id] = { file };
    console.log(`  ok  ${stepNo(st)} ${st.title} → shots/${file}`);
    n += 1;
  }
  current = null;

  const info = { when: new Date().toLocaleString('zh-TW', { hour12: false }) };
  fs.writeFileSync(htmlFile, renderHtml(results, state, info), 'utf8');
  const ov = await page.browserContext().newPage();
  await ov.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  await (await ov.$('#overview')).screenshot({ path: path.join(shotsDir, '00-overview.png') });
  fs.writeFileSync(mdFile, renderMd(results, state, info), 'utf8');
  console.log(`MANUAL_OK ${steps.length} steps → ${path.relative(projectRoot, htmlFile)} ＋ ${path.relative(projectRoot, mdFile)}`);
} catch (err) {
  console.error('MANUAL_FAILED:', current ? `${current.st.id}: ` : '', err.message || err);
  if (current) await current.page.screenshot({ path: path.join(shotsDir, `_fail-${current.st.id}.png`), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
