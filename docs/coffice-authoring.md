<div align="right"><a href="./coffice-authoring.en.md">English</a></div>

# 编写与导入自己的伴工室

伴工室由网页地址、五组规则、规则内容和可选资源文件组成。**不需要改插件代码**：把一份 `room.json`（以及可选的 `resources/`）交给 Coffice 的 **导入** 即可。内置的[抖音示例](../seed/rooms/douyin/room.json)可以直接导出、修改和再导入。

刚开始可以从[带注释的示例](./examples/douyin-room.annotated.jsonc)入手。它说明了每个字段的作用；实际导入前需要去掉注释，或者直接使用上面的合法 JSON。只想试试导入，请先看[三步添加伴工室](#快速开始)。

## 快速开始

1. 在伴工室设置里选中一个伴工室，点 **导出 .zip**，解压后编辑 `room.json`；也可以复制[抖音示例](../seed/rooms/douyin/room.json)后修改。至少要有自己的 `id`、`url` 和规则内容。
2. 将 `room.json` 与可选的 `resources/` 放在一起。要打包分享时，压缩包的根目录应直接包含 `room.json`；多套一层文件夹也可以。
3. 在伴工室顶部点 **导入**，选择 `.zip`、包含 `room.json` 的文件夹，或直接粘贴 JSON。`id` 已存在时会先确认是否覆盖。导入后该伴工室成为当前项；导入本身不立即运行规则。

网页地址必须是公网 HTTP(S) 地址；直接写在 `room.json` 里的本机或局域网地址会被拒绝。安装并启用 `dsh-coffice-hongguo` 后自动出现的「红果短剧」是由插件提供的房间，不用把它写进 `room.json`。

## `room.json` 顶层字段

当前导出格式是 `dsh-coffice.room.v2`。下表“默认/边界”中的长度按 JavaScript 字符串长度计算。

| 字段 | 必填 | 默认 / 边界 | 作用 |
| --- | --- | --- | --- |
| `format` | 建议保留 | `dsh-coffice.room.v2` | 文件格式标记；导出总是写入它。旧的 `dsh-coffice.room.v1` 是另一套带 `room` 包装的包格式，见下文。 |
| `id` | 是 | `/^[a-z0-9][a-z0-9-]{0,31}$/` | 伴工室的稳定标识，也是数据目录名。重复 `id` 在导入时先确认再覆盖。 |
| `label` | 否 | 最多 40 字符；省略时用网页主机名 | 顶部标签和标题里显示的名字。 |
| `desc` | 否 | 最多 200 字符 | 伴工室的简短说明。 |
| `url` | 是 | 仅 HTTP(S)，拒绝本机与局域网地址 | 伴工室打开的公网页面。 |
| `login` | 否 | `false` | 保留的布尔标记，导入导出时会保留；当前不参与页面行为、规则触发或浏览器登录状态。登录状态由独立的网页数据目录保存。 |
| `ruleGroups` | 否 | 五个键默认都为 `true` | 分别控制五组规则的总开关。键名见下表。 |
| `rules` | 否 | 每组为空 | 按规则组名放置规则数组。未知组名会被忽略。 |
| `resources` | 否 | 最多 32 个文件，每个 64 KB，总计 256 KB | 脚本资源。写成 `resources/` 下文件，或在粘贴的 JSON 中写成 `resources: { "resources/x.js": "..." }`。导出为 `.zip` 时资源会变成独立文件，不会留在 `room.json` 中。 |

未知字段会被忽略，不应把它们当作持久配置。`provider`、`localUrl` 是 Coffice 从受信任的插件接收房间时使用的内部状态字段，不是 `room.json` 的手写字段；普通房间不能通过填写它们获得本机访问权限。

### `ruleGroups` 的五个键

| 键 | 界面名称 | 何时触发 |
| --- | --- | --- |
| `working` | 干活时 | 当前对话开始干活、伴工室位于对话层时；页面未加载完会在加载后补触发。 |
| `after` | 结束后 | 一轮工作从进行中或等待状态变为完成或出错。 |
| `returnSession` | 回到会话后 | **用户手动**切回工位时；收工、审批、提问或出错导致的自动退回不触发这一组。 |
| `basic` | 基本规则 | 每次网页加载；脚本还会在重新打开本组时立即补跑。 |
| `switchOn` | 启用时 | 总开关从关到开时执行一次。 |

五组可以独立开关，规则也有自己的 `enabled`。规则的完整触发条件以 [README 的规则说明](../README.md#规则)（[English](../README.en.md#rules)）为准。

## 规则字段

`rules` 的每个键都是一个规则数组，每个数组最多 **24 条**。同一组内 `id` 必须唯一；超出上限、`id` 重复或校验失败的规则会被跳过。规则有两种类型：

| 字段 | 适用类型 | 默认 / 边界 | 作用 |
| --- | --- | --- | --- |
| `id` | 全部 | 必填，`/^[A-Za-z0-9_-]{1,64}$/` | 规则标识，同一组内唯一。 |
| `type` | 全部 | `"script"` 或 `"command"`；其它值按脚本处理 | 在伴工室页面运行脚本，还是在本机执行命令。 |
| `name` | 全部 | 最多 80 字符；省略时显示“未命名脚本/未命名命令” | 编辑器里显示的名字。 |
| `enabled` | 全部 | 默认 `true`；只有显式 `false` 才禁用 | 这条规则是否启用（仍需总开关和所在组开启）。 |
| `source` | `script` | 最多 512,000 字符 | JavaScript 源码。可带 Tampermonkey 元数据；支持 `@match`、`@include`、`@exclude`、`@require`、`@resource` 等。 |
| `command` | `command` | 必填，最多 2,000 字符；不能含 NUL、CR 或 LF | 在本机执行的单行命令。非服务型命令每次触发前都会弹确认，只放行可信内容。 |
| `service` | `command` | 默认 `false` | 为 `true` 时作为持续运行的服务启动；单条禁用/删除、伴工室删除或总开关关闭时会结束。普通脚本忽略此字段。 |

脚本在伴工室网页的上下文中运行。可以用 `coffice.play({ muted: true })`、`coffice.pause()`、`coffice.setAutoContinue(false)` 等接口，`coffice.context` 提供 `{ room, group, phase, position, url, title }`。脚本规则不要填写 `command`；命令规则不要填写 `source`。

示例里 `@require ./resources/douyin-actions.js` 这样的相对路径会从本伴工室的资源里取文件。`resources/` 下的路径只能包含字母、数字、`.`、`_`、`-`，不能有 `..` 路径段；也支持公网 HTTP(S) 的 `@require`、`@resource`，远程获取的单个脚本最多 512 KB。不要导入来源不明的脚本或命令。

## 资源目录

导出的 `.zip` 直接包含：

```text
room.json
resources/
  helper.js
  another-snippet.txt
```

资源路径以 `resources/` 开头，最多 160 字符；例如在规则里写 `// @require ./resources/helper.js`。资源只随当前伴工室保存；导出不会带出脚本的 `GM_*` 存储、远程缓存、总则设置或网站登录状态。

## 带注释示例与旧格式

- [带注释的抖音字段示例](./examples/douyin-room.annotated.jsonc)是 **JSONC**，`//` 注释和文字说明不能直接导入；复制后去掉注释，或对照[合法 JSON](../seed/rooms/douyin/room.json)修改。它覆盖 `login`、`ruleGroups`、两类规则、资源与自动提供商等全部注意事项。
- `dsh-coffice.room.v2` 是当前格式。旧 v1 包可能形如 `{ "format": "dsh-coffice.room.v1", "name": "...", "version": "...", "author": "...", "description": "...", "room": { ... }, "rules": { ... } }`，用来从旧包安装规则和说明。为兼容旧包，JSON 编辑器导入 v1 时会使用默认的 `ruleGroups`、`login: false` 和空的 `resources`，只保留其中的规则；因此新写的包请用 v2，并优先通过 `.zip` 带走资源。旧 v1 包的 `version`、`author` 等说明字段不影响当前伴工室的行为。

## 检查清单

- `id` 只含小写字母、数字和连字符，并且不是别人的已有 `id`。
- `url` 是公网 HTTP(S) 地址；不要在 `room.json` 写 `127.0.0.1`、`localhost` 或局域网地址。
- 每个规则所在组名正确，规则 `id` 同组唯一；脚本和命令的字段没有混用。
- 需要 `@require ./resources/...` 的文件确实在 `resources/` 中，且大小没有超过限制。
- 先检查陌生伴工室里的源码和命令；确认可信后再启用。
- 修改后点 **重新加载** 复查效果。顶部刷新按钮只刷新网页当前页面，不会重新载入伴工室定义。

字段和限制以当前仓库的 [src/logic.js](../src/logic.js) 与 [src/host.js](../src/host.js) 为准。
