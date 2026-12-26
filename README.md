<div align="right"><a href="./README.en.md">English</a></div>

<p align="center">
  <img src="./logo.png" alt="Coffice · 伴工室" width="420">
</p>

# Coffice · 伴工室

> **上班来我伴工室一趟。**

Coffice 是「伴工室」的英文名，也是 DeepSeek Harness Desktop 的伴工插件。名字揉合了 coffee 和 office：当你让 AI 替你干活时，主界面会为你腾出一间可以看视频、刷网页、做点自己事情的网页空间。

在对话里发出消息后，主区域会切进 Coffice；需要你审批、回答、看结果或处理错误时，它会自动退回会话。展示什么页面、何时播放或暂停、要不要静音，都交给你的规则。默认的“发送消息时自动进入”只是一套预设，可以关掉，也可以完全按自己的节奏来。

内置的抖音伴工室示例开箱即玩；安装 [dsh-coffice-hongguo](https://github.com/zeemood/dsh-coffice-hongguo) 后也能直接使用红果短剧。还可以导入别人为不同网站写的伴工室，或从零做一个。

## 功能

- **自动进退**：发送消息后显示伴工室，结束后暂停并回到会话；手动点开一个正在干活的对话不会自动进入。只要伴工室盖住了会话，**任何对话**（包括视频层下方正在运行的那个）需要你审批、回答、查看结果或运行出错时，都会自动退出伴工室并切到那段对话。随时可以按 `Ctrl+Alt+D` 手动切换。
- **五种触发时机**：干活时、结束后、回到会话后、基本规则、启用时，各有独立的规则组。
- **两种规则**：在网页里运行的 JavaScript（含 Tampermonkey 用户脚本）和在本机执行的命令。
- **高自由度**：每个伴工室的五组触发规则、页面脚本、用户脚本资源、本机命令和服务都可以按你的想法组合；导入 `.zip`、`room.json` 或粘贴 JSON 就能换一套玩法，不需要改插件代码。字段见[编写指南](docs/coffice-authoring.md)和[带注释示例](docs/examples/douyin-room.annotated.jsonc)。
- **本地保存**：设置、规则、脚本存储都留在当前 DSH 配置档案里。
- **跟随界面语言**：设置面板跟随 DSH 的界面语言切换；设置项、插件说明和文档均提供简体中文与 English。

## 安装

Coffice 尚未发布到插件市场，可以直接从 GitHub 获取源码安装：

1. 需要 DSH Desktop `^0.3.0-rc.2`，以及 Node.js `>= 22.19.0`。
2. 克隆仓库并构建：

   ```sh
   git clone https://github.com/zeemood/dsh-coffice.git
   cd dsh-coffice
   npm install
   npm run build
   ```

3. 在 DSH 的插件管理中添加本目录（包含 `package.json` 的文件夹）为本地插件，然后启用 **Coffice**。

`lib/` 和 Windows 原生视图的构建产物已包含在仓库中，运行插件不需要另外启动服务。首次运行会把示例伴工室写入当前配置档案。

## 使用

打开侧栏的 **伴工室** 即可进入设置。顶部标签页用于切换或导入伴工室；“总则”管理全局开关和操作，“当前”伴工室页面管理它自己的规则。

- **总则**
  - **启用伴工室**：总开关。关闭后暂停网页，并结束插件启动的服务。
  - **发送消息时自动进入**：在当前对话发送消息后自动显示伴工室。手动打开正在干活的对话不会自动进入；关闭后仍可手动切换。
  - **专注模式**：只停自动切换，不影响手动切换和快捷键。
  - **静音伴工室**：只静音网页里的声音，不影响 DSH 提示音。
  - **切换快捷键**（固定为 `Ctrl+Alt+D`）、**返回会话** 和 **重新加载**。设置里的 **重新加载** 会重新打开伴工室配置的链接；顶部工具条的刷新按钮只刷新网页当前打开的页面。
- **当前伴工室**
  - **编辑** 名称和网页链接；**导出 .zip** 分享；**删除** 会同时移除规则、资源和相关服务。
  - 每个规则组可以分别开关，单条规则也可以独立启用。
  - 点击每组标题旁的 **?** 可查看该组规则的简短说明。
  - **资源** 存放伴工室自己的脚本片段或文本文件，供规则通过 `@require` 引用。

网页视图使用独立的浏览器数据目录，首次打开某些网站时可能需要在伴工室内登录。伴工室不可用时不影响会话本身。

## 规则

只有总开关已启用、所在规则组打开、并且单条规则也启用时，规则才会触发。

| 规则组 | 什么时候触发 | 常见用途 |
| --- | --- | --- |
| **干活时** While working | 当前对话开始干活，并且伴工室位于对话层之上；如果网页仍在加载，会在加载完成后补触发 | 自动播放、静音、放大视频 |
| **结束后** After work | 一轮工作从进行中或等待状态变为完成或出错 | 收工自动暂停、整理页面。关闭本组规则时保持当前播放状态并自动退回工位 |
| **回到会话后** Back in session | **只响应用户手动切回工位**：点击顶部胶囊、按切换快捷键、点侧边栏的会话入口，或回到仍在干活的同一对话。收工/审批/提问/出错后的自动退回不走这里 | 手动回会话后继续播放或暂停（收工时是否暂停看「结束后」） |
| **基本规则** Basic rules | 每次网页加载时运行脚本；总开关或本组打开时确认命令；重新打开本组时会立即补跑脚本 | 自动连播、页面增强 |
| **启用时** On enable | 总开关从关到开时执行一次 | 检查页面、准备播放环境 |

### 网页脚本

网页脚本运行在伴工室网页里。普通 JavaScript 即可，也可以带 Tampermonkey 元数据，或在编辑规则时直接导入 `.user.js` 文件或链接。

```js
// 控制 Coffice 选中的媒体
coffice.play({ muted: true });
// 之后也可以调用
coffice.pause();
coffice.setAutoContinue(false);

// 当前触发上下文
coffice.context; // { room, group, phase, position, url, title }
```

- 支持 `@match`、`@include`、`@exclude` 限定生效页面，`@require`、`@resource` 引入依赖，以及常用的 `GM_*` 存储和请求接口。
- `@require` 可以引用伴工室里的 `./resources/...`，也可以引用公网 HTTP(S) 地址；规则编辑器里也可以直接粘贴 `.user.js` 或 GreasyFork 一类的用户脚本链接。远程脚本由 DSH 获取并缓存，不需要关闭沙箱。导入链接时会自动使用 `HTTPS_PROXY` / `HTTP_PROXY` 或 Windows 系统代理，下载上限 512 KB。
- 抖音的广告与直播精简脚本随插件附带两个独立文件：`examples/douyin-skip-ad.user.js` 和 `examples/douyin-skip-live.user.js`（无第三方依赖，也不需要 `GM_*`；内置抖音示例里对应「基本规则 → 跳过广告」和「基本规则 → 跳过直播」，可分别开关）。`examples/douyin-skip-ad-live.user.js` 是二者合一的旧示例，不随内置规则启用。需要脚本管理器配置菜单的原版脚本仍无法直接兼容。
- 在 Windows 原生视图中，「基本规则」里带 `@run-at document-start` 的用户脚本会在 WebView2 创建页面文档时执行；修改或停用规则后会更新注册，只影响之后加载的页面。非原生环境（例如浏览器预览）仍把 `document-start` 放在 `dom-ready` 阶段近似执行。`@run-at document-idle`（默认）仍在网页加载完成后执行，其它较早时机仍在 `dom-ready` 阶段近似执行。
- 用户脚本也有对应的 `GM_*` 异步接口。`GM_setValue` 等数据按“伴工室 + 规则”隔离保存。

### 本机命令

本机命令由 DSH 在电脑上执行，使用你的用户权限。每次触发前都会弹出确认，因此适合启动或停止一个本地程序，而不是操作网页内容。

- 关闭“作为服务运行”时，命令只运行一次。
- 作为服务运行时，命令持续运行；单条规则被停用或删除、伴工室被删除，或者伴工室总开关关闭时，它会结束。
- 只在确认过命令来源可信时放行。导入陌生伴工室前，先检查其中的脚本和命令。

## 伴工室包

一个伴工室由网页地址、规则组开关、规则和资源组成。设置中的“导入”支持 `.zip`、包含 `room.json` 的文件夹，或直接粘贴 JSON；遇到相同 `id` 时会先确认再覆盖。导入本身不会立即运行规则。导入后会把该伴工室设为当前；如果总开关已经打开，其中的脚本会按所属规则组在相应时机触发，本机命令仍需逐次确认。

### 伴工室创建示例

可以先从这两个现成例子开始：

- **抖音伴工室**：随插件内置的完整示例，包含[可直接导入的 room.json](seed/rooms/douyin/room.json)、多组规则和用户脚本资源。复制它并改掉 `id` 和 `url`，就能成为你自己的伴工室；也可以先读[带注释示例](docs/examples/douyin-room.annotated.jsonc)。
- **红果短剧 · 伴工放映室**：独立插件 [dsh-coffice-hongguo](https://github.com/zeemood/dsh-coffice-hongguo) 提供的示例，也是由其他插件在运行时提供伴工室的实例。安装并启用该插件后会自动出现；它的[预设文件](https://github.com/zeemood/dsh-coffice-hongguo/blob/master/presets/hongguo.room.json)也可以导入 Coffice。运行该示例需要本机 FFmpeg，准备步骤见仓库说明。运行时伴工室的地址和令牌由插件提供，不会写进你的 `room.json`，也不会随导出的包带走。

### 自己写一个伴工室

1. 选中一个伴工室点 **导出 .zip**，解压后改 `room.json`；或者复制[内置抖音示例](seed/rooms/douyin/room.json)作为起点。至少改成一个新的 `id`，并填入可访问的 HTTP(S) 网页地址。
2. 规则写在 `rules` 里；页面脚本用 `source`，本机命令用 `type: "command"` 和 `command`。脚本片段放在旁边的 `resources/` 中，通过 `@require ./resources/...` 引用。
3. 把 `room.json` 和可选的 `resources/` 一起压缩（或选包含 `room.json` 的文件夹），再点 **导入**。相同 `id` 会先确认覆盖，导入后记得检查规则是否启用。

`room.json` 的每个顶层字段、`ruleGroups` 的五个键、脚本/命令两类规则、`resources` 目录、大小上限和 `login` 这个保留字段，都在[伴工室编写指南](docs/coffice-authoring.md)中有说明；[带注释示例](docs/examples/douyin-room.annotated.jsonc)可直接对照着改（JSONC 的注释在导入前要删掉，原[抖音示例](seed/rooms/douyin/room.json)是可直接导入的合法 JSON）。

导出的 zip 根目录直接包含一个 `room.json` 和可选的 `resources/`；导入时也接受把它们放进一个上层文件夹。目录结构大致如下：

```text
room.json
resources/
  helper.js
```

`room.json` 示例（省略了其他规则组）：

```json
{
  "format": "dsh-coffice.room.v2",
  "id": "my-coffice",
  "label": "我的伴工室",
  "url": "https://example.com/",
  "ruleGroups": {
    "working": true,
    "after": true,
    "returnSession": true,
    "basic": true,
    "switchOn": true
  },
  "rules": {
    "working": [
      {
        "id": "start-play",
        "type": "script",
        "name": "开工播放",
        "enabled": true,
        "source": "coffice.play({ muted: true });"
      }
    ]
  }
}
```

- `id` 只能使用小写字母、数字和连字符，必须以小写字母或数字开头，最长 32 个字符；`label`、`desc` 和规则字段的可选/必填规则见编写指南。
- 脚本写在 `source` 中；本机命令使用 `type: "command"` 和 `command` 字段，服务型命令再加 `service: true`。
- 伴工室的网页地址必须是公网 HTTP(S) 地址；本机和局域网地址会被拒绝（由其他插件在运行时提供的伴工室除外）。
- 脚本规则最多 512,000 字符，命令最多 2,000 字符，每组最多 24 条规则；资源最多 32 个文件、每个 64 KB、合计 256 KB，单条规则通过 `@require` 获取的远程脚本最大 512 KB。
- 导出不会包含你的脚本存储、远程缓存、设置或登录状态。

内置的抖音示例位于 `seed/rooms/douyin`。它只会在首次运行时复制进配置档案；删除示例伴工室后，升级插件也不会自动把它加回来。

## 数据位置

所有数据都保存在当前 DSH 配置档案的 `.dsh-coffice/` 目录：

```text
.dsh-coffice/
  settings.json                 # 总则、当前伴工室和播放偏好
  rooms/<id>/room.json          # 伴工室定义和规则
  rooms/<id>/resources/         # 伴工室资源文件
  gm/<room-id>/<rule-id>.json   # 规则的用户脚本存储（GM_*）
  .cache/remote-resources/      # 远程脚本缓存
```

不同配置档案互不影响。删除伴工室目录或插件不会删除浏览器里已经登录的网站会话。

## 开发

```sh
npm run build   # 把 src/ 打包到 lib/
npm run check   # 构建并检查生成文件语法
```

- 运行时入口：`lib/index.js`（Host）和 `lib/client.js`（Web 客户端）。
- 源码：Host 在 `src/host.js`，客户端在 `src/client.js`，规则与数据校验在 `src/logic.js`、`src/rooms.js`，脚本封装在 `src/scripts.js`、`src/userscripts.js`。
- 双语文案在 `src/i18n.js`（界面）和 `src/host-i18n.js`（Host 错误）。
- 插件只支持 DSH Desktop，且需要 `engines.dsh` 所声明的 DSH 版本。

## License

MIT.
