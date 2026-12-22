# 工作背景板（dsh-work-backdrop）实施计划

**Goal:** 交付一个可安装的 DSH 客户端插件：侧栏入口 + 顶栏设置 + 全窗口「工作壁纸」层，内嵌抖音网页，随当前会话的 agent 状态自动升降层，并支持透明度与播放控制。

**Architecture:** 纯逻辑（设置、策略、状态机、抖音页面脚本生成）放进可在 Node 下单测的 ESM 模块；`lib/client.js` 只做 DSH 接线：Cordis 客户端插件、React 根节点、DOM 层、Electron `<webview>` 与 `window.dshDesktop.browser` lease。网页层固定于 `#root` 之下；激活时给 `#root` 一个类，使 `--dsw-alias-bg-base` 透明并在两者之间放一层随主题/透明度变化的薄纱。会话层始终是真实 DOM，输入始终可用。

**Tech stack:** ESM JavaScript（无构建步骤、无运行时依赖，除宿主提供的 `react`）；`node --test`；DSH 0.3.0-rc.4 客户端 API（slots/locale/theme/layout/uiSession.sessionStatus/shell.overlay）；DSH Desktop browser bridge。

**Spec:** [`docs/superpowers/specs/2026-12-21-work-backdrop-design.md`](../specs/2026-12-21-work-backdrop-design.md)

---

## 文件布局

```
package.json                 # dsh manifest（DshManifest 字段照 dsh-workdouyin）
cordis.patch.yml             # - insert: [{id: dsh-work-backdrop, name: dsh-work-backdrop}]
index.js / lib/index.js      # 宿主入口：空 apply()，纯客户端插件
lib/settings.js              # 默认值、校验、localStorage 读写
lib/policy.js                # 工作阶段判定、期望层/播放的纯函数
lib/engine.js                # 状态机：enabled/autoSwitch/active/phase/layer 手势 → layer + playback + action
lib/douyin.js                # 抖音页内脚本字符串与页面识别常量
lib/client.js                # __ModuleLoader__.load 包装；React 组件、样式注入、webview 生命周期
icon.svg                     # 侧栏/设置图标
test/*.test.mjs              # node --test 单测
README.md                    # 用法、限制（登录态仅单次运行内保留）、验证清单
```

## 任务 1 — 设置与策略（先写测试）

- `settings.js`: `DEFAULT_SETTINGS = { enabled: true, autoSwitch: true, autoPlay: true, pauseWhenHidden: true, autoPauseOnDone: true, sessionOpacity: 0.28, douyinMode: 'recommend', muted: true }`；`normalizeSettings(raw)` 丢弃未知键、布尔转布尔、数值夹在 `[0.05, 0.95]`；`loadSettings(storage)`/`saveSettings(storage, value)` 容忍损坏 JSON 与抛错的 storage。
- `policy.js`: `isWorkPhase(phase)` = `'running' | 'pending'`；`shouldFloat`, `selectPlayback`, `isIdlePhase` 等纯函数；空闲/等待/完成/出错/未开始/已中止/插件停用都视为「不悬浮」；完成后是否自动暂停由 `autoPauseOnDone` 决定（默认 A：完成后回会话层继续播放；关闭 B：完成后仍浮起，浮起期间播放）。`pauseWhenHidden` 关闭时后台仍继续播。
- 测试覆盖每个开关的真值表与边界值。

## 任务 2 — 状态机（先写测试）

`createEngine({ platform, settings, scheduler })`：
- 输入：`start()/dispose()`、`setEnabled(bool)`、`update(nextSettings)`、`setPhase(phase)`、`command({type:'show'|'hide'|'toggle'})`、`platform` 于启动时 `acquire()` 得 lease、`release()`；ingest `platform` 的 loading/error/blocked/noVideo 等观感状态（仅用于浮层小提示）。
- 输出：`getSnapshot()` → `{ ready, enabled, layer:'video'|'session', media:'play'|'pause', desiredLayer, desiredMedia, active, phase, command:{seq,type}, flags… }`；`subscribe(fn)`；每次需要播放/暂停变化时 `command.seq` 递增，`command.type` 为 `play`/`pause`（也带 `reconcile` 语义：webview 加载后重放）。
- 规则：
  - `!enabled` → layer session, pause, 释放 lease。
  - `active = autoSwitch && isWorkPhase(phase)` → layer video；否则 session。
  - 完成后：`autoSwitch=true, autoPauseOnDone=true` → session + **不主动暂停**（继续播）；`autoPauseOnDone=false` 或 `autoSwitch=false` → media 按 `autoPlay && (layer==='video' || !pauseWhenHidden)` 计算，即完成后仍在视频层时继续播放；
  - 用户手势 `show/hide` 只覆盖当前（sessionId, phase 段）；阶段或会话变化清除手势。
  - `autoPlay=false` 时永不自动 `play`，手势 `show` 仍只抬层不自动播。
  - `pauseWhenHidden=false` 时非浮起不自动暂停。
- 测试：默认 A、B、手动切回、手动切到视频、手动切到视频后进下一工作阶段、空闲/审批/提问/计划确认/完成/出错、autoPlay 关闭、总开关关闭释放 lease、切换会话清手势。

## 任务 3 — 抖音脚本（纯函数测试）

`douyin.js` 导出 `buildReconcileScript()/buildPlayScript()/buildPauseScript()/buildMuteScript(muted)` 返回可交给 `executeJavaScript` 的 IIFE 字符串。脚本自包含：查找 `video` 元素，仅当 `paused && ended!==true` 时 `play().catch`；暂停走 `video.pause()` 并标记 `window.__dshBackdropHold=true` 以便轻微防自动恢复；视频 `muted=true` 静音。单测断言字符串是合法 JS、含关键调用、不依赖外部变量；用 `new Function` 构造不执行。

## 任务 4 — 插件外壳

- `package.json`: `name: dsh-work-backdrop`、`type: module`、`main: ./lib/index.js`、`exports` 映射含 `./client`；`dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: [...] } }`；`engines.dsh ^0.3.0-rc.2`。`scripts.test = node --test test/`。inject 包名以 workdouyin 和已安装 dsh-client-ui-* 实际包名为准。
- `cordis.patch.yml`: insert 条目；`lib/index.js`: `export function apply() {}`。
- `icon.svg`: 简洁播放/画框图标。

## 任务 5 — DSH 客户端接线

- `lib/client.js` 以 `window.__ModuleLoader__.load({ id:'dsh-work-backdrop', factory(require){ ... return module.exports } })` 包装；`const React = require('react'); const h = React.createElement;` 无 JSX、无外部依赖。`exports.inject = ['slots','locale','theme','layout','uiSession','uiSession.sessionStatus']`；`exports.apply = apply`。
- 模块级单例 runtime：`settings` 读取 localStorage（`dsh-work-backdrop:v1`），`engine`，`host` 对象持有 DOM（webview wrapper/veil/layer、`#root` 类）。所有 React 订阅走 `useSyncExternalStore` 或自写 `useState+useEffect`（优先 `React.useSyncExternalStore`，若不存在退回手写）。
- 样式 `<style data-plugin="dsh-work-backdrop">` 一次注入：`.dwb-video-layer{position:fixed;inset:0;z-index:0}`、`.dwb-webview{width:100%;height:100%;position:absolute;inset:0;border:0;background:#000}`、`.dwb-veil{position:fixed;inset:0;z-index:0;pointer-events:none;background:var(--dwb-veil-color)}` 主题色由 JS 计算 `rgba(255,255,255,a)` / `rgba(21,21,23,a)`，`a = 1 - sessionOpacity`；激活时 `document.documentElement.classList.add('dwb-active')` 并给 `#root` 加 `position:relative;z-index:1`、`body` 背景透明；主题覆盖 `ctx.theme.overrideTokens('dsh-work-backdrop', { '--dsw-alias-bg-base': {light:'transparent', dark:'transparent'} })` 仅在激活时存在（切换用 release 函数），退出时全部恢复。监听 `ctx.on('theme/change', ...)` 重算薄纱颜色（并从 `getTheme().active.colorScheme` 取深/浅）。
- 视频层节点 `document.body` 直接子节点、插在 `#root` 前（`root.parentNode.insertBefore(videoLayer, root)`）；空/停用时 `display:none`。webview 元素 `document.createElement('webview')`，属性 `name=lease`、`partition=reservation.partition`、`allowpopups`、`src=about:blank#lease`，`dom-ready` 后仅首次 `loadURL('https://www.douyin.com/')`；`did-finish-load` 后重放 reconcile；`did-fail-load` 瞬态重试 1–2 次，失败记录到 host 观感状态；`media-started-playing` 在 hold 状态立即再暂停；`render-process-gone` 报错；`new-window`/`will-navigate` 不需要拦截；`bridge.onOpenRequested(lease,url)` 时 `loadURL(url)`（仅 http/https）。释放：移出 DOM、`webview.remove()`、`bridge.release(lease)`。
- 设置存放于 `localStorage`（workspace 级无敏感内容）；`muted` 变更执行静音脚本。
- 视频层无任何指针交互。

## 任务 6 — UI 入口

- `sidebar.panellist`: id `work-backdrop`, order 放在 builtin 之后（如 30），`label: () => t('panel')`；组件渲染 20px 的 svg 图标（颜色 `currentColor`）。点击由 sidebar 调 `ctx.layout.selectPanel('work-backdrop')`。
- `sidebar.footer.action`: 渲染 `.dwb-foot-btn` 按钮，`wide` 为 false 时仅图标；图标加文字「背景板播放/暂停状态」？——简化为一个按钮显示当前是否自动播放（图标随 `media` 切换），点击 `engine.command('toggle')`? 不，点击打开设置：`ctx.layout.selectPanel('work-backdrop')`，title 用 locale。按钮自身需 `-webkit-app-region:no-drag`？侧栏不需要。active 时用 `aria-current`/accent 色。
- `main` key `work-backdrop`: 设置页 `SettingsPage`，含头部（图标、标题、状态徽标：工作中·背景播放 / 已回会话层继续播放 / 已完成·继续播放 / 已暂停 / 未启用）、各开关（用原生 `<input type=checkbox>` 自绘样式，字段 label + 一句说明）、透明度滑杆（5–95%，`input range` step 1，旁边 `%`）、抖音内容选择（推荐/关注/稍后再说）、静音开关、重置按钮、「现在回会话层/切到视频层」按钮（可选）；数据来自 `engine.getSnapshot()` 与 settings；改动调 `engine.update` + `saveSettings`。
- `shell.overlay`: 固定右下角小状态胶囊，仅在激活/视频层显示？设计说淡色小胶囊：图标 + 阶段文本（「正在干活 · 背景播放中」/「等待确认」…），不可点击（pointer-events:none）；只在 enabled 且 layer video 时显示，完成回会话层时不显示。
- `locale.register(NS,{zh,en})` + `ctx.locale.bind(NS)`；注册全部经由 `ctx.slots.inject(name, () => ctx.slots.register(...))`（若 `slots.inject` 不存在则退回 `ctx.slots.register` + `ctx.effect` 清理，按 workdouyin 用法确认）。
- 组件不得访问 DOM 以外副作用；React 根渲染进 DSH slot。

## 任务 7 — 校验与交付

1. `node --test test/` 全绿；`node --check lib/client.js` 等语法检查。
2. 手工载荷检查：模拟 `window.__ModuleLoader__` 载入 client（用 jsdom 不可用则仅静态校验 + `new Function` 检查 wrapper 内 IIFE 可解析；`factory` 要求 `react`，可用最小 stub 模块检查导出 apply/inject 类型）。
3. 打包校验：对照 workdouyin 的 package.json/exports/cordis.patch.yml；如 `dsh plugin` CLI 可用则跑校验命令（无则为静态核对）。
4. 安装进桌面 profile（经 `plugin_manager`/DSH 正常安装途径；遵循 DSH 文档「不要直接改 profile package.json」），若需重启桌面则告知用户；可在当前 GUI 侧栏确认入口出现后再交付（视可用工具而定）。
5. README 写入用法、状态语义表、限制（跨重启登录态不保留；仅桌面端；未配置文件监听，切换后由页面刷新按钮兜底）。
