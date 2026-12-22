# 伴工室（dsh-work-backdrop）设计文档

- 日期：2026-12-21
- 状态：待评审（评审通过后才开始写代码）
- 工作名：包 `dsh-work-backdrop`，显示名「伴工室」；宣传语「上班来一趟我的伴工室」

## 1. 目标

给 DSH 桌面端加一个「带左侧栏入口」的插件：主窗口里始终有一层非会话层（webview），显示抖音视频页面（推荐 / 关注，可手动切换、网页全屏、自动连播），内容来源也可以切成用户填写的任意 http(s) 链接。

- agent 在当前正在看的对话里干活 → 非会话层自动浮到顶层，独占窗口。
- 空闲、等审批 / 等提问 / 等计划确认、完成、出错 → 会话层回到上面，非会话层退到下面并**暂停播放**。
- 会话层在非会话层之上时，主区域背景半透明（可调），把非会话层当成背景。
- 完成后默认 A：暂停并回到会话；设置里关掉「结束后自动暂停」即 B：会话层半透明盖在上面、视频**静音**继续播。
- 只关注当前在看的对话；后台会话不影响。
- 只支持桌面端（Electron）。普通浏览器打开 DSH Web 时插件显示「仅桌面版可用」。

非目标（v1 不做）：点赞 / 评论 / 搜索等抖音自动化、多标签拖拽（v2）、后台/多会话联动、移动端、非桌面环境降级播放。

## 2. 参考的现有插件

`dsh-workdouyin@0.1.0`（已安装于本机 profile）是右侧栏标签页形态，不是浮层形态；但以下经验直接复用：

- **状态来源**：客户端 `ctx.uiSession.sessionStatus` 快照（Map: sessionId → `{ running, pendingInteraction, completionUnread, completionFailed }`），`phaseOf()` 中 `pendingInteraction` 优先于 `running`；「等待」即审批 / 提问 / 计划确认。
- **桌面 webview 桥**（指 DSH Desktop 自带 preload 暴露的 `window.dshDesktop.browser`，不是第三方包、不需要安装 `dsh-bridge-browser` 之类组件，也不同于编码助手的 Chrome browser 扩展桥）：`globalThis.dshDesktop.browser.acquire(workspaceKey)` → `{ lease, partition }`；`<webview>` 必须设 `name=lease`、`partition=partition`、`src="about:blank#"+lease`；`onOpenRequested(lease, cb)` 接管 `window.open`；`release(lease)` 释放。主机侧强制沙箱、禁 node / 下载 / 权限请求，只允许 http/https 且禁止访问 DSH 自身地址。**为什么必须用它**：插件代码跑在 DSH 的 Electron 渲染进程里（上下文隔离、无 Node），主进程的 `will-attach-webview` 只放行持有有效 lease 且 partition 匹配的 `<webview>`；普通 `<iframe>` 会被抖音的 X-Frame-Options / CSP 拦截，跨域也控制不了播放。这是桌面端自带的官方入口，`dsh-workdouyin` 的 package.json 没有任何 bridge 依赖，只在运行时读 `globalThis.dshDesktop.browser`。
- **分区生命周期**：`acquire` 用固定 `workspaceKey`（它用 `'dsh-workdouyin'`）可在同一次 DSH 运行内复用同一分区，所以切换层、重新 acquire 不会丢登录态；但分区名是主机进程启动时随机生成、不带 `persist:` 前缀（Electron 里不带 `persist:` 的 `session.fromPartition()` 是纯内存会话），**DSH 重启后要重新登录**（它的 README 也写了这点）。宿主源码（`lib/types/browser-guests.js` 的 `DesktopBrowserGuests.acquire`）只是 `partition = \`dsh-sidebar-browser-${randomUUID()}\`` → `session.fromPartition(partition)`；预加载只暴露 `browser.acquire / release / onOpenRequested`，没有 session、cookie 或「请求持久分区」的接口。所以纯插件**无法**持久化登录态：guest 沙箱也拿不到 HttpOnly cookie，手动导出 / 回灌凭据既不可靠也不安全，不做。
- **播放控制**：在 guest 内 `executeJavaScript` 找面积最大的 `<video>` 调 `play()`；被拦时降级 `muted=true` 再试；暂停用 `pause()` 并周期性重试 + 监听 `media-started-playing` 再暂停。自动播放、登录框、站点改版都会影响效果。
- **状态机骨架**：`newTracker()/foldPhase()` 区分 `startedNew`（新的工作区间）、`resumed`（等待后继续，同一轮）、`becameWaiting`、`finished`，并用 `completionFailed` 区分出错。
- **工程形态**：host 半是空插件；客户端单文件 `lib/client.js`（`window.__ModuleLoader__.load` 格式，只依赖内置 `react`），偏好存 `localStorage`；纯逻辑单测 + 假 ctx 的集成测试。
- 许可证：MIT（原 `MathewWuZJ/dsh-tv` / `ZHIFANSONG/dsh-workdouyin`）。若复用代码片段，会在 `THIRD_PARTY_NOTICES.md` 保留版权声明。

与它不同的地方：它把抖音放在右侧栏标签里；我们要的是整窗浮层 + 垫底半透明，所以布局层与播放控制要新写，状态判定与 webview 生命周期管理借鉴它。

## 3. 用户可见行为

### 3.1 两层与两个位置

- **非会话层（视频层）**：插件从模块加载起就持有的一份 webview，挂在插件自有的整窗宿主里；启用期间一直存在，不随切层销毁（页面位置、登录态、播放进度都在）。
- **会话层**：DSH 原本的界面。
- 位置只有两种：`视频层在上`（盖住整个 DSH 窗口，可交互）与 `会话层在上`（DSH 正常可见，主区域背景半透明，可透出下面的视频层，视频层不可交互）。
- 总开关关闭：暂停并销毁层（移除 DOM、释放 lease、恢复会话层不透明）；重新打开时重建并重新加载来源。

### 3.2 状态表（默认设置）

会话阶段只取「当前在看的对话」这一条 `SessionStatus`：

| 当前对话状态 | 判定 | 层位置 | 播放 |
| --- | --- | --- | --- |
| 干活中 | `running === true` 且无 `pendingInteraction` | 视频层在上 | 尝试播放（自动播放开时，有声→被拦则静音并提示） |
| 等你 | `pendingInteraction` 非空（审批 / 提问 / 计划确认） | 会话层在上 | 暂停 |
| 完成 | 工作区间结束，`completionFailed !== true` | 会话层在上 | 默认 A：暂停；关闭「结束后自动暂停」即 B：静音继续播 |
| 出错 | 工作区间结束且 `completionFailed === true` | 会话层在上 | 暂停 |
| 空闲 / 从未工作 / 没有在看的对话 / 插件设置页打开 | `running !== true` 且没有工作区间 | 会话层在上 | 暂停 |
| 手动「切去视频层」 | 见 3.3 | 视频层在上 | 播放 |

基本规则：**视频层在下就暂停**。唯一例外是 B（完成态 + 「结束后自动暂停」关闭）：视频层在下、静音续播、会话层按透明度半透明盖在上面。

「层在上时播放」的含义：进入「在上」时发一次播放意图，不持续对抗用户在页面里自己点的暂停；暂停意图则持续生效（周期复查 + `media-started-playing` 再暂停），直到变成播放意图。

### 3.3 手动操作与优先级

控件（任意时刻可用，总开关开着时）：顶栏状态胶囊 + 快捷键（默认 `Ctrl+Alt+D`，窗口聚焦时生效），点一下在两层间切换；左侧栏入口与顶栏齿轮见 3.5。

- **手动切回会话（干活中）**：立即生效。`sessionPin` 接管到**下一次新的工作区间**（你下一次发消息）才恢复自动；同一轮里等审批后继续干活（`waiting → running`）不解除。此时视频层在下 → 暂停。
- **手动切去视频层（空闲 / 等你 / 完成 / 出错时）**：立即生效并播放，`videoPin` 保持，不因完成或开始/结束工作被打断，直到你手动切回会话或关总开关。期间若进入新的工作区间，仍保持在上。
- 手动操作永远优先于自动切换且立即生效（无防抖）。
- 自动切换防抖：连续处于「干活中」约 1 秒才上浮；离开「干活中」约 1 秒才下落并暂停。等待 / 完成 / 出错 / 切走会话都立即开始下落计时；短于阈值的抖动不引起闪切。

### 3.4 总开关之外的行为开关

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 总开关 | 开 | 关：暂停、销毁层、恢复会话层不透明、隐藏状态胶囊；重新打开重建。 |
| 自动切换非会话层 / 会话层 | 开 | 关：不自动切层，层停在用户手动放的位置；播放仍遵守「在下就暂停」。 |
| 干活时自动播放 | 开 | 只作用于自动上浮：上浮后尝试播放；关则只上浮、不自动播，用户可在页面里自己点播。手动切去视频层始终播放。 |
| 结束后自动暂停 | 开 | 开 = A（暂停）；关 = B（完成时视频层保持在下、静音续播、半透明会话盖在上面）。出错 / 等待不受此项影响，始终暂停。 |
| 会话层不透明度 | 85% | 滑杆 30%–100%。仅当非会话层存在时生效；改的是主区域背景面，不改文字、输入框、菜单。 |
| 内容来源 | 抖音 | 可选「自定义链接」+ URL 输入框（仅 http/https，空或非法不生效并提示）。切换后重新加载 guest。 |
| 自动播放时静音 | 关 | 开则有声策略也直接静音播；关则先尝试有声，被拦降级静音并在状态胶囊提示。B 模式总是静音。 |
| 免打扰（专注） | 关 | 临时开关：开时自动切换不生效、已在上的自动层会被放下并暂停；手动切层仍可用。 |
| 快捷键 | Ctrl+Alt+D | 窗口在前台时切层；v1 固定，不支持改键。 |

窗口最小化 / 隐藏时无条件暂停（不算用户设置）；恢复可见后，若层在上且处于干活中再尝试播放。设置存 `localStorage`（键 `dsh-work-backdrop.prefs.v1`），不写入任何凭据。

### 3.5 入口与控件

- **左侧栏入口**：「伴工室」→ 打开插件主面板（`main` 的独立 key）：状态、开关与设置表单、登录引导 / 重新登录按钮、来源配置、使用说明。打开该面板时没有正在看的对话 → 会话层在上、暂停。面板顶部/侧栏可一键回到上一个对话（复用 DSH 自身会话列表）。
- **主窗口顶部齿轮**：根级位置（不挂在会话 header，离开会话也还在），点击打开同一套设置的浮层（Esc、× 或点击遮罩关闭）。左侧栏已有「伴工室」入口，v1 不再在侧栏底部重复放 `sidebar.footer.action` 快捷按钮。
- **状态胶囊**：启用时显示在顶部（`shell.overlay`，全局）：状态点 + 文案（如「干活中 · 播放中」「已暂停 · 会话层在上」）+ 点击切层。加载失败 / 被拦截 / 可能需要登录时，文案旁给出提示与「打开抖音登录」/「重试」。

### 3.6 首次使用与登录

抖音需要先登录才会看到正常的推荐流（未登录会弹站点自己的登录框）。流程：

1. 首次启用 / 首次打开层：无会话依赖地把视频层置顶，显示抖音页面；状态胶囊提示「请先登录抖音」。
2. 用户在 guest 里正常登录（扫码 / 手机号等，站点自己的页面），切到「推荐」或「关注」。
3. 点状态胶囊或快捷键回会话，或在插件面板点「已完成登录，开始伴工」。记下 `onboarded` 标记，之后按状态表自动运行。
4. 之后任何时刻若自动播放连续失败，胶囊提示「可能需要登录」，点一下把视频层置顶去处理。插件不读取、不保存账号信息，不做登录自动化。

登录态在本次 DSH 运行期间跨切层、跨总开关重开保留（固定 workspace key 的同一分区）；**DSH 重启后分区是新的，通常需要重新扫码**（见 2、7）。不绕过这一点。

要跨重启保持登录，只能由 DSH 桌面宿主提供持久分区：把 guest 的 `session.fromPartition(\`dsh-sidebar-browser-${randomUUID()}\`)` 换成带 `persist:` 前缀且按插件 / 用途稳定命名的分区（例如 `persist:dsh-work-backdrop`，或给 `acquire` 增加一个受控的 `persist` 选项）。这是 DSH 侧改动，不属于纯插件；插件这边只需照常 `acquire(固定 key)`，实现后无需改调用方式。不修改已安装的 `app.asar`（更新会覆盖，且属于宿主改动）。

### 3.7 内容来源

- **抖音**：默认 `https://www.douyin.com/?recommend=1&from_nav=1`（实测直接访问不带 `from_nav` 的地址会被重定向到精选宫格，带 `from_nav=1` 才落在全屏视频流；地址栏随后会归一化成 `?recommend=1`）。推荐 / 关注用它页面里的标签手动切；插件在开始播放时会点开网页底部自带但默认关闭的「连播」开关（`[data-e2e="video-player-auto-play"]`，`data-e2e-state` 从 `video-player-no-auto-play` 变为 `video-player-auto-playing`），之后自动连播由站点自己完成；插件只控制播放 / 暂停 / 静音与这一个开关。UA 沿用 workdouyin 的 Windows Chrome UA。
- **自定义链接**：任何 http/https 地址（主机侧会拒绝 localhost、127.0.0.1、DSH 自身地址）。切层规则完全相同；播放控制退化为通用媒体控制：找 `<video>`（及 `<audio>`）尝试 `play()`（被拦则静音重试或提示），暂停时 `pause()` 全部媒体。纯文章页没有媒体也不报错，只是没有播放动作。弹窗走 `onOpenRequested` 在同一 guest 内导航；下载、权限请求由主机拒绝。

## 4. 技术方案

### 4.1 形态与文件

纯客户端插件（host 半 `lib/index.js` 为空 `export function apply() {}`，不走 host 路由，无额外网络接口）。仓库直接用 `D:\CodeRepository\dsh-plugins` 根目录（当前为空）。

```
package.json            dsh.client: { platform: "web", inject: [ ... ] }，exports "." / "./client" / "./icon" / "./locale/*"
cordis.patch.yml        - insert: id/name dsh-work-backdrop
icon.svg
locale/zh.json, en.json
src/logic.js            纯状态机 / 设置归一化 / 来源校验 / 防抖判定（无 DOM、无计时器）
src/client.js           React + DSH 接线 + 视频层宿主 + 播放适配器（框架同 workdouyin：React.createElement）
src/styles.js           注入的样式（带 data-plugin 命名空间）
build.mjs               生成 lib/client.js（__ModuleLoader__.load 格式，只依赖内置 react）与 lib/index.js
lib/                   构建产物
test/logic.test.js      纯逻辑单测
test/client.test.mjs    假 ctx / 假 webview 加载真实 lib/client.js 的集成测试
docs/superpowers/specs/  本设计后续计划、实现记录
README.md
THIRD_PARTY_NOTICES.md
```

依赖尽量为零（仅内置 react + node:test）；构建脚本不引入打包器，若复杂度上升再用 esbuild，并在计划中说明。

### 4.2 模块与数据流

```
ctx.uiSession.sessionStatus ──subscribe──▶ 当前会话探针(sessionId) ──▶ PhaseTracker
                                                                         │ { phase, startedNew, resumed, becameWaiting, finished, failed }
prefs / manualPin / dnd / windowVisible ─────────────────────────────────┤
                                                                         ▼
                                                        decide(input) 纯函数
                                                                         │ { position: 'video'|'session', playIntent: 'play'|'pause'|'none', muted: boolean, ... }
                                            ┌────────────────────────────┴─────────────────────┐
                                            ▼                                                  ▼
                              LayerHost.setPosition / setTranslucency            PlaybackAdapter.setIntent
                              (z-index、指针事件、#root 透明、--wb-session-opacity)   (guest.executeJavaScript；ready/重试/状态回传)
```

- **PhaseTracker**：照 workdouyin 的 `foldPhase` 思路，但只跟踪当前会话；维护是否见过运行、上一阶段。批准等待后仍是同一工作区间。
- **decide()**：单一纯函数，把所有组合写成表驱动单测（状态 × prefs × pin × dnd × visibility × 首次引导）。
- **Engine（apply 内）**：订阅 sessionStatus 与当前会话探针；状态变化时重算、防抖后派发。所有计时器、监听、DOM、lease 由 `ctx.effect` 清理。
- **PlaybackAdapter**：对抖音与通用页面共用 `video,audio` 查询；`play` 优先最大面积 video，先有声后静音降级；记录 `blocked` / `noVideo` / `playing` / `muted` 回传状态胶囊；暂停后周期复查（约 0.9s）+ `media-started-playing` 再暂停（只在 pause 意图下）；播放意图下落时每约 1.8s 重试直到成功或意图改变；guest 未 ready 时排队。仅当当前 source 的语义需要时执行（自定义文章页允许 `no-video` 不报错）。
- **状态文案**：由 (phase, layerPosition, playIntent, health) 映射，不直接用 `agent/status` 轮询。

### 4.3 布局：视频层垫底与置顶（最大风险）

现状：插件槽位里 `shell.overlay` 位于所有列之上，**没有**「垫在会话内容下面」的槽位。纯槽位方案只能做盖在上面，做不了半透明背景。所以：

- 视频层宿主由插件自建一个 DOM 根（`<div id="dsh-work-backdrop-root">`），作为 `document.body` 的**第一个子节点**（在 DSH 的 `#root` 之前），`position: fixed; inset: 0`。里面放 `<webview>`；不在 `shell.overlay` 里。这是有意越过「只用槽位」惯例的一处，样式和 DOM 全部挂在插件命名空间下，dispose 时移除。需要先探测 DSH 真实的根节点 id / 层级结构，不硬编码未验证的选择器。
- **视频层在上**：宿主 `z-index` 提到 `#root` 之上（如 2147482000），`pointer-events: auto`——DSH 被整窗盖住，鼠标键盘给抖音/自定义页。
- **会话层在上**：宿主 `z-index: 0` 且 `pointer-events: none`；注入时给 DSH 根容器 `position: relative; z-index: 1`（若尚不成立），并在 `html` 上打属性（如 `data-dsh-wb="below"`），让主区域背景面在下方有视频层时变成半透明。不用 `opacity` 改整层（会把文字一起变淡）。
- **插件自己的控件**（状态胶囊、设置浮层）放在同一个插件根里的另一层容器，z 高于视频层宿主；这样视频层置顶时控件仍可见。左侧栏入口 / 主面板走 DSH 原生槽位。
- **半透明实现**：优先 `ctx.theme.overrideTokens(source, tokens)` 覆盖主区域 / 头部背景 token 为带 alpha 的颜色；
  - 覆盖不到的表面再用带命名空间（`html[data-dsh-wb="below"] ...`）的 CSS 兜底；
  - 只改背景色（可加轻微 `backdrop-filter`），不改 color / opacity；背景 alpha 由滑杆对应的 CSS 变量控制（例如 `color-mix(in srgb, var(--wb-surface) calc(var(--wb-opacity)) , transparent)` 或等效 rgba 变量）；
  - 侧栏、输入框、按钮、菜单、对话框尽量保持不透明或高不透明；离开「会话层在上且有层」时全部还原、不留全局副作用。
- **Spike 0（动工前或第一步，限时）**：在真实桌面端以探针方式验证：① 自建 body 级 webview 能否在两种 z 位置间切换并正确接收/放弃鼠标键盘；② 哪些真实 token / 选择器决定主区域背景，overrideTokens + 兜底 CSS 能否得到可读的半透明效果；③ 审批 / 弹层等关键界面是否仍清晰。若纯插件做不到，暂停并向你报告选项：(a) 请 DSH 提供一个背景槽位 / 透明表面的约定（改宿主，超出本仓库）；(b) v1 先不做半透明，只做状态驱动的置顶 / 退下 + 播放暂停。不会悄悄用脆弱的 DOM hack 硬上。

### 4.4 当前会话探针

`sessionStatus` 是全量 Map，不能说明你在看哪个会话。做法：在会话作用域的槽位（如 `conversation.session.header.utilities`）注册一个不渲染 UI 的探针组件，`inject(sessionId)` 收到当前会话 id 后上报；组件卸载 / 切到非会话主面板时上报 `undefined`。探针为空 / 无会话 → 按「没有在看的对话」处理。实现前确认该槽位的 props 契约与挂载时机（与 workdouyin 的用法一致）。

### 4.5 webview 生命周期与登录保持

- 桌面桥存在性用 `globalThis.dshDesktop?.protocolVersion === 1 && browser.acquire/release` 探测；缺失（普通浏览器）→ 插件面板显示「仅桌面版可用」，不渲染任何层与开关报错。
- 启用时 `acquire('dsh-work-backdrop')` 一次，创建 webview（属性与 workdouyin 相同：`name/partition/allowpopups/useragent/src`），注册 `onOpenRequested` 同 guest 导航，`dom-ready` 后 `loadURL(sourceUrl)`；监听 `did-finish-load` / `did-fail-load`（瞬时错误重试 2 次）/ `render-process-gone` / `media-started-playing`。
- 切层**不**销毁 webview、不 reload（推荐 / 关注选择与登录都在）；只有改来源、手动重试、总开关重开才重新加载。
- 总开关关 / 插件卸载：清计时器、移除监听、移除 DOM、`release(lease)`。
- 首次引导状态与 `onboarded` 标记存 localStorage。

### 4.6 安全与隐私

- 只用 DSH 桌面桥授予的沙箱 guest；不绕开其分区、不自行创建窗口或 Node 集成；不修改主机策略。
- URL 只接受 http/https；非法值提示且不导航；不访问本机地址（主机也会拒）。
- 不抓取、不下载、不托管视频；不读取或存储账号凭据；预置只存本机 UI 偏好。抖音以外的页面同样受主机侧下载 / 权限 / 弹窗限制，部分站点可能无法嵌入或播放（在面板里给出失败的通用提示）。

## 5. 测试与验收

- **纯逻辑单测**：状态表全部分支；等待优先于 running；approval→resumed 不解除 sessionPin；idle→running 解除 sessionPin；videoPin 跨完成保持；B 仅作用于完成态且强制静音；autoSwitch 关 / autoPlay 关 / 总开关关 / 免打扰 / 隐藏窗口；防抖阈值两侧与抖动取消；prefs 归一化与非法 URL；来源切换。
- **集成测试（假 ctx / 假 webview）**：apply 后注册了期望的槽位与设置存储；sessionStatus 变化 → webview 创建一次、播放 / 暂停脚本被调用、切层只改位置不销毁 lease；A/B、手动、总开关、卸载清理（监听、计时器、DOM、release）都被覆盖。
- **桌面端人工验收（真实抖音，需登录）**：首次登录引导 → 发消息干活约 1 秒后视频置顶并播放 → 审批 / 提问 / 计划确认时切回并暂停 → 回答后恢复置顶播放 → 完成时切回并暂停（A）→ 关闭「结束后自动暂停」后完成时半透明会话盖在静音播放的画面上（B）→ 出错时暂停 → 状态胶囊 / 快捷键手动切换与接管、下一轮恢复自动 → 左侧栏入口与顶部齿轮设置、透明度滑杆、自定义链接（例如一个公开视频页 / 文章页）→ 切换会话只跟当前会话 → 重启 DSH 后的登录表现与提示 → 总开关与卸载清理。保留截图 / 操作记录在 `docs/`。
- 完成前跑全部测试并做一次真实桌面验证；不把「未实测」写成「已验证」。

## 6. 分步交付（评审通过后细化成计划）

1. Spike 0：布局 / 半透明可行性探针（限时，结论写入 docs）。
2. 工程骨架 + 纯状态机与单测。
3. 视频层宿主 + 桌面桥 webview + 播放适配器（抖音）。
4. 控件 / 设置 / 左侧栏入口 / 登录引导 / 自定义来源。
5. 半透明打磨、防抖与边界、文档、桌面端人工验收、安装到本机 profile 验证。

## 7. 已知限制与后续（v2 方向）

- DSH 重启后通常要重新登录抖音（桥的分区是内存会话，见 2、3.6）；要彻底解决需要桌面宿主提供可命名的持久分区（`persist:` 前缀），属于 DSH 侧改动，纯插件做不到。待你确认：v1 先接受重启重登（推荐），还是同时安排宿主侧改动。
- 抖音 DOM / 风控变化会让自动播放失效，插件只做通用媒体控制并提示；不自动点赞评论。
- 自定义链接受站点 X-Frame / 登录 / DRM / 反爬影响，不保证每个站点可播。
- 视频解码在后台持续占用 CPU / GPU；最小化或隐藏时暂停。
- v2：非会话层做成带小标签栏的容器（抖音 + 多个任意链接），支持粘贴链接 / 拖拽链接 URL；「从浏览器标签条直接拖标签进网页」网页侧拿不到数据，不做；DSH 的设置入口与内置侧栏浏览器可复用。
- 半透明实现依赖 DSH 主题 token / 少量受控的选择器；DSH 升级后需回归。

## 8. 本轮已确认的决定

1. 只做桌面端（m00063）；参考 dsh-workdouyin（m00065）。
2. 层在下就暂停；在下方的状态 = 空闲、等审批 / 提问 / 计划确认、完成、出错；只关注当前在看的对话（m00065）。
3. 接受评审建议 3（手动优先 + 防抖）、4（只改背景不改文字；审批 / 出错界面保持清晰）、5（根级入口与设置项补充）、6（v2 不做字面拖标签，做链接 / 迷你标签栏）（m00065）。
4. 完成那一刻默认 A（暂停并回会话）；B（静音续播在背后）可开关（m00065）。
5. 抖音需要先登录：做首次登录引导与会话内登录保持，并如实说明重启需重登（m00065、m00069）。
6. 内容来源可用开关在「抖音」与「其他链接网页」间切换（m00069）。

## 9. 最终实现补记（实机验收后修订）

- **控件位置**：常驻的状态胶囊 / 齿轮 / 操作按钮放在 Windows 标题栏条内（`top: max(4px, calc(var(--dsh-windows-titlebar-height, 0px) - 36px)); right: 150px`，`-webkit-app-region: no-drag`），在原生窗口控制按钮左侧。最初放在主内容区右上角（`top: titlebar + 10px; right: 16px`）会压住抖音页右上角的头像 / 账号菜单，已修正；设置浮层仍是整窗居中的 `.dwb-dialog`。
- **「返回会话」**：从对话里打开的齿轮浮层点它 → 立即 `engine.command('hide')`（手动 session pin：层在下、暂停，并保持到下一轮或手动切回）。从左侧栏插件主面板点它 → `selectPanel(null)` 回到上一个对话，并带 pending session pin：探针重新报道该对话处于 running 后再执行一次 `hide`，从而不会被 1 秒后的自动上浮切回视频。探针重新挂载时 `observe(running)` 本来会清掉 session pin，所以必须等 running 恢复后再钉一次。
- **完成首次引导**：在 onboarding 状态下点胶囊会 `markOnboarded(); command('hide')`，本轮保持会话层在上并暂停；下一轮新的 running 再恢复自动模式，避免点完「已完成登录，开始伴工」后又被自动切回视频。
- **重新登录 = 真正清登录态**：`re-login` 不再只是把现有登录页置顶 / 调用 `beginLogin()`。DSH 桌面桥（`DesktopBrowserGuests.acquire(owner, workspace)`）按 workspace identity 缓存 `session.fromPartition('dsh-sidebar-browser-<uuid>')` 的无持久化内存分区，没有清 cookie 的 API。因此每次点「重新登录抖音」：生成一个新的随机登录槽位并写入 `localStorage['dsh-work-backdrop.login-slot.v1']`（非凭据）→ 用 `workspaceKeyFor(slot)` 得到 `dsh-work-backdrop:login:<slot>` 作为新的 workspace key → 停止旧 host（释放旧 lease，旧分区留在主进程内存里但不再访问）→ `engine.beginLogin()`（来源重置为抖音推荐、`onboarded=false`、视频层置顶显示）→ 回到会话主面板 → 新 host 用新 key acquire 到全新的空 cookie 分区并加载登录页。下次再点会再换一个新槽位；不同槽位互不影响，也不影响其他浏览器 / 应用。`WORKSPACE_KEY` 为空槽位时保持 `dsh-work-backdrop`（兼容已有登录分区）。登录槽位写入 localStorage 只是为了让热重载后仍指向同一个新分区。
- **验证记录**：`node test/logic.test.mjs` 21 项通过。实机（DSH 桌面 0.3.0-rc.4）：标题栏控件 rect `x=1358..1557, y=4..36`（innerWidth 1707，`--dsh-windows-titlebar-height: 40px`），`elementFromPoint` 命中齿轮而不是 webview，抖音头像 rect `x=1658..1691, y=11..44`（guest 坐标）不再被压住。齿轮打开浮层点「返回会话」→ 状态 `position=session, pins=session, intent=pause, mode=below-paused, playing=false`；从插件主面板点「返回会话」→ `activePanelId` 回到 `null`，`sessionId` 恢复为当前对话，状态经历 `running → pins=session → position=session`，2.5 秒后仍停在会话层。点「重新登录抖音」→ `login-slot.v1` 写入随机值（实测 `lmxxgm669-reuu546v`），状态 `onboarded=false, position=video, pins=video, intent=play, mode=onboarding`，新 guest URL `https://www.douyin.com/?recommend=1`，页面正文出现「扫码登录 / 验证码登录 / 密码登录 / 登录后免费畅享高清视频」且旧账号头像消失；删除测试槽位并刷新页面后，原 `dsh-work-backdrop` 分区（DSH 主进程内存里仍在）重新登录为原账号、登录弹窗消失，随后把 `onboarded` 恢复为 `true` 并清除槽位，测试没有留下登出状态。
- **登录态边界不变**：DSH 重启后内存分区全部丢失，仍需重新登录；持久化要 DSH 桌面宿主提供 `persist:` 分区（宿主侧改动）。v1 不持久化登录态，也不读取 / 保存 Cookie 或密码。
- **网页内快捷键**：焦点在视频页（`<webview>`）里时，宿主页收不到 `keydown`，且 Electron 的 `<webview>` 标签没有 `before-input-event`。改为在 `dom-ready` / `did-finish-load` 用 `executeJavaScript` 注入捕获阶段的 `keydown` 监听（命中 `Ctrl+Alt+D` 时 `preventDefault()` + `stopImmediatePropagation()`，防重复安装），再通过 `console-message` 的哨兵 token 中继到宿主执行同一个 `handleToggle()`；宿主自身的 `keydown` 监听保持不变。实机探针验证：注入监听 `installed=true`；在抖音页内派发一次带 Ctrl+Alt 的 `KeyD` keydown（`defaultPrevented=true`）后，状态由 `position=video, pins=video, mode=manual-play, visible=true, playing=true` 变为 `position=session, pins=session, intent=pause, mode=below-paused, visible=true, playing=false`，反向再按也成立；测试增至 23 项（含生成脚本的防重复与修饰键测试）。
