// Development-only instrumentation for live desktop verification.
// Included in the bundle only when build.mjs is run with DWB_PROBE_URL set, e.g.
//   DWB_PROBE_URL=http://127.0.0.1:62799 node build.mjs
// It talks to .scratch/probe-server.mjs: logs snapshots/measurements, executes queued UI commands.
// Never shipped: the regular build does not include this file at all.

function installProbe(base, api) {
  const doc = api.doc || document
  const win = api.win || window
  const engine = api.engine
  const ctx = api.ctx
  const startedAt = Date.now()
  let stopped = false
  let pollTimer = null

  function send(path, body) {
    try {
      return fetch(base + path, {
        method: 'POST', mode: 'cors', cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body),
      }).catch(function () {})
    } catch (error) { return Promise.resolve() }
  }
  function log(entry) {
    const out = {}
    for (const key of Object.keys(entry || {})) out[key] = entry[key]
    out.t = new Date().toISOString()
    out.sinceStartMs = Date.now() - startedAt
    return send('/log', out)
  }

  function compact(s) {
    return {
      phase: s.phase, position: s.position, intent: s.intent, muted: s.muted, mode: s.mode,
      pins: s.pins, visible: s.visible, enabled: s.enabled, sessionId: s.sessionId, url: s.url,
      health: { loading: s.health.loading, error: s.health.error, hint: s.health.hint, playing: s.health.playing, muted: s.health.muted },
      prefs: {
        enabled: s.prefs.enabled, autoSwitch: s.prefs.autoSwitch, autoPlay: s.prefs.autoPlay,
        autoPauseOnDone: s.prefs.autoPauseOnDone, sessionOpacity: s.prefs.sessionOpacity,
        source: s.prefs.source, customUrl: s.prefs.customUrl, autoMute: s.prefs.autoMute, dnd: s.prefs.dnd,
        keepPlayingInSession: s.prefs.keepPlayingInSession, onboarded: s.prefs.onboarded,
      },
    }
  }

  function describe(el) {
    if (!el) return null
    const tag = el.tagName ? String(el.tagName).toLowerCase() : String(el.nodeName || '?')
    let cls = ''
    try { cls = typeof el.className === 'string' ? el.className : '' } catch (error) {}
    let text = ''
    try { text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) } catch (error) {}
    return { tag, id: el.id || null, cls: cls.slice(0, 140), text }
  }
  function sr(el) {
    if (!el) return null
    try {
      const r = el.getBoundingClientRect()
      return {
        x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
      }
    } catch (error) { return null }
  }
  function styleOf(el, props) {
    if (!el) return null
    try {
      const c = getComputedStyle(el)
      const out = {}
      for (const p of props) out[p] = c.getPropertyValue(p)
      return out
    } catch (error) { return null }
  }

  function collect() {
    let s = null
    try { s = engine.getSnapshot() } catch (error) {}
    const byClass = function (name) { return doc.querySelector('.' + name) }
    const root = doc.getElementById('dsh-work-backdrop-root')
    const videoHost = byClass('dwb-video-host')
    const veil = byClass('dwb-veil')
    const controls = byClass('dwb-controls')
    const gear = byClass('dwb-gear')
    const capsule = byClass('dwb-capsule')
    const action = byClass('dwb-action')
    const dialog = byClass('dwb-dialog')
    const card = byClass('dwb-card')
    const webview = byClass('dwb-webview')
    const overlay = doc.querySelector('[data-shell-overlay]')
    const frame = overlay && overlay.parentElement
    let center = null
    if (frame) center = Array.from(frame.children || []).find(function (c) { return typeof c.className === 'string' && c.className.indexOf('centerCol') >= 0 }) || null
    let hitCenter = null
    let hitGear = null
    try {
      const r = gear && gear.getBoundingClientRect()
      if (r) hitGear = describe(doc.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      hitCenter = describe(doc.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2))
    } catch (error) {}
    let activeStatus = null
    try {
      const map = ctx.uiSession.sessionStatus.getSnapshot()
      const st = s ? map.get(s.sessionId) : null
      if (st) {
        let pendingKeys = null
        if (st.pendingInteraction !== undefined && st.pendingInteraction !== null) {
          pendingKeys = typeof st.pendingInteraction === 'string' ? [st.pendingInteraction] : Object.keys(st.pendingInteraction).slice(0, 8)
        }
        activeStatus = { running: st.running === true, pendingKeys, completionFailed: st.completionFailed === true, keys: Object.keys(st).slice(0, 20) }
      }
    } catch (error) { activeStatus = { error: String(error) } }
    let statuses = []
    try {
      for (const entry of ctx.uiSession.sessionStatus.getSnapshot()) {
        const st = entry[1] || {}
        statuses.push({ id: String(entry[0]).slice(0, 28), running: st.running === true, pending: st.pendingInteraction !== undefined && st.pendingInteraction !== null, failed: st.completionFailed === true })
      }
    } catch (error) {}
    let prefsRaw = null
    try { prefsRaw = localStorage.getItem(PREFS_KEY) } catch (error) {}
    let currentPanel = null
    try { currentPanel = ctx.layout && ctx.layout.panelInfo && ctx.layout.panelInfo.getSnapshot ? ctx.layout.panelInfo.getSnapshot() : null } catch (error) {}
    return {
      snapshot: s ? compact(s) : null,
      dialogOpen: api.runtime.dialogOpen === true,
      dialogHidden: dialog ? dialog.hidden === true : null,
      dialogCardRect: dialog && !dialog.hidden ? sr(card) : null,
      cardScroll: card ? { top: Math.round(card.scrollTop), height: Math.round(card.scrollHeight), client: Math.round(card.clientHeight) } : null,
      gearRect: sr(gear), capsuleRect: sr(capsule), actionRect: action && !action.hidden ? sr(action) : null,
      capsuleText: capsule ? capsule.textContent : null, capsuleTone: capsule ? capsule.dataset.tone : null, capsuleHidden: capsule ? capsule.hidden === true : null,
      capsuleTitle: capsule ? capsule.title : null,
      actionText: action && !action.hidden ? action.textContent : null, actionAction: action ? action.dataset.action || null : null,
      gearTitle: gear ? gear.title : null,
      hitCenter, hitGear,
      active: describe(doc.activeElement),
      rootDataset: root ? Object.assign({}, root.dataset) : null,
      htmlWb: doc.documentElement.getAttribute('data-dsh-wb'),
      htmlTranslucent: doc.documentElement.getAttribute('data-dsh-wb-translucent'),
      body: styleOf(doc.body, ['background-color', '--dsw-alias-bg-base', '--dsw-alias-bg-module-platform', '--dsw-alias-label-primary']),
      frame: styleOf(frame, ['background-color', 'display', 'height']),
      centerCol: styleOf(center, ['background-color', 'overflow']),
      rootStyle: styleOf(doc.getElementById('root'), ['position', 'z-index', 'background-color']),
      veil: styleOf(veil, ['display', 'z-index', 'background-color', 'opacity']),
      videoHost: styleOf(videoHost, ['display', 'z-index', 'pointer-events', 'top']),
      controlsStyle: styleOf(controls, ['z-index', 'top', 'right']),
      dialogStyle: dialog ? styleOf(dialog, ['display', 'z-index', 'pointer-events']) : null,
      webview: webview ? { src: webview.getAttribute('src'), partitionSet: Boolean(webview.getAttribute('partition')), rect: sr(webview) } : null,
      hasWebview: Boolean(webview),
      activeStatus, statuses, currentPanel,
      prefsRaw,
      window: { w: win.innerWidth, h: win.innerHeight, dpr: win.devicePixelRatio, hidden: doc.hidden === true, visibility: doc.visibilityState, focus: doc.hasFocus() },
      docTitle: doc.title,
      styleTagPresent: Boolean(doc.head && doc.head.querySelector('style[data-plugin="' + PLUGIN_ID + '"]')),
      footerActions: Array.from(doc.querySelectorAll('.dwb-footerBtn')).length,
      panelEntries: Array.from(doc.querySelectorAll('[data-slot-id="' + PANEL_ID + '"]')).length,
      rootCount: doc.querySelectorAll('#dsh-work-backdrop-root').length,
      webviewCount: doc.querySelectorAll('.dwb-webview').length,
      href: String(location.href),
    }
  }

  function pushLogState(s) {
    const c = compact(s)
    const key = JSON.stringify(c)
    if (key === lastStateKey) return
    lastStateKey = key
    log({ kind: 'state', state: c })
  }
  let lastStateKey = ''
  const offEngine = engine.subscribe(pushLogState)
  // pushLogState runs on later publishes; also send the current snapshot immediately once.

  let statusKey = ''
  const statusService = ctx.uiSession && ctx.uiSession.sessionStatus
  let offProbeStatuses = null
  if (statusService && typeof statusService.subscribe === 'function') {
    offProbeStatuses = statusService.subscribe(function () {
      try {
        const list = []
        for (const entry of statusService.getSnapshot()) {
          const st = entry[1] || {}
          list.push({
            id: String(entry[0]).slice(0, 28), running: st.running === true,
            pending: st.pendingInteraction !== undefined && st.pendingInteraction !== null,
            pendingKind: st.pendingInteraction == null ? null : (typeof st.pendingInteraction === 'string' ? st.pendingInteraction : Object.keys(st.pendingInteraction).slice(0, 6)),
            failed: st.completionFailed === true,
          })
        }
        const key = JSON.stringify(list)
        if (key !== statusKey) { statusKey = key; log({ kind: 'statuses', list }) }
      } catch (error) { log({ kind: 'probe-error', where: 'statuses', message: String(error && error.stack || error) }) }
    })
  }
  ;['visibilitychange', 'focus', 'blur'].forEach(function (name) {
    try { win.addEventListener(name, function () { log({ kind: 'window-event', name, visible: doc.visibilityState, hidden: doc.hidden === true, focus: doc.hasFocus() }) }) } catch (error) {}
  })

  function find(selector) {
    try { return doc.querySelector(selector) } catch (error) { return null }
  }
  function clickEl(el, label) {
    const r = el.getBoundingClientRect()
    let top = null
    try { top = doc.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) } catch (error) {}
    const hitOurs = top === el || Boolean(el.contains && el.contains(top))
    log({ kind: 'click', label, target: describe(el), rect: sr(el), topAtCenter: describe(top), hitOurs })
    try { el.click() } catch (error) { log({ kind: 'probe-error', where: 'click', label, message: String(error && error.stack || error) }); return false }
    return true
  }

  function guestCall(code) {
    const wv = find('.dwb-webview')
    if (!wv || typeof wv.executeJavaScript !== 'function') { log({ kind: 'guest', ok: false, error: 'no-webview' }); return }
    try {
      Promise.resolve(wv.executeJavaScript(String(code), true)).then(function (value) {
        log({ kind: 'guest-result', value })
      }).catch(function (error) { log({ kind: 'guest-error', message: String(error && error.stack || error) }) })
    } catch (error) { log({ kind: 'guest-error', message: String(error && error.stack || error) }) }
  }

  async function runCommand(cmd) {
    const type = cmd && cmd.type
    try {
      if (type === 'ping') { await log({ kind: 'pong', echo: cmd.echo || null, build: 'probe' }); return }
      if (type === 'state') { const v = collect(); await log({ kind: 'collect', label: cmd.label || null, data: v }); return }
      if (type === 'click') { const el = find(cmd.selector); if (!el) { await log({ kind: 'cmd-result', ok: false, error: 'not-found', selector: cmd.selector }); return } clickEl(el, cmd.label || cmd.selector); await log({ kind: 'cmd-result', ok: true, selector: cmd.selector }); return }
      if (type === 'clickText') {
        const nodes = Array.from(doc.querySelectorAll('button, a, [role="button"], label'))
        const el = nodes.find(function (n) { return (n.innerText || n.textContent || '').trim() === cmd.text }) || nodes.find(function (n) { return (n.innerText || n.textContent || '').trim().indexOf(cmd.text) >= 0 })
        if (!el) { await log({ kind: 'cmd-result', ok: false, error: 'not-found', text: cmd.text }); return }
        clickEl(el, 'text:' + cmd.text); await log({ kind: 'cmd-result', ok: true, text: cmd.text }); return
      }
      if (type === 'open') { api.runtime.openDialog(); await log({ kind: 'cmd-result', ok: true, open: true }); return }
      if (type === 'close') { api.runtime.closeDialog(); await log({ kind: 'cmd-result', ok: true, close: true }); return }
      if (type === 'setRange') {
        const el = find(cmd.selector || '#dwb-dialog-opacity')
        if (!el) { await log({ kind: 'cmd-result', ok: false, error: 'no-range' }); return }
        el.value = String(cmd.value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        await log({ kind: 'cmd-result', ok: true, range: el.value })
        return
      }
      if (type === 'select') {
        const el = find(cmd.selector || '#dwb-dialog-source')
        if (!el) { await log({ kind: 'cmd-result', ok: false, error: 'no-select' }); return }
        el.value = String(cmd.value)
        el.dispatchEvent(new Event('change', { bubbles: true }))
        await log({ kind: 'cmd-result', ok: true, select: el.value })
        return
      }
      if (type === 'key') {
        const ev = new KeyboardEvent('keydown', { key: cmd.key, code: cmd.code || '', ctrlKey: Boolean(cmd.ctrlKey), altKey: Boolean(cmd.altKey), shiftKey: Boolean(cmd.shiftKey), bubbles: true, cancelable: true })
        const target = cmd.target === 'active' && doc.activeElement ? doc.activeElement : win
        target.dispatchEvent(ev)
        await log({ kind: 'cmd-result', ok: true, key: cmd.key, prevented: ev.defaultPrevented })
        return
      }
      if (type === 'setPrefs') { engine.setPrefs(cmd.patch || {}); await log({ kind: 'cmd-result', ok: true, setPrefs: cmd.patch || {} }); return }
      if (type === 'visible') { engine.setVisible(cmd.value === true); await log({ kind: 'cmd-result', ok: true, visible: cmd.value === true }); return }
      if (type === 'reloadPage') {
        await log({ kind: 'cmd-result', ok: true, reloadPage: true })
        setTimeout(function () { try { win.location.reload() } catch (error) { location.reload() } }, 80)
        return
      }
      if (type === 'guest') { guestCall(cmd.code); await log({ kind: 'cmd-result', ok: true, guest: true }); return }
      if (type === 'hostEval') {
        try {
          const fn = new Function('ctx', 'engine', 'win', 'doc', 'api', 'return (async () => { ' + String(cmd.code || '') + ' })()')
          const value = await fn(ctx, engine, win, doc, api)
          let serialized = value
          try { serialized = JSON.parse(JSON.stringify(value)) } catch (serializationError) { serialized = String(value) }
          await log({ kind: 'host-eval', label: cmd.label || null, value: serialized })
        } catch (error) {
          await log({ kind: 'host-eval-error', label: cmd.label || null, message: String(error && error.stack || error) })
        }
        return
      }
      if (type === 'panel') { try { ctx.layout.selectPanel(cmd.id === undefined ? PANEL_ID : cmd.id) } catch (error) {} await log({ kind: 'cmd-result', ok: true, panel: cmd.id === undefined ? PANEL_ID : cmd.id }); return }
      if (type === 'call') {
        const allowed = cmd.name === 'mountProbe' || cmd.name === 'unmountProbe'
        if (allowed && api.runtime[cmd.name]) { api.runtime[cmd.name](cmd.arg); await log({ kind: 'cmd-result', ok: true, call: cmd.name }) } else { await log({ kind: 'cmd-result', ok: false, error: 'call-not-allowed', name: cmd.name }) }
        return
      }
      await log({ kind: 'cmd-result', ok: false, error: 'unknown-command', type })
    } catch (error) {
      await log({ kind: 'probe-error', where: 'command', type, message: String(error && error.stack || error) })
    }
  }

  // Start from the server's current sequence: a reloaded page must not replay commands that were
  // meant for a previous probe instance.
  let seq = Number.MAX_SAFE_INTEGER
  let failures = 0
  async function poll() {
    if (stopped) return
    try {
      const res = await fetch(base + '/poll?since=' + seq, { cache: 'no-store', mode: 'cors' })
      if (res.ok) {
        const data = await res.json()
        if (data && typeof data.seq === 'number') seq = data.seq
        if (data && Array.isArray(data.commands)) {
          for (const cmd of data.commands) {
            if (stopped) break
            await runCommand(cmd)
          }
        }
        if (failures > 0) { failures = 0; await log({ kind: 'probe-info', message: 'poll-recovered' }) }
      }
    } catch (error) {
      failures += 1
      if (failures === 1 || failures % 20 === 0) { try { await send('/log', { kind: 'poll-error', failures, message: String(error && error.message || error) }) } catch (ignored) {} }
    }
    if (!stopped) pollTimer = setTimeout(poll, 300)
  }

  // Initial report (subsequent changes are pushed by the engine subscription above).
  log({ kind: 'probe-installed', build: 'probe', href: String(location.href), userAgent: navigator.userAgent })
  log({ kind: 'state', state: compact(engine.getSnapshot()) })
  try { pushLogState(engine.getSnapshot()) } catch (error) {}
  pollTimer = setTimeout(poll, 200)
  return function stopProbe() {
    stopped = true
    if (pollTimer !== null) { try { clearTimeout(pollTimer) } catch (error) {} pollTimer = null }
    try { if (typeof offEngine === 'function') offEngine() } catch (error) {}
    try { if (typeof offProbeStatuses === 'function') offProbeStatuses() } catch (error) {}
  }
}
