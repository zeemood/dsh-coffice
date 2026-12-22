# dsh-coffice · 伴工室

> 上班来一趟我的伴工室。

DSH 桌面端的一心多用插件（原名 `dsh-work-backdrop`）：Agent 干活时，把当前伴工室网页铺满窗口自动播放；需要你处理、空闲、完成或出错时，回到半透明会话层并暂停。当前版本 **0.3.0**，要求 DSH 桌面端 `^0.3.0-rc.2`（在 `0.3.0-rc.4` 上验证）。

## 使用

- 侧栏入口 **伴工室**。顶部有状态条、**总则** 标签、各伴工室标签和 **导入伴工室**。
- **总则** 顶部有「当前启用的伴工室」下拉框；也可以点击伴工室标签切换。打开总开关需要已有至少一个伴工室。
- 启用后窗口右上角出现状态胶囊与设置齿轮；`Ctrl+Alt+D` 可在会话层与伴工室层间切换（焦点在伴工室网页里也有效）。
- 删除当前启用的伴工室后，自动落到剩余的第一个伴工室；删除最后一个后总开关不可用。导入 ZIP/文件夹可从本地选择伴工室目录或压缩包。

| 总则开关 | 说明 |
| --- | --- |
| 当前启用的伴工室 | 决定浮层显示哪个伴工室；只切房不触发运行 |
| 来一趟伴工室 | 总开关。打开后按规则运行当前伴工室并触发「总开关时」规则；关闭即暂停、释放网页层、恢复会话层不透明，并终止本插件为规则启动的进程 |
| 干活时自动进入 | 当前对话 running 时自动把伴工室浮到顶层；等待/出错/空闲时回会话层 |
| 专注模式 | 临时关闭自动切层，手动切层仍可用 |
| 会话层不透明度 | 30%–100%，只影响会话层盖在视频层上时的主区域背景 |
| 切换层快捷键 | 默认 `Ctrl+Alt+D` |

状态只跟随你当前正在看的对话。窗口隐藏或不在前台时无条件暂停。

## 伴工室数据：profile 下的 `.dsh-coffice`

**所有配置都在当前 DSH profile 的 `.dsh-coffice` 目录里，不使用 localStorage。** 带账号槽位时使用 `~/<profile>/.dsh-coffice-<slot>`（沿用 `workspaceKeyFor` 的命名）。当前桌面 profile 的目录是：

```text
C:\Users\<你>\.dsh\profiles\desktop\.dsh-coffice\
├─ settings.json                  总则：enabled、source（当前伴工室）、autoSwitch、dnd、sessionOpacity、自定义快捷键…
├─ gm\<room>\<rule>.json          该伴工室某条网页规则的 GM_getValue/GM_setValue 持久化数据
├─ .cache\remote-resources\        远程 @require/@resource 的缓存（sha256.js + 来源信息 .json）
└─ rooms\
   └─ douyin\
      ├─ room.json                一个伴工室：id、label、url、desc、ruleGroups、rules（五类规则）
      └─ resources\
         └─ douyin-actions.js     规则通过 // @require ./resources/… 引用的资源
```

- **一个伴工室 = 一个文件夹**（`rooms/<id>/room.json` + 可选的 `resources/`）。
- **代码里不再有内置伴工室。** 仓库的 `seed/` 只在首次运行且 profile 没有 `.dsh-coffice` 时被复制进去，作为普通用户文件；之后它就是抖音伴工室，可以改名、删除、清空或重写全部规则。删掉后不会再次出现，除非整个 `.dsh-coffice` 目录都不存在。
- 目录和文件都可以手工编辑；修改后重启 DSH 或点击面板的重新载入即可读取。也可以从界面里导出 `.zip`、再导入别的 profile/人。
- 不再沿用旧版 localStorage 的伴工室偏好；旧数据不会迁入。

## 伴工规则（像篡改猴脚本一样可编辑）

每个伴工室有 **五类** 规则，均有分类总开关（`ruleGroups`），每条规则有独立开关与 编辑 / 删除 按钮，每类底部有「＋ 在此类添加规则」：

| 类别 | 触发时机 |
| --- | --- |
| **干活时** `working` | 当前对话进入 running，伴工室层在顶层 |
| **结束后** `after` | 一轮 running / waiting 结束为 done 或 error |
| **回到会话后** `returnSession` | 干活中从伴工室顶层手动切回会话层 |
| **基本规则** `basic` | 总开关打开时，伴工室页面每次加载后运行 |
| **总开关时** `switchOn` | 「来一趟伴工室」从关变开时运行一次，用于启动脚本或命令 |

每条规则有 `type`、`name`、`enabled`，以及：

- `type: "script"`：**网页脚本**。源码在伴工室 webview 里执行，写法和脚本管理器类似；`@match` 等在 `room.json` 中保存，核心事件由分类触发。可用 `coffice.play({ muted })`、`coffice.pause()`、`coffice.setAutoContinue(bool)`，返回值也可写 `{ intent: 'play'|'pause', muted, autoContinue }`。
- `type: "command"`：**本机命令**。在 Host（当前用户权限）用 shell 启动，`service: true` 表示常驻服务（总开关关闭、规则删除/停用或插件卸载时由本插件 taskkill /T /F 终止自己启动的进程）。从 UI 触发命令前有 `window.confirm` 确认；从界面/JSON 导入不执行任何命令。只运行你信任的规则。

**规则引用资源**：把文件放进该伴工室的 `resources/`（资源只能放在伴工室目录内，拒绝 `..`、绝对路径；单文件 ≤64KB，总量 ≤256KB），在脚本开头写

```js
// @require ./resources/douyin-actions.js
// @require ./resources/lib/utils.js
return coffice.play({ muted: false })
```

也可以直接引用远程链接（支持 `http://` / `https://`，也可以和本地资源混用）：

```js
// @require https://cdn.example.com/lib/util.js
// @require ./resources/my-helper.js
return coffice.play()
```

远程 `@require` 由 Host 下载（不是在 webview 里 fetch，所以不需要目标站开 CORS），缓存到 `.dsh-coffice/.cache/remote-resources/<sha256>.js`（旁边带来源信息 `.json`）；缓存 6 小时内直接用本地副本，过期会重试下载，失败时回退旧缓存。单文件 ≤512KB，最多 4 次重定向；拒绝 `localhost`、内网/私有 IP、`file:` 等地址，避免被规则当作读取本机服务的入口。

执行前 `resolveRuleResources` 会按出现顺序把本地与远程依赖内联进同一作用域；缺失或下载失败的资源会直接报错并跳过该规则，不会静默执行残缺脚本。现有抖音规则就是用 `resources/douyin-actions.js` 实现播放、暂停、自动连播、续播的，可在界面里直接改。

### 篡改猴（Tampermonkey）兼容

规则编辑框接受 `.user.js` 文件导入、**脚本链接导入**，也可直接粘贴带 `// ==UserScript==` 头的脚本。链接导入会通过 Host 下载公开的 `http(s)` 脚本（最多 512KB 下载、单条规则上限 60KB），自动填入源码并识别元数据；GitHub 的 `blob` 页面链接会自动转换为 `raw.githubusercontent.com` 的原始文件地址。规则卡片会显示「篡改猴脚本」，并解析/展示：

- `@name`、`@version`、`@description`、`@run-at`、`@grant`、`@match` / `@include` / `@exclude`、`@require`、`@resource`。
- 带 `@match` / `@include` 的规则只会在地址匹配（且未被 `@exclude` 排除）的页面执行；没有匹配头的规则仍对当前伴工室页面生效。
- 带 `@run-at document-start|document-body|document-end` 的脚本会尽量提前到 webview 的 `dom-ready` 阶段注入；`document-idle` 与普通脚本在 `did-finish-load` 执行。受 DSH 桌面桥限制，无法真正抢在 `dom-ready` 之前运行，依赖“页面解析前必须执行”的脚本可能不适用。
- `@require` / `@resource` 支持相对路径（放进当前伴工室的 `resources/`）和公开 `http(s)` URL。远程资源统一由 Host 下载并缓存，不依赖目标站 CORS；远程 `@resource` 可用 `GM_getResourceText(name)` / `GM_getResourceURL(name)` 读取。
- 提供常用 `GM_*` 兼容：`GM_info`、`GM_getValue` / `GM_setValue` / `GM_deleteValue` / `GM_listValues`、`GM_getResourceText` / `GM_getResourceURL`、`GM_addStyle`、`GM_log`、`GM_openInTab`、`GM_setClipboard`、`GM_notification`、`GM_registerMenuCommand`、`GM_download`、`GM_xmlhttpRequest`，以及 `GM.getValue` 等 Promise 版本。**GM 存储按（伴工室, 规则）隔离，写入 profile 的 `.dsh-coffice/gm/<room>/<rule>.json`，不使用 localStorage，也不跨机器同步。** 单个值 ≤100KB、每个文件 ≤300KB/200 键；超出会被拒绝并记一条 console warning。
- `GM_xmlhttpRequest` 在 guest 内以页面同源身份调用 `fetch`，同样受浏览器的 CORS / 登录态限制；它不是 Tampermonkey 的原生网络栈，不能绕过 CORS。`GM_addStyle` 等只在存在 DOM 的阶段可用。

抖音伴工室只是普通种子数据：`seed/rooms/douyin/room.json` 里的「干活时 / 结束后 / 回到会话后 / 基本规则 / 总开关时」全部是黄色可编辑的网页脚本或命令，没有隐藏的内置规则分支。默认规则包括：开工自动开演、收工自动暂停、回会话后继续看、自动连播 / 自动静音。

## 导入与导出

- 面板的「导入伴工室」支持：选择伴工室目录（含 `room.json` + `resources/`）、选择 `.zip`、或粘贴/读取 `room.json` JSON。
- 每个伴工室页的「编辑名称和链接」「导出 zip」「删除伴工室」操作当前房间。
- ZIP 顶层是 `room.json`，可带 `resources/` 下文件；格式为 `dsh-coffice.room.v1` 数据包，不包含可执行安装脚本。导入只保存文件，不会自动执行脚本或命令。
- 同 id 导入会覆盖该伴工室文件；当前启用的伴工室在删除/覆盖后会重新加载。

## 宿主桥（本机命令）

`src/host.js` 只向 DSH 已有 web server 注册同源前缀 `/dsh-coffice`（不另开端口）：

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/dsh-coffice/status` | GET | 本插件启动的任务列表（running、pid、退出信息） |
| `/dsh-coffice/state` | GET / POST JSON | 读取整个 `.dsh-coffice`；写入 settings 与 rooms 文件 |
| `/dsh-coffice/room/import` | POST JSON | 解析 ZIP（base64），返回校验后的伴工室（不落盘） |
| `/dsh-coffice/room/export` | POST JSON | 把指定伴工室打成 ZIP（base64） |
| `/dsh-coffice/resource/fetch` | POST JSON | 下载并缓存远程 `@require` 资源（只接受公开 http/https 地址） |
| `/dsh-coffice/gm/read` | POST JSON | 读取某条规则自己的 GM 持久化值（按 roomId + ruleId 隔离） |
| `/dsh-coffice/gm/write` | POST JSON | 对某条规则的 GM 数据做 set / delete，并校验大小与路径 |
| `/dsh-coffice/command` | POST JSON | 启动命令：校验 id、≤2000 字符、无换行/NUL、可选 service |
| `/dsh-coffice/stop` / `/stop-all` | POST JSON | 终止本插件启动的指定/全部任务 |

DSH web server 已做应用鉴权；所有 POST 还要求 `Content-Type: application/json`（拒绝跨站表单），非允许方法 405。Host 只终止自己 `tasks` 里记录的进程。热重载/重新启用时先 stopAll 并把 `disposed` 复位，旧 dispose 的定时器不会影响新实例。**修改 `src/host.js` 后必须重启 DSH 进程**（仅在插件管理开关插件只重载前端 bundle，Host 模块仍被 Node 缓存）。

## 目录结构

```text
src/logic.js        纯状态机、归一化、文件格式、规则/资源/@require 解析（无 DOM）
src/script(s).js    注入网页的脚本：play/pause、快捷键、rule 包装器（coffice API）
src/rooms.js        外部插件注册伴工室 API（兼容用）、房间数据归一化
src/userscripts.js  Tampermonkey 元数据解析、@match/@include/@exclude 匹配、旧版全局用户脚本兼容函数
src/styles.js       面板、规则卡片、浮层样式
src/client.js       DSH 客户端：侧栏面板、编辑弹窗、webview 宿、规则执行与持久化
src/host.js         文件存储、ZIP 导入导出、命令进程、同源接口（构建时整体复制为 lib/index.js）
src/i18n.js         中英文文案
seed/               首次运行复制进 profile .dsh-coffice 的抖音伴工室种子，不是内置代码
build.mjs           生成 lib/client.js（约 230 KiB）和 lib/index.js
test/logic.test.mjs 16 项逻辑/数据/状态机测试（含链接导入、Tampermonkey 元数据与 GM 运行时）
test/host.test.mjs  6 项 Host 文件存储/导入导出/命令/远程资源缓存/GM 存储测试（真实起停子进程）
```

```powershell
npm test          # 构建 + 两个测试文件，全绿
npm run check     # 构建并语法检查 lib 产物
```

当前测试：**logic 15/15 + host 6/6 通过**。

## 排错要点

- 面板显示「读取伴工室配置失败」：确认当前 DSH 进程已加载新 Host（重启 DSH）；检查 `.dsh-coffice/settings.json` 是合法 JSON 且 `settings.json` 与 `rooms/` 可写。
- 保存不生效：确认路径显示的是目标 profile 的 `.dsh-coffice`（总则顶部有完整路径），以及 DSH 自己 server 返回的 `/dsh-coffice/state` 不是旧版错误。
- 插件根 id 为 `#dsh-coffice-root`；CSS 选择器用 `html[data-dsh-wb-top="video"]` 等；如改名必须同步 `styles.js` 与 `client.js`。客户端 bundle 的 `__ModuleLoader__.load` id 必须等于 profile 依赖键 `dsh-coffice`。
- DSH profile 迁移：`package.json` 的依赖、`dsh.profile.bundles`、`node_modules/dsh-coffice` 链接都改为 `dsh-coffice`，否则报 `could not load "dsh-work-backdrop"`。
- 自定义/第三方伴工室通过 `window.__dshCofficeRooms` 的旧注册 API 仅作兼容；主路径已经是磁盘文件。

## 边界

- 仅支持 DSH 桌面端；Web 端不能渲染 webview/浮层。
- 抖音播放检测基于页面 video/audio 元素与站点 DOM，站点改版可能影响自动播放/连播。
- 篡改猴兼容是常用子集，不是完整替代品：不执行 Tampermonkey 的 `document-start` 级别注入（最早为 `dom-ready`）；`GM_xmlhttpRequest` 走 guest `fetch`，受 CORS 限制；没有 `GM_webRequest`、自动更新检查、脚本管理器 UI/后台脚本等高级能力。带 `@match` 的规则在非匹配页面会被跳过。
- 未实现浏览器标签页拖入、画中画、多账号自动切换、AdGuard 集成（纯插件无法访问桌面桥的 Electron session/webRequest，无法挂系统级或扩展级过滤；必要时只能在规则脚本里做页面 CSS 隐藏）。
- 本机命令以你的 Windows 权限运行，**只添加你信任的来源的规则/命令**；远程 `@require` 只能下载公开 http/https 链接，加载的远程代码同样运行在伴工室 webview 的权限内。

MIT
