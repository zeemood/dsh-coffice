// DSH client half for dsh-work-backdrop.
// build.mjs inlines logic.js, i18n.js, scripts.js and styles.js ahead of this file inside the
// window.__ModuleLoader__.load factory, so all of their top-level names are in scope here.

const React = require('react')
const h = React.createElement
const NS = 'dsh-work-backdrop'
const PANEL_ID = 'dsh-work-backdrop'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TRANSIENT_LOAD_ERRORS = new Set([-7, -100, -101, -102, -105])
const PLAY_RETRY_MS = 1800
const PAUSE_TICK_MS = 900
const LOAD_WATCHDOG_MS = 20000
const RELOAD_DELAY_MS = 1200

let translate = (key) => DICT.zh[key] || key

function t(key, params) {
  let value
  try { value = translate(key) } catch (error) { value = undefined }
  if (typeof value !== 'string' || value === '' || value === key) value = DICT.zh[key] || key
  if (params) {
    value = value.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])))
  }
  return value
}

function desktopBridge() {
  const carrier = typeof globalThis !== 'undefined' ? globalThis.dshDesktop : undefined
  if (!carrier || carrier.protocolVersion !== 1 || !carrier.browser) return undefined
  const bridge = carrier.browser
  if (typeof bridge.acquire !== 'function' || typeof bridge.release !== 'function') return undefined
  return bridge
}

function safeStorage() {
  try { return globalThis.localStorage } catch (error) { return undefined }
}

function parseResult(raw) {
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch (error) { return null }
  }
  return raw && typeof raw === 'object' ? raw : null
}

/** Create a DOM element. attrs: className, text, html, on<event>, or any setAttribute name. */
function dom(tag, attrs, ...children) {
  const el = document.createElement(tag)
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key]
      if (value === undefined || value === null || value === false) continue
      if (key === 'className') el.className = value
      else if (key === 'text') el.textContent = value
      else if (key === 'html') el.innerHTML = value
      else if (key === 'dataset') Object.assign(el.dataset, value)
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value)
      else if (value === true) el.setAttribute(key, '')
      else el.setAttribute(key === 'htmlFor' ? 'for' : key, String(value))
    }
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue
    if (typeof child === 'string') el.appendChild(document.createTextNode(child))
    else el.appendChild(child)
  }
  return el
}

function statusInfo(snapshot, supported) {
  const health = snapshot.health || {}
  const prefs = snapshot.prefs
  if (!supported) return { text: t('status.unsupported'), tone: 'paused', action: null }
  if (!prefs.enabled) return { text: t('status.off'), tone: 'paused', action: null }
  if (snapshot.mode === 'hidden') return { text: t('status.hidden'), tone: 'paused', action: null }
  if (health.loading) return { text: t('status.loading'), tone: 'loading', action: null }
  if (health.error) return { text: t('status.loadError'), tone: 'error', action: 'retry' }
  if (health.hint === 'invalid-url') return { text: t('status.invalidUrl'), tone: 'error', action: null }
  if (snapshot.mode === 'afterglow') {
    if (health.playing) return { text: t('status.afterglow'), tone: 'playing', action: null }
    if (health.hint === 'no-video') return { text: t('status.novideo'), tone: 'loading', action: null }
    if (health.hint === 'blocked') return { text: t('status.blockedPaused'), tone: 'error', action: null }
    return { text: t('status.afterglowWaiting'), tone: 'loading', action: null }
  }
  if (snapshot.mode === 'session-play') {
    if (health.playing) return { text: t('status.sessionPlaying'), tone: 'playing', action: null }
    if (health.hint === 'blocked') return { text: t('status.blockedPaused'), tone: 'error', action: null }
    if (health.hint === 'no-video') return { text: t('status.novideo'), tone: 'loading', action: null }
    return { text: t('status.sessionPlayingWaiting'), tone: 'loading', action: null }
  }
  if (snapshot.position === 'video') {
    if (health.playing) return { text: snapshot.phase === 'running' ? t('status.playing') : t('status.manualPlaying'), tone: 'playing', action: null }
    if (health.hint === 'blocked') return { text: t('status.blockedPaused'), tone: 'error', action: null }
    if (health.hint === 'no-video') return { text: t('status.novideo'), tone: 'loading', action: null }
    return { text: snapshot.phase === 'running' ? t('status.preparing') : t('status.videoManualWaiting'), tone: 'loading', action: null }
  }
  // Video-layer playback hints belong to the video layer. While the session layer is in front we
  // only report why the session is showing (waiting / done / failed / manual return / idle).
  if (snapshot.phase === 'waiting') return { text: t('status.waiting'), tone: 'paused', action: null }
  if (snapshot.phase === 'done') return { text: t('status.done'), tone: 'paused', action: null }
  if (snapshot.phase === 'error') return { text: t('status.failed'), tone: 'paused', action: null }
  if (snapshot.phase === 'running') return { text: t('status.manualSession'), tone: 'paused', action: null }
  return { text: t('status.idle'), tone: 'paused', action: null }
}

function Icon({ size }) {
  const s = typeof size === 'number' && size > 0 ? size : 16
  return h('svg', {
    width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  },
  h('rect', { x: 3, y: 4.5, width: 18, height: 15, rx: 4 }),
  h('path', { d: 'M10.2 9.1l5 2.9-5 2.9z', fill: 'currentColor', stroke: 'none' }))
}

export const inject = ['slots', 'locale', 'uiSession', 'uiSession.sessionStatus', 'layout']

export function apply(ctx) {
  translate = ctx.locale.bind(NS)

  // Client-plugin hot reload can evaluate this module again in the same window without first
  // disposing the previous runtime. Keep one runtime per window so old layers/webviews never pile
  // up; the real scope disposer still runs in normal unloads.
  const runtimeWindow = typeof window !== 'undefined' ? window : null
  if (runtimeWindow) {
    const previous = runtimeWindow.__dshWorkBackdropRuntime
    if (previous && typeof previous.dispose === 'function') {
      try { previous.dispose() } catch (error) {}
    }
  }

  ctx.effect(() => ctx.locale.register(NS, 'zh', DICT.zh), 'dsh-work-backdrop:locale-zh')
  ctx.effect(() => ctx.locale.register(NS, 'en', DICT.en), 'dsh-work-backdrop:locale-en')
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = PLUGIN_ID
    tag.textContent = STYLES
    document.head.appendChild(tag)
    return () => { try { tag.remove() } catch (error) {} }
  }, 'dsh-work-backdrop:styles')

  const runtime = setupRuntime(ctx)
  if (runtimeWindow) runtimeWindow.__dshWorkBackdropRuntime = runtime
  ctx.effect(() => () => {
    if (runtimeWindow && runtimeWindow.__dshWorkBackdropRuntime === runtime) {
      try { delete runtimeWindow.__dshWorkBackdropRuntime } catch (error) {}
    }
    runtime.dispose()
  }, 'dsh-work-backdrop:runtime')

  // --- DSH slot components -----------------------------------------------------------------
  function WorkBackdropPanel() {
    const ref = React.useRef(null)
    React.useEffect(() => {
      const el = ref.current
      if (!el) return undefined
      return runtime.mountPanel(el)
    }, [])
    return h('div', { className: 'dwb-panelHost', ref })
  }

  function PanelIcon(props) {
    return h(Icon, { size: props && props.size })
  }

  // The title-bar controls must live inside the DSH app frame: Electron treats its title strip as
  // a draggable region and swallows native pointer input for controls mounted outside the frame,
  // even when they set -webkit-app-region: no-drag. The shell.overlay slot mounts them in the
  // frame's overlay layer, where real clicks and hover events reach the capsule and gear.
  function OverlayControls() {
    const ref = React.useRef(null)
    React.useEffect(() => {
      const el = ref.current
      if (!el) return undefined
      return runtime.mountControls(el)
    }, [])
    return h('div', { className: 'dwb-controlsHost', ref })
  }

  function SessionProbe(props) {
    const sid = props && props.dwbSessionId
    React.useEffect(() => {
      if (typeof sid !== 'string' || sid.length === 0) return undefined
      runtime.mountProbe(sid)
      return () => runtime.unmountProbe(sid)
    }, [sid])
    return null
  }

  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS,
  }, WorkBackdropPanel)), 'dsh-work-backdrop:main-panel')

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => t('panel.title'), locale: NS,
  }, PanelIcon)), 'dsh-work-backdrop:sidebar-entry')

  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: PLUGIN_ID + '-controls', locale: NS,
  }, OverlayControls)), 'dsh-work-backdrop:overlay-controls')

  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: PLUGIN_ID + '-probe', order: 23, locale: NS,
    inject: (sessionId) => ({ dwbSessionId: sessionId }),
  }, SessionProbe)), 'dsh-work-backdrop:session-probe')
}

function setupRuntime(ctx) {
  const bridge = desktopBridge()
  const supported = bridge !== undefined
  const storage = safeStorage()
  const statusService = ctx.uiSession && ctx.uiSession.sessionStatus
  const rooms = createRoomRegistry({ validateUrl: validateCustomUrl })
  rooms.register(createDouyinRoom({
    douyinUrl: DOUYIN_URL,
    buildPlayScript,
    pauseScript: PAUSE_SCRIPT,
  }))
  rooms.register(createCustomRoom({
    validateUrl: validateCustomUrl,
    buildPlayScript,
    pauseScript: PAUSE_SCRIPT,
  }))
  const engine = createEngine({
    prefs: loadPrefs(storage),
    visible: typeof document === 'undefined' ? true : document.visibilityState !== 'hidden' && document.hidden !== true,
    resolveRoomUrl: (prefs) => rooms.resolveUrl(prefs),
  })
  let gmStore = {}
  try { gmStore = normalizeGmStore(JSON.parse(storage && typeof storage.getItem === 'function' ? storage.getItem(GM_STORE_KEY) || '{}' : '{}')) } catch (error) { gmStore = {} }
  function saveGmStore() {
    try { if (storage && typeof storage.setItem === 'function') storage.setItem(GM_STORE_KEY, JSON.stringify(gmStore)) } catch (error) {}
  }
  const publicRooms = {
    apiVersion: ROOM_API_VERSION,
    register: (raw) => rooms.register(raw),
    unregister: (id) => rooms.unregister(id),
    list: () => rooms.list(),
    subscribe: (fn) => rooms.subscribe(fn),
  }
  try { window.__dshWorkBackdropRooms = publicRooms } catch (error) {}

  // --- plugin-owned DOM under body: video host (below or above #root) and veil. The controls
  // are mounted through the shell.overlay slot, inside DSH's frame, by mountControls().
  const root = document.createElement('div')
  root.id = 'dsh-work-backdrop-root'
  root.dataset.layer = 'off'
  root.dataset.position = 'session'
  const videoHost = dom('div', { className: 'dwb-video-host' })
  const veil = dom('div', { className: 'dwb-veil' })
  const controls = dom('div', { className: 'dwb-controls' })
  const capsuleDot = dom('span', { className: 'dwb-dot' })
  const capsuleText = dom('span', { className: 'dwb-capsuleText' })
  const capsule = dom('button', { type: 'button', className: 'dwb-capsule', 'aria-live': 'polite' }, capsuleDot, capsuleText)
  capsule.hidden = true
  const actionBtn = dom('button', { type: 'button', className: 'dwb-action' })
  actionBtn.hidden = true
  const gear = dom('button', { type: 'button', className: 'dwb-gear', html: GEAR_ICON })
  controls.append(capsule, actionBtn, gear)
  root.append(videoHost, veil)
  // Drop roots/controls left behind by an older hot-reloaded build that had no single-runtime handoff.
  try {
    for (const old of Array.from(document.querySelectorAll('#dsh-work-backdrop-root'))) {
      if (old !== root) old.remove()
    }
    for (const old of Array.from(document.querySelectorAll('.dwb-controls'))) old.remove()
  } catch (error) {}
  try { document.body.insertBefore(root, document.body.firstChild || null) } catch (error) { try { document.body.appendChild(root) } catch (ignored) {} }

  // --- dialog (same settings form as the main panel)
  const dialog = dom('div', { className: 'dwb-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('panel.settings') })
  dialog.hidden = true
  const dialogBody = dom('div', { className: 'dwb-dialogBody' })
  const closeBtn = dom('button', { type: 'button', className: 'dwb-close', text: '×', 'aria-label': t('dialog.close'), title: t('dialog.close') })
  const card = dom('div', { className: 'dwb-card' },
    dom('div', { className: 'dwb-dialogHead' },
      dom('h2', { className: 'dwb-title', text: t('panel.settings') }), closeBtn),
    dialogBody)
  dialog.appendChild(card)
  controls.appendChild(dialog)
  let dialogOpen = false
  let dialogDispose = null

  // --- runtime variables ---------------------------------------------------------------------
  let host = null
  let playbackTimer = null
  let lastPlaySig = ''
  let lastPlayTry = 0
  let lastPrefs = null
  let disposed = false
  let painted = null
  let lastIntent = null
  let lastLayerPosition = null
  let pendingSessionPinFor = null
  let lastProbeId
  const mountedProbes = new Map()
  let activeProbeId

  // Re-login starts from an empty in-memory DSH browser partition. The DSH desktop bridge keys
  // partitions by workspace identity and never persists them, so a fresh slot is a fresh cookie
  // jar without touching other partitions; it is written to storage only to survive hot reloads.
  let loginSlot = ''
  try { loginSlot = normalizeLoginSlot(storage && typeof storage.getItem === 'function' ? storage.getItem(LOGIN_SLOT_KEY) : '') } catch (error) { loginSlot = '' }
  function rotateLoginSlot() {
    loginSlot = 'l' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    try { if (storage && typeof storage.setItem === 'function') storage.setItem(LOGIN_SLOT_KEY, loginSlot) } catch (error) {}
  }
  function currentWorkspaceKey() { return workspaceKeyFor(loginSlot) }

  function getLayout() {
    try {
      const overlay = document.querySelector ? document.querySelector('[data-shell-overlay]') : null
      const frame = overlay && overlay.parentElement
      if (!frame) return null
      const children = Array.from(frame.children || [])
      const center = children.find((child) => typeof child.className === 'string' && child.className.indexOf('centerCol') >= 0) || null
      return { frame, center }
    } catch (error) { return null }
  }

  function restoreFrame() {
    if (!painted) return
    const saved = painted
    painted = null
    try {
      if (saved.frameBg) saved.frame.style.setProperty('background-color', saved.frameBg, saved.framePriority)
      else saved.frame.style.removeProperty('background-color')
      if (saved.center) {
        if (saved.centerBg) saved.center.style.setProperty('background-color', saved.centerBg, saved.centerPriority)
        else saved.center.style.removeProperty('background-color')
      }
    } catch (error) {}
  }

  function paintFrame(translucent) {
    if (!translucent) { restoreFrame(); return }
    const layout = getLayout()
    if (!layout) return
    if (painted && painted.frame !== layout.frame) restoreFrame()
    try {
      if (!painted) {
        painted = {
          frame: layout.frame,
          center: layout.center,
          frameBg: layout.frame.style.getPropertyValue('background-color'),
          framePriority: layout.frame.style.getPropertyPriority('background-color'),
          centerBg: layout.center ? layout.center.style.getPropertyValue('background-color') : '',
          centerPriority: layout.center ? layout.center.style.getPropertyPriority('background-color') : '',
        }
      }
      layout.frame.style.setProperty('background-color', 'transparent', 'important')
      if (layout.center) layout.center.style.setProperty('background-color', 'transparent', 'important')
    } catch (error) {}
  }

  // --- settings form (plain DOM, mounted in React panel, dialog, and cleaned up on unmount) --
  function urlMessage(value) {
    const result = validateCustomUrl(value)
    if (result.ok) return { text: t('settings.urlOk'), kind: 'ok' }
    const map = { empty: 'settings.urlEmpty', invalid: 'settings.urlInvalid', protocol: 'settings.urlProtocol', local: 'settings.urlLocal' }
    return { text: t(map[result.error] || 'settings.urlInvalid'), kind: 'error' }
  }

  function setRoomRule(roomId, key, value) {
    const snapshot = engine.getSnapshot()
    const all = snapshot.prefs.roomRules && typeof snapshot.prefs.roomRules === 'object' ? snapshot.prefs.roomRules : {}
    const current = all[roomId] && typeof all[roomId] === 'object' ? all[roomId] : {}
    engine.setPrefs({ roomRules: { ...all, [roomId]: { ...current, [key]: value } } })
  }

  function applyUserscripts(next) {
    engine.setPrefs({ userscripts: next })
    try { reloadGuest() } catch (error) {}
  }

  function roomScript(snapshot, hook) {
    const room = rooms.get(snapshot && snapshot.prefs ? snapshot.prefs.source : '')
    const stored = room && snapshot.prefs.roomRules ? snapshot.prefs.roomRules[room.id] : undefined
    const rules = room ? getRoomRuleValues(room, stored) : {}
    const context = { prefs: snapshot.prefs, rules, muted: snapshot.muted === true, url: snapshot.url }
    if (room) {
      const script = resolveRoomScript(room, hook, context)
      if (typeof script === 'string' && script) return script
    }
    if (hook === 'play') return buildPlayScript({ muted: snapshot.muted === true, autoContinue: false })
    if (hook === 'pause') return PAUSE_SCRIPT
    return null
  }

  function mountSettingsForm(container, variant) {
    container.textContent = ''
    const ui = {}
    const form = dom('div', { className: 'dwb-form' })
    container.appendChild(form)

    if (variant === 'panel') {
      form.appendChild(dom('h1', { className: 'dwb-title', text: t('panel.title') }))
      form.appendChild(dom('p', { className: 'dwb-sub', text: t('panel.desc') }))
    }

    if (!supported) {
      form.appendChild(dom('div', { className: 'dwb-banner' },
        dom('strong', { text: t('banner.unsupportedTitle') }),
        dom('div', { text: t('banner.unsupportedBody') })))
    }

    const statusDot = dom('span', { className: 'dwb-statusDot' })
    const statusText = dom('span', { className: 'dwb-statusText' })
    const statusBar = dom('div', { className: 'dwb-statusBar', 'aria-live': 'polite' }, statusDot, statusText)
    form.appendChild(statusBar)


    function makeToggle(key, labelKey, descKey) {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.className = 'dwb-check'
      input.id = 'dwb-' + variant + '-' + key
      input.setAttribute('role', 'switch')
      input.addEventListener('change', () => { engine.setPrefs({ [key]: input.checked }) })
      ui[key] = input
      return dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('label', { className: 'dwb-rowLabel', htmlFor: input.id, text: t(labelKey) }),
          dom('span', { className: 'dwb-rowDesc', text: t(descKey) })),
        dom('label', { className: 'dwb-switch' }, input, dom('span', { className: 'dwb-slider' })))
    }

    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('settings.general') }),
      makeToggle('enabled', 'settings.enabled', 'settings.enabledDesc'),
      makeToggle('autoSwitch', 'settings.autoSwitch', 'settings.autoSwitchDesc'),
      makeToggle('autoPlay', 'settings.autoPlay', 'settings.autoPlayDesc'),
      makeToggle('autoPauseOnDone', 'settings.autoPause', 'settings.autoPauseDesc'),
      makeToggle('keepPlayingInSession', 'settings.keepPlayingInSession', 'settings.keepPlayingInSessionDesc'),
      makeToggle('autoMute', 'settings.autoMute', 'settings.autoMuteDesc'),
      makeToggle('dnd', 'settings.dnd', 'settings.dndDesc')))

    // appearance
    const range = document.createElement('input')
    range.type = 'range'
    range.className = 'dwb-range'
    range.id = 'dwb-' + variant + '-opacity'
    range.min = String(OPACITY_MIN)
    range.max = String(OPACITY_MAX)
    range.step = '0.05'
    range.addEventListener('input', () => { engine.setPrefs({ sessionOpacity: Number(range.value) }) })
    const opacityValue = dom('span', { className: 'dwb-value' })
    ui.sessionOpacity = range
    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('settings.appearance') }),
      dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('label', { className: 'dwb-rowLabel', htmlFor: range.id, text: t('settings.opacity') }),
          dom('span', { className: 'dwb-rowDesc', text: t('settings.opacityDesc') })),
        dom('div', { className: 'dwb-inline' }, range, opacityValue))))

    // content source: rooms registered in the registry (built-in + third-party)
    const select = document.createElement('select')
    select.className = 'dwb-select'
    select.id = 'dwb-' + variant + '-source'
    select.setAttribute('aria-label', t('settings.source'))
    select.addEventListener('change', () => { engine.setPrefs({ source: select.value }) })
    ui.source = select
    let roomOptionsSig = ''
    function roomLabel(room) {
      return room && room.labelKey ? t(room.labelKey) : ((room && room.label) || '')
    }
    function roomDesc(room) {
      return room && room.descKey ? t(room.descKey) : ((room && room.desc) || '')
    }
    function rebuildRoomOptions(prefs) {
      const list = rooms.list()
      const sig = list.map((room) => room.id + '=' + roomLabel(room)).join('|') + '|' + prefs.source
      if (sig === roomOptionsSig) return
      roomOptionsSig = sig
      select.textContent = ''
      for (const room of list) {
        const option = document.createElement('option')
        option.value = room.id
        option.textContent = roomLabel(room)
        select.appendChild(option)
      }
      if (prefs.source && !list.some((room) => room.id === prefs.source)) {
        const option = document.createElement('option')
        option.value = prefs.source
        option.textContent = prefs.source
        select.appendChild(option)
      }
    }

    const urlInput = document.createElement('input')
    urlInput.type = 'text'
    urlInput.className = 'dwb-input'
    urlInput.id = 'dwb-' + variant + '-url'
    urlInput.placeholder = t('settings.urlPlaceholder')
    urlInput.spellcheck = false
    urlInput.autocomplete = 'off'
    const urlMsg = dom('div', { className: 'dwb-msg' })
    const urlWrap = dom('div', { className: 'dwb-inputWrap' },
      dom('label', { className: 'dwb-rowLabel', htmlFor: urlInput.id, text: t('settings.urlLabel') }),
      urlInput, urlMsg,
      dom('div', { className: 'dwb-rowDesc', text: t('settings.urlHelp') }))
    let urlDraft = ''
    function showUrlMessage() {
      const msg = urlMessage(urlDraft)
      urlMsg.textContent = msg.text
      urlMsg.dataset.kind = msg.kind
    }
    urlInput.addEventListener('input', () => { urlDraft = urlInput.value; showUrlMessage() })
    urlInput.addEventListener('change', () => { engine.setPrefs({ customUrl: urlInput.value.trim() }) })
    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('settings.source') }),
      dom('p', { className: 'dwb-sub', text: t('rooms.desc') }),
      dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('label', { className: 'dwb-rowLabel', htmlFor: select.id, text: t('settings.source') })),
        dom('div', { className: 'dwb-inline' }, select)),
      urlWrap))

    // room-specific declarative rules
    const roomRulesBody = dom('div', { className: 'dwb-roomRules' })
    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('rooms.rules') }),
      roomRulesBody))
    let roomRulesSig = ''
    let ruleControls = []
    function rebuildRoomRules(room) {
      roomRulesBody.textContent = ''
      ruleControls = []
      if (!room || !Array.isArray(room.rules) || room.rules.length === 0) {
        roomRulesBody.appendChild(dom('p', { className: 'dwb-sub', text: t('rooms.noRules') }))
        return
      }
      for (const field of room.rules) {
        const id = 'dwb-' + variant + '-room-' + room.id + '-' + field.key
        const label = field.labelKey ? t(field.labelKey) : (field.label || field.key)
        const desc = field.descKey ? t(field.descKey) : (field.desc || '')
        let control
        if (field.type === 'toggle') {
          control = document.createElement('input')
          control.type = 'checkbox'
          control.className = 'dwb-check'
          control.id = id
          control.setAttribute('role', 'switch')
          control.addEventListener('change', () => setRoomRule(room.id, field.key, control.checked))
          ruleControls.push({ field, control })
          roomRulesBody.appendChild(dom('div', { className: 'dwb-row' },
            dom('div', { className: 'dwb-rowText' },
              dom('label', { className: 'dwb-rowLabel', htmlFor: id, text: label }),
              desc ? dom('span', { className: 'dwb-rowDesc', text: desc }) : null),
            dom('label', { className: 'dwb-switch' }, control, dom('span', { className: 'dwb-slider' }))))
          continue
        }
        if (field.type === 'select') {
          control = document.createElement('select')
          control.className = 'dwb-select'
          for (const opt of field.options || []) {
            const option = document.createElement('option')
            option.value = opt.value
            option.textContent = opt.label || opt.value
            control.appendChild(option)
          }
          control.addEventListener('change', () => setRoomRule(room.id, field.key, control.value))
        } else if (field.type === 'textarea') {
          control = document.createElement('textarea')
          control.className = 'dwb-input dwb-textarea'
          if (field.placeholder) control.placeholder = field.placeholder
          if (field.maxLength) control.maxLength = field.maxLength
          control.addEventListener('change', () => setRoomRule(room.id, field.key, control.value))
        } else {
          control = document.createElement('input')
          control.type = field.type === 'number' ? 'number' : 'text'
          control.className = 'dwb-input'
          if (field.type === 'number') {
            control.min = String(field.min)
            control.max = String(field.max)
            control.step = String(field.step)
          } else if (field.maxLength) control.maxLength = field.maxLength
          if (field.placeholder) control.placeholder = field.placeholder
          control.addEventListener('change', () => {
            if (field.type === 'number') {
              const n = Number(control.value)
              if (Number.isFinite(n)) setRoomRule(room.id, field.key, n)
            } else setRoomRule(room.id, field.key, control.value)
          })
        }
        control.id = id
        if (!control.getAttribute('aria-label')) control.setAttribute('aria-label', label)
        ruleControls.push({ field, control })
        roomRulesBody.appendChild(dom('div', { className: 'dwb-inputWrap dwb-ruleField' },
          dom('label', { className: 'dwb-rowLabel', htmlFor: id, text: label }),
          control,
          desc ? dom('div', { className: 'dwb-rowDesc', text: desc }) : null))
      }
    }

    // Tampermonkey-style userscripts: stored inside the plugin's local preferences
    const usList = dom('div', { className: 'dwb-usList' })
    const usAddBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('userscripts.add') })
    usAddBtn.addEventListener('click', () => {
      const snap = engine.getSnapshot()
      const seed = snap.prefs.source === 'custom' ? snap.prefs.customUrl : (snap.url || DOUYIN_URL)
      const record = { id: generateUserscriptId(), name: '我的脚本', enabled: true, source: userscriptTemplate(seed) }
      applyUserscripts([...(snap.prefs.userscripts || []), record])
    })
    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('userscripts.title') }),
      dom('p', { className: 'dwb-sub', text: t('userscripts.desc') }),
      usList,
      dom('div', { className: 'dwb-btnRow' }, usAddBtn)))
    let usSig = ''
    function renderUserscripts(prefs) {
      const list = prefs.userscripts || []
      const sig = JSON.stringify(list)
      if (sig === usSig) return
      usSig = sig
      usList.textContent = ''
      if (list.length === 0) {
        usList.appendChild(dom('p', { className: 'dwb-sub', text: t('userscripts.noScripts') }))
        return
      }
      list.forEach((record, index) => {
        const parsed = parseUserscript(record.source)
        const meta = parsed.meta || { name: record.name || 'userscript' }
        const nameInput = document.createElement('input')
        nameInput.type = 'text'
        nameInput.className = 'dwb-input'
        nameInput.value = record.name || meta.name || ''
        nameInput.placeholder = t('userscripts.name')
        nameInput.disabled = !supported
        const sourceInput = document.createElement('textarea')
        sourceInput.className = 'dwb-input dwb-textarea dwb-usSource'
        sourceInput.value = record.source || ''
        sourceInput.spellcheck = false
        sourceInput.disabled = !supported
        sourceInput.setAttribute('aria-label', t('userscripts.editor'))
        const enabledInput = document.createElement('input')
        enabledInput.type = 'checkbox'
        enabledInput.className = 'dwb-check'
        enabledInput.id = 'dwb-' + variant + '-us-' + index
        enabledInput.setAttribute('role', 'switch')
        enabledInput.checked = record.enabled !== false
        enabledInput.disabled = !supported
        const enabledState = { checked: enabledInput.checked }
        enabledInput.addEventListener('change', () => {
          enabledState.checked = enabledInput.checked
          const snap = engine.getSnapshot()
          const next = (snap.prefs.userscripts || []).map((item) => item.id === record.id ? { ...item, enabled: enabledInput.checked } : item)
          applyUserscripts(next)
        })
        const metaLine = dom('div', { className: 'dwb-usMeta' })
        if (parsed.ok) {
          metaLine.dataset.kind = 'ok'
          metaLine.textContent = formatUserscriptMatch(meta)
        } else {
          metaLine.dataset.kind = 'error'
          metaLine.textContent = t('userscripts.invalidHeader')
        }
        const saveBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('userscripts.save') })
        saveBtn.disabled = !supported
        saveBtn.addEventListener('click', () => {
          const parsedNow = parseUserscript(sourceInput.value)
          if (!parsedNow.ok) {
            metaLine.dataset.kind = 'error'
            metaLine.textContent = t('userscripts.invalidHeader')
            return
          }
          const snap = engine.getSnapshot()
          const next = (snap.prefs.userscripts || []).map((item) => item.id === record.id
            ? { ...item, name: nameInput.value.trim() || parsedNow.meta.name || item.name, enabled: enabledInput.checked, source: sourceInput.value }
            : item)
          applyUserscripts(next)
          metaLine.dataset.kind = 'ok'
          metaLine.textContent = t('userscripts.saved')
        })
        const delBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('userscripts.delete') })
        delBtn.disabled = !supported
        delBtn.addEventListener('click', () => {
          const snap = engine.getSnapshot()
          applyUserscripts((snap.prefs.userscripts || []).filter((item) => item.id !== record.id))
        })
        usList.appendChild(dom('div', { className: 'dwb-usCard' },
          dom('div', { className: 'dwb-usHead' },
            dom('span', { className: 'dwb-usIndex', text: '#' + (index + 1) }),
            dom('label', { className: 'dwb-usSwitch' }, enabledInput, dom('span', { className: 'dwb-slider' })),
            dom('span', { className: 'dwb-usEnabled', text: t('userscripts.enabled') })),
          nameInput,
          sourceInput,
          metaLine,
          dom('div', { className: 'dwb-usActions' }, saveBtn, delBtn)))
      })
    }

    // actions
    const backBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('settings.back') })
    const reloadBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('settings.reload') })
    backBtn.addEventListener('click', () => runtimeActions.back())
    reloadBtn.addEventListener('click', () => runtimeActions.reload())
    ui.backBtn = backBtn
    ui.reloadBtn = reloadBtn
    form.appendChild(dom('div', { className: 'dwb-section' },
      dom('h3', { className: 'dwb-sectionTitle', text: t('settings.actions') }),
      dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('span', { className: 'dwb-rowLabel', text: t('settings.back') }),
          dom('span', { className: 'dwb-rowDesc', text: t('settings.backDesc') })),
        dom('div', { className: 'dwb-inline' }, backBtn)),
      dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('span', { className: 'dwb-rowLabel', text: t('settings.reload') })),
        dom('div', { className: 'dwb-inline' }, reloadBtn)),
      dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('span', { className: 'dwb-rowLabel', text: t('settings.shortcut') }),
          dom('span', { className: 'dwb-rowDesc', text: t('status.toggleTitle') })),
        dom('div', { className: 'dwb-inline' }, dom('span', { className: 'dwb-kbd', text: 'Ctrl+Alt+D' })))))

    form.appendChild(dom('p', { className: 'dwb-foot', text: t('settings.foot') }))

    function render(snapshot) {
      const info = statusInfo(snapshot, supported)
      statusBar.dataset.tone = info.tone
      statusText.textContent = info.text
      const prefs = snapshot.prefs
      for (const key of ['enabled', 'autoSwitch', 'autoPlay', 'autoPauseOnDone', 'keepPlayingInSession', 'autoMute', 'dnd']) {
        const input = ui[key]
        input.checked = prefs[key] === true
        input.disabled = !supported
      }
      range.disabled = !supported
      range.value = String(prefs.sessionOpacity)
      opacityValue.textContent = Math.round(prefs.sessionOpacity * 100) + '%'
      rebuildRoomOptions(prefs)
      select.disabled = !supported
      select.value = prefs.source
      urlWrap.hidden = prefs.source !== 'custom'
      const activeRoom = rooms.get(prefs.source) || null
      const nextRulesSig = activeRoom ? activeRoom.id + '|' + JSON.stringify(activeRoom.rules || []) : ''
      if (nextRulesSig !== roomRulesSig) {
        roomRulesSig = nextRulesSig
        rebuildRoomRules(activeRoom)
      }
      if (activeRoom) {
        const storedRules = prefs.roomRules && prefs.roomRules[activeRoom.id]
        for (const item of ruleControls) {
          const value = getRoomRuleValue(activeRoom, storedRules, item.field)
          if (item.field.type === 'toggle') item.control.checked = value === true
          else if (document.activeElement !== item.control) item.control.value = String(value)
          item.control.disabled = !supported
        }
      }
      renderUserscripts(prefs)
      const active = document.activeElement
      if (active !== urlInput) {
        urlDraft = prefs.customUrl
        urlInput.value = urlDraft
        showUrlMessage()
      }
      reloadBtn.disabled = !(supported && prefs.enabled)
    }

    const off = engine.subscribe(render)
    const offRooms = rooms.subscribe(() => {
      roomOptionsSig = ''
      roomRulesSig = ''
      render(engine.getSnapshot())
    })
    render(engine.getSnapshot())

    return () => {
      try { off() } catch (error) {}
      try { offRooms() } catch (error) {}
      try { form.remove() } catch (error) {}
    }
  }

  // --- dialog control ------------------------------------------------------------------------
  function openDialog() {
    if (dialogOpen) return
    dialogOpen = true
    dialog.hidden = false
    dialogBody.textContent = ''
    dialogDispose = mountSettingsForm(dialogBody, 'dialog')
    try { closeBtn.focus() } catch (error) {}
  }

  function closeDialog() {
    if (!dialogOpen) return
    dialogOpen = false
    dialog.hidden = true
    if (dialogDispose) { try { dialogDispose() } catch (error) {} dialogDispose = null }
    try { dialogBody.textContent = '' } catch (error) {}
  }

  closeBtn.addEventListener('click', closeDialog)
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDialog() })

  // --- guest webview + playback --------------------------------------------------------------
  function clearPlaybackTimer() {
    if (playbackTimer !== null) { clearInterval(playbackTimer); playbackTimer = null }
  }

  function syncPlayback(force) {
    const current = host
    if (!current || !current.ready || !current.webview || disposed) return
    const snapshot = engine.getSnapshot()
    const intent = snapshot.intent
    if (intent === 'play') {
      lastIntent = 'play'
      if (current.playInFlight) return
      const sig = (snapshot.muted === true ? '1' : '0') + '|' + (snapshot.url || '') + '|' + JSON.stringify(snapshot.prefs.roomRules && snapshot.prefs.roomRules[snapshot.prefs.source] || {})
      const now = Date.now()
      const due = force || sig !== lastPlaySig || (!snapshot.health.playing && now - lastPlayTry >= PLAY_RETRY_MS)
      if (!due) return
      lastPlaySig = sig
      lastPlayTry = now
      const thisHost = current
      const op = ++thisHost.opToken
      // Starting play supersedes any pause still awaiting its guest reply; otherwise that stale
      // reply would be dropped by the token check and leave pauseInFlight stuck true forever.
      thisHost.pauseInFlight = false
      thisHost.playInFlight = true
      const code = roomScript(snapshot, 'play')
      let promise
      try { promise = current.webview.executeJavaScript(code, true) } catch (error) { thisHost.playInFlight = false; engine.setHealth({ playing: false, hint: 'blocked' }); return }
      Promise.resolve(promise).then((raw) => {
        // A guest navigation invalidates the script's result: never let an old page's response
        // clear a newer operation's flags or overwrite the new page's health.
        if (host !== thisHost || thisHost.disposed || thisHost.opToken !== op) return
        thisHost.playInFlight = false
        const result = parseResult(raw)
        if (result && result.ok === true) {
          engine.setHealth({ playing: true, muted: Boolean(result.muted), hint: result.fallback === true ? 'blocked' : null })
        } else {
          const reason = result && result.reason
          if (reason === 'no-video') engine.setHealth({ playing: false, hint: 'no-video' })
          else engine.setHealth({ playing: false, hint: 'blocked' })
        }
      }).catch(() => {
        if (host === thisHost && !thisHost.disposed && thisHost.opToken === op) {
          thisHost.playInFlight = false
          engine.setHealth({ playing: false, hint: 'blocked' })
        }
      })
    } else if (intent === 'pause' || (intent === 'none' && lastIntent === 'play')) {
      // 'none' means "don't drive playback automatically" (autoPlay off). It still has to stop a
      // stream that we started before the switch was turned off; afterwards manual play inside the
      // page is left alone (no periodic pause while intent stays 'none').
      lastIntent = intent
      lastPlaySig = ''
      if (current.pauseInFlight) return
      const thisHost = current
      const op = ++thisHost.opToken
      // Starting pause supersedes any play still awaiting its guest reply (see the play branch).
      thisHost.playInFlight = false
      thisHost.pauseInFlight = true
      let promise
      try { promise = current.webview.executeJavaScript(roomScript(snapshot, 'pause') || PAUSE_SCRIPT, false) } catch (error) { thisHost.pauseInFlight = false; return }
      Promise.resolve(promise).then(() => {
        if (host !== thisHost || thisHost.disposed || thisHost.opToken !== op) return
        thisHost.pauseInFlight = false
        engine.setHealth({ playing: false, hint: null })
      }).catch(() => {
        if (host === thisHost && !thisHost.disposed && thisHost.opToken === op) thisHost.pauseInFlight = false
      })
    } else {
      lastIntent = intent
    }
  }

  function pauseNow(thisHost) {
    if (!thisHost || !thisHost.webview || thisHost.disposed) return
    const op = thisHost.opToken
    try {
      const p = thisHost.webview.executeJavaScript(roomScript(engine.getSnapshot(), 'pause') || PAUSE_SCRIPT, false)
      Promise.resolve(p).then(() => { if (host === thisHost && thisHost.opToken === op) engine.setHealth({ playing: false, hint: null }) }).catch(() => {})
    } catch (error) {}
  }

  function clearLoadTimer(thisHost) {
    if (thisHost && thisHost.loadTimer) { clearTimeout(thisHost.loadTimer); thisHost.loadTimer = null }
  }

  function loadDesired(thisHost) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    const snapshot = engine.getSnapshot()
    const url = snapshot.url
    if (!url) {
      thisHost.urlApplied = null
      engine.setHealth({ loading: false, error: null, hint: 'invalid-url', playing: false })
      return
    }
    clearLoadTimer(thisHost)
    thisHost.urlApplied = url
    // Starting a new guest navigation cancels the previous document's in-flight play/pause work.
    thisHost.opToken += 1
    thisHost.playInFlight = false
    thisHost.pauseInFlight = false
    lastPlaySig = ''
    lastPlayTry = 0
    engine.setHealth({ loading: true, error: null, hint: null, playing: false, muted: null })
    try { thisHost.webview.loadURL(url) } catch (error) { engine.setHealth({ loading: false, error: 'load:-1', playing: false }); return }
    thisHost.loadTimer = setTimeout(() => {
      thisHost.loadTimer = null
      if (host !== thisHost || thisHost.disposed) return
      engine.setHealth({ loading: false, error: 'timeout', playing: false })
    }, LOAD_WATCHDOG_MS)
  }

  function stopHost() {
    const thisHost = host
    if (!thisHost) return
    host = null
    thisHost.disposed = true
    clearLoadTimer(thisHost)
    if (thisHost.retryTimer) { clearTimeout(thisHost.retryTimer); thisHost.retryTimer = null }
    clearPlaybackTimer()
    try { thisHost.ac.abort() } catch (error) {}
    if (thisHost.offOpen) { try { thisHost.offOpen() } catch (error) {} thisHost.offOpen = null }
    if (thisHost.webview) { try { thisHost.webview.remove() } catch (error) {} thisHost.webview = null }
    if (thisHost.lease && bridge) { try { bridge.release(thisHost.lease) } catch (error) {} thisHost.lease = null }
    lastPlaySig = ''
    lastPlayTry = 0
    lastIntent = null
    engine.setHealth({ loading: false, error: null, hint: null, playing: false, muted: null })
  }

  function createWebview(thisHost, reservation) {
    const webview = document.createElement('webview')
    webview.className = 'dwb-webview'
    webview.setAttribute('name', reservation.lease)
    webview.setAttribute('partition', reservation.partition)
    webview.setAttribute('allowpopups', '')
    webview.setAttribute('useragent', UA)
    webview.setAttribute('src', 'about:blank#' + reservation.lease)
    thisHost.webview = webview
    const signal = thisHost.ac.signal
    const on = (name, handler) => webview.addEventListener(name, handler, { signal })

    on('dom-ready', () => {
      if (host !== thisHost || thisHost.disposed) return
      thisHost.ready = true
      if (!thisHost.loaded) {
        thisHost.loaded = true
        loadDesired(thisHost)
      }
      if (playbackTimer === null) {
        playbackTimer = setInterval(() => { syncPlayback(false) }, PAUSE_TICK_MS)
      }
      installGuestShortcut(thisHost)
      syncPlayback(true)
    })

    on('did-finish-load', () => {
      if (host !== thisHost || thisHost.disposed) return
      clearLoadTimer(thisHost)
      thisHost.retryCount = 0
      clearPlaybackTimer()
      playbackTimer = setInterval(() => { syncPlayback(false) }, PAUSE_TICK_MS)
      thisHost.ready = true
      lastPlaySig = ''
      engine.setHealth({ loading: false, error: null, playing: false, muted: null })
      installGuestShortcut(thisHost)
      injectUserscripts(thisHost)
      runRoomHook(thisHost, 'onLoad')
      syncPlayback(true)
    })

    on('did-start-navigation', (event) => {
      if (host !== thisHost || thisHost.disposed) return
      if (event && event.isMainFrame === false) return
      if (event && event.isSameDocument === true) return
      // A navigation started inside the guest (link click / site redirect) also invalidates an
      // in-flight script, otherwise the next page would wait on it forever.
      thisHost.opToken += 1
      thisHost.playInFlight = false
      thisHost.pauseInFlight = false
      lastPlaySig = ''
      lastPlayTry = 0
      thisHost.gmToken = ''
    })

    on('did-fail-load', (event) => {
      if (host !== thisHost || thisHost.disposed) return
      if (event && event.isMainFrame === false) return
      const code = event && typeof event.errorCode === 'number' ? event.errorCode : -1
      if (code === -3) return
      clearLoadTimer(thisHost)
      if (TRANSIENT_LOAD_ERRORS.has(code) && thisHost.retryCount < 2) {
        thisHost.retryCount += 1
        if (thisHost.retryTimer) clearTimeout(thisHost.retryTimer)
        thisHost.retryTimer = setTimeout(() => {
          thisHost.retryTimer = null
          if (host === thisHost && !thisHost.disposed) loadDesired(thisHost)
        }, RELOAD_DELAY_MS)
        return
      }
      engine.setHealth({ loading: false, error: 'load:' + code, playing: false })
    })

    on('render-process-gone', () => {
      if (host !== thisHost || thisHost.disposed) return
      engine.setHealth({ loading: false, error: 'crashed', playing: false })
    })

    on('media-started-playing', () => {
      if (host !== thisHost || thisHost.disposed) return
      const snapshot = engine.getSnapshot()
      if (snapshot.intent === 'pause') { pauseNow(thisHost); return }
      if (snapshot.intent === 'play') {
        lastPlaySig = (snapshot.muted === true ? '1' : '0') + '|' + (snapshot.url || '') + '|' + JSON.stringify(snapshot.prefs.roomRules && snapshot.prefs.roomRules[snapshot.prefs.source] || {})
        engine.setHealth({ playing: true })
      }
    })

    // The guest-side SHORTCUT_SCRIPT forwards Ctrl+Alt+D here because keyboard focus inside the
    // webview never reaches the host window's keydown listener. Electron 44 delivers the text as
    // event.message; older webview builds pass it as the third argument.
    on('console-message', (event, level, message) => {
      if (host !== thisHost || thisHost.disposed) return
      const text = event && typeof event.message === 'string'
        ? event.message
        : (typeof message === 'string' ? message : '')
      if (thisHost.gmToken) {
        const payload = parseGmMessage(text, thisHost.gmToken)
        if (payload) { applyGmPayload(payload); return }
      }
      if (text !== SHORTCUT_TOKEN) return
      if (supported) handleToggle()
    })

    if (typeof bridge.onOpenRequested === 'function') {
      try {
        thisHost.offOpen = bridge.onOpenRequested(reservation.lease, (url) => {
          if (host !== thisHost || thisHost.disposed || !thisHost.webview) return
          if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return
          clearLoadTimer(thisHost)
          thisHost.urlApplied = url
          engine.setHealth({ loading: true, error: null, hint: null, playing: false })
          try { thisHost.webview.loadURL(url) } catch (error) {}
        })
      } catch (error) { thisHost.offOpen = null }
    }

    videoHost.appendChild(webview)
  }

  function installGuestShortcut(thisHost) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    try {
      const pending = thisHost.webview.executeJavaScript(SHORTCUT_SCRIPT, false)
      Promise.resolve(pending).catch(() => {})
    } catch (error) {}
  }

  function applyGmPayload(payload) {
    try {
      const snapshot = engine.getSnapshot()
      const list = snapshot.prefs.userscripts || []
      if (typeof payload.key !== 'string' || !payload.key) return
      if (!list.some((item) => item.id === payload.scriptId)) return
      const values = gmValuesFor(gmStore, payload.scriptId)
      if (payload.op === 'set') {
        const raw = JSON.stringify(payload.value)
        if (raw === undefined || raw.length > 100000) return
        values[payload.key] = JSON.parse(raw)
      } else if (payload.op === 'delete') {
        delete values[payload.key]
      } else return
      gmStore = normalizeGmStore({ ...gmStore, [payload.scriptId]: values })
      saveGmStore()
    } catch (error) {}
  }

  function injectUserscripts(thisHost) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    const snapshot = engine.getSnapshot()
    let url = snapshot.url
    try {
      const current = typeof thisHost.webview.getURL === 'function' ? thisHost.webview.getURL() : ''
      if (typeof current === 'string' && /^https?:\/\//i.test(current)) url = current
    } catch (error) {}
    if (!url) return
    let matches = []
    try { matches = userscriptsForUrl(snapshot.prefs.userscripts, url) } catch (error) { matches = [] }
    const token = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    thisHost.gmToken = matches.length > 0 ? token : ''
    for (const match of matches) {
      try {
        const code = buildUserscriptBootstrap({
          record: match.record,
          meta: match.meta,
          values: gmValuesFor(gmStore, match.record.id),
          token,
        })
        Promise.resolve(thisHost.webview.executeJavaScript(code, true)).catch(() => {})
      } catch (error) {}
    }
  }

  function runRoomHook(thisHost, hook, snapshot) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    const code = roomScript(snapshot || engine.getSnapshot(), hook)
    if (typeof code !== 'string' || !code) return
    try { Promise.resolve(thisHost.webview.executeJavaScript(code, true)).catch(() => {}) } catch (error) {}
  }

  function startHost() {
    if (host || !bridge || !supported) return
    const thisHost = {
      lease: null, webview: null, ac: new AbortController(), offOpen: null,
      ready: false, loaded: false, retryCount: 0, retryTimer: null, loadTimer: null,
      playInFlight: false, pauseInFlight: false, disposed: false, urlApplied: null, opToken: 0,
      gmToken: '',
    }
    host = thisHost
    engine.setHealth({ loading: true, error: null, hint: null, playing: false, muted: null })
    let acquired
    try { acquired = bridge.acquire(currentWorkspaceKey()) } catch (error) {
      host = null
      engine.setHealth({ loading: false, error: 'start', hint: null, playing: false, muted: null })
      return
    }
    Promise.resolve(acquired).then((reservation) => {
      if (!reservation || typeof reservation.lease !== 'string' || typeof reservation.partition !== 'string') {
        if (host === thisHost) { host = null; engine.setHealth({ loading: false, error: 'start', hint: null, playing: false, muted: null }) }
        return
      }
      if (host !== thisHost || thisHost.disposed) {
        try { bridge.release(reservation.lease) } catch (error) {}
        return
      }
      thisHost.lease = reservation.lease
      try { createWebview(thisHost, reservation) } catch (error) {
        stopHost()
        engine.setHealth({ loading: false, error: 'start', hint: null, playing: false, muted: null })
      }
    }).catch(() => {
      if (host !== thisHost) return
      host = null
      engine.setHealth({ loading: false, error: 'start', hint: null, playing: false, muted: null })
    })
  }

  function reloadGuest() {
    if (!supported) return
    const snapshot = engine.getSnapshot()
    if (!snapshot.enabled) return
    if (!host) { startHost(); return }
    if (!host.ready) return
    loadDesired(host)
  }

  function handleToggle() {
    const before = engine.getSnapshot()
    if (!before.enabled) return
    pendingSessionPinFor = null
    engine.command('toggle')
  }

  function currentPanelId() {
    try {
      const info = ctx.layout && ctx.layout.panelInfo
      const snap = info && typeof info.getSnapshot === 'function' ? info.getSnapshot() : null
      return snap ? snap.activePanelId : undefined
    } catch (error) { return undefined }
  }

  const runtimeActions = {
    back() {
      closeDialog()
      const before = engine.getSnapshot()
      const panel = currentPanelId()
      if (panel !== null && panel !== undefined) {
        // Returning from the plugin's main panel re-mounts the conversation probe. setSession then
        // resets pins, so re-apply the manual session pin once the restored conversation is observed.
        pendingSessionPinFor = before.enabled ? (lastProbeId !== undefined ? lastProbeId : null) : null
        try {
          if (ctx.layout && typeof ctx.layout.selectPanel === 'function') ctx.layout.selectPanel(null)
        } catch (error) { pendingSessionPinFor = null }
      } else if (engine.getSnapshot().enabled) {
        // The dialog was opened over a conversation: pin the session layer and stay here;
        // playback follows the keepPlayingInSession preference while the run is still active.
        engine.command('hide')
      }
    },
    reload() { runtimeActions.closeDialog(); reloadGuest() },
    closeDialog,
  }
  runtimeActions.closeDialog = closeDialog

  // --- UI events -----------------------------------------------------------------------------
  capsule.addEventListener('click', handleToggle)
  actionBtn.addEventListener('click', () => {
    const action = actionBtn.dataset.action
    if (action === 'retry') reloadGuest()
  })
  gear.addEventListener('click', () => { if (dialogOpen) closeDialog(); else openDialog() })

  const onKeyDown = (event) => {
    if (event && event.key === 'Escape' && dialogOpen) {
      if (event.preventDefault) event.preventDefault()
      if (event.stopPropagation) event.stopPropagation()
      closeDialog()
      try { gear.focus() } catch (error) {}
      return
    }
    if (!isToggleShortcut(event)) return
    if (event.preventDefault) event.preventDefault()
    if (event.stopPropagation) event.stopPropagation()
    if (!supported) return
    handleToggle()
  }
  const onVisibility = () => {
    engine.setVisible(document.visibilityState !== 'hidden' && document.hidden !== true)
  }
  let win = null
  try { win = typeof window !== 'undefined' ? window : null } catch (error) { win = null }
  if (win && typeof win.addEventListener === 'function') win.addEventListener('keydown', onKeyDown, true)
  if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility)

  // --- session probe / current viewed session ------------------------------------------------
  function refreshObserved() {
    if (activeProbeId === undefined || !statusService) return
    const map = statusService.getSnapshot()
    const status = map && typeof map.get === 'function' ? map.get(activeProbeId) : undefined
    engine.observe(status)
    if (pendingSessionPinFor !== null) {
      if (activeProbeId !== pendingSessionPinFor) {
        pendingSessionPinFor = null
      } else {
        const snap = engine.getSnapshot()
        if (snap.phase === 'running') {
          pendingSessionPinFor = null
          if (snap.enabled) engine.command('hide')
        } else if (snap.phase !== 'idle') {
          pendingSessionPinFor = null
        }
      }
    }
  }
  function mountProbe(id) {
    if (pendingSessionPinFor !== null && pendingSessionPinFor !== id) pendingSessionPinFor = null
    lastProbeId = id
    mountedProbes.set(id, (mountedProbes.get(id) || 0) + 1)
    activeProbeId = id
    engine.setSession(id)
    refreshObserved()
  }
  function unmountProbe(id) {
    const left = (mountedProbes.get(id) || 0) - 1
    if (left > 0) mountedProbes.set(id, left)
    else mountedProbes.delete(id)
    if (activeProbeId !== id) return
    const keys = Array.from(mountedProbes.keys())
    activeProbeId = keys.length > 0 ? keys[keys.length - 1] : undefined
    engine.setSession(activeProbeId)
    refreshObserved()
  }
  let offStatus = null
  if (statusService && typeof statusService.subscribe === 'function') {
    offStatus = statusService.subscribe(() => { refreshObserved() })
  }

  // --- snapshot -> DOM / host ---------------------------------------------------------------
  function updateChrome(snapshot) {
    const layerWanted = supported && snapshot.enabled
    root.dataset.layer = layerWanted ? 'on' : 'off'
    root.dataset.position = snapshot.position
    try { root.style.setProperty('--wb-opacity', String(snapshot.prefs.sessionOpacity)) } catch (error) {}
    const docEl = document.documentElement
    if (layerWanted) {
      docEl.setAttribute('data-dsh-wb', 'on')
      if (snapshot.position === 'session') docEl.setAttribute('data-dsh-wb-translucent', 'on')
      else docEl.removeAttribute('data-dsh-wb-translucent')
      if (snapshot.position === 'video') docEl.setAttribute('data-dsh-wb-top', 'video')
      else docEl.removeAttribute('data-dsh-wb-top')
    } else {
      docEl.removeAttribute('data-dsh-wb')
      docEl.removeAttribute('data-dsh-wb-translucent')
      docEl.removeAttribute('data-dsh-wb-top')
    }
    paintFrame(layerWanted && snapshot.position === 'session')

    const info = statusInfo(snapshot, supported)
    capsule.hidden = !(supported && snapshot.enabled)
    capsule.dataset.tone = info.tone
    capsuleText.textContent = info.text
    capsule.title = t('status.toggleTitle')
    if (info.action) {
      actionBtn.hidden = false
      actionBtn.dataset.action = info.action
      actionBtn.textContent = t('status.retry')
    } else {
      actionBtn.hidden = true
      actionBtn.dataset.action = ''
    }
    gear.title = t('panel.openSettings')
    gear.setAttribute('aria-label', t('panel.openSettings'))
  }

  function onSnapshot(snapshot) {
    if (disposed) return
    if (snapshot.prefs !== lastPrefs) {
      lastPrefs = snapshot.prefs
      savePrefs(storage, snapshot.prefs)
    }
    updateChrome(snapshot)
    const layerPosition = supported && snapshot.enabled ? snapshot.position : 'session'
    if (lastLayerPosition !== null && layerPosition !== lastLayerPosition && host && host.ready) {
      if (lastLayerPosition === 'video') runRoomHook(host, 'onLeave', snapshot)
      if (layerPosition === 'video') runRoomHook(host, 'onEnter', snapshot)
    }
    lastLayerPosition = layerPosition
    if (supported) {
      if (snapshot.enabled && !host) startHost()
      else if (!snapshot.enabled && host) stopHost()
      else if (host && host.ready) {
        if (snapshot.url && snapshot.url !== host.urlApplied) loadDesired(host)
        else if (!snapshot.url && host.urlApplied !== null) {
          host.urlApplied = null
          engine.setHealth({ loading: false, hint: 'invalid-url' })
        }
      }
      syncPlayback(false)
    }
  }

  const unsubscribe = engine.subscribe(onSnapshot)
  onSnapshot(engine.getSnapshot())

  let stopProbe = null
  function dispose() {
    if (disposed) return
    disposed = true
    pendingSessionPinFor = null
    if (typeof stopProbe === 'function') { try { stopProbe() } catch (error) {} stopProbe = null }
    try { unsubscribe() } catch (error) {}
    try { stopHost() } catch (error) {}
    clearPlaybackTimer()
    try { closeDialog() } catch (error) {}
    if (offStatus) { try { offStatus() } catch (error) {} offStatus = null }
    if (win && typeof win.removeEventListener === 'function') { try { win.removeEventListener('keydown', onKeyDown, true) } catch (error) {} }
    if (typeof document.removeEventListener === 'function') { try { document.removeEventListener('visibilitychange', onVisibility) } catch (error) {} }
    try { restoreFrame() } catch (error) {}
    try { if (window.__dshWorkBackdropRooms === publicRooms) delete window.__dshWorkBackdropRooms } catch (error) {}
    const docEl = document.documentElement
    try { docEl.removeAttribute('data-dsh-wb'); docEl.removeAttribute('data-dsh-wb-translucent'); docEl.removeAttribute('data-dsh-wb-top') } catch (error) {}
    try { root.remove() } catch (error) {}
    try { controls.remove() } catch (error) {}
    try { engine.dispose() } catch (error) {}
  }

  if (typeof DWB_PROBE_URL === 'string' && typeof installProbe === 'function') {
    try { stopProbe = installProbe(DWB_PROBE_URL, { runtime: { openDialog, closeDialog, get dialogOpen() { return dialogOpen } }, engine, ctx, win, doc: document }) } catch (error) {}
  }

  return {
    engine,
    dispose,
    openDialog,
    closeDialog,
    mountPanel(el) { return mountSettingsForm(el, 'panel') },
    mountControls(el) {
      if (disposed || !el || typeof el.appendChild !== 'function') return undefined
      try { el.appendChild(controls) } catch (error) { return undefined }
      return () => {
        try { if (controls.parentElement === el) controls.remove() } catch (error) {}
      }
    },
    mountProbe,
    unmountProbe,
  }
}
