# 页面译文归档 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 翻译完成后把译文按页保存到扩展本地 IndexedDB；下次打开同一 URL 自动按原文精确匹配并还原译文，不调用模型，视觉与刚翻译完的页面 1:1。

**Architecture:** 归档保存「序列化原文 `unit.source` → 模型返回的标记译文」条目，不保存 HTML；读取时重新执行现有 `collectUnits` 与 `applyUnitTranslation`，复用占位标记校验与 DOM 重建。后台 Service Worker 通过 IndexedDB 统一读写，内容脚本负责自动还原与浮层状态，设置页负责归档列表与删除。

**Tech Stack:** Chrome MV3、原生 ES Modules、esbuild、IndexedDB、`node:test` + jsdom、Playwright e2e。

**Spec:** `docs/superpowers/specs/2026-12-31-page-archive-design.md`

## Global Constraints

- Chrome 109+ / Manifest V3；不新增权限、不新增 npm 依赖。
- 归档数据库：`native-read`，版本 1，对象仓库 `archives`，主键 `id`；只在扩展本地 IndexedDB 存储。
- 归档主键：`${pageKey}\u0000${targetLanguage}`；`pageKey` = `origin + pathname + search`（忽略 hash），仅接受 `http(s)`。
- 译文重建必须复用 `renderTranslatedFragment` / `applyUnitTranslation`，模型返回文本永远不能作为 HTML 执行。
- 自动还原不得发起任何翻译 API 请求，不要求已配置 API Key。
- 设置页渲染任何页面标题/URL 必须用 `textContent`，打开链接只允许 `http(s)`。
- 文案使用简体中文；每个任务结束运行对应测试并提交，最终运行 `npm run check` 与 `npm run test:e2e`。

## Review Focus

- 页面部分内容变化后重新打开：只还原 `unit.source` 精确匹配的块，变化块保留原文，不能把旧译文错配到新 DOM。
- 损坏的归档记录或标记不完整的译文条目：安全跳过，不抛错、不注入 HTML、不影响其他块还原。
- 归档页面标题/URL 含 HTML 或特殊字符（如 `<img onerror=...>`）：设置页按纯文本显示，不产生可执行节点。
- 目标语言切换后：不能套用其他语言的归档；`NR_ARCHIVE_GET` 按当前设置的语言查找。
- 同一 URL 重复保存或归档含重复原文条目：条目去重且后写覆盖先写，再次打开不重复应用节点。

---

### Task 1: 共享归档数据辅助模块

**Files:**
- Create: `src/shared/archive.js`
- Test: `tests/archive.test.mjs`

**Interfaces:**
- Produces:
  - `pageKeyFromUrl(url: string) -> string`：无效或非 http(s) 返回 `''`。
  - `makeArchiveId(pageKey: string, targetLanguage: string) -> string`
  - `normalizeArchiveEntries(entries) -> Array<{source: string, translated: string}>`：过滤空/非字符串项，按 `source` 去重，后者覆盖前者，`translated` 去除首尾空白。
  - `buildArchiveRecord({ pageKey, url, title, targetLanguage, style, entries, savedAt? }) -> ArchiveRecord | null`：`url` 固定为 `pageKey`，无有效条目或非法 `pageKey` 返回 `null`。
  - `isValidArchive(value) -> boolean`
  - `getArchiveEntryMap(archive) -> Map<string, string>`
  - `matchArchiveUnits(units, archive) -> Array<{unit, translated}>`：按 `unit.source` 精确匹配。
  - `summarizeArchive(archive) -> {id, title, url, targetLanguage, style, savedAt, entryCount} | null`

- [ ] **Step 1: 写失败测试 `tests/archive.test.mjs`**

覆盖以下断言：

```js
assert.equal(pageKeyFromUrl('https://example.com/docs/a?q=1#top'), 'https://example.com/docs/a?q=1');
assert.equal(pageKeyFromUrl('javascript:alert(1)'), '');
assert.notEqual(makeArchiveId('https://example.com/a', 'zh-CN'), makeArchiveId('https://example.com/a', 'ja'));

const record = buildArchiveRecord({
  pageKey: 'https://example.com/docs',
  title: '  <img src=x onerror=alert(1)>  ',
  targetLanguage: 'zh-CN',
  style: 'accessible',
  entries: [
    { source: 'Hello <x0/>', translated: ' 你好 <x0/> ' },
    { source: '', translated: 'bad' },
    { source: 'Hello <x0/>', translated: '你好 <x0/>' },
  ],
  savedAt: 1000,
});
assert.equal(record.id, 'https://example.com/docs\u0000zh-CN');
assert.equal(record.url, 'https://example.com/docs');
assert.deepEqual(record.entries, [{ source: 'Hello <x0/>', translated: '你好 <x0/>' }]);
assert.equal(buildArchiveRecord({ pageKey: 'bad', targetLanguage: 'zh-CN', entries: [{ source: 'a', translated: 'b' }] }), null);

assert.equal(isValidArchive({ schemaVersion: 2, entries: [] }), false);
const map = getArchiveEntryMap(record);
assert.equal(map.get('__proto__'), undefined);
const units = [{ id: 's0', source: 'Hello <x0/>' }, { id: 's1', source: 'Changed' }];
assert.deepEqual(matchArchiveUnits(units, record).map((item) => item.unit.id), ['s0']);
assert.deepEqual(summarizeArchive(record), {
  id: record.id,
  title: '<img src=x onerror=alert(1)>',
  url: record.url,
  targetLanguage: 'zh-CN',
  style: 'accessible',
  savedAt: 1000,
  entryCount: 1,
});
```

再补一个断言：构造源文本为 `__proto__` 的条目能通过 `Map` 正常取到；损坏归档 `getArchiveEntryMap({ schemaVersion: 1, entries: 'bad' })` 返回空 Map 且不抛错。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/archive.test.mjs`
Expected: FAIL，`Cannot find module '../src/shared/archive.js'`。

- [ ] **Step 3: 实现 `src/shared/archive.js`**

导出上面 Interfaces 中的常量和函数；`ARCHIVE_SCHEMA_VERSION = 1`。实现要求：`pageKeyFromUrl` 用 `new URL` 并只允许 `http:`/`https:`；`buildArchiveRecord` 校验 `pageKeyFromUrl(pageKey) === pageKey`，`title` 截取 180 字符；`isValidArchive` 校验版本、字段类型、`id` 与 `pageKey/targetLanguage` 一致；`getArchiveEntryMap` 只读取有效归档并用 `Map` 存 `source -> translated`；`matchArchiveUnits` 遍历 units 精确匹配。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/archive.test.mjs`
Expected: PASS，全部断言通过。

- [ ] **Step 5: 提交**

```bash
git add src/shared/archive.js tests/archive.test.mjs
git commit -m "feat: 添加归档数据辅助模块"
```

---

### Task 2: 后台归档存储与消息接口

**Files:**
- Modify: `src/shared/protocol.js`
- Create: `src/background/archive-service.js`
- Create: `src/background/archive-store.js`
- Modify: `src/background/index.js`
- Test: `tests/archive-service.test.mjs`

**Interfaces:**
- Produces in `protocol.js`: `MSG.ARCHIVE_GET='NR_ARCHIVE_GET'`、`MSG.ARCHIVE_PUT='NR_ARCHIVE_PUT'`、`MSG.ARCHIVE_DELETE='NR_ARCHIVE_DELETE'`、`MSG.ARCHIVE_LIST='NR_ARCHIVE_LIST'`。
- Produces in `archive-store.js`: `createArchiveStore(indexedDBImpl = globalThis.indexedDB) -> { get(id), put(record), remove(id), list() }`，`archiveStore = createArchiveStore()`；`list()` 按 `savedAt` 降序返回完整记录。
- Produces in `archive-service.js`: `handleArchiveMessage(message, { store, loadSettings, now = () => Date.now() }) -> Promise<response | null>`。
  - `NR_ARCHIVE_GET { pageKey }` → `{ ok: true, archive: record|null, prefs: publicPrefs(settings) }`；缺少 `pageKey` 返回 `{ ok:false, error:{code:'INVALID_REQUEST', message} }`。
  - `NR_ARCHIVE_PUT { pageKey, title, targetLanguage, style, entries }` → `buildArchiveRecord(...)`，成功 `{ ok:true, archive: summarizeArchive(record) }`；无有效条目/非法页面返回 `{ ok:false, error:{code:'INVALID_REQUEST', message:'没有可归档的译文。'} }`。
  - `NR_ARCHIVE_DELETE { id }` → `{ ok:true }`；空 id 返回 `INVALID_REQUEST`。
  - `NR_ARCHIVE_LIST` → `{ ok:true, archives: summaries }`，按 `savedAt` 降序。
  - 其他类型返回 `null`。

- [ ] **Step 1: 写失败测试 `tests/archive-service.test.mjs`**

用内存 store（`Map` 实现 get/put/remove/list，`put` 存 `structuredClone`）和可控 `loadSettings` 测试：

```js
// 当前设置 zh-CN：GET 返回 zh-CN 归档；切到 zh-TW 后返回 null。
// PUT 传 3 条（含一条空 source、一条重复 source），存入 2 条且后者覆盖前者，savedAt 来自注入的 now。
// PUT 传非法 pageKey 或空 entries 返回 ok:false, error.code === 'INVALID_REQUEST'。
// DELETE 后 GET 为 null；LIST 返回摘要数组（没有 entries 字段），按 savedAt 从新到旧。
// 未知消息类型返回 null。
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/archive-service.test.mjs`
Expected: FAIL，找不到 `archive-service.js`。

- [ ] **Step 3: 实现协议常量、存储、服务和后台路由**

1. `src/shared/protocol.js` 增加四个常量。
2. `src/background/archive-store.js`：
   - `indexedDB.open('native-read', 1)`，`onupgradeneeded` 创建 `archives` 对象仓库（`keyPath: 'id'`）。
   - `get` 在事务内 `store.get(id)`；`put` 用 `readwrite` 事务 `store.put(record)` 并等待 `tx.oncomplete`；`remove` 同理；`list` 用 `getAll()` 后按 `savedAt` 降序。
   - 打开失败时清空缓存 Promise，允许下次重试；数据库连接 Promise 在模块内复用。
3. `src/background/archive-service.js`：按 Interfaces 实现；`NR_ARCHIVE_GET` 必须用 `publicPrefs(await loadSettings()).targetLanguage` 计算 `makeArchiveId`；`NR_ARCHIVE_LIST` 映射 `summarizeArchive` 并过滤空值后按 `savedAt` 降序排序。
4. `src/background/index.js`：在 `handleMessage` 的 switch 前调用 `const archiveResponse = await handleArchiveMessage(message, { store: archiveStore, loadSettings }); if (archiveResponse) return archiveResponse;`（`loadSettings` 已有）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/archive-service.test.mjs && npm test`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/shared/protocol.js src/background/archive-store.js src/background/archive-service.js src/background/index.js tests/archive-service.test.mjs
git commit -m "feat: 添加归档后台存储与消息接口"
```

---

### Task 3: 内容侧按原文匹配重建归档译文

**Files:**
- Create: `src/content/archive.js`
- Test: `tests/archive-content.test.mjs`

**Interfaces:**
- Consumes: `matchArchiveUnits`、`applyUnitTranslation`、`restoreRecord`。
- Produces: `applyArchiveTranslations(doc, units, archive, htmlLang) -> { records, appliedEntries, applied, missed }`
  - 只应用 `matchArchiveUnits` 命中的条目；单个条目 `applyUnitTranslation` 抛错时捕获并跳过（`console.warn`），其余继续。
  - `applied = records.length`；`missed = units.length - applied`。

- [ ] **Step 1: 写失败测试 `tests/archive-content.test.mjs`**

用 jsdom 构造带链接、行内代码的段落，收集 units，构造归档：

```js
// 1. 命中两个段落时：DOM 文本/链接 href/行内代码与直接用 applyUnitTranslation 的结果一致；
//    applied === 2, missed === 0；appliedEntries 的 source/translated 与归档一致。
// 2. 只归档其中一个 source（页面另一段已变化）：只替换命中块，未命中块保持原文；
//    applied === 1, missed === 1；restoreRecord 后整个容器 innerHTML 恢复原样。
// 3. 归档中某条 translated 缺少标记（例如源文本含 <x0/> 但译文漏掉）：该块保持原文且不抛错，
//    同页另一条合法归档仍正常应用。
// 4. archive 为 null / 无匹配 / 损坏记录：返回 records=[], applied=0, 页面不变。
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/archive-content.test.mjs`
Expected: FAIL，找不到 `src/content/archive.js`。

- [ ] **Step 3: 实现 `src/content/archive.js`**

导入 `matchArchiveUnits` 和 `applyUnitTranslation`；按 Interfaces 遍历匹配并捕获单条异常；返回 `appliedEntries` 供调用方记录已成功归档的条目。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/archive-content.test.mjs && npm test`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/content/archive.js tests/archive-content.test.mjs
git commit -m "feat: 支持按原文匹配重建归档译文"
```

---

### Task 4: 浮层「保存归档」与内容脚本保存流程

**Files:**
- Modify: `src/content/overlay.js`
- Modify: `src/content/index.js`
- Test: `tests/e2e/run.mjs`

**Interfaces:**
- Overlay `showTranslated` 扩展参数：
  `{ languageLabel, units, partial=false, failed=0, fromArchive=false, archived=false, missed=0, archiveError='', onRestore, onRetry, onSettings, onArchive }`
  - 新增 `<button type="button" class="nr-btn nr-btn-ghost" data-role="archive" hidden></button>`。
  - 非 `fromArchive` 时：有 `onArchive` 且未归档显示「保存归档」；`archived` 显示「已归档」并 `disabled`。
  - 保留现有成功态文案与按钮结构（normal 时 secondary 仍为 null，primary 为「还原原文」）。
  - 保存成功后 detail 追加「已保存到本地归档，下次打开会自动还原。」；`archiveError` 非空时 detail 追加「归档保存失败：…」并仍显示可点击的「保存归档」。
- 内容脚本：
  - `startTranslation` 的 run 增加 `entries: [], archived: false, archiveError: '', fromArchive: false, archiveMissed: 0`。
  - `runBatches` 中 `applyUnitTranslation` 成功后向 `run.entries` push `{ source: unit.source, translated: translated.trim() }`。
  - `saveArchive(overlay)` 发送 `NR_ARCHIVE_PUT`：`{ type, pageKey: pageKeyFromUrl(location.href), title: cleanTitle(document.title), targetLanguage: run.language.id, style: run.prefs?.style || '', entries: run.entries }`；成功后 `run.archived = true; run.archiveError = ''` 并重新渲染已翻译浮层；失败设置 `run.archiveError` 并重新渲染，页面保持译文。
  - 渲染已翻译浮层统一函数接收 `run`，调用 `overlay.showTranslated({ ..., onArchive: run.fromArchive ? null : () => void saveArchive(overlay) })`。

- [ ] **Step 1: 在 `tests/e2e/run.mjs` 添加归档保存检查（先失败）**

1. 扩展 `overlayState` 返回 `archive`（`[data-role="archive"]` 的 textContent，hidden 时为 null）、`archiveDisplay`、`archiveDisabled`。
2. 在 `final translation/restore cycle` 之后、`request log sanity` 之前新增隔离 URL 的流程：
   - `setMode('normal')`、`patchStoredSettings({ baseUrl: `${BASE}/v1`, scope: 'main' })`。
   - `page.goto(`${BASE}/docs?archive=1`, { waitUntil: 'load' })`，在 Node 侧保存 `const archivedOriginalMain = await page.evaluate(() => document.querySelector('main').innerHTML)`（页面 reload 后 `window` 变量会丢失，不能放在页面上下文）。
   - `togglePage(`${BASE}/docs?archive=1`)` → 等待成功浮层 → 断言 `archive === '保存归档'`。
   - `clickOverlay(page, 'archive')` → 等待 `archive === '已归档'` 且 disabled，detail 含 `已保存到本地归档`；断言 main 仍为译文（含 `data-native-read` 节点）。
   - 保留页面当前译文状态供 Task 5 继续。

- [ ] **Step 2: 运行 e2e 确认失败**

Run: `npm run test:e2e`
Expected: FAIL，等待 `archive === '保存归档'` 超时（显示为 null）。

- [ ] **Step 3: 实现浮层归档按钮和内容脚本保存流程**

按 Interfaces 修改 `src/content/overlay.js` 与 `src/content/index.js`。浮层 `show()` 配置增加 `archive: config.archive?.onClick || null`，`bind()` 绑定 archive 点击，`setupButton` 处理 archive 文本/隐藏，`archiveButton.disabled = Boolean(config.archive?.disabled)`，`actions.hidden` 同时考虑 archive；`showTranslated` 组装 title/detail/primary/secondary/archive。内容脚本 `finishRun` 与 `retryTranslation` 保持现有状态机语义。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run test:e2e`
Expected: PASS，新增检查通过，既有检查不回归。

- [ ] **Step 5: 提交**

```bash
git add src/content/overlay.js src/content/index.js tests/e2e/run.mjs
git commit -m "feat: 浮层支持保存当前译文归档"
```

---

### Task 5: 打开已归档页面自动还原译文

**Files:**
- Modify: `src/content/index.js`
- Modify: `src/content/overlay.js`
- Test: `tests/e2e/run.mjs`

**Interfaces:**
- 内容脚本新增 `autoApplyArchive() -> Promise<boolean>`：
  - 发送 `NR_ARCHIVE_GET { pageKey: pageKeyFromUrl(location.href) }`；
  - 响应 `{ ok, archive, prefs }`；无归档或 `state.phase !== 'idle'` 时返回 `false`，不发 API 请求；
  - 用 `response.prefs.scope`、`response.prefs.targetLanguage` 执行 `collectUnits`，再用 `applyArchiveTranslations(document, units, archive, getTargetLanguage(prefs.targetLanguage).htmlLang)`；
  - 应用到至少 1 条时构造 `run = { id, cancelled:false, finished:true, completed:0, total:0, failed:0, firstError:null, prefs, language, unitsCount: units.length, entries: appliedEntries, fromArchive: true, archived: true, archiveMissed: missed, archiveError: '' }`，写入 `state.records/state.run/state.phase='translated'`，调用 `ensureNavigationWatch()`，显示 `fromArchive` 浮层并返回 `true`；否则返回 `false` 且不显示浮层。
  - 用 `autoApplySeq` 做竞态保护：`startTranslation` 与导航清理时递增 `autoApplySeq`；所有 `await` 之后检查 `seq === autoApplySeq && state.phase === 'idle'`，避免与用户手动操作互相覆盖。
  - 初始化时调度一次：`document.readyState === 'complete'` 立即调用，否则 `window.addEventListener('load', ..., { once: true })`。
  - `handleNavigationEvent` 清理旧页面后调用 `autoApplyArchive()`；若成功则重新 `ensureNavigationWatch()`，无归档则保持 watcher 停止。
- Overlay `fromArchive` 状态：
  - title：`missed > 0 ? '已从本地归档还原大部分' : '已从本地归档还原'`；tone 用 warn/success。
  - detail：`missed > 0 ? '已还原 ${units} 处正文；还有 ${missed} 处页面内容与归档不一致，已保留原文。' : '已还原 ${units} 处正文，没有调用翻译服务。'`
  - primary「还原原文」，secondary「重新翻译」（`onRetry`），archive 按钮隐藏。

- [ ] **Step 1: 在 `tests/e2e/run.mjs` 添加自动还原检查（先失败）**

在 Task 4 的归档保存检查之后追加：

1. 在 Node 侧保存 `const archivedTranslatedMain = await page.evaluate(() => document.querySelector('main').innerHTML)`，并取 `/__stats` 的 `requestCount` 为 `before`。
2. `await page.reload({ waitUntil: 'load' })`，等待浮层 `title === '已从本地归档还原'`（baseline 当前会超时/无浮层）。
3. 断言 `main.innerHTML === archivedTranslatedMain`、`document.querySelectorAll('main [data-native-read]').length > 0`、链接/代码/DOM 关键属性仍正确；再取 `/__stats`，断言 `requestCount === before`（自动还原没有请求模型）。
4. 断言浮层 `primary === '还原原文'`、`secondary === '重新翻译'`、`archive === null`。
5. `togglePage` 还原 → 浮层隐藏 → 断言 `main.innerHTML === archivedOriginalMain`。
6. 再次 `page.reload({ waitUntil: 'load' })` → 等待自动还原浮层 → `clickOverlay(page, 'secondary')`（重新翻译）→ 等待成功浮层 `title === '已译为简体中文'`，断言 `/__stats.requestCount > before` 且 archive 按钮显示「保存归档」；点击归档等待「已归档」覆盖旧记录。再 `page.reload({ waitUntil: 'load' })` 等待自动还原浮层，断言 `document.querySelectorAll('main [data-native-read]').length` 与首次自动还原一致（覆盖保存后条目没有重复）。保持译文状态供 Task 6 删除测试。

- [ ] **Step 2: 运行 e2e 确认失败**

Run: `npm run test:e2e`
Expected: FAIL，reload 后未出现「已从本地归档还原」浮层。

- [ ] **Step 3: 实现自动还原、竞态保护与浮层归档来源状态**

按 Interfaces 修改 `src/content/index.js` 与 `src/content/overlay.js`。确保初始化自动还原在未配置 API Key 时也执行；还原原文（`restoreAndReset`）后不会自动再次套用归档。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run test:e2e`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/content/index.js src/content/overlay.js tests/e2e/run.mjs
git commit -m "feat: 打开已归档页面自动还原译文"
```

---

### Task 6: 设置页归档管理、文档与全量验证

**Files:**
- Modify: `public/options.html`
- Modify: `src/options/options.js`
- Modify: `public/options.css`
- Modify: `tests/options.test.mjs`
- Modify: `tests/e2e/run.mjs`
- Modify: `README.md`
- Modify: `docs/architecture.md`

**Interfaces:**
- 设置页新增 `<section class="card archive-section">`（位于 `.layout` 内、form 与 aside 之后），含 `#archive-list` 与 `#archive-empty`。
- `src/options/options.js`：
  - 导入 `MSG`、`getTargetLanguage`。
  - `loadArchives()` 发送 `NR_ARCHIVE_LIST`，用 `response.archives`（缺失按 `[]`）渲染列表；空列表显示 `#archive-empty`。
  - 每条 `summary` 渲染标题（空则 URL）、URL、目标语言 label、`new Date(savedAt).toLocaleString('zh-CN')`、`entryCount` 处；「打开」用 `<a target="_blank" rel="noreferrer">` 且仅在 URL 以 `http://`/`https://` 开头时设置 `href`；「删除」点击后 `window.confirm('删除这条本地归档？')`，确认后发送 `NR_ARCHIVE_DELETE { id }`，成功后重新 `loadArchives()` 并 toast「归档已删除」。所有动态文本用 `textContent`。
- CSS：`.archive-section { grid-column: 1 / -1; }`，列表项/元信息/操作按钮样式与现有卡片风格一致，窄屏折行。

- [ ] **Step 1: 在 `tests/options.test.mjs` 添加失败测试**

新增独立 test：jsdom 里 mock `chrome.runtime.sendMessage`：
- `NR_TEST_CONNECTION` 返回成功；
- `NR_ARCHIVE_LIST` 返回一条归档，`title: '<img src=x onerror="window.__xss=1">'`，`url: 'https://example.com/docs'`，`targetLanguage:'zh-CN'`，`savedAt: 1700000000000`，`entryCount: 19`；
- `NR_ARCHIVE_DELETE` 返回 `{ok:true}` 并记录 id。
`window.confirm = () => true`。断言：列表项出现，标题文字原样显示且容器内不存在 `img`；链接 `href` 为归档 URL；点击删除发出 `{type:'NR_ARCHIVE_DELETE', id: ...}`，列表变空并显示空状态文案。再断言若归档 URL 为 `javascript:alert(1)`，不渲染可点击的 `href`（或被忽略）。

Run: `node --test tests/options.test.mjs` → FAIL（页面尚无归档列表元素/请求）。

- [ ] **Step 2: 实现设置页归档列表、删除与样式**

按 Interfaces 修改 `public/options.html`、`public/options.css`、`src/options/options.js`；初始化时调用 `loadArchives()`（不让列表失败阻塞设置表单初始化）。

- [ ] **Step 3: 运行选项测试确认通过**

Run: `node --test tests/options.test.mjs`
Expected: PASS，原测试与新增归档测试均通过。

- [ ] **Step 4: 在 `tests/e2e/run.mjs` 添加归档删除检查并更新文档**

1. 在 Task 5 流程之后（使用已保存的 `archivedOriginalMain` 做原文对照）：
   - `await options.reload()`，等待归档列表出现包含 `/docs?archive=1` 的条目；断言标题/语言/数量文案可见。
   - `options.once('dialog', (dialog) => dialog.accept())`；点击该条目的删除按钮；等待该条目消失。
   - `await page.goto(`${BASE}/docs?archive=1`, { waitUntil: 'load' })`，等待 `main` 后等待 500ms，断言无 `#native-read-overlay-host`（或浮层隐藏）、`main.innerHTML === archivedOriginalMain`（不含 `data-native-read`），且 mock 请求数不再增加。
2. 更新 `README.md`：功能列表、使用步骤（翻译后保存归档、重开自动还原）、本地归档数据位置与删除、隐私/权限、已知限制（需原页面可访问、页面变化不自动补译、清除扩展数据丢失）。更新测试数量为实际数字。
3. 更新 `docs/architecture.md`：模块表加入归档模块、数据模型与保存/自动还原流程、状态机说明、验证策略（实际测试项数）。

- [ ] **Step 5: 运行全量验证**

Run: `npm run check`
Expected: 全部单元/jsdom 测试 PASS，构建成功输出 `Built NativeRead ...`。

Run: `npm run test:e2e`
Expected: 所有 e2e 检查 PASS，无 pageerror/console.error。

- [ ] **Step 6: 提交**

```bash
git add public/options.html src/options/options.js public/options.css tests/options.test.mjs tests/e2e/run.mjs README.md docs/architecture.md
git commit -m "feat: 设置页管理本地归档并更新文档"
```
