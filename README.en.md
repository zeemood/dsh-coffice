<div align="right"><a href="./README.md">简体中文</a></div>

<p align="center">
  <img src="./logo.png" alt="Coffice logo" width="420">
</p>

# Coffice

> **On the clock? Drop by my Coffice.**

Coffice is the English name of 伴工室 and a companion plugin for DeepSeek Harness Desktop. The name blends *coffee* and *office*: while the agent works, Coffice turns the main area into a webpage that keeps you company — watch a video, browse, or do your own thing.

Send a message and the main area switches to Coffice; when the conversation needs you to approve something, answer a question, check a result, or handle an error, Coffice steps aside. What page to show, when it plays or pauses, and whether it stays muted are up to your rules. "Auto-enter on send" is just the default preset: turn it off and set your own rhythm.

The bundled Douyin Coffice works out of the box; installing [dsh-coffice-hongguo](https://github.com/zeemood/dsh-coffice-hongguo) adds a ready-to-use Red Fruit drama Coffice. You can also import a Coffice someone made for another site, or build your own from scratch.

## Features

- **Automatic switching**: Coffice appears after you send a message, then pauses and returns to the session when work ends. Manually opening a chat that is already working does not auto-enter. While Coffice covers the conversation area, any chat—including the one still running underneath the video layer—that needs approval, an answer, a look at its result, or has failed makes Coffice step aside and opens that chat. You can also switch manually with `Ctrl+Alt+D`.
- **Five trigger points**: While working, After work, Back in session, Basic rules, and On enable.
- **Two kinds of rules**: JavaScript running in the webpage, including Tampermonkey userscripts, and commands running on your computer.
- **Flexible by design**: Combine each Coffice's five rule groups, page scripts, userscript resources, local commands, and services your way. Import a `.zip`, a `room.json`, or pasted JSON to change the whole setup without changing plugin code. See the [authoring guide](docs/coffice-authoring.en.md) and [annotated example](docs/examples/douyin-room.annotated.jsonc).
- **Stored locally**: Settings, rules, and script storage stay in the current DSH profile.
- **Follows your language**: The settings panel follows DSH's display language; settings, plugin details, and documentation are available in Simplified Chinese and English.

## Installation

Coffice has not been published to a plugin registry yet. Get the source from GitHub and install it as a local plugin:

1. You need DSH Desktop `^0.3.0-rc.2` and Node.js `>= 22.19.0` to build it.
2. Clone the repository and build:

   ```sh
   git clone https://github.com/zeemood/dsh-coffice.git
   cd dsh-coffice
   npm install
   npm run build
   ```

3. In DSH's plugin manager, add this directory (the folder containing `package.json`) as a local plugin, then enable **Coffice**.

`lib/` and the Windows-native view binaries are included in the repository, so no extra service needs to be started. On first run, the example Coffice is written into the current profile.

## Usage

Open **Coffice** in the sidebar to reach its settings. The tabs at the top switch between Coffices or import another package. **General** holds global switches and controls; the **Current** tab holds the selected Coffice's own rules.

- **General**
  - **Enable Coffice**: the master switch. Turning it off pauses the webpage and ends services started by the plugin.
  - **Auto-enter on send**: shows Coffice after you send a message in the current chat. Manually opening a chat that is already working does not auto-enter. Turning it off still leaves manual switching available.
  - **Focus mode**: stops automatic switching without affecting manual switching or the shortcut.
  - **Mute Coffice**: mutes pages only, not DSH notifications.
  - The **Toggle shortcut** (fixed to `Ctrl+Alt+D`), **Back to session**, and **Reload**. **Reload** in settings reopens the link configured for the Coffice; the refresh button in the top bar reloads whatever page is currently open in the guest.
- **Current Coffice**
  - **Edit** its name and URL, **Export .zip** to share it, or **Delete** it. Deleting also removes its rules, resources, and related services.
  - Each rule group has its own switch, and every rule can be enabled or disabled independently.
  - Click **?** next to a group title for a short explanation of that group's rules.
  - **Resources** hold reusable script snippets or text files for the Coffice. Rules reference them through `@require`.

The webpage view uses a dedicated browser data directory, so some sites may ask you to sign in inside Coffice. If the Coffice's page is unavailable, your conversation is unaffected.

## Rules

A rule runs only when the master switch is on, its group is enabled, and the individual rule is enabled.

| Rule group | When it triggers | Typical use |
| --- | --- | --- |
| **While working** | The current chat starts working and Coffice is above the conversation layer. If the page is still loading, the rules catch up after it loads. | Start playback, mute, enlarge a video |
| **After work** | A round changes from working or waiting to done or error. | Pause playback, tidy the page. If this group's rules are off, playback stays as-is while Coffice returns to the session |
| **Back in session** | **Only a manual return to the session:** click the top capsule, use the toggle shortcut, open a chat from the sidebar, or return to the same chat while it is still working. Automatic returns after work finishes, after an approval or a question, or after an error do not trigger this group. | Continue or pause playback after a manual return (use After work to decide whether to pause when work ends) |
| **Basic rules** | Scripts run on every page load. Commands ask for confirmation when the master switch or this group is turned on. Scripts also run immediately when the group is turned on. | Autoplay next, page enhancements |
| **On enable** | The master switch changes from off to on. Runs once. | Check the page, prepare playback |

### Page scripts

Page scripts run inside the Coffice webpage. They can be plain JavaScript or carry Tampermonkey metadata. The rule editor can also import a `.user.js` file or URL.

```js
// Control the media selected by Coffice
coffice.play({ muted: true });

// You can also call
coffice.pause();
coffice.setAutoContinue(false);

// Context for the current trigger
coffice.context; // { room, group, phase, position, url, title }
```

- Supports `@match`, `@include`, and `@exclude` to choose pages, `@require` and `@resource` for dependencies, and common `GM_*` storage and request APIs.
- `@require` accepts Coffice resources such as `./resources/...` as well as public HTTP(S) URLs. The rule editor can also import `.user.js` files or links such as GreasyFork. Remote scripts are fetched and cached by DSH, so you do not need to disable the sandbox. Link imports use `HTTPS_PROXY` / `HTTP_PROXY` or the Windows system proxy and are limited to 512 KB.
- Two standalone, dependency-free userscripts for trimming ads and live streams on Douyin ship with the plugin: `examples/douyin-skip-ad.user.js` and `examples/douyin-skip-live.user.js`. They need no `GM_*`; the bundled Douyin example enables them through the Chinese-named rules **跳过广告** and **跳过直播** under **Basic rules**, so you can switch them independently. `examples/douyin-skip-ad-live.user.js` is the older combined example and is not enabled by the bundled rules. Userscripts that rely on a userscript-manager settings menu are still not supported directly.
- In the Windows native view, userscripts in the Basic rules with `@run-at document-start` run when WebView2 creates the page document. Changing or disabling the rule updates the registration for subsequently loaded pages only. Non-native environments (such as browser preview) still approximate `document-start` at the `dom-ready` stage. `@run-at document-idle` (the default) still runs after the page has loaded; other earlier timings remain approximated at `dom-ready`.
- Userscripts also get the matching async `GM_*` helpers. `GM_setValue` and related values are stored separately for each Coffice and rule.

### Local commands

Local commands run on your computer under your own account. Coffice asks for confirmation before every run, which makes them a good fit for starting or stopping a local program rather than manipulating webpage content.

- With "Run as a service" off, the command runs once per trigger.
- As a service, the command keeps running until its rule is disabled or deleted, the Coffice is deleted, or the master switch is turned off.
- Only allow commands you trust. Inspect the scripts and commands in an unfamiliar Coffice before importing it.

## Coffice packages

A Coffice is made up of a webpage URL, group switches, rules, and resources. **Import** in the settings accepts a `.zip`, a folder containing `room.json`, or pasted JSON. When an `id` already exists, Coffice asks before replacing it. Importing does not run a rule immediately. After import, that Coffice becomes current; if the master switch is already on, its scripts can fire from the usual group triggers, while local commands still require confirmation each time.

### Coffice creation examples

Start with either example:

- **Douyin Coffice**: the bundled, ready-to-import [room.json](seed/rooms/douyin/room.json) with several rule groups and supporting userscript resources. Copy it and change its `id` and `url` for your own Coffice, or read the [annotated example](docs/examples/douyin-room.annotated.jsonc) first.
- **Red Fruit / 红果短剧 · 伴工放映室**: an example in the separate [dsh-coffice-hongguo](https://github.com/zeemood/dsh-coffice-hongguo) plugin, and a working case of a Coffice supplied at runtime by another plugin. Install and enable it to add this Coffice automatically; its [preset](https://github.com/zeemood/dsh-coffice-hongguo/blob/master/presets/hongguo.room.json) can also be imported into Coffice. This example also needs a local FFmpeg; see that repository for setup. Its URL and token are supplied at runtime and are never written into your `room.json` or carried by an export.

### Write your own Coffice

1. Select a Coffice and choose **Export .zip**, or use the [bundled Douyin example](seed/rooms/douyin/room.json) as a starting point. Give it a fresh `id` and a reachable HTTP(S) page URL.
2. Put rules under `rules`. Page scripts use `source`; local commands use `type: "command"` with `command`. Place reusable snippets under `resources/` and load them with `@require ./resources/...`.
3. Zip `room.json` and the optional `resources/` folder together (or choose the folder containing `room.json`), then click **Import**. An existing `id` asks before replacement. Check the imported rules before enabling them.

The [authoring guide](docs/coffice-authoring.en.md) documents every top-level field, the five `ruleGroups` keys, script and command rules, `resources`, size limits, and the reserved `login` field. The [annotated example](docs/examples/douyin-room.annotated.jsonc) is JSONC: remove its comments before importing, or start from the valid [Douyin example](seed/rooms/douyin/room.json).

An exported zip contains `room.json` and an optional `resources/` folder at its root. Import also accepts both inside one top-level folder. The layout is roughly:

```text
room.json
resources/
  helper.js
```

An example `room.json` (other rule groups omitted):

```json
{
  "format": "dsh-coffice.room.v2",
  "id": "my-coffice",
  "label": "My Coffice",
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
        "name": "Play when work starts",
        "enabled": true,
        "source": "coffice.play({ muted: true });"
      }
    ]
  }
}
```

- `id` may use lowercase letters, digits, and hyphens, must start with a lowercase letter or digit, and is at most 32 characters.
- Scripts live in `source`. A local command uses `type: "command"` with a `command` field, and adds `service: true` to run as a service.
- A Coffice's webpage URL must be a public HTTP(S) address; loopback and LAN addresses are rejected, except for runtime rooms provided by other plugins.
- Script rules are capped at 512,000 characters, commands at 2,000, and each group at 24 rules. A Coffice may hold up to 32 resource files, 64 KB each and 256 KB in total; remote scripts pulled in by one rule through `@require` are capped at 512 KB. See the authoring guide for optional and required fields such as `label`, `desc`, and rule names.
- Exports leave out your script storage, remote cache, settings, and sign-in state.

The bundled Douyin example lives in `seed/rooms/douyin`. It is copied into the profile on the first run only. Deleting the example Coffice and upgrading the plugin will not bring it back.

## Where data lives

Everything is kept under `.dsh-coffice/` in the current DSH profile directory:

```text
.dsh-coffice/
  settings.json                 # General settings, current Coffice, playback preferences
  rooms/<id>/room.json          # Coffice definition and rules
  rooms/<id>/resources/         # Coffice resource files
  gm/<room-id>/<rule-id>.json   # Userscript storage (GM_*) for a rule
  .cache/remote-resources/      # Remote script cache
```

Profiles are isolated from one another. Deleting the Coffice directory or plugin does not delete website sign-in sessions already stored in the browser.

## Development

```sh
npm run build   # bundle src/ into lib/
npm run check   # build and syntax-check generated files
```

- Runtime entry points: `lib/index.js` (host) and `lib/client.js` (web client).
- Source: `src/host.js` for the host, `src/client.js` for the client, `src/logic.js` and `src/rooms.js` for rule and data validation, and `src/scripts.js` / `src/userscripts.js` for script wrappers.
- Bilingual copy lives in `src/i18n.js` (UI) and `src/host-i18n.js` (host errors).
- The plugin supports DSH Desktop only and requires the DSH version declared in `engines.dsh`.

## License

MIT.
