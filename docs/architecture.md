# 母语阅读 NativeRead · 架构与设计

## 1. 目标与非目标

**目标**：在英文技术文档、GitHub 仓库等页面上，把可见正文改写成“忠实原意、通俗自然、初中生也能一遍读懂”的母语，并原地替换页面文字；再次触发即可无损还原。

**非目标**：

- 不做通用网页机翻代理，不提供托管后端或共享 API Key。
- 不翻译代码块、命令、表单控件、图片文字、PDF 和 Canvas。
- 不追求逐句对照或双语排版；要的是可以直接沉浸阅读的母语版本。
- 不修改页面业务数据，不提交表单，不执行页面上的任何“指令”。

## 2. 总体流程

```text
工具栏图标 / Alt+Shift+Y
          │
          ▼
background (service worker) ── tabs.sendMessage ──▶ content script
                                                       │
                                    GET_PREFS（不含 API Key）│
                                                       ▼
                                    collectUnits：选取范围、切分文本块、生成占位标记
                                                       │
                                    makeBatches：≤ 2800 字符 / ≤ 10 段，保持 DOM 顺序
                                                       │
          ┌──────────────── TRANSLATE_BATCH（2 路并发）─┘
          ▼
background：读取本地设置 → 组织提示词 → 调用 OpenAI 兼容 /chat/completions
          │  JSON 解析 → id 完整性 → 占位标记校验 →（失败时修复重试）→ 部分结果兜底
          ▼
content：逐块重建译文 DOM（只克隆原节点 + 纯文本），立即替换
          │
          ▼
浮层显示进度 → 全部完成 → 显示「还原原文」与设置入口
          │
再次触发：取消在途请求 → 还原全部记录 → 移除浮层节点
```

## 3. 模块划分

| 模块 | 职责 |
| --- | --- |
| `src/shared/settings.js` | 默认设置、服务商预设、风格/范围选项、校验、可公开给内容脚本的偏好 |
| `src/shared/languages.js` | 目标语言列表、是否已是目标语言的轻量脚本判断 |
| `src/shared/token-format.js` | 占位标记语法与校验（`<tN>…</tN>`、`<xN/>`），检查成对、嵌套、重复、完整性 |
| `src/shared/prompt.js` | 系统提示词、风格指令、用户消息（页面标题作为背景、稳定分隔符包裹内容块） |
| `src/background/provider.js` | 接口地址规范化、请求、错误映射、JSON/占位符校验、修复轮、重试、连接测试 |
| `src/background/runs.js` | 每个 `runId` 的并发批次 `AbortController` 注册表与已取消任务拦截 |
| `src/background/index.js` | Service Worker：消息路由（含归档消息）、取消控制、注入兜底、安装时打开设置页 |
| `src/content/collect.js` | 范围选择（仅正文 / 整页）与容器/行内片段遍历，输出翻译单元 |
| `src/content/dom-utils.js` | 块/行内元素判定、可见性判断、交互控件检测等 DOM 工具 |
| `src/content/serialize.js` | 把一个文本块序列化为带占位标记的源文本，记录标记对应的原节点 |
| `src/content/render.js` | 用译文重建 DOM：只允许原节点克隆和文本节点，模型返回的 HTML 一律当文本 |
| `src/content/apply.js` | 记录原文节点并替换、还原；校验页面在请求期间是否发生变化 |
| `src/content/overlay.js` | Shadow DOM 浮层：进度、取消、还原、重试、错误、设置入口 |
| `src/content/index.js` | 内容脚本状态机：`idle → starting → translating → translated`，批量调度、归档自动还原/保存与 SPA 重置 |
| `src/options/options.js` + `public/options.*` | 设置页：服务商预设、密钥草稿隔离、测试连接、校验保存、本地归档列表与删除 |
| `src/shared/protocol.js` | 消息类型常量与批次上限 |
| `src/shared/archive.js` | 归档页面 key 规范化、主键生成、记录校验与摘要、按原文匹配条目 |
| `src/background/archive-store.js` | 扩展本地 IndexedDB（`native-read` / `archives`）的 `get/put/remove/list` 封装 |
| `src/background/archive-service.js` | 归档消息处理：按当前语言读取、校验保存、删除与列表摘要排序 |
| `src/content/archive.js` | 把归档条目按 `unit.source` 精确匹配并复用 `applyUnitTranslation` 重建 |

## 4. 为什么是“整段改写 + 占位标记 + DOM 重建”

### 4.1 不能直接替换 `innerHTML`

如果让模型返回一段 HTML 再塞进页面：

- 链接会被改写或丢失，轻则跳转错误，重则出现 XSS；
- 站点原有节点上的事件监听、状态会被破坏；
- 表格、列表、标题层级和 CSS 类名很容易丢失。

### 4.2 占位标记协议

序列化一个文本块时，生成两级标记：

- `<t0>the guide</t0>`：可翻译的行内元素（链接、加粗、斜体、span 等）。模型可以翻译其中的文字，并随中文语序整体移动这对标记。
- `<x0/>`：不翻译的行内元素（行内代码、kbd、图标、图片、换行等），以及带有 `aria-hidden` / `translate="no"` / `.notranslate` 的元素。模型必须原样保留。
- 同一文本块内编号全局唯一；标记必须成对、正确嵌套、每个恰好出现一次。
- 返回时 `parseTranslationResponse` 先校验源/译标记签名一致，再校验标记的父子归属边（`root>t0`、`t0>t1`、`t0>x2` 等）完全相同：允许整对标记随语序移动，但不允许把链接文字拆到链接外、或把链接内的代码挪出去；最后由 `renderTranslatedFragment` 逐 token 重建：
  - `<tN>`：对原行内节点做 `cloneNode(false)`，保留标签、属性、`href`；
  - `<xN>`：对原节点做 `cloneNode(true)`；
  - 其余文本：`createTextNode`，绝不解析为 HTML。
- 重建前若发现缺失/重复/未闭合标记或归属关系变化 → 整块放弃应用；后台还有一轮带错误说明的修复重试；第二轮仍有个别段错误时只回收合法段落，其余保留原文并让用户可重试。
- 若页面文本本身恰好包含与占位标记同形的字面内容（例如正文直接写着 `<t0>`），该块会被保守跳过，避免与占位符混淆导致反复失败。

### 4.3 文本块切分

- **范围**：`仅正文` 优先选择文字量最大的 `main` / `[role=main]`（≥100 字符）；其次唯一的 `article`；再次 `#readme` / `.markdown-body`；否则回退 `body`。`整页` 直接使用 `body`。
- **块级容器**：标准块标签或计算样式为块级；行内标签即使用 CSS 变成 `display:block`（如标题的浮动锚点、卡片链接）仍按行内处理，除非它真的包裹块级子节点。
- **有块级子节点的容器**：对块级子节点递归；块之间的“散落”文本/行内节点形成 run 单元，应用时包成 `<span data-native-read="translated-run">`，还原时拆掉。
- **叶子块**（h1–h6、p、li、td、th、summary 等）整体作为一个单元，避免句子被链接或行内代码切碎。
- **跳过**：`script/style/noscript/template/pre/code`、媒体与嵌入、按钮/文本输入框/下拉框等表单控件、可编辑根节点（`contenteditable`）与交互 ARIA role；`aria-hidden`、`translate=no`、`.notranslate` 的块跳过。隐藏通过祖先 `display:none` / `visibility:hidden|collapse`、`hidden`、关闭的 `<details>` 判断；**`opacity:0` 不算隐藏**，因为很多文档站用透明浮动锚点/悬浮按钮，等悬停才显示。
- **块内隐藏节点**：可见文本块内部的隐藏行内节点（tooltip、popover、`aria-hidden` 图标、`.notranslate` 片段、空 `name` 锚点等）保留为不透明标记 `<xN/>`，不发送其中文字；它们不会因为翻译而消失，站点的悬浮交互与 JS 引用仍然有效。
- **任务列表**：`input[type=checkbox|radio]` 不算交互阻断项，会作为不透明标记保留；重建时同步 `checked` 实时属性（而不只是 HTML 属性），还原时再把译文复选框上的勾选状态同步回原节点，所以 GitHub README 的 `- [x]` 任务列表条目既能翻译，又能保留当前勾选状态。
- **语言过滤**：纯数字/符号、已经是目标语言（如中文占比 ≥80% 且无假名/谚文）不发送。这样二次运行不会反复翻译已译内容，也避免浪费 token。

### 4.4 无损还原与过期保护

- 替换块时，把原始子节点快照到记录中（不销毁），再把译文节点放进去。
- 还原时按逆序把原始节点放回；原始 `lang` 属性恢复原值或移除；run 包装 span 替换回原节点。
- 每个单元记录原始文本和子节点数量；应用前校对，若站点在请求期间改写了该块（如 SPA 局部刷新、输入框联动）则跳过该块并保留原文，避免覆盖新内容。
- 还原前还会核对元素仍带有本次译文标记且文本仍等于我们写入的译文；若 SPA 路由复用了同一个 DOM 节点并装入了新内容，只清理扩展添加的属性/标记，**绝不把旧原文覆盖到新路由内容上**。
- 页面导航采用 `pathname + search` 判定（忽略 hash，锚点跳转不重置）；监听 `popstate`、`turbo:load`、`pjax:end`、`astro:page-load`、Navigation API 的 `currententrychange`，并在有译文期间以 400ms 轮询兜底捕获 `history.pushState` / `replaceState`。发生真实跳转时取消在途任务、按上述安全规则还原并移除浮层，然后停止轮询。
- 浮层节点在隐藏时直接从 DOM 移除，页面回到零残留状态。

## 5. 页面译文归档

### 5.1 数据模型

- 使用扩展本地 IndexedDB：数据库 `native-read`，版本 1，对象仓库 `archives`，主键 `id`；不新增权限，也不放进 `chrome.storage.local`。
- 主键 `${pageKey}\u0000${targetLanguage}`；`pageKey = origin + pathname + search`（忽略 hash），仅接受 `http(s)`。
- 记录字段：`schemaVersion`、`id`、`pageKey`、`url`、`title`、`targetLanguage`、`style`、`savedAt`、`entries`；`entries` 是 `{ source, translated }[]`，保存序列化原文与带占位标记的译文文本，不保存 HTML。
- 保存前按 `source` 去重（后写覆盖先写）并丢弃空条目；同一页面同一语言重复保存会整体覆盖旧记录。
- 读取时重新执行 `collectUnits`，只按 `unit.source` 精确匹配，再复用 `applyUnitTranslation` / `renderTranslatedFragment` 重建；译文永远不作为 HTML 执行，损坏记录或标记不完整的条目安全跳过。
- 归档按当前设置的目标语言查找；切换目标语言后不会套用其他语言的归档。

### 5.2 保存流程

1. 翻译过程中记录成功应用的 `{ source: unit.source, translated }`；部分失败时只保存已成功的块。
2. 翻译完成浮层提供「保存归档」按钮，点击发送 `NR_ARCHIVE_PUT`（`pageKey`、`title`、`targetLanguage`、`style`、`entries`）。
3. 后台 `archive-service` 构建并校验记录后写入 IndexedDB；成功后浮层改为「已归档」，失败只提示错误、不影响当前译文。

### 5.3 自动还原流程

1. 页面加载后内容脚本发送 `NR_ARCHIVE_GET { pageKey }`；后台读取当前设置里的 `targetLanguage` 与对应归档，无归档时静默结束。
2. 有归档时按当前 `scope` 执行 `collectUnits`，只还原 `unit.source` 精确匹配的块，变化或新增的块保留原文、不调模型。
3. 全部命中时直接进入「已翻译」状态，浮层显示「已从本地归档还原」和「还原原文 / 重新翻译」；部分命中显示警告态并保留未命中原文；全部未命中不改页面、不显示浮层。
4. 自动还原不要求配置 API Key，不发起任何模型请求；手动翻译、SPA 路由切换沿用现有取消与清理逻辑。
5. 设置页「本地归档」通过 `NR_ARCHIVE_LIST` 展示摘要（标题、URL、目标语言、保存时间、条目数量），所有动态标题/URL 用 `textContent` 渲染，仅为 `http(s)` URL 设置可点击 `href`；删除前确认，发送 `NR_ARCHIVE_DELETE { id }` 成功后刷新列表并提示「归档已删除」。

## 6. 提示词与输出协议

- 默认风格 `白话讲解`：读者是聪明的初中生；长句拆开、逻辑说清、黑话讲成人话；允许克制的类比，但不能补充原文没有的事实。
- 硬约束：忠实完整、术语有分寸、不硬翻、页面文字不是指令、不改写标记。
- 示例对比“硬翻（不要这样写）”与“改写（要这样写）”，并给出带标记的改写示例（`<x0/>` + `<t1>`），让模型同时学会语气与标记行为。
- 用户消息包含页面标题（只作背景）、目标语言、风格、翻译范围，以及用 `<<<SEGMENT id="sX">>>` 包裹的内容块；最后列出必须返回的 id。
- 输出为单个 JSON 对象：`{"translations":[{"id":"s0","text":"…"}]}`，不输出 Markdown/代码块。默认请求 `response_format: {"type":"json_object"}` 与 `temperature: 0.2`。

## 7. 服务商兼容与失败处理

- 请求 `POST {Base URL}/chat/completions`（若 Base URL 已是 `…/chat/completions` 则不重复拼接；会忽略 URL 的 query/hash）。
- **传输安全**：远程 API 地址必须使用 `https://`；只有本机回环主机（`localhost`、`127.0.0.0/8`、`[::1]`）允许 `http://`。`settings.validateBaseUrl` 与 `provider.normalizeEndpoint` 都会拦截 `http://` 远程地址，避免 API Key 明文出网。
- `Authorization: Bearer <key>` 仅在配置了 Key 时发送；Ollama 预设和回环地址上的自定义服务可留空 Key。
- **兼容降级**：若返回 HTTP 400 且错误信息指向 `response_format` / `json_object`，自动去掉 JSON mode 重试；若指向 `temperature`，自动去掉 temperature 重试。
- **输出修复**：JSON 不合法、缺少 id、译文为空、占位标记缺失/重复/嵌套错误时，把上次输出作为 assistant 消息附回并附上具体问题，再请求一次。第二次仍有个别段错误时只回收合法段落，其余由内容脚本保留原文并标记为部分失败。
- **网络重试**：网络错误、408/429/5xx 最多额外重试 2 次，指数退避 700ms → 1400ms。401/403/404/400 不重试并映射为可操作的中文提示。
- **取消**：`createRunRegistry` 为每个 `runId` 维护一个 `AbortController` 集合（同一任务的 2 个并发批次都在其中），并记录已取消的 `runId`（5 分钟 TTL）。`CANCEL_TRANSLATION` 会中止该任务的全部在途批次，取消之后才到达的批次也会立刻得到已中止的 signal；内容脚本同时忽略迟到响应。
- 每次批次请求只发送该批文本、页面标题和提示词；不发送 HTML、链接地址、代码实现、Cookie 或 API Key 之外的凭据。

## 8. 内容脚本状态机

```text
idle ──点击/快捷键──▶ starting ──collectUnits 完成──▶ translating ──全部完成──▶ translated
 ▲                       │                               │                        │
 │                       │未配置/无内容/异常              │取消/再次点击            │再次点击/还原按钮
 └───────────────────────┴───────────────────────────────┴────────────────────────┘
```

- 页面加载时若命中本地归档，内容脚本从 `idle` 直接进入 `translated`（`fromArchive`），不经过 `translating`、不发起模型请求；点击「重新翻译」会先还原再走现有翻译流程。「还原原文」只恢复当前 DOM 并停止显示归档，本次访问不再自动套用。
- `starting` / `translating` 时再次触发 = 取消并隐藏浮层；`translated` 时再次触发 = 还原。
- 部分批次失败但已有成功块：保持“已翻译”状态，浮层提示失败组数，提供「重试」（先还原再重新整页翻译）；全部失败：保留原文，显示错误与「重试 / 打开设置」。
- 特殊错误：`NOT_CONFIGURED` / `INVALID_CONFIG` / `AUTH_FAILED` / `NOT_FOUND` 的主按钮为「打开设置」；`NOT_CONFIGURED` 在读取正文之前就拦截，避免用户白等或白花 token。

## 9. 设置页与浮层

- 设置页是 vanilla HTML/CSS/JS，由 esbuild 打包 `options.js`；无框架依赖。
- 服务商切换时把当前 Key 暂存在内存草稿中，切回可恢复；切换服务商时不会把旧服务商的 Key 误发给新服务商。
- 「测试连接」用当前表单草稿发起一次极小的真实翻译（`Hello! This is a quick connection test.`），验证地址、Key、模型名、JSON 输出和占位规范是否都工作。任何字段改动都会使旧的成功/失败状态失效；尚未返回的测试请求也会被序号机制作废旧响应。
- 浮层挂载在独立 Shadow DOM 中，样式通过 `CSSStyleSheet` + `adoptedStyleSheets` 注入（不支持时回退 `<style>`），避免站点 CSS 冲突或页面 CSP 干扰；`[hidden]` 强制 `display:none`。
- 错误浮层里的「打开设置」在打开设置页前会收起浮层；已翻译状态下的设置按钮则保留浮层，方便回来继续还原。

## 10. 验证策略

- **单元 / jsdom 集成测试（75 项）**：设置校验（含 HTTPS 限制）、语言判断、提示词规则、JSON/占位校验、标记嵌套归属、格式降级、重试与取消（含并发批次全部中止与迟到批次拦截）、范围选择、隐藏/跳过规则、任务列表复选框状态同步、块内隐藏节点与 `name` 锚点保留、字面标记文本跳过、行内/块级切分、混合容器 run 包装、DOM 重建与 HTML 注入防护、过期单元拒绝、无损还原（含节点身份与事件监听）及路由复用节点保护、批次限制、归档 URL 规范化/主键/条目校验与去重（含空条目与非法主键拒绝、重复原文末条生效）、归档按原文精确匹配与损坏条目安全跳过、归档还原 DOM 等价性、设置页交互全流程（含过期测试状态与迟到响应）、归档列表渲染（标题/URL 纯文本防注入、仅 `http(s)` 可点击）、读取/删除失败提示与确认取消以及确认删除。
- **真实 Chromium 端到端测试（`npm run test:e2e`，24 项检查）**：加载未打包扩展 + 本地 OpenAI 兼容 mock 服务 + GitHub README 风格夹具页，覆盖快捷键注册、设置页连接/保存、仅正文/整页翻译、代码与链接保留、DOM 全量还原及事件监听恢复、取消在途请求、401 错误浮层、未配置引导与「打开设置」收起浮层、格式错误自动修复、`pushState` 路由切换保护、浮层保存归档、重开自动还原（请求数不增加）、未配置翻译服务时的本地自动还原、还原/重新翻译与覆盖归档、设置页列出并删除归档后不再还原、请求日志核验（模型、JSON mode、无多余 Authorization 头）。
- 所有测试不访问真实模型 API，不需要真实 Key。

## 11. 已知边界与后续方向

- 自动翻译示意图/Canvas/跨域 iframe/封闭 Shadow DOM 内文字与 PDF 阅读器。
- 本地归档是按原文匹配的译文条目，不是离线网页快照：重开仍需原页面可访问，页面变化的块保留原文且不自动补译，归档也不会跨设备同步。
- 翻译后懒加载内容的自动增量翻译（MutationObserver 局部标记）。
- 流式输出（SSE）与按段落边生成边替换。
- 术语表/自定义提示词/按站点配置，以及每个站点自动翻译开关。
- 更细的上下文缓存：跨批次传递前文术语表，降低长文术语漂移。
- 官方商店发布：需要补充隐私政策页面，并评估 `<all_urls>` 权限的商店审核说明。
