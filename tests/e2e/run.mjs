import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const extensionPath = path.join(root, 'dist', 'native-read');
const resultsDir = process.env.E2E_RESULTS_DIR || path.join(root, 'test-results', 'e2e');
const profile = path.join(resultsDir, 'profile');
const shots = path.join(resultsDir, 'shots');
const requestsLog = path.join(resultsDir, 'requests.log');

if (!existsSync(path.join(extensionPath, 'manifest.json'))) {
  throw new Error('未找到构建产物，请先运行 `npm run build`（或直接使用 `npm run test:e2e`）。');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const port = Number(process.env.E2E_PORT) || (await getFreePort());
const BASE = `http://127.0.0.1:${port}`;

await rm(resultsDir, { recursive: true, force: true });
await mkdir(profile, { recursive: true });
await mkdir(shots, { recursive: true });

const server = spawn(process.execPath, [path.join(here, 'mock-server.mjs')], {
  env: { ...process.env, E2E_PORT: String(port), E2E_RESULTS_DIR: resultsDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (chunk) => process.stderr.write(`[mock-server] ${chunk}`));
process.on('exit', () => {
  try {
    server.kill('SIGTERM');
  } catch {
    // already stopped
  }
});

let serverReady = false;
for (let attempt = 0; attempt < 60 && !serverReady; attempt += 1) {
  try {
    const response = await fetch(`${BASE}/__stats`);
    serverReady = response.ok;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
if (!serverReady) {
  server.kill('SIGTERM');
  throw new Error(`E2E mock server failed to start on ${BASE}`);
}

const chromePath =
  process.env.CHROME_PATH ||
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((candidate) => existsSync(candidate));
const launchOptions = {
  headless: true,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
};
if (chromePath) launchOptions.executablePath = chromePath;
else launchOptions.channel = 'chromium';

const problems = [];
const pageLabels = new WeakMap();
const watchedPages = new WeakSet();

function pageLabel(page) {
  return pageLabels.get(page) || (page.url().includes('/options.html') ? 'options' : 'page');
}

function attachPageWatch(page) {
  if (!page || watchedPages.has(page)) return page;
  watchedPages.add(page);
  page.on('pageerror', (error) => problems.push(`${pageLabel(page)} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`${pageLabel(page)} console.error: ${message.text()}`);
  });
  return page;
}

function watch(page, label) {
  pageLabels.set(page, label);
  return attachPageWatch(page);
}

const context = await chromium.launchPersistentContext(profile, launchOptions);
// Watch pages from creation so the options page opened by onInstalled cannot
// load and log errors before getOptionsPage() returns it.
context.on('page', (page) => attachPageWatch(page));
for (const page of context.pages()) attachPageWatch(page);

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
const extensionId = new URL(sw.url()).host;
console.log('extension id:', extensionId);
const manifest = JSON.parse(await readFile(`${extensionPath}/manifest.json`, 'utf8'));
const result = { extensionId, version: manifest.version, checks: [] };
const pass = (name) => {
  result.checks.push(name);
  console.log('  ✓', name);
};

const commandInfo = await sw.evaluate(async () => (await chrome.commands.getAll()).find((command) => command.name === 'toggle-translate'));
assert.ok(commandInfo?.shortcut, 'toggle-translate shortcut should be registered by Chrome');
result.shortcut = commandInfo.shortcut;
pass(`keyboard shortcut registered (${commandInfo.shortcut})`);

async function setMode(mode) {
  const response = await fetch(`${BASE}/__mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  assert.equal(response.status, 200);
}

async function overlayState(page) {
  return page.evaluate(() => {
    const host = document.querySelector('#native-read-overlay-host');
    const root = host?.shadowRoot;
    if (!root) return { mounted: false, hidden: true };
    const get = (selector) => root.querySelector(selector);
    const primary = get('[data-role="primary"]');
    const secondary = get('[data-role="secondary"]');
    const archive = get('[data-role="archive"]');
    const settings = get('[data-role="settings"]');
    const progress = get('[data-role="progress"]');
    return {
      mounted: true,
      hidden: get('.nr-root').hidden,
      tone: get('.nr-mark').getAttribute('data-tone'),
      title: get('.nr-title').textContent,
      detail: get('.nr-detail').textContent,
      primary: primary.hidden ? null : primary.textContent,
      secondary: secondary.hidden ? null : secondary.textContent,
      archive: archive && !archive.hidden ? archive.textContent : null,
      archiveDisplay: archive ? window.getComputedStyle(archive).display : null,
      archiveDisabled: archive ? archive.disabled : null,
      settings: !settings.hidden,
      settingsDisplay: window.getComputedStyle(settings).display,
      primaryDisplay: window.getComputedStyle(primary).display,
      secondaryDisplay: window.getComputedStyle(secondary).display,
      closeDisplay: window.getComputedStyle(get('.nr-close')).display,
      progressHidden: progress.hidden,
      progressDisplay: window.getComputedStyle(progress).display,
      progressWidth: progress.querySelector('.nr-progress-bar').style.width,
    };
  });
}

async function waitOverlay(page, predicate, label, timeout = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    last = await overlayState(page);
    if (predicate(last)) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`Overlay timeout (${label}); last=${JSON.stringify(last)}`);
}

async function clickOverlay(page, role) {
  await page.evaluate((targetRole) => {
    const host = document.querySelector('#native-read-overlay-host');
    const button = host.shadowRoot.querySelector(`[data-role="${targetRole}"]`);
    if (!button) throw new Error(`overlay button ${targetRole} not found`);
    button.click();
  }, role);
}

async function togglePage(url) {
  return sw.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((item) => typeof item.url === 'string' && item.url.startsWith(targetUrl));
    if (!tab) throw new Error(`tab not found for ${targetUrl}`);
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'NATIVE_READ_TOGGLE' });
      return { ok: true, response, tabId: tab.id };
    } catch (error) {
      return { ok: false, error: error.message, tabId: tab.id };
    }
  }, url);
}

async function getStoredSettings() {
  return sw.evaluate(async () => {
    const data = await chrome.storage.local.get('settings');
    return data.settings;
  });
}

async function patchStoredSettings(patch) {
  return sw.evaluate(async (changes) => {
    const data = await chrome.storage.local.get('settings');
    const merged = { ...(data.settings || {}), ...changes };
    await chrome.storage.local.set({ settings: merged });
    return merged;
  }, patch);
}

const optionsUrl = `chrome-extension://${extensionId}/options.html`;

async function waitForExistingOptionsPage(timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const existing = context.pages().find((page) => page.url().startsWith(optionsUrl));
    if (existing) return existing;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function getOptionsPage() {
  // On a fresh profile chrome.runtime.onInstalled opens the options page. Reuse
  // it when it appears instead of racing it with our own navigation.
  let page = await waitForExistingOptionsPage(5000);
  if (page) return page;

  page = await context.newPage();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto(optionsUrl, { waitUntil: 'load' });
      return page;
    } catch (error) {
      const opened = await waitForExistingOptionsPage(2000);
      if (opened) {
        if (opened !== page) await page.close().catch(() => {});
        return opened;
      }
      if (attempt === 2) throw error;
    }
  }
  return page;
}

try {
  // ---------------------------------------------------------------- options
  const options = watch(await getOptionsPage(), 'options');
  await options.waitForLoadState('load').catch(() => {});
  await options.waitForFunction(() => document.querySelectorAll('#provider-grid input').length === 5);
  await options.waitForFunction(() => document.getElementById('baseUrl').value.includes('deepseek'));
  console.log('options page loaded');
  await options.screenshot({ path: `${shots}/options-initial.png`, fullPage: true });
  pass('options page renders');

  // Switch to custom local endpoint and make sure API key is optional there.
  await options.locator('#provider-grid .provider-option', { hasText: '自定义' }).click();
  assert.equal(await options.inputValue('#baseUrl'), '');
  await options.fill('#baseUrl', `${BASE}/v1`);
  await options.fill('#model', 'mock-translator');
  assert.equal(await options.inputValue('#apiKey'), '');
  assert.match(await options.getAttribute('#apiKey', 'placeholder'), /本地服务可留空/);

  await options.click('#test-button');
  await options.waitForSelector('#test-status[data-kind="success"]');
  const testStatus = await options.textContent('#test-status');
  assert.match(testStatus, /连接正常/);
  assert.match(testStatus, /连接测试/);
  pass('options connection test (mock model)');

  await options.click('#save-button');
  await options.waitForFunction(() => document.getElementById('save-state').textContent === '设置已保存');
  const saved = await getStoredSettings();
  assert.equal(saved.provider, 'custom');
  assert.equal(saved.baseUrl, `${BASE}/v1`);
  assert.equal(saved.model, 'mock-translator');
  assert.equal(saved.apiKey, '');
  assert.equal(saved.targetLanguage, 'zh-CN');
  assert.equal(saved.style, 'accessible');
  assert.equal(saved.scope, 'main');
  await options.screenshot({ path: `${shots}/options-saved.png`, fullPage: true });
  pass('options save to chrome.storage.local');

  // ---------------------------------------------------------------- translate page
  const page = watch(await context.newPage(), 'docs');
  await page.goto(`${BASE}/docs`, { waitUntil: 'load' });
  await page.waitForSelector('main');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window.__originalMain = document.querySelector('main').innerHTML;
    window.__originalBody = document.body.innerHTML;
  });
  await page.screenshot({ path: `${shots}/page-original.png` });

  const first = await togglePage(`${BASE}/docs`);
  assert.equal(first.ok, true, JSON.stringify(first));
  console.log('toggle response:', JSON.stringify(first.response));
  const translatedOverlay = await waitOverlay(page, (s) => s.tone === 'success' && s.title === '已译为简体中文', 'translated');
  assert.equal(translatedOverlay.primary, '还原原文');
  assert.equal(translatedOverlay.secondary, null);
  assert.equal(translatedOverlay.secondaryDisplay, 'none');
  assert.equal(translatedOverlay.closeDisplay, 'none');
  assert.equal(translatedOverlay.progressDisplay, 'none');
  assert.equal(translatedOverlay.settings, true);
  assert.notEqual(translatedOverlay.settingsDisplay, 'none');
  assert.match(translatedOverlay.detail, /已改写 19 处正文/);
  pass('toolbar toggle translates page and overlay reports success');

  const dom = await page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      h1: main.querySelector('h1').textContent,
      tagline: main.querySelector('.tagline').textContent,
      intro: main.querySelector('#intro').textContent,
      introLang: main.querySelector('#intro').getAttribute('lang'),
      blockquote: main.querySelector('blockquote p').textContent,
      blockquoteStrong: main.querySelector('blockquote strong').textContent,
      blockquoteLang: main.querySelector('blockquote p').getAttribute('lang'),
      installText: main.querySelector('#install').textContent,
      installHtml: main.querySelector('#install').innerHTML,
      inlineCode: main.querySelector('#install code').textContent,
      links: main.querySelectorAll('#install a').length,
      linkHrefs: Array.from(main.querySelectorAll('#install a')).map((a) => a.getAttribute('href')),
      linkTexts: Array.from(main.querySelectorAll('#install a')).map((a) => a.textContent),
      pre: main.querySelector('pre code').textContent,
      list: Array.from(main.querySelectorAll('ol li')).map((li) => li.textContent),
      cells: Array.from(main.querySelectorAll('tbody td')).map((td) => td.textContent),
      summaries: Array.from(main.querySelectorAll('summary')).map((s) => s.textContent),
      detailsBodies: Array.from(main.querySelectorAll('details p')).map((p) => p.textContent),
      button: main.querySelector('#copy-btn').textContent,
      chineseNote: main.querySelector('#chinese-note').textContent,
      hiddenNote: main.querySelector('#hidden-note').textContent,
      hiddenDisplay: window.getComputedStyle(main.querySelector('#hidden-note')).display,
      h2Html: Array.from(main.querySelectorAll('h2')).map((h) => h.innerHTML),
      h2Anchors: main.querySelectorAll('h2 a.anchor').length,
      footer: document.querySelector('.site-footer').textContent,
      headerNav: document.querySelector('.site-header nav').textContent.replace(/\s+/g, ' ').trim(),
      sidebar: document.querySelector('.sidebar').textContent.replace(/\s+/g, ' ').trim(),
      translatedNodes: main.querySelectorAll('[data-native-read]').length,
      title: document.title,
    };
  });

  assert.equal(dom.title, 'acme/widget-kit: A tiny toolkit for building reliable CLIs');
  assert.equal(dom.h1, 'widget-kit');
  assert.equal(dom.tagline, '一套小巧的工具包，帮你做出稳定可靠的命令行工具。');
  assert.match(dom.intro, /^Widget Kit 是一个小巧的代码库/);
  assert.match(dom.intro, /专心写工具真正要干的事。$/);
  assert.equal(dom.introLang, 'zh-CN');
  assert.match(dom.blockquote, /^注意：Widget Kit 需要 Node\.js 20 或更高版本/);
  assert.equal(dom.blockquoteStrong, '注意：');
  assert.match(dom.blockquoteLang, /zh-CN/);
  assert.equal(
    dom.installText,
    '在你的项目目录里运行 npm install widget-kit，再参考API 参考文档把它引入项目。想跟着步骤一步步上手，就读一读快速入门指南。',
  );
  assert.equal(dom.inlineCode, 'npm install widget-kit');
  assert.equal(dom.links, 2);
  assert.deepEqual(dom.linkHrefs, ['/docs/api', '/docs/quickstart']);
  assert.deepEqual(dom.linkTexts, ['API 参考文档', '快速入门指南']);
  assert.match(dom.installHtml, /<code>npm install widget-kit<\/code>/);
  assert.match(dom.installHtml, /<a href="\/docs\/api">API 参考文档<\/a>/);
  assert.match(dom.pre, /import \{ createCli \} from 'widget-kit';/);
  assert.deepEqual(dom.list, ['先列出命令要接收哪些选项。', '调用 cli.run()，剩下的交给 Widget Kit。', '再用测试辅助工具补上测试。']);
  assert.deepEqual(dom.cells, [
    '参数解析',
    '把杂乱无章的命令行输入整理成干净、带类型的选项。',
    '帮助信息',
    '自动生成清楚好读的帮助说明，让用户不会摸不着头脑。',
  ]);
  assert.deepEqual(dom.summaries, ['为什么不直接用 process.argv？', '能在 Deno 里用吗？']);
  assert.match(dom.detailsBodies[0], /^You can, but once your tool grows/);
  assert.match(dom.detailsBodies[1], /^Not officially yet/);
  assert.equal(dom.button, 'Copy snippet');
  assert.equal(dom.chineseNote, '这是一段中文说明，不需要再次翻译。');
  assert.equal(dom.hiddenNote, 'This hidden paragraph should never be translated.');
  assert.equal(dom.hiddenDisplay, 'none');
  assert.equal(dom.h2Anchors, 2);
  assert.match(dom.h2Html[0], /<a class="anchor" href="#widget-kit" aria-hidden="true">#<\/a>认识 Widget Kit/);
  assert.match(dom.h2Html[1], /<a class="anchor" href="#installation" aria-hidden="true">#<\/a>安装/);
  assert.equal(dom.footer.trim(), '© 2026 Acme Labs. Built with care in the open.');
  assert.equal(dom.headerNav, 'Pull requests Issues');
  assert.match(dom.sidebar, /On this page Widget Kit Installation Quick example/);
  assert.equal(dom.translatedNodes, 19);
  pass('translations replace text in place while preserving links, code, headings, table, details and scope');

  await page.screenshot({ path: `${shots}/page-translated.png` });
  await page.locator('.markdown-body').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 320));
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${shots}/page-translated-scrolled.png` });

  // Restore via toggle and check lossless DOM + event listeners.
  const second = await togglePage(`${BASE}/docs`);
  assert.equal(second.ok, true);
  const restoredOverlay = await waitOverlay(page, (s) => s.hidden === true, 'hidden after restore');
  assert.equal(restoredOverlay.hidden, true);
  const restored = await page.evaluate(() => ({
    same: document.querySelector('main').innerHTML === window.__originalMain,
    leftovers: document.querySelectorAll('[data-native-read]').length,
    langLeftovers: document.querySelectorAll('main [lang]').length,
    hostExists: Boolean(document.querySelector('#native-read-overlay-host')),
  }));
  assert.equal(restored.same, true);
  assert.equal(restored.leftovers, 0);
  assert.equal(restored.langLeftovers, 0);
  assert.equal(restored.hostExists, false); // host was removed? same document still has hidden host unless page reloaded
  pass('second toggle restores original DOM exactly');

  await page.click('#docs-link');
  assert.equal(await page.evaluate(() => window.__linkClicks), 1);
  assert.equal(page.url(), `${BASE}/docs`);
  await page.click('#copy-btn');
  assert.equal(await page.evaluate(() => window.__buttonClicks), 1);
  pass('original click listeners work again after restore');

  // ---------------------------------------------------------------- cancel while slow
  await setMode('slow');
  const slowToggle = togglePage(`${BASE}/docs`);
  const loading = await waitOverlay(page, (s) => s.tone === 'loading' && s.title === '正在改写为简体中文', 'loading');
  assert.equal(loading.secondary, '取消');
  // Wait a moment, then cancel before the 1.8s mock response arrives.
  await page.waitForTimeout(250);
  await clickOverlay(page, 'secondary');
  const afterCancel = await waitOverlay(page, (s) => s.hidden === true, 'hidden after cancel');
  assert.equal(afterCancel.hidden, true);
  console.log('slow toggle response:', JSON.stringify(await slowToggle));
  await page.waitForTimeout(2200);
  const afterLate = await page.evaluate(() => ({
    same: document.querySelector('main').innerHTML === window.__originalMain,
    leftovers: document.querySelectorAll('[data-native-read]').length,
  }));
  assert.equal(afterLate.same, true);
  assert.equal(afterLate.leftovers, 0);
  pass('cancelling mid-translation restores and ignores late responses');

  // ---------------------------------------------------------------- auth error flow
  await setMode('normal');
  await patchStoredSettings({ baseUrl: `${BASE}/broken/v1` });
  const broken = await togglePage(`${BASE}/docs`);
  assert.equal(broken.ok, true);
  const authError = await waitOverlay(page, (s) => s.tone === 'error', 'auth error overlay');
  assert.equal(authError.title, 'API Key 无效或没有权限');
  assert.match(authError.detail, /HTTP 401/);
  assert.equal(authError.primary, '打开设置');
  assert.equal(authError.secondary, '关闭');
  assert.notEqual(authError.closeDisplay, 'none');
  assert.equal(authError.settingsDisplay, 'none');
  await page.waitForTimeout(300); // let the entrance animation finish before the screenshot
  await page.screenshot({ path: `${shots}/page-error-auth.png` });
  const untouched = await page.evaluate(() => ({
    same: document.querySelector('main').innerHTML === window.__originalMain,
    leftovers: document.querySelectorAll('[data-native-read]').length,
  }));
  assert.equal(untouched.same, true);
  assert.equal(untouched.leftovers, 0);
  pass('provider auth errors surface in overlay without touching page text');

  // Closing the error card hides the overlay.
  await clickOverlay(page, 'secondary');
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after closing error');
  pass('error overlay can be dismissed');

  // ---------------------------------------------------------------- not configured flow
  await patchStoredSettings({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' });
  const unconfigured = await togglePage(`${BASE}/docs`);
  assert.equal(unconfigured.ok, true);
  const needConfig = await waitOverlay(page, (s) => s.tone === 'error' && s.title === '先配置翻译服务', 'not configured overlay');
  assert.equal(needConfig.primary, '打开设置');
  assert.equal(needConfig.secondary, '稍后再说');
  await page.screenshot({ path: `${shots}/page-error-config.png` });
  pass('missing API key routes user to settings before collecting page content');

  // "打开设置" dismisses the overlay and brings the options page to the front.
  await clickOverlay(page, 'primary');
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after open-settings primary');
  await page.waitForTimeout(250);
  assert.ok(context.pages().some((tab) => tab.url().includes('/options.html')), 'options page should be open');
  pass('error overlay "打开设置" dismisses the overlay and opens options');

  // Triggering again and choosing "稍后再说" also dismisses the error card.
  const unconfiguredAgain = await togglePage(`${BASE}/docs`);
  assert.equal(unconfiguredAgain.ok, true);
  await waitOverlay(page, (s) => s.tone === 'error' && s.title === '先配置翻译服务', 'not configured overlay again');
  await clickOverlay(page, 'secondary');
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after not-configured dismiss');

  // ---------------------------------------------------------------- invalid output repair
  await patchStoredSettings({ provider: 'custom', baseUrl: `${BASE}/v1`, model: 'mock-translator', apiKey: '' });
  await setMode('invalid-once');
  const repair = await togglePage(`${BASE}/docs`);
  assert.equal(repair.ok, true);
  const repaired = await waitOverlay(page, (s) => s.tone === 'success' && s.title === '已译为简体中文', 'repaired success');
  assert.match(repaired.detail, /已改写 19 处正文/);
  const repairLog = (await readFile(requestsLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(repairLog.some((line) => line.served === 'invalid'));
  pass('malformed model output is repaired on retry before applying');
  await togglePage(`${BASE}/docs`);
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after repair restore');

  // ---------------------------------------------------------------- full-page scope
  await setMode('normal');
  await patchStoredSettings({ scope: 'page' });
  const full = await togglePage(`${BASE}/docs`);
  assert.equal(full.ok, true);
  const fullOverlay = await waitOverlay(page, (s) => s.tone === 'success' && /已改写 26 处正文/.test(s.detail), 'full-page translated');
  assert.equal(fullOverlay.title, '已译为简体中文');
  const fullDom = await page.evaluate(() => ({
    headerLogo: document.querySelector('.site-header .logo').textContent,
    headerNav: document.querySelector('.site-header nav').textContent.replace(/\s+/g, ' ').trim(),
    sidebarTitle: document.querySelector('.sidebar h3').textContent,
    sidebarLinks: Array.from(document.querySelectorAll('.sidebar a')).map((a) => a.textContent),
    sidebarHrefs: Array.from(document.querySelectorAll('.sidebar a')).map((a) => a.getAttribute('href')),
    footer: document.querySelector('.site-footer').textContent,
    button: document.querySelector('#copy-btn').textContent,
    hiddenNote: document.querySelector('#hidden-note').textContent,
    pageTitle: document.title,
  }));
  assert.equal(fullDom.headerLogo, 'acme / widget-kit');
  assert.equal(fullDom.headerNav, '拉取请求 问题');
  assert.equal(fullDom.sidebarTitle, '本页内容');
  assert.deepEqual(fullDom.sidebarLinks, ['Widget Kit 工具包', '安装', '快速上手示例']);
  assert.deepEqual(fullDom.sidebarHrefs, ['#widget-kit', '#installation', '#quick-example']);
  assert.equal(fullDom.footer, '© 2026 Acme Labs。我们在开放中用心打造。');
  assert.equal(fullDom.button, 'Copy snippet');
  assert.equal(fullDom.hiddenNote, 'This hidden paragraph should never be translated.');
  assert.equal(fullDom.pageTitle, 'acme/widget-kit: A tiny toolkit for building reliable CLIs');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/page-translated-fullpage.png` });
  pass('整页 scope translates navigation, sidebar and footer while still skipping controls and hidden text');

  await togglePage(`${BASE}/docs`);
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after full-page restore');
  const bodyRestored = await page.evaluate(() => document.body.innerHTML === window.__originalBody);
  assert.equal(bodyRestored, true);
  pass('整页 translation restores the entire body DOM exactly (including removed overlay host)');

  // ---------------------------------------------------------------- pushState / SPA reuse protection
  await setMode('normal');
  await patchStoredSettings({ baseUrl: `${BASE}/v1`, scope: 'main' });
  const spaToggle = await togglePage(`${BASE}/docs`);
  assert.equal(spaToggle.ok, true);
  await waitOverlay(page, (s) => s.tone === 'success' && s.title === '已译为简体中文', 'pre-navigation translation');

  await page.evaluate(() => {
    // Simulate a client-side router reusing one translated node for new
    // content, removing another, and changing the URL via pushState.
    document.querySelector('#intro').textContent = 'Brand new route content that must survive.';
    document.querySelector('#install').remove();
    history.pushState({}, '', '/docs/changed');
  });
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after pushState navigation', 6000);
  const spaState = await page.evaluate(() => ({
    intro: document.querySelector('#intro').textContent,
    leftovers: document.querySelectorAll('[data-native-read]').length,
    overlayHost: Boolean(document.querySelector('#native-read-overlay-host')),
    pathname: location.pathname,
  }));
  assert.equal(spaState.intro, 'Brand new route content that must survive.');
  assert.equal(spaState.leftovers, 0);
  assert.equal(spaState.overlayHost, false);
  assert.equal(spaState.pathname, '/docs/changed');
  pass('pushState navigation resets translation without overwriting reused DOM nodes');

  // Fresh page load for the final cycle with 仅正文.
  await page.goto(`${BASE}/docs`, { waitUntil: 'load' });
  await page.waitForSelector('main');
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window.__originalMain = document.querySelector('main').innerHTML;
    window.__originalBody = document.body.innerHTML;
  });
  const finalToggle = await togglePage(`${BASE}/docs`);
  assert.equal(finalToggle.ok, true);
  await waitOverlay(page, (s) => s.tone === 'success' && s.title === '已译为简体中文', 'final translation');
  await page.screenshot({ path: `${shots}/page-translated-final.png` });
  await togglePage(`${BASE}/docs`);
  await waitOverlay(page, (s) => s.hidden === true, 'final restore');
  pass('final translation/restore cycle');

  // ---------------------------------------------------------------- archive save
  await setMode('normal');
  await patchStoredSettings({ baseUrl: `${BASE}/v1`, scope: 'main' });
  await page.goto(`${BASE}/docs?archive=1`, { waitUntil: 'load' });
  await page.waitForSelector('main');
  const archivedOriginalMain = await page.evaluate(() => document.querySelector('main').innerHTML);
  const archiveToggle = await togglePage(`${BASE}/docs?archive=1`);
  assert.equal(archiveToggle.ok, true);
  const archiveReady = await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已译为简体中文' && s.archive === '保存归档',
    'translated with archive button',
  );
  assert.equal(archiveReady.archive, '保存归档');
  assert.notEqual(archiveReady.archiveDisplay, 'none');
  assert.equal(archiveReady.archiveDisabled, false);
  await clickOverlay(page, 'archive');
  const archivedOverlay = await waitOverlay(
    page,
    (s) => s.archive === '已归档' && s.archiveDisabled === true,
    'archive saved',
  );
  assert.equal(archivedOverlay.archive, '已归档');
  assert.equal(archivedOverlay.archiveDisabled, true);
  assert.match(archivedOverlay.detail, /已保存到本地归档/);
  assert.match(archivedOverlay.detail, /下次打开会自动还原/);
  const archivedMain = await page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      html: main.innerHTML,
      translatedNodes: main.querySelectorAll('[data-native-read]').length,
    };
  });
  assert.notEqual(archivedMain.html, archivedOriginalMain);
  assert.ok(archivedMain.translatedNodes > 0);
  pass('page translation can be archived from the overlay while keeping translated DOM');

  // ---------------------------------------------------------------- archive auto-restore
  const archivedTranslatedMain = await page.evaluate(() => document.querySelector('main').innerHTML);
  const beforeAuto = await (await fetch(`${BASE}/__stats`)).json();
  const before = beforeAuto.requestCount;

  await page.reload({ waitUntil: 'load' });
  const autoOverlay = await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已从本地归档还原',
    'auto restored from archive',
  );
  assert.equal(autoOverlay.primary, '还原原文');
  assert.equal(autoOverlay.secondary, '重新翻译');
  assert.equal(autoOverlay.archive, null);
  const autoRestored = await page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      html: main.innerHTML,
      translatedNodes: main.querySelectorAll('[data-native-read]').length,
      introLang: main.querySelector('#intro').getAttribute('lang'),
      inlineCode: main.querySelector('#install code').textContent,
      linkHrefs: Array.from(main.querySelectorAll('#install a')).map((a) => a.getAttribute('href')),
      linkTexts: Array.from(main.querySelectorAll('#install a')).map((a) => a.textContent),
      h2Anchors: main.querySelectorAll('h2 a.anchor').length,
      pre: main.querySelector('pre code').textContent,
      title: document.title,
    };
  });
  assert.equal(autoRestored.html, archivedTranslatedMain);
  assert.ok(autoRestored.translatedNodes > 0);
  assert.equal(autoRestored.translatedNodes, archivedMain.translatedNodes);
  assert.equal(autoRestored.introLang, 'zh-CN');
  assert.equal(autoRestored.inlineCode, 'npm install widget-kit');
  assert.deepEqual(autoRestored.linkHrefs, ['/docs/api', '/docs/quickstart']);
  assert.deepEqual(autoRestored.linkTexts, ['API 参考文档', '快速入门指南']);
  assert.equal(autoRestored.h2Anchors, 2);
  assert.match(autoRestored.pre, /import \{ createCli \} from 'widget-kit';/);
  assert.equal(autoRestored.title, 'acme/widget-kit: A tiny toolkit for building reliable CLIs');
  const afterAutoStats = await (await fetch(`${BASE}/__stats`)).json();
  assert.equal(afterAutoStats.requestCount, before);
  pass('reloading an archived page restores translations automatically without model requests');

  const restoreArchived = await togglePage(`${BASE}/docs?archive=1`);
  assert.equal(restoreArchived.ok, true);
  await waitOverlay(page, (s) => s.hidden === true, 'hidden after archive restore');
  const restoredFromArchive = await page.evaluate(() => document.querySelector('main').innerHTML);
  assert.equal(restoredFromArchive, archivedOriginalMain);
  pass('toggle restores the original DOM from an archive-restored page');

  await page.reload({ waitUntil: 'load' });
  await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已从本地归档还原',
    'auto restored before retranslation',
  );
  await clickOverlay(page, 'secondary');
  const retranslated = await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已译为简体中文' && s.archive === '保存归档',
    'retranslated after archive restore',
  );
  assert.equal(retranslated.archive, '保存归档');
  assert.equal(retranslated.archiveDisabled, false);
  const afterRetranslateStats = await (await fetch(`${BASE}/__stats`)).json();
  assert.ok(afterRetranslateStats.requestCount > before);
  await clickOverlay(page, 'archive');
  const rearchived = await waitOverlay(
    page,
    (s) => s.archive === '已归档' && s.archiveDisabled === true,
    'archive overwritten after retranslation',
  );
  assert.equal(rearchived.archive, '已归档');
  await page.reload({ waitUntil: 'load' });
  await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已从本地归档还原',
    'auto restored after archive overwrite',
  );
  const overwrittenNodes = await page.evaluate(
    () => document.querySelectorAll('main [data-native-read]').length,
  );
  assert.equal(overwrittenNodes, autoRestored.translatedNodes);
  pass('re-translation overwrites the archive and reloading still applies unique entries');

  // Auto-restore is local-only and must still work when the service is unconfigured.
  await patchStoredSettings({
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
  });
  const beforeUnconfigured = await (await fetch(`${BASE}/__stats`)).json();
  await page.reload({ waitUntil: 'load' });
  const unconfiguredAuto = await waitOverlay(
    page,
    (s) => s.tone === 'success' && s.title === '已从本地归档还原',
    'auto restored without API key',
  );
  assert.equal(unconfiguredAuto.archive, null);
  const unconfiguredNodes = await page.evaluate(
    () => document.querySelectorAll('main [data-native-read]').length,
  );
  assert.equal(unconfiguredNodes, autoRestored.translatedNodes);
  const afterUnconfigured = await (await fetch(`${BASE}/__stats`)).json();
  assert.equal(afterUnconfigured.requestCount, beforeUnconfigured.requestCount);
  pass('archived page auto-restores locally even when the translation service is not configured');
  await patchStoredSettings({
    provider: 'custom',
    baseUrl: `${BASE}/v1`,
    model: 'mock-translator',
    apiKey: '',
  });

  // ---------------------------------------------------------------- archive management
  await options.reload();
  const archiveRow = options.locator('#archive-list li', { hasText: '/docs?archive=1' });
  await archiveRow.waitFor({ state: 'visible' });
  const archiveRowText = await archiveRow.textContent();
  assert.match(archiveRowText, /acme\/widget-kit: A tiny toolkit for building reliable CLIs/);
  assert.match(archiveRowText, /简体中文/);
  assert.match(archiveRowText, /19 处/);
  assert.equal(await options.locator('#archive-empty').isHidden(), true);

  const statsBeforeDeleteOpen = await (await fetch(`${BASE}/__stats`)).json();
  options.once('dialog', (dialog) => dialog.accept());
  await archiveRow.locator('.archive-delete').click();
  await archiveRow.waitFor({ state: 'detached' });
  await options.locator('#archive-empty').waitFor({ state: 'visible' });

  await page.goto(`${BASE}/docs?archive=1`, { waitUntil: 'load' });
  await page.waitForSelector('main');
  await page.waitForTimeout(500);
  const afterArchiveDelete = await page.evaluate(() => {
    const host = document.querySelector('#native-read-overlay-host');
    const root = host?.shadowRoot;
    return {
      hostExists: Boolean(host),
      overlayHidden: !host || !root || root.querySelector('.nr-root')?.hidden === true,
      mainHtml: document.querySelector('main').innerHTML,
      translatedNodes: document.querySelectorAll('main [data-native-read]').length,
    };
  });
  assert.equal(afterArchiveDelete.translatedNodes, 0);
  assert.equal(afterArchiveDelete.mainHtml, archivedOriginalMain);
  assert.ok(afterArchiveDelete.overlayHidden, JSON.stringify(afterArchiveDelete));
  const statsAfterDeleteOpen = await (await fetch(`${BASE}/__stats`)).json();
  assert.equal(statsAfterDeleteOpen.requestCount, statsBeforeDeleteOpen.requestCount);
  pass('options page lists and deletes local archives, and deleted pages stay untranslated');

  // ---------------------------------------------------------------- request log sanity
  const logLines = (await readFile(requestsLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(logLines.length >= 2);
  assert.equal(logLines[0].model, 'mock-translator');
  assert.equal(logLines[0].responseFormat, true);
  assert.equal(logLines[0].hasAuth, false);
  result.requestCount = logLines.length;

  await writeFile(path.join(resultsDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log('\nE2E RESULT:', JSON.stringify(result, null, 2));
  if (problems.length) {
    console.log('\nPAGE PROBLEMS:', problems);
  } else {
    console.log('\nNo pageerror/console.error events captured.');
  }
} catch (error) {
  console.error('\nE2E FAILED:', error.stack || error);
  if (problems.length) console.error('PAGE PROBLEMS:', problems);
  try {
    const pages = context.pages();
    for (let i = 0; i < pages.length; i += 1) {
      await pages[i].screenshot({ path: `${shots}/failure-${i}.png` }).catch(() => {});
    }
  } catch {}
  process.exitCode = 1;
} finally {
  await context.close();
  server.kill('SIGTERM');
}
