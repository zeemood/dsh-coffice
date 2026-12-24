<div align="right"><a href="./coffice-authoring.md">简体中文</a></div>

# Authoring and importing a Coffice

A Coffice is a webpage URL, five groups of rules, the rules themselves, and optional resource files. **You do not need to edit plugin code**: use **Import** in Coffice to add a `room.json` and an optional `resources/` folder. Start with the bundled [Douyin example](../seed/rooms/douyin/room.json), or read the [annotated example](./examples/douyin-room.annotated.jsonc) and remove its comments before importing.

## Quick start

1. Select a Coffice in its settings and choose **Export .zip**, or copy the [Douyin example](../seed/rooms/douyin/room.json) as a starting point. Give it your own `id`, `url`, and rules.
2. Keep `room.json` and the optional `resources/` folder together. If you share a zip, put `room.json` at its root; one enclosing folder is also accepted.
3. Click **Import**, choose the `.zip`, choose a folder containing `room.json`, or paste JSON. If the `id` already exists, Coffice asks before replacing it. The imported Coffice becomes current, and importing itself does not run a rule.

Page URLs must be public HTTP(S) URLs. Loopback and LAN addresses written in `room.json` are rejected. If `dsh-coffice-hongguo` is installed and enabled, its **Red Fruit / 红果短剧** provider room appears automatically; you do not need to put it in a `room.json`.

## Top-level fields

The current export format is `dsh-coffice.room.v2`. Lengths below are JavaScript string lengths.

| Field | Required | Default / limit | Purpose |
| --- | --- | --- | --- |
| `format` | Recommended | `dsh-coffice.room.v2` | File format marker; exports always write it. The old `dsh-coffice.room.v1` package format is different and wraps a `room` object. |
| `id` | Yes | `/^[a-z0-9][a-z0-9-]{0,31}$/` | Stable identifier and data-directory name. A duplicate `id` asks for confirmation before replacement. |
| `label` | No | Up to 40 characters; defaults to the hostname | Name shown in the tab and heading. |
| `desc` | No | Up to 200 characters | Short description of the Coffice. |
| `url` | Yes | HTTP(S) only; loopback and LAN addresses are rejected | Public page opened by the Coffice. |
| `login` | No | `false` | Retained as a boolean flag in saved and exported data. It currently does not change page behavior, rule triggers, or browser sign-in; the guest webpage data directory keeps sign-in state. |
| `ruleGroups` | No | Every key defaults to `true` | Master switch for each of the five rule groups. |
| `rules` | No | Empty | Rules grouped by group name. Unknown groups are ignored. |
| `resources` | No | Up to 32 files, 64 KB each, 256 KB total (limits are enforced by validation) | Script resources as files under `resources/`, or in pasted JSON as `"resources": { "resources/x.js": "..." }`. Exported zips store resources as separate files, not inside `room.json`. |

Unknown fields are ignored and are not persistent configuration. `provider` and `localUrl` are internal fields set by Coffice when a trusted plugin supplies a live room. They are not hand-authored `room.json` fields, and an ordinary room cannot gain loopback access by setting them.

### The five `ruleGroups` keys

| Key | UI name | When it runs |
| --- | --- | --- |
| `working` | While working | The current chat starts working and Coffice is above the conversation; a page that is still loading catches up after load. |
| `after` | After work | A round moves from working or waiting to done or error. |
| `returnSession` | Back in session | Only when the **user manually** returns to the session. Automatic returns after completion, an approval, a question, or an error do not trigger this group. |
| `basic` | Basic rules | Every page load; scripts also run immediately when the group is turned back on. |
| `switchOn` | On enable | Once, when the master switch changes from off to on. |

Each group and each rule also has its own switch. See the [rule details in the README](../README.en.md#rules) for the complete trigger conditions.

## Rule fields

Each key under `rules` is an array with at most **24 rules**. `id` must be unique inside a group; rules over the limit, with duplicate IDs, or failing validation are skipped. There are two rule types:

| Field | Type | Default / limit | Purpose |
| --- | --- | --- | --- |
| `id` | Both | Required; `/^[A-Za-z0-9_-]{1,64}$/` | Rule identifier, unique within its group. |
| `type` | Both | `"script"` or `"command"`; any other value is treated as script | Run JavaScript in the Coffice page or execute a local command. |
| `name` | Both | Up to 80 characters; otherwise “Untitled script/command” | Name shown in the editor. |
| `enabled` | Both | Defaults to `true`; only explicit `false` disables it | Whether this rule is enabled (the master switch and group still need to be on). |
| `source` | `script` | Up to 512,000 characters | JavaScript source. Supports Tampermonkey metadata and helpers including `@match`, `@include`, `@exclude`, `@require`, and `@resource`. |
| `command` | `command` | Required, up to 2,000 characters; must not contain NUL, CR, or LF | A single-line local command. Non-service commands ask for confirmation before every run; only trust commands you understand. |
| `service` | `command` | Defaults to `false` | When `true`, the command runs as a long-lived service and stops when the rule is disabled or deleted, the Coffice is deleted, or the master switch is turned off. Ignored for scripts. |

Scripts run in the context of the Coffice webpage. They can call `coffice.play({ muted: true })`, `coffice.pause()`, `coffice.setAutoContinue(false)`, and read `coffice.context` (`{ room, group, phase, position, url, title }`). Do not put `command` in a script rule or `source` in a command rule.

In the example, `@require ./resources/douyin-actions.js` loads a file from this Coffice's resources. Paths below `resources/` allow letters, digits, `.`, `_`, and `-`, with no `..` segments. HTTP(S) `@require` / `@resource` URLs are also supported, and a fetched remote script is capped at 512 KB. Do not import scripts or commands from an untrusted source.

## Resource folder

An exported `.zip` contains:

```text
room.json
resources/
  helper.js
  another-snippet.txt
```

Resource paths start with `resources/`, are at most 160 characters long, and can be referenced as `// @require ./resources/helper.js`. Resources belong to the current Coffice. Exports do not include script `GM_*` storage, remote cache entries, General settings, or website sign-in state.

## Annotated example and the old format

- [Annotated Douyin example](./examples/douyin-room.annotated.jsonc) is **JSONC**. Its `//` comments are not valid JSON, so remove them before importing or copy the [valid JSON](../seed/rooms/douyin/room.json). The comments explain every field, including `login`, both rule types, resources, and the automatic provider.
- `dsh-coffice.room.v2` is the current format. An old v1 package can look like `{ "format": "dsh-coffice.room.v1", "name": "...", "version": "...", "author": "...", "description": "...", "room": { ... }, "rules": { ... } }`. For compatibility, importing v1 JSON uses default `ruleGroups`, `login: false`, and empty `resources`, keeping the package's rules. Prefer v2 for new packages and `.zip` when you need to ship resources. Old metadata such as `version` and `author` does not affect runtime behavior.

## Checklist

- `id` uses lowercase letters, digits, and hyphens, and does not collide with someone else's `id`.
- `url` is a public HTTP(S) address; never write `127.0.0.1`, `localhost`, or LAN addresses in `room.json`.
- Group names and `id` values are correct, and script/command fields are not mixed.
- Every `@require ./resources/...` file exists under `resources/` and fits the limits.
- Read scripts and commands in an unfamiliar Coffice before enabling it.
- Use **Reload** in settings after editing. The top-bar refresh only reloads the page currently open, not the Coffice definition.

The current source of truth for fields and limits is [src/logic.js](../src/logic.js) and [src/host.js](../src/host.js).
