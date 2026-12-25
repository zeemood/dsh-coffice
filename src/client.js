// DSH client half for dsh-coffice (formerly dsh-work-backdrop).
// build.mjs inlines logic.js, i18n.js, scripts.js and styles.js ahead of this file inside the
// window.__ModuleLoader__.load factory, so all of their top-level names are in scope here.

const React = require('react')
const h = React.createElement
const NS = 'dsh-coffice'
const PANEL_ID = 'dsh-coffice'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TRANSIENT_LOAD_ERRORS = new Set([-7, -100, -101, -102, -105])
const PLAY_RETRY_MS = 1800
const PAUSE_TICK_MS = 900
const LOAD_WATCHDOG_MS = 20000
const RELOAD_DELAY_MS = 1200
const DOCUMENT_START_MAX_CHARS = 4 * 1024 * 1024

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

function warnStartupError(message, detail) {
  try { console.warn('[dsh-coffice] document-start script: ' + message, detail === undefined ? '' : detail) } catch (error) {}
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
  // The capsule only reports which layer is on top and the conversation lifecycle.
  // Playback/pause/audio are actions of individual room rules (for example the Douyin room),
  // never a property of the generic 伴工室 feature: a room may be a document, a dashboard, etc.
  const inRoom = snapshot.position === 'video'
  const phase = snapshot.phase
  // The layer on top decides the primary label. A finished task can still be
  // opened manually in the room; in that case the capsule must say 伴工室, not 已完成.
  if (inRoom) {
    if (phase === 'running') return { text: t('status.inRoomWorking'), tone: 'playing', action: null }
    return { text: t('status.inRoom'), tone: 'playing', action: null }
  }
  if (phase === 'waiting') return { text: t('status.waiting'), tone: 'paused', action: null }
  if (phase === 'done') return { text: t('status.done'), tone: 'paused', action: null }
  if (phase === 'error') return { text: t('status.failed'), tone: 'paused', action: null }
  if (phase === 'running') return { text: t('status.sessionTopWorking'), tone: 'paused', action: null }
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

export const inject = ['slots', 'locale', 'uiSession', 'uiSession.sessionStatus', 'layout', 'sessions', 'uiWorkspace']

export function apply(ctx) {
  translate = ctx.locale.bind(NS)

  // Client-plugin hot reload can evaluate this module again in the same window without first
  // disposing the previous runtime. Keep one runtime per window so old layers/webviews never pile
  // up; the real scope disposer still runs in normal unloads.
  const runtimeWindow = typeof window !== 'undefined' ? window : null
  if (runtimeWindow) {
    for (const key of ['__dshWorkBackdropRuntime', '__dshCofficeRuntime', '__dshWorkBackdropLegacyRuntime']) {
      const previous = runtimeWindow[key]
      if (previous && typeof previous.dispose === 'function') {
        try { previous.dispose() } catch (error) {}
      }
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
  if (runtimeWindow) runtimeWindow.__dshCofficeRuntime = runtime
  ctx.effect(() => () => {
    if (runtimeWindow && runtimeWindow.__dshCofficeRuntime === runtime) {
      try { delete runtimeWindow.__dshCofficeRuntime } catch (error) {}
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
  // On Windows Desktop the guest runs in our own WebView2 helper process. It gets a persistent
  // profile directory, so Douyin login survives DSH restarts, and a real top-level HWND, so the
  // page keeps wheel/keyboard/fullscreen input. Non-desktop environments keep the old capability.
  let locationProtocol = ''
  try { locationProtocol = String(globalThis.location && globalThis.location.protocol || '') } catch (error) {}
  const nativeMode = locationProtocol === 'dsh-app:' && /Windows/i.test(String((globalThis.navigator && globalThis.navigator.userAgent) || ''))
  const supported = bridge !== undefined || nativeMode
  let savedDocumentTitle = document.title
  if (!savedDocumentTitle || /^(?:DSH Coffice |NB(?:ERR)? |undefined$)/i.test(savedDocumentTitle)) {
    savedDocumentTitle = 'DeepSeek Harness'
    try { document.title = savedDocumentTitle } catch (error) {}
  }
  const statusService = ctx.uiSession && ctx.uiSession.sessionStatus
  const rooms = createRoomRegistry({ validateUrl: validateCustomUrl })
  // There are NO built-in rooms. Every room, including the bundled Douyin example, comes from
  // the profile's .dsh-coffice/rooms/<id>/room.json and is loaded asynchronously below.
  let syncedRoomSig = ''
  function syncRooms(prefs) {
    const want = new Map()
    for (const room of prefs.userRooms || []) want.set(room.id, room)
    const sig = JSON.stringify([...want.values()])
    if (sig === syncedRoomSig) return false
    // Upsert before removing stale rooms. The registry notifies its listener on every
    // register/unregister, so unregistering the active room first creates a transient empty
    // snapshot; the settings panel then saw the active tab as missing and snapped back to
    // 总则 whenever a rule/category switch updated a saved room. Keep the active room present
    // throughout the sync, then drop only rooms which really disappeared.
    const before = rooms.list().map((room) => room.id)
    for (const room of want.values()) {
      try {
        rooms.register({
          ...room,
          builtin: false,
          login: room.login === true,
          // Only host-issued provider rooms carry localUrl (validated in workspaceFromStored);
          // registry URL checks and the settings editor still see the public virtual URL.
          resolveUrl: room.provider === true ? () => room.localUrl : undefined,
        })
      } catch (error) {}
    }
    for (const id of before) {
      if (!want.has(id)) rooms.unregister(id)
    }
    syncedRoomSig = sig
    return true
  }
  const initialPrefs = normalizePrefs({ enabled: false, source: 'douyin', autoSwitch: true, dnd: false, sessionOpacity: 0.85, userRooms: [], customRules: {}, loginSlot: '' })
  syncRooms(initialPrefs)
  const engine = createEngine({
    prefs: initialPrefs,
    ruleDriven: true,
    visible: typeof document === 'undefined' ? true : document.visibilityState !== 'hidden' && document.hidden !== true,
    resolveRoomUrl: (prefs) => rooms.resolveUrl(prefs),
  })
  const publicRooms = {
    apiVersion: ROOM_API_VERSION,
    register: (raw) => rooms.register(raw),
    unregister: (id) => rooms.unregister(id),
    list: () => rooms.list(),
    subscribe: (fn) => rooms.subscribe(fn),
  }
  try { window.__dshCofficeRooms = publicRooms; window.__dshWorkBackdropRooms = publicRooms } catch (error) {}

  // --- plugin-owned DOM under body: video host (below or above #root) and veil. The controls
  // are mounted through the shell.overlay slot, inside DSH's frame, by mountControls().
  const root = document.createElement('div')
  root.id = 'dsh-coffice-root'
  root.dataset.plugin = PLUGIN_ID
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
  const refreshBtn = dom('button', {
    type: 'button',
    className: 'dwb-gear',
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
  })
  refreshBtn.hidden = true
  controls.append(capsule, actionBtn, refreshBtn, gear)
  root.append(videoHost, veil)
  // Drop roots/controls left behind by an older hot-reloaded build that had no single-runtime handoff.
  try {
    for (const old of Array.from(document.querySelectorAll('#dsh-work-backdrop-root, #dsh-coffice-root'))) {
      if (old !== root) old.remove()
    }
    for (const old of Array.from(document.querySelectorAll('.dwb-controls'))) old.remove()
  } catch (error) {}
  try { document.body.insertBefore(root, document.body.firstChild || null) } catch (error) { try { document.body.appendChild(root) } catch (ignored) {} }

  // --- dialog (same settings form as the main panel)
  // DSH's shortcut system treats any [role="dialog"][aria-modal="true"] as an open modal. A hidden
  // dialog with those attributes is therefore mistaken for an active modal and blocks DSH's own
  // settings shortcut/menu item. Only expose the dialog semantics while the dialog is really open.
  const dialog = dom('div', { className: 'dwb-dialog' })
  dialog.hidden = true
  const dialogBody = dom('div', { className: 'dwb-dialogBody' })
  const closeBtn = dom('button', { type: 'button', className: 'dwb-close', text: '×', 'aria-label': t('dialog.close'), title: t('dialog.close') })
  const dialogTitle = dom('h2', { className: 'dwb-title', text: t('panel.settings') })
  const card = dom('div', { className: 'dwb-card' },
    dom('div', { className: 'dwb-dialogHead' }, dialogTitle, closeBtn),
    dialogBody)
  dialog.appendChild(card)
  controls.appendChild(dialog)
  let dialogOpen = false
  let dialogDispose = null
  let toolOverlay = null

  // --- runtime variables ---------------------------------------------------------------------
  let host = null
  let playbackTimer = null
  let lastPlaySig = ''
  let lastPlayTry = 0
  let nativeRestartCount = 0
  let lastPrefs = null
  let disposed = false
  let painted = null
  let lastIntent = null
  let lastLayerPosition = null
  let lastPins = null
  let lastRulePhase = 'idle'
  let wasEnabled = engine.getSnapshot().enabled
  const startedCommandIds = new Set()
  const pendingRuleGroups = new Set()
  const gmValuesByKey = new Map()
  const gmLoadedKeys = new Set()
  let workspaceLoaded = false
  let workspaceLoading = false
  let workspaceError = ''
  let workspaceRoot = ''
  let localeRemountPending = false
  let suppressPersist = true
  let saveTimer = null
  let savePending = null
  let saveInFlight = false
  let saveAgain = false
  let ruleAutoContinue = false
  let pendingSessionPinFor = null
  let lastProbeId
  const mountedProbes = new Map()
  let activeProbeId
  let lastAttentionStatuses = null
  let submissionWatchId
  let submissionWatchUnsub = null
  let knownSubmissionIds = new Set()

  // Login slots are persisted in settings.json (never localStorage). Rotating gives a fresh
  // in-memory DSH webview partition without touching cookies in other partitions.
  function rotateLoginSlot() {
    engine.setPrefs({ loginSlot: 'l' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) })
  }
  function currentWorkspaceKey() { return workspaceKeyFor(engine.getSnapshot().prefs.loginSlot) }

  function getLayout() {
    try {
      const overlay = document.querySelector ? document.querySelector('[data-shell-overlay]') : null
      const frame = overlay && overlay.parentElement
      if (!frame) return null
      const children = Array.from(frame.children || [])
      const center = children.find((child) => typeof child.className === 'string' && child.className.indexOf('centerCol') >= 0) || null
      const sidebar = children.find((child) => typeof child.className === 'string' && child.className.indexOf('sidebarCol') >= 0) || null
      return { frame, center, sidebar }
    } catch (error) { return null }
  }

  let markedSidebar = null
  let lastSidebarWidth = -1
  let sidebarObserver = null
  let observedSidebar = null

  // The webview covers only the main pane. Measure DSH's sidebar column so the video starts at
  // its right edge, and tag that column so CSS can keep it visible/clickable above the video.
  function syncSidebarGeometry() {
    const layout = getLayout()
    const sidebar = layout && layout.sidebar ? layout.sidebar : null
    if (markedSidebar && markedSidebar !== sidebar) {
      try { markedSidebar.removeAttribute('data-dsh-wb-sidebar') } catch (error) {}
      markedSidebar = null
    }
    if (sidebar && markedSidebar !== sidebar) {
      try { sidebar.setAttribute('data-dsh-wb-sidebar', '1') } catch (error) {}
      markedSidebar = sidebar
    }
    let width = 0
    if (sidebar) {
      try {
        const rect = sidebar.getBoundingClientRect()
        if (rect.width > 0.5) {
          const max = Math.max(0, (Number(win && win.innerWidth) || 1800) - 160)
          width = Math.max(0, Math.min(Math.round(rect.right), max))
        }
      } catch (error) {}
    }
    if (width !== lastSidebarWidth) {
      lastSidebarWidth = width
      try { document.documentElement.style.setProperty('--dwb-sidebar-width', width + 'px') } catch (error) {}
    }
    if (observedSidebar !== sidebar) {
      try { if (sidebarObserver) sidebarObserver.disconnect() } catch (error) {}
      sidebarObserver = null
      observedSidebar = null
      if (sidebar && typeof ResizeObserver === 'function') {
        try {
          sidebarObserver = new ResizeObserver(() => { try { syncSidebarGeometry() } catch (error) {} })
          sidebarObserver.observe(sidebar)
          observedSidebar = sidebar
        } catch (error) { sidebarObserver = null }
      }
    }
    return { sidebar, width }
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

  // --- settings / room workbench -------------------------------------------------------------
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

  function roomScript(snapshot, hook) {
    const room = rooms.get(snapshot && snapshot.prefs ? snapshot.prefs.source : '')
    const stored = room && snapshot.prefs.roomRules ? snapshot.prefs.roomRules[room.id] : undefined
    const rules = room ? getRoomRuleValues(room, stored) : {}
    // 总则「静音伴工室」是全局覆盖：不管伴工室自己的规则怎么选，传给页面的都是静音。
    const muted = snapshot.muted === true || snapshot.prefs.muteRoom !== false
    const context = { prefs: snapshot.prefs, rules, muted, url: snapshot.url }
    if (room) {
      const script = resolveRoomScript(room, hook, context)
      if (typeof script === 'string' && script) return script
    }
    if (hook === 'play') return buildPlayScript({ muted, autoContinue: ruleAutoContinue })
    if (hook === 'pause') return PAUSE_SCRIPT
    return null
  }

  function newLocalId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
  }

  function roomLabel(room) {
    return room && room.labelKey ? t(room.labelKey) : ((room && room.label) || '')
  }

  function roomDesc(room) {
    return room && room.descKey ? t(room.descKey) : ((room && room.desc) || '')
  }

  function customGroupList(prefs, roomId, group) {
    return (prefs.customRules && prefs.customRules[roomId] && prefs.customRules[roomId][group]) || []
  }

  function updateCustomRules(roomId, group, list) {
    const prefs = engine.getSnapshot().prefs
    const previous = (prefs.customRules && prefs.customRules[roomId]) || emptyRuleGroups()
    const nextRoom = { ...emptyRuleGroups(), ...previous, [group]: list }
    engine.setPrefs({ customRules: { ...(prefs.customRules || {}), [roomId]: nextRoom } })
  }

  function defaultRoomId(prefs) {
    // Prefer the snapshot's saved rooms over the live registry. Registry syncs emit
    // intermediate notifications; consulting them here made the visible tab fall back to
    // 总则 during a category/rule toggle even though the active room never changed.
    const saved = Array.isArray(prefs && prefs.userRooms) ? prefs.userRooms : rooms.list()
    if (saved.some((room) => room.id === prefs.source)) return prefs.source
    return saved.length > 0 ? saved[0].id : 'general'
  }

  function emptyRuleGroups() {
    return { working: [], after: [], returnSession: [], basic: [], switchOn: [] }
  }

  function switchActiveRoom(roomId) {
    const prefs = engine.getSnapshot().prefs
    const room = (prefs.userRooms || []).find((item) => item.id === roomId)
    if (!room) return false
    engine.setPrefs({ source: room.id, ruleGroups: room.ruleGroups || { ...DEFAULT_RULE_GROUPS } })
    return true
  }

  function setActiveGroup(group, enabled) {
    const prefs = engine.getSnapshot().prefs
    const ruleGroups = { ...(prefs.ruleGroups || DEFAULT_RULE_GROUPS), [group]: enabled === true }
    const userRooms = (prefs.userRooms || []).map((room) => room.id === prefs.source ? { ...room, ruleGroups } : room)
    engine.setPrefs({ ruleGroups, userRooms })
  }

  function setActiveResources(resources) {
    const prefs = engine.getSnapshot().prefs
    const normalized = normalizeResources(resources)
    const userRooms = (prefs.userRooms || []).map((room) => room.id === prefs.source ? { ...room, resources: normalized } : room)
    engine.setPrefs({ userRooms })
  }

  async function readWorkspaceStatus() {
    try {
      if (typeof fetch !== 'function') return null
      const response = await fetch('/dsh-coffice/state', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'Accept-Language': hostLanguage() } })
      const data = await response.json().catch(() => null)
      if (response && response.ok === true && data && data.ok === true) return data
      workspaceError = (data && data.error) || ('HTTP ' + (response ? response.status : '?'))
      return null
    } catch (error) { workspaceError = String(error && error.message || error); return null }
  }

  function schedulePersist() {
    if (suppressPersist || !workspaceLoaded || disposed) return
    savePending = workspaceToStored(engine.getSnapshot().prefs)
    if (saveTimer !== null) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => { saveTimer = null; void flushPersist() }, 160)
  }

  async function flushPersist() {
    if (!savePending || disposed) return
    if (saveInFlight) { saveAgain = true; return }
    saveInFlight = true
    const payload = savePending
    savePending = null
    try {
      const response = await hostRequest('/state', payload)
      if (!response || response.ok !== true) {
        workspaceError = (response && response.error) || t('settings.saveError')
      } else {
        workspaceError = ''
        if (response.root) workspaceRoot = response.root
        if (Array.isArray(response.warnings) && response.warnings.length > 0) console.warn('[dsh-coffice] 配置目录有无法读取的文件：', response.warnings)
      }
    } catch (error) { workspaceError = String(error && error.message || error) }
    saveInFlight = false
    if (saveAgain) { saveAgain = false; schedulePersist() }
  }

  async function loadWorkspace() {
    if (workspaceLoading) return
    workspaceLoading = true
    workspaceError = ''
    const data = await readWorkspaceStatus()
    workspaceLoading = false
    if (!data) {
      workspaceLoaded = true
      suppressPersist = true
      engine.setPrefs(normalizePrefs({ enabled: false, source: '', autoSwitch: true, dnd: false, sessionOpacity: 0.85, userRooms: [], customRules: {}, loginSlot: '' }))
      suppressPersist = false
      return
    }
    workspaceRoot = data.root || ''
    const restored = workspaceFromStored(data)
    suppressPersist = true
    workspaceLoaded = true
    syncRooms(restored)
    engine.setPrefs(restored)
    suppressPersist = false
    engine.setPrefs({})
  }

  function buildSettingsForm(container, variant) {
    container.textContent = ''
    const form = dom('div', { className: 'dwb-form' })
    container.appendChild(form)

    if (variant === 'panel') {
      form.appendChild(dom('h1', { className: 'dwb-title', text: t('panel.title') }))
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

    let activeTab = defaultRoomId(engine.getSnapshot().prefs)
    let tabsBar = dom('div', { className: 'dwb-tabs', role: 'tablist', 'aria-label': t('panel.settings') })
    let tabSig = ''
    let paneHost = dom('div', { className: 'dwb-paneHost' })
    let paneSig = ''
    let paneEl = null
    let paneUpdate = null
    let paneDispose = null
    form.append(tabsBar, paneHost)

    // Floating editors (new room / import / export / rule script). They are appended to <body> so
    // they can be reached from the main panel and from the title-bar dialog alike. Only while one
    // is open does it carry dialog semantics.
    let toolCleanup = null
    function closeTool() {
    if (toolCleanup) { try { toolCleanup() } catch (error) {} toolCleanup = null }
    if (toolOverlay) { try { toolOverlay.remove() } catch (error) {} }
    toolOverlay = null
    if (!dialogOpen) { try { document.documentElement.removeAttribute('data-dsh-wb-overlay') } catch (error) {} }
    if (localeRemountPending) Promise.resolve().then(flushLocaleRemount)
    }
    function openTool(title) {
      closeTool()
      const overlay = dom('div', { className: 'dwb-dialog dwb-toolOverlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title })
      const body = dom('div', { className: 'dwb-dialogBody' })
      const closeBtn = dom('button', { type: 'button', className: 'dwb-close', text: '×', 'aria-label': t('dialog.close'), title: t('dialog.close') })
      const card = dom('div', { className: 'dwb-card dwb-toolCard' },
        dom('div', { className: 'dwb-dialogHead' }, dom('h2', { className: 'dwb-title', text: title }), closeBtn), body)
      overlay.appendChild(card)
      overlay.addEventListener('click', (event) => { if (event.target === overlay) closeTool() })
      closeBtn.addEventListener('click', () => closeTool())
      overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape') { if (event.stopPropagation) event.stopPropagation(); closeTool() } })
      document.body.appendChild(overlay)
      toolOverlay = overlay
      try { document.documentElement.setAttribute('data-dsh-wb-overlay', 'on') } catch (error) {}
      return { body, overlay }
    }

    function field(labelText, input, hint) {
      const wrap = dom('div', { className: 'dwb-inputWrap dwb-ruleField' }, dom('label', { className: 'dwb-rowLabel', text: labelText }), input)
      if (hint) wrap.appendChild(dom('div', { className: 'dwb-rowDesc', text: hint }))
      return wrap
    }

    function makeTextInput(value, placeholder) {
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'dwb-input'
      input.value = value || ''
      if (placeholder) input.placeholder = placeholder
      input.spellcheck = false
      input.autocomplete = 'off'
      return input
    }

    function makeTextArea(value, placeholder) {
      const input = document.createElement('textarea')
      input.className = 'dwb-input dwb-textarea'
      input.value = value || ''
      if (placeholder) input.placeholder = placeholder
      input.spellcheck = false
      return input
    }

    function confirmAction(message) {
      try { return typeof window.confirm === 'function' ? window.confirm(message) : true } catch (error) { return false }
    }

    // --- floating editors ---------------------------------------------------------------------
    function bufferToBase64(buffer) {
      const bytes = new Uint8Array(buffer)
      let binary = ''
      const step = 0x8000
      for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step))
      return btoa(binary)
    }

    function base64ToBytes(text) {
      const binary = atob(text)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      return bytes
    }

    function openRoomEditor(existing) {
      const { body } = openTool(t('roomDialog.edit'))
      const labelInput = makeTextInput(existing ? existing.label : '', t('roomDialog.namePlaceholder'))
      const urlInput = makeTextInput(existing ? existing.url : '', 'https://example.com/')
      const descInput = makeTextInput(existing ? (existing.desc || '') : '', t('roomDialog.descPlaceholder'))
      const msg = dom('div', { className: 'dwb-msg' })
      const save = dom('button', { type: 'button', className: 'dwb-btn dwb-btnPrimary', text: t('common.save') })
      const cancel = dom('button', { type: 'button', className: 'dwb-btn', text: t('common.cancel') })
      cancel.addEventListener('click', closeTool)
      save.addEventListener('click', () => {
        const label = labelInput.value.trim()
        if (!label) { msg.dataset.kind = 'error'; msg.textContent = t('roomDialog.nameRequired'); return }
        const checked = validateCustomUrl(urlInput.value)
        if (!checked.ok) { msg.dataset.kind = 'error'; msg.textContent = urlMessage(urlInput.value).text; return }
        const desc = descInput.value.trim().slice(0, 200)
        const prefs = engine.getSnapshot().prefs
        if (!existing) { msg.dataset.kind = 'error'; msg.textContent = t('roomDialog.importOnly'); return }
        const next = (prefs.userRooms || []).map((room) => room.id === existing.id ? { ...room, label: label.slice(0, 40), url: checked.url, desc } : room)
        engine.setPrefs({ userRooms: next })
        closeTool()
      })
      body.append(field(t('roomDialog.name'), labelInput, t('roomDialog.nameHelp')), field(t('roomDialog.url'), urlInput, t('roomDialog.urlHelp')), field(t('roomDialog.desc'), descInput), msg, dom('div', { className: 'dwb-btnRow' }, save, cancel))
      try { labelInput.focus() } catch (error) {}
    }

    function incomingRoomFromJson(text) {
      const raw = JSON.parse(text)
      if (!raw || typeof raw !== 'object') throw new Error(t('importDialog.invalid'))
      if (raw.format === 'dsh-coffice.room.v1' || raw.pack === true) {
        const parsed = parseRoomPack(raw)
        if (!parsed.ok) throw new Error(t('importDialog.legacyInvalid', { error: parsed.error }))
        const pack = parsed.pack
        return { room: { ...pack.room, ruleGroups: { ...DEFAULT_RULE_GROUPS }, login: false, resources: {} }, rules: pack.rules }
      }
      const id = raw.id
      if (!validRoomId(id)) throw new Error(t('importDialog.roomIdInvalid'))
      const room = normalizeUserRooms([{ id, label: raw.label || raw.name, url: raw.url, desc: raw.desc || raw.description, login: raw.login === true, ruleGroups: normalizeRuleGroups(raw.ruleGroups), resources: normalizeResources(raw.resources) }])[0]
      if (!room) throw new Error(t('importDialog.roomInvalid'))
      const rules = normalizeCustomRules({ [id]: raw.rules && typeof raw.rules === 'object' ? raw.rules : {} })[id] || emptyRuleGroups()
      return { room, rules }
    }

    function installIncomingRoom(room, rules) {
      const prefs = engine.getSnapshot().prefs
      const exists = (prefs.userRooms || []).some((item) => item.id === room.id)
      if (exists && !confirmAction(t('importDialog.overwriteConfirm', { id: room.id }))) return false
      const nextRooms = [...(prefs.userRooms || []).filter((item) => item.id !== room.id), room]
      const nextRules = { ...(prefs.customRules || {}), [room.id]: rules }
      activeTab = room.id
      engine.setPrefs({ userRooms: nextRooms, customRules: nextRules, source: room.id, ruleGroups: { ...(room.ruleGroups || DEFAULT_RULE_GROUPS) } })
      return true
    }

    async function importZipFile(file) {
      const bytes = await file.arrayBuffer()
      const response = await hostRequest('/room/import', { archive: bufferToBase64(bytes) })
      if (!response || response.ok !== true || !response.room) throw new Error((response && response.error) || t('importDialog.zipReadError'))
      const incoming = response.room
      const rules = normalizeCustomRules({ [incoming.id]: incoming.rules || {} })[incoming.id] || emptyRuleGroups()
      const room = normalizeUserRooms([{ ...incoming, rules: undefined, ruleGroups: normalizeRuleGroups(incoming.ruleGroups), resources: normalizeResources(incoming.resources) }])[0]
      if (!room) throw new Error(t('importDialog.zipRoomInvalid'))
      installIncomingRoom(room, rules)
    }

    async function importFolderFiles(fileList) {
      const files = Array.from(fileList || [])
      const roomFiles = files.filter((file) => /(^|\/)room\.json$/i.test(file.webkitRelativePath || file.name))
      if (roomFiles.length === 0) throw new Error(t('importDialog.noRoomJson'))
      roomFiles.sort((a, b) => (a.webkitRelativePath || '').length - (b.webkitRelativePath || '').length)
      const chosen = roomFiles[0]
      const rel = chosen.webkitRelativePath || chosen.name
      const slash = rel.lastIndexOf('/')
      const base = slash >= 0 ? rel.slice(0, slash + 1) : ''
      const raw = JSON.parse(await chosen.text())
      const resources = {}
      for (const file of files) {
        const name = file.webkitRelativePath || file.name
        if (!name.startsWith(base + 'resources/')) continue
        if (file.size > 65536) continue
        resources[name.slice(base.length)] = await file.text()
      }
      raw.resources = resources
      const { room, rules } = incomingRoomFromJson(JSON.stringify(raw))
      installIncomingRoom(room, rules)
    }

    function openImportEditor() {
      const { body } = openTool(t('importDialog.title'))
      const ta = makeTextArea('', t('importDialog.placeholder'))
      ta.classList.add('dwb-usSource')
      ta.setAttribute('aria-label', t('importDialog.aria'))
      const msg = dom('div', { className: 'dwb-msg' })
      const setBusy = (text) => { msg.dataset.kind = 'ok'; msg.textContent = text }
      const showError = (error) => { msg.dataset.kind = 'error'; msg.textContent = String(error && error.message || error) }
      const zipFile = document.createElement('input')
      zipFile.type = 'file'; zipFile.accept = '.zip,.json,application/zip,application/json'; zipFile.style.display = 'none'
      zipFile.addEventListener('change', () => {
        const file = zipFile.files && zipFile.files[0]
        if (!file) return
        setBusy(t('importDialog.readingFile', { name: file.name }))
        const job = /\.zip$/i.test(file.name) || file.type === 'application/zip'
          ? importZipFile(file)
          : file.text().then((text) => { const inc = incomingRoomFromJson(text); installIncomingRoom(inc.room, inc.rules) })
        Promise.resolve(job).then(() => { closeTool() }).catch(showError).finally(() => { try { zipFile.value = '' } catch (error) {} })
      })
      const zipLabel = dom('label', { className: 'dwb-btn dwb-btnPrimary', text: t('importDialog.zip') }, zipFile)
      const folder = document.createElement('input')
      folder.type = 'file'; folder.multiple = true; folder.style.display = 'none'
      try { folder.webkitdirectory = true } catch (error) {}
      folder.addEventListener('change', () => {
        if (!folder.files || folder.files.length === 0) return
        setBusy(t('importDialog.readingFolder'))
        Promise.resolve(importFolderFiles(folder.files)).then(() => { closeTool() }).catch(showError).finally(() => { try { folder.value = '' } catch (error) {} })
      })
      const folderLabel = dom('label', { className: 'dwb-btn', text: t('importDialog.folder') }, folder)
      const install = dom('button', { type: 'button', className: 'dwb-btn', text: t('importDialog.install') })
      const cancel = dom('button', { type: 'button', className: 'dwb-btn', text: t('common.cancel') })
      cancel.addEventListener('click', closeTool)
      install.addEventListener('click', () => {
        try { const inc = incomingRoomFromJson(ta.value); if (installIncomingRoom(inc.room, inc.rules)) closeTool() } catch (error) { showError(error) }
      })
      body.append(
        dom('p', { className: 'dwb-sub', text: t('importDialog.desc') }),
        dom('div', { className: 'dwb-btnRow' }, zipLabel, folderLabel), ta, msg, dom('div', { className: 'dwb-btnRow' }, install, cancel))
    }

    function openExportEditor(roomId) {
      const { body } = openTool(t('exportDialog.title'))
      const msg = dom('div', { className: 'dwb-msg' })
      const save = dom('button', { type: 'button', className: 'dwb-btn dwb-btnPrimary', text: t('exportDialog.download') })
      const close = dom('button', { type: 'button', className: 'dwb-btn', text: t('common.close') })
      close.addEventListener('click', closeTool)
      save.addEventListener('click', () => {
        const snapshot = engine.getSnapshot()
        const room = (snapshot.prefs.userRooms || []).find((item) => item.id === roomId)
        if (!room) { msg.dataset.kind = 'error'; msg.textContent = t('exportDialog.missing'); return }
        msg.dataset.kind = 'ok'; msg.textContent = t('exportDialog.packing')
        const payloadRoom = { ...room, rules: null }
        hostRequest('/room/export', { id: roomId, room: { ...room, rules: (snapshot.prefs.customRules || {})[roomId] || emptyRuleGroups() } }).then((response) => {
          if (!response || response.ok !== true || !response.archive) throw new Error((response && response.error) || t('exportDialog.failed'))
          const bytes = base64ToBytes(response.archive)
          const blob = new Blob([bytes], { type: 'application/zip' })
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url; link.download = response.filename || ('dsh-coffice-' + roomId + '.zip'); link.style.display = 'none'
          document.body.appendChild(link); link.click(); link.remove()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch (error) {} }, 15000)
          msg.dataset.kind = 'ok'; msg.textContent = t('exportDialog.done')
        }).catch((error) => { msg.dataset.kind = 'error'; msg.textContent = String(error && error.message || error) })
      })
      body.append(dom('p', { className: 'dwb-sub', text: t('exportDialog.desc') }), msg, dom('div', { className: 'dwb-btnRow' }, save, close))
    }

    function openResourceEditor(roomId, existingKey) {
      const editing = typeof existingKey === 'string' ? existingKey : ''
      const editingRoom = (engine.getSnapshot().prefs.userRooms || []).find((item) => item.id === roomId)
      const editingText = editing && editingRoom && editingRoom.resources ? editingRoom.resources[editing] : ''
      const { body } = openTool(t(editing ? 'resourceDialog.edit' : 'resourceDialog.add'))
      const nameInput = makeTextInput(editing, 'resources/helper.js')
      if (editing) nameInput.readOnly = true
      const area = makeTextArea(editing && typeof editingText === 'string' ? editingText : '', t('resourceDialog.placeholder'))
      area.classList.add('dwb-usSource')
      const msg = dom('div', { className: 'dwb-msg' })
      const save = dom('button', { type: 'button', className: 'dwb-btn dwb-btnPrimary', text: t('common.save') })
      const cancel = dom('button', { type: 'button', className: 'dwb-btn', text: t('common.cancel') })
      cancel.addEventListener('click', closeTool)
      save.addEventListener('click', () => {
        let name = editing || nameInput.value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
        if (!name) { msg.dataset.kind = 'error'; msg.textContent = t('resourceDialog.pathRequired'); return }
        if (!name.startsWith('resources/')) name = 'resources/' + name
        const prefs = engine.getSnapshot().prefs
        const room = (prefs.userRooms || []).find((item) => item.id === roomId)
        if (!room) return
        const probe = normalizeResources({ [name]: area.value })
        if (!Object.prototype.hasOwnProperty.call(probe, name) || probe[name] !== area.value) { msg.dataset.kind = 'error'; msg.textContent = t('resourceDialog.invalid'); return }
        setActiveResources({ ...(room.resources || {}), [name]: area.value })
        closeTool()
      })
      body.append(dom('p', { className: 'dwb-sub', text: t('resourceDialog.note') }), field(t('resourceDialog.path'), nameInput), field(t('resourceDialog.content'), area), msg, dom('div', { className: 'dwb-btnRow' }, save, cancel))
      try { nameInput.focus() } catch (error) {}
    }

    function openRuleEditor(roomId, group, existing) {
      const { body } = openTool(t(existing ? 'ruleDialog.edit' : 'ruleDialog.add'))
      const nameInput = makeTextInput(existing ? existing.name : '', t('ruleDialog.namePlaceholder'))
      const typeSelect = document.createElement('select')
      typeSelect.className = 'dwb-select'
      for (const item of [['script', t('ruleDialog.typeScript')], ['command', t('ruleDialog.typeCommand')]]) {
        const option = document.createElement('option'); option.value = item[0]; option.textContent = item[1]; typeSelect.appendChild(option)
      }
      typeSelect.value = existing && existing.type === 'command' ? 'command' : 'script'
      const scriptArea = makeTextArea(existing ? existing.source : '', t('ruleDialog.scriptPlaceholder'))
      scriptArea.classList.add('dwb-usSource')
      scriptArea.setAttribute('aria-label', t('ruleDialog.scriptAria'))
      const cmdInput = makeTextInput(existing ? existing.command : '', t('ruleDialog.commandPlaceholder'))
      const serviceCheck = document.createElement('input')
      serviceCheck.type = 'checkbox'; serviceCheck.className = 'dwb-check'; serviceCheck.setAttribute('role', 'switch')
      serviceCheck.checked = existing ? existing.service === true : true
      const scriptWrap = field(t('ruleDialog.script'), scriptArea, t('ruleDialog.scriptHelp'))
      const tmInfo = dom('div', { className: 'dwb-sub', 'aria-live': 'polite' })
      let nameTouched = Boolean(existing && existing.name)
      nameInput.addEventListener('input', () => { nameTouched = true })
      function refreshMeta(autoName) {
        const info = inspectRuleScript(scriptArea.value)
        if (!info.tampermonkey) {
          tmInfo.textContent = t('ruleDialog.normalScript')
          return
        }
        const bits = []
        if (info.name) bits.push('@name ' + info.name)
        if (info.version) bits.push('v' + info.version)
        if (info.description) bits.push(info.description.slice(0, 60))
        bits.push('@run-at ' + info.runAt)
        if (info.matches.length) {
          const shown = info.matches.slice(0, 2).join(' / ')
          bits.push(info.matches.length > 2 ? t('ruleDialog.metaMatchesMore', { list: shown, count: info.matches.length }) : t('ruleDialog.metaMatches', { list: shown }))
        } else bits.push(t('ruleDialog.metaAllPages'))
        if (info.grants.length) bits.push('@grant ' + info.grants.slice(0, 5).join(' '))
        tmInfo.textContent = t('ruleDialog.userScript', { details: bits.join(' · ') })
        if (autoName && info.name && !nameTouched && !nameInput.value.trim()) nameInput.value = info.name
      }
      scriptArea.addEventListener('input', () => refreshMeta(true))
      const tmFile = document.createElement('input')
      tmFile.type = 'file'; tmFile.accept = '.js,.user.js,text/javascript,application/javascript'; tmFile.style.display = 'none'
      tmFile.addEventListener('change', () => {
        const file = tmFile.files && tmFile.files[0]
        if (!file) return
        Promise.resolve(file.text()).then((text) => {
          scriptArea.value = text
          typeSelect.value = 'script'
          refreshType()
          nameTouched = false
          refreshMeta(true)
          msg.dataset.kind = 'ok'; msg.textContent = t('ruleDialog.loadedFile', { name: file.name })
        }).catch((error) => { msg.dataset.kind = 'error'; msg.textContent = t('ruleDialog.readFailed', { error: String(error && error.message || error) }) }).finally(() => { try { tmFile.value = '' } catch (error) {} })
      })
      const scriptUrl = makeTextInput('', 'https://example.com/script.user.js')
      scriptUrl.classList.add('dwb-usLinkInput')
      scriptUrl.setAttribute('aria-label', t('ruleDialog.urlAria'))
      const importLink = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall', text: t('ruleDialog.importUrl') })
      let importSeq = 0
      importLink.addEventListener('click', () => {
        const normalized = normalizeRuleImportUrl(scriptUrl.value)
        if (!normalized.ok) {
          msg.dataset.kind = 'error'
          msg.textContent = normalized.error === 'empty' ? t('ruleDialog.urlEmpty') : normalized.error === 'protocol' ? t('ruleDialog.urlProtocol') : t('ruleDialog.urlInvalid')
          return
        }
        const token = ++importSeq
        importLink.disabled = true
        importLink.textContent = t('ruleDialog.downloading')
        msg.dataset.kind = ''
        msg.textContent = t('ruleDialog.fetching')
        Promise.resolve(hostRequest('/resource/fetch', { url: normalized.url })).then((response) => {
          if (token !== importSeq) return
          if (!response || response.ok !== true || typeof response.content !== 'string') {
            msg.dataset.kind = 'error'
            msg.textContent = t('ruleDialog.readFailed', { error: String(response && response.error || t('ruleDialog.unreachable')) })
            return
          }
          const text = response.content.replace(/^\uFEFF/, '')
          if (!text.trim()) {
            msg.dataset.kind = 'error'
            msg.textContent = t('ruleDialog.emptyContent')
            return
          }
          if (/^\s*</.test(text)) {
            msg.dataset.kind = 'error'
            msg.textContent = t('ruleDialog.htmlContent')
            return
          }
          const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length
          if (bytes > RULE_SOURCE_MAX) {
            msg.dataset.kind = 'error'
            msg.textContent = t('ruleDialog.tooLarge', { kb: Math.round(RULE_SOURCE_MAX / 1000) })
            return
          }
          scriptArea.value = text
          typeSelect.value = 'script'
          refreshType()
          nameTouched = false
          refreshMeta(true)
          msg.dataset.kind = 'ok'
          msg.textContent = t(response.cached ? 'ruleDialog.loadedScriptCached' : 'ruleDialog.loadedScript')
        }).catch((error) => {
          if (token !== importSeq) return
          msg.dataset.kind = 'error'
          msg.textContent = t('ruleDialog.readFailed', { error: String(error && error.message || error) })
        }).finally(() => {
          if (token !== importSeq) return
          importLink.disabled = false
          importLink.textContent = t('ruleDialog.importUrl')
        })
      })
      scriptWrap.appendChild(tmInfo)
      scriptWrap.appendChild(dom('div', { className: 'dwb-btnRow' }, dom('label', { className: 'dwb-btn dwb-btnSmall', text: t('ruleDialog.importFile') }, tmFile)))
      scriptWrap.appendChild(dom('div', { className: 'dwb-usLinkRow' }, scriptUrl, importLink))
      const commandWrap = dom('div', null,
        field(t('ruleDialog.command'), cmdInput, t('ruleDialog.commandHelp')),
        dom('div', { className: 'dwb-row' }, dom('div', { className: 'dwb-rowText' }, dom('label', { className: 'dwb-rowLabel', text: t('ruleDialog.service') })), dom('label', { className: 'dwb-switch' }, serviceCheck, dom('span', { className: 'dwb-slider' }))),
        dom('div', { className: 'dwb-warning', text: t('ruleDialog.security') }))
      const msg = dom('div', { className: 'dwb-msg' })
      const refreshType = () => {
        const isCommand = typeSelect.value === 'command'
        scriptWrap.hidden = isCommand
        commandWrap.hidden = !isCommand
      }
      typeSelect.addEventListener('change', refreshType)
      refreshType()
      const save = dom('button', { type: 'button', className: 'dwb-btn dwb-btnPrimary', text: t('common.save') })
      const cancel = dom('button', { type: 'button', className: 'dwb-btn', text: t('common.cancel') })
      cancel.addEventListener('click', closeTool)
      save.addEventListener('click', () => {
        const type = typeSelect.value === 'command' ? 'command' : 'script'
        const name = nameInput.value.trim() || (type === 'script' ? inspectRuleScript(scriptArea.value).name : '')
        if (!name) { msg.dataset.kind = 'error'; msg.textContent = t('ruleDialog.nameRequired'); return }
        if (type === 'script' && !scriptArea.value.trim()) { msg.dataset.kind = 'error'; msg.textContent = t('ruleDialog.scriptRequired'); return }
        if (type === 'command' && !cmdInput.value.trim()) { msg.dataset.kind = 'error'; msg.textContent = t('ruleDialog.commandRequired'); return }
        const raw = { id: existing ? existing.id : newLocalId('rule'), type, name, enabled: existing ? existing.enabled !== false : true, source: scriptArea.value, command: cmdInput.value, service: serviceCheck.checked }
        const normalized = normalizeCustomRule(raw)
        if (!normalized) { msg.dataset.kind = 'error'; msg.textContent = t('ruleDialog.invalid'); return }
        const prefs = engine.getSnapshot().prefs
        const list = [...customGroupList(prefs, roomId, group)]
        const index = list.findIndex((item) => item.id === normalized.id)
        if (index >= 0) list[index] = normalized
        else list.push(normalized)
        updateCustomRules(roomId, group, list)
        closeTool()
      })
      body.append(field(t('ruleDialog.name'), nameInput), field(t('ruleDialog.type'), typeSelect), scriptWrap, commandWrap, msg, dom('div', { className: 'dwb-btnRow' }, save, cancel))
      refreshMeta(false)
      try { nameInput.focus() } catch (error) {}
    }

    // --- tabs ----------------------------------------------------------------------------------
    function renderTabs(snapshot) {
      const prefs = snapshot.prefs
      const list = rooms.list()
      const enabledId = prefs.source
      const sig = ctx.locale.getSnapshot().active + '|' + activeTab + '|' + enabledId + '|' + workspaceLoaded + '|' + workspaceError + '|' + list.map((room) => room.id + '=' + roomLabel(room)).join('|')
      if (sig === tabSig) return
      tabSig = sig
      tabsBar.textContent = ''
      const addTab = (id, label, title, badge, badgeTitle) => {
        const active = activeTab === id
        const btn = dom('button', { type: 'button', className: 'dwb-tab' + (active ? ' is-active' : '') + (badge ? ' is-enabled' : ''), role: 'tab', 'aria-selected': active ? 'true' : 'false', title: title || label, text: label })
        if (badge) btn.appendChild(dom('span', { className: 'dwb-tabBadge', text: badge, title: badgeTitle || badge }))
        btn.addEventListener('click', () => {
          if (id === 'general') { activeTab = 'general'; render(engine.getSnapshot()); return }
          if (activeTab === id && prefs.source === id) return
          activeTab = id
          switchActiveRoom(id)
        })
        tabsBar.appendChild(btn)
      }
      addTab('general', t('settings.tabGeneral'), t('settings.tabGeneral'))
      for (const room of list) {
        const isActive = room.id === enabledId
        addTab(room.id, roomLabel(room), t('settings.tabSwitchTitle'), isActive ? t(prefs.enabled ? 'settings.tabEnabled' : 'settings.tabCurrent') : '', isActive ? t(prefs.enabled ? 'settings.tabEnabledTitle' : 'settings.tabCurrentTitle') : '')
      }
      const importBtn = dom('button', { type: 'button', className: 'dwb-tab dwb-tabTool', text: t('settings.importTab'), title: t('settings.importTabTitle') })
      importBtn.addEventListener('click', () => openImportEditor())
      tabsBar.append(importBtn)
    }

    // --- 总则：全局设置 + 当前启用的伴工室 ------------------------------------------------
    function buildGeneralPane() {
      const wrap = dom('div', { className: 'dwb-generalPane' })
      const bind = {}
      const fieldId = (key) => 'dwb-' + variant + '-g-' + key
      // Explicit active-room selector. Editing a room tab still activates that room, but simply
      // visiting 总则 never changes the active room; this dropdown makes that state obvious.
      const roomSelect = document.createElement('select')
      roomSelect.className = 'dwb-select'; roomSelect.id = fieldId('source')
      roomSelect.addEventListener('change', () => {
        const id = roomSelect.value
        if (!id || !rooms.has(id)) return
        switchActiveRoom(id)
      })
      bind.source = roomSelect
      const roomRow = dom('div', { className: 'dwb-row' },
        dom('div', { className: 'dwb-rowText' },
          dom('label', { className: 'dwb-rowLabel', htmlFor: roomSelect.id, text: t('settings.currentRoom') })),
        dom('div', { className: 'dwb-inline' }, roomSelect))
      function toggleRow(prefKey, label, desc) {
        const input = document.createElement('input')
        input.type = 'checkbox'; input.className = 'dwb-check'; input.id = fieldId(prefKey); input.setAttribute('role', 'switch')
        input.addEventListener('change', () => { engine.setPrefs({ [prefKey]: input.checked }) })
        bind[prefKey] = input
        return dom('div', { className: 'dwb-row' },
          dom('div', { className: 'dwb-rowText' }, dom('label', { className: 'dwb-rowLabel', htmlFor: input.id, text: label }), desc ? dom('span', { className: 'dwb-rowDesc', text: desc }) : null),
          dom('label', { className: 'dwb-switch' }, input, dom('span', { className: 'dwb-slider' })))
      }
      const enableNote = dom('div', { className: 'dwb-warning' })
      wrap.appendChild(dom('div', { className: 'dwb-section dwb-firstSection' },
        roomRow,
        toggleRow('enabled', t('settings.enabled'), t('settings.enabledDesc')),
        toggleRow('autoSwitch', t('settings.autoSwitch'), t('settings.autoSwitchDesc')),
        toggleRow('dnd', t('settings.dnd'), t('settings.dndDesc')),
        toggleRow('muteRoom', t('settings.muteRoom'), t('settings.muteRoomDesc')),
        enableNote))

      wrap.appendChild(dom('div', { className: 'dwb-section' },
        dom('h3', { className: 'dwb-sectionTitle', text: t('settings.appearanceTitle') }),
        dom('div', { className: 'dwb-row' },
          dom('div', { className: 'dwb-rowText' }, dom('span', { className: 'dwb-rowLabel', text: t('settings.shortcut') })),
          dom('div', { className: 'dwb-inline' }, dom('span', { className: 'dwb-kbd', text: 'Ctrl+Alt+D' })))))

      const backBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('settings.back') })
      const reloadBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('settings.reload') })
      backBtn.addEventListener('click', () => runtimeActions.back())
      reloadBtn.addEventListener('click', () => runtimeActions.reload())
      bind.backBtn = backBtn; bind.reloadBtn = reloadBtn
      wrap.appendChild(dom('div', { className: 'dwb-section' },
        dom('h3', { className: 'dwb-sectionTitle', text: t('settings.actions') }),
        dom('div', { className: 'dwb-btnRow' }, backBtn, reloadBtn)))

      return {
        el: wrap,
        update(snapshot) {
          const prefs = snapshot.prefs
          const list = rooms.list()
          const hasRooms = list.length > 0
          const sig = list.map((room) => room.id + '=' + roomLabel(room)).join('|')
          if (roomSelect.dataset.sig !== sig) {
            roomSelect.textContent = ''
            if (!hasRooms) roomSelect.appendChild(dom('option', { value: '', text: t('settings.noRoomOption') }))
            for (const room of list) roomSelect.appendChild(dom('option', { value: room.id, text: roomLabel(room) }))
            roomSelect.dataset.sig = sig
          }
          const selected = list.some((room) => room.id === prefs.source) ? prefs.source : (hasRooms ? list[0].id : '')
          if (roomSelect.value !== selected) roomSelect.value = selected
          const loaded = workspaceLoaded
          const canEnable = supported && loaded && !workspaceError && hasRooms
          bind.enabled.checked = prefs.enabled === true
          bind.enabled.disabled = !canEnable
          bind.autoSwitch.checked = prefs.autoSwitch === true; bind.autoSwitch.disabled = !supported
          bind.dnd.checked = prefs.dnd === true; bind.dnd.disabled = !supported
          bind.muteRoom.checked = prefs.muteRoom !== false; bind.muteRoom.disabled = !supported
          bind.source.disabled = !supported || !loaded || !hasRooms
          enableNote.hidden = !(supported && loaded && !hasRooms) && !workspaceError
          enableNote.textContent = workspaceError ? t('settings.loadError', { error: workspaceError }) : (loaded && !hasRooms ? t('settings.empty') : '')
          bind.reloadBtn.disabled = !(supported && prefs.enabled)
        },
      }
    }

    // --- 伴工室页：房间信息 + 五类伴工规则 + 资源 ----------------------------------------------
    const CATEGORY_META = ['working', 'after', 'returnSession', 'basic', 'switchOn']

    function buildRoomPane(roomId) {
      const wrap = dom('div', { className: 'dwb-roomPane' })
      const ui = { rules: [], groups: {} }
      const room = rooms.get(roomId)
      if (!room) return { el: dom('p', { className: 'dwb-sub', text: t('room.missing') }), update() {}, dispose() {} }
      const actions = dom('div', { className: 'dwb-btnRow' })
      const editBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('room.edit') })
      editBtn.addEventListener('click', () => openRoomEditor(room))
      const exportBtn = dom('button', { type: 'button', className: 'dwb-btn', text: t('room.export') })
      exportBtn.addEventListener('click', () => openExportEditor(roomId))
      const removeBtn = dom('button', { type: 'button', className: 'dwb-btn dwb-btnDanger', text: t('room.delete') })
      removeBtn.addEventListener('click', () => {
        if (!confirmAction(t('room.deleteConfirm', { name: roomLabel(room) }))) return
        const prefs = engine.getSnapshot().prefs
        const nextRooms = (prefs.userRooms || []).filter((item) => item.id !== roomId)
        const nextRules = { ...(prefs.customRules || {}) }
        delete nextRules[roomId]
        const nextSource = prefs.source === roomId ? (nextRooms[0] ? nextRooms[0].id : '') : prefs.source
        activeTab = nextSource || 'general'
        const nextGroups = nextSource ? ((nextRooms.find((item) => item.id === nextSource) || {}).ruleGroups || DEFAULT_RULE_GROUPS) : DEFAULT_RULE_GROUPS
        engine.setPrefs({ userRooms: nextRooms, customRules: nextRules, source: nextSource, ruleGroups: nextGroups, enabled: nextRooms.length > 0 && prefs.enabled })
      })
      actions.append(editBtn, exportBtn, removeBtn)
      wrap.appendChild(dom('div', { className: 'dwb-roomHead' },
        dom('div', null,
          dom('h2', { className: 'dwb-roomTitle', text: roomLabel(room) })),
        actions))

      for (const group of CATEGORY_META) {
        const section = dom('section', { className: 'dwb-ruleGroup', dataset: { group } })
        const groupName = t('rules.' + group)
        const helpId = 'dwb-' + variant + '-' + roomId + '-help-' + group
        const helpText = dom('p', { className: 'dwb-ruleHelp', id: helpId, text: t('rules.help.' + group), hidden: true })
        const helpBtn = dom('button', {
          type: 'button', className: 'dwb-help', text: '?',
          'aria-label': t('rules.helpButton', { name: groupName }),
          title: t('rules.helpButton', { name: groupName }),
          'aria-expanded': 'false', 'aria-controls': helpId,
        })
        helpBtn.addEventListener('click', () => {
          const open = helpBtn.getAttribute('aria-expanded') !== 'true'
          helpBtn.setAttribute('aria-expanded', String(open))
          helpText.hidden = !open
        })
        const groupSwitch = document.createElement('input')
        groupSwitch.type = 'checkbox'; groupSwitch.className = 'dwb-check'; groupSwitch.id = 'dwb-' + variant + '-' + roomId + '-group-' + group
        groupSwitch.setAttribute('role', 'switch')
        groupSwitch.addEventListener('change', () => { setActiveGroup(group, groupSwitch.checked) })
        ui.groups[group] = groupSwitch
        section.appendChild(dom('div', { className: 'dwb-groupHead' },
          dom('div', { className: 'dwb-rowText' }, dom('div', { className: 'dwb-groupTitleRow' },
            dom('label', { className: 'dwb-groupTitle', htmlFor: groupSwitch.id, text: groupName }), helpBtn)),
          dom('label', { className: 'dwb-switch' }, groupSwitch, dom('span', { className: 'dwb-slider' }))))
        section.appendChild(helpText)

        for (const rule of customGroupList(engine.getSnapshot().prefs, roomId, group)) {
          const enabled = document.createElement('input')
          enabled.type = 'checkbox'; enabled.className = 'dwb-check'; enabled.id = 'dwb-' + variant + '-' + roomId + '-' + group + '-' + rule.id
          enabled.setAttribute('role', 'switch')
          enabled.addEventListener('change', () => {
            const prefs = engine.getSnapshot().prefs
            const list = customGroupList(prefs, roomId, group).map((item) => item.id === rule.id ? { ...item, enabled: enabled.checked } : item)
            updateCustomRules(roomId, group, list)
          })
          const editRule = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall', text: t('common.edit') })
          editRule.addEventListener('click', () => openRuleEditor(roomId, group, rule))
          const delBtn = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall', text: t('common.delete') })
          delBtn.addEventListener('click', () => {
            if (!confirmAction(t('rules.deleteConfirm', { name: rule.name }))) return
            const prefs = engine.getSnapshot().prefs
            updateCustomRules(roomId, group, customGroupList(prefs, roomId, group).filter((item) => item.id !== rule.id))
          })
          const scriptInfo = rule.type === 'script' ? inspectRuleScript(rule.source) : null
          const kind = rule.type === 'command' ? t(rule.service ? 'rules.kindCommandService' : 'rules.kindCommandOnce') : t(scriptInfo.tampermonkey ? 'rules.kindUserscript' : 'rules.kindScript')
          const preview = rule.type === 'command' ? rule.command : (scriptInfo.tampermonkey
            ? '// ' + (scriptInfo.name || 'UserScript') + (scriptInfo.version ? ' v' + scriptInfo.version : '') + ' · @run-at ' + scriptInfo.runAt
            : (rule.source.split('\n').find((line) => line.trim().length > 0) || '').trim())
          section.appendChild(dom('div', { className: 'dwb-ruleCard' },
            dom('div', { className: 'dwb-ruleCardHead' },
              dom('label', { className: 'dwb-usSwitch' }, enabled, dom('span', { className: 'dwb-slider' })),
              dom('span', { className: 'dwb-ruleName', text: rule.name }),
              dom('span', { className: 'dwb-pill' + (rule.type === 'command' ? ' dwb-pillWarn' : ''), text: kind }),
              dom('span', { className: 'dwb-ruleSpacer' }), editRule, delBtn),
            dom('code', { className: 'dwb-rulePreview', text: preview.slice(0, 180) })))
          ui.rules.push({ roomId, group, id: rule.id, enabled })
        }
        const addBtn = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall dwb-addRule', text: t('room.addRule') })
        addBtn.addEventListener('click', () => openRuleEditor(roomId, group, null))
        section.appendChild(dom('div', { className: 'dwb-btnRow' }, addBtn))
        wrap.appendChild(section)
      }

      // Resources are real files under the profile's rooms/<id>/resources directory.
      const resSection = dom('section', { className: 'dwb-ruleGroup' })
      resSection.appendChild(dom('div', { className: 'dwb-groupHead' },
        dom('div', { className: 'dwb-rowText' },
          dom('div', { className: 'dwb-groupTitle', text: t('room.resources') }))))
      const resources = room.resources || {}
      const keys = Object.keys(resources).sort()
      if (keys.length === 0) resSection.appendChild(dom('p', { className: 'dwb-sub', text: t('room.resourcesEmpty') }))
      for (const key of keys) {
        const editRes = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall', text: t('common.edit') })
        editRes.addEventListener('click', () => openResourceEditor(roomId, key))
        const removeRes = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall dwb-btnDanger', text: t('common.delete') })
        removeRes.addEventListener('click', () => {
          if (!confirmAction(t('room.resourceDeleteConfirm', { name: key }))) return
          const prefs = engine.getSnapshot().prefs
          const own = (prefs.userRooms || []).find((item) => item.id === roomId)
          if (!own) return
          const next = { ...(own.resources || {}) }; delete next[key]
          setActiveResources(next)
        })
        resSection.appendChild(dom('div', { className: 'dwb-ruleCard' },
          dom('div', { className: 'dwb-ruleCardHead' },
            dom('code', { className: 'dwb-ruleName', text: key }),
            dom('span', { className: 'dwb-pill', text: t('room.resourceChars', { count: String(resources[key] || '').length }) }),
            dom('span', { className: 'dwb-ruleSpacer' }), editRes, removeRes)))
      }
      const addRes = dom('button', { type: 'button', className: 'dwb-btn dwb-btnSmall dwb-addRule', text: t('room.resourceAdd') })
      addRes.addEventListener('click', () => openResourceEditor(roomId))
      resSection.appendChild(dom('div', { className: 'dwb-btnRow' }, addRes))
      wrap.appendChild(resSection)

      return {
        el: wrap,
        update(snapshot) {
          const prefs = snapshot.prefs
          const active = prefs.source === roomId
          const own = (prefs.userRooms || []).find((item) => item.id === roomId)
          const groups = own && own.ruleGroups ? own.ruleGroups : DEFAULT_RULE_GROUPS
          for (const [group, input] of Object.entries(ui.groups)) {
            input.checked = groups[group] !== false
            input.disabled = !supported || !active
          }
          for (const item of ui.rules) {
            const groupOn = groups[item.group] !== false
            const found = customGroupList(prefs, roomId, item.group).find((rule) => rule.id === item.id)
            item.enabled.checked = found ? found.enabled !== false : true
            item.enabled.disabled = !supported || !active || !groupOn
          }
        },
      }
    }

    // --- pane switch + periodic value sync ------------------------------------------------------
    function paneSignature(prefs, tab) {
      if (tab === 'general') return 'general|' + rooms.list().map((room) => room.id + '=' + roomLabel(room)).join('|') + '|' + workspaceLoaded + '|' + workspaceError + '|' + workspaceRoot
      const rules = prefs.customRules && prefs.customRules[tab] || {}
      const room = rooms.get(tab)
      return JSON.stringify({ tab, rules: RULE_GROUPS.map((group) => (rules[group] || []).map((rule) => [rule.id, rule.type, rule.name, rule.source, rule.command, rule.service, rule.enabled])), resources: room ? Object.keys(room.resources || {}).sort() : [], roomLabel: roomLabel(room), desc: roomDesc(room), url: room && room.url, loaded: workspaceLoaded })
    }

    function render(snapshot) {
      const info = statusInfo(snapshot, supported)
      statusBar.dataset.tone = info.tone
      statusText.textContent = info.text
      const prefs = snapshot.prefs
      if (activeTab !== 'general' && activeTab !== prefs.source) activeTab = defaultRoomId(prefs)
      if (activeTab !== 'general' && !rooms.has(activeTab)) activeTab = defaultRoomId(prefs)
      renderTabs(snapshot)
      const nextSig = paneSignature(prefs, activeTab)
      if (nextSig !== paneSig || !paneEl) {
        if (paneDispose) { try { paneDispose() } catch (error) {} paneDispose = null }
        paneHost.textContent = ''
        paneSig = nextSig
        if (activeTab === 'general') {
          const built = buildGeneralPane()
          paneEl = built.el; paneUpdate = built.update; paneDispose = built.dispose || null
        } else {
          const built = buildRoomPane(activeTab)
          paneEl = built.el; paneUpdate = built.update; paneDispose = built.dispose || null
        }
        paneHost.appendChild(paneEl)
      }
      if (paneUpdate) { try { paneUpdate(snapshot) } catch (error) { console.warn('[dsh-coffice] settings update failed', error) } }
    }

    const off = engine.subscribe(render)
    const offRooms = rooms.subscribe(() => { tabSig = ''; paneSig = ''; render(engine.getSnapshot()) })
    render(engine.getSnapshot())

    return () => {
      closeTool()
      try { off() } catch (error) {}
      try { offRooms() } catch (error) {}
      if (paneDispose) { try { paneDispose() } catch (error) {} }
      try { form.remove() } catch (error) {}
    }
  }

  const mountedForms = new Set()
  function remountMountedForms() {
    for (const entry of Array.from(mountedForms)) {
      try { entry.mount() } catch (error) { console.warn('[dsh-coffice] locale remount failed', error) }
    }
  }
  function flushLocaleRemount() {
    if (!localeRemountPending || document.querySelector('.dwb-toolOverlay')) return
    localeRemountPending = false
    remountMountedForms()
  }
  function mountSettingsForm(container, variant) {
    const entry = { container, variant, dispose: null }
    entry.mount = () => {
      if (entry.dispose) { try { entry.dispose() } catch (error) {} entry.dispose = null }
      entry.dispose = buildSettingsForm(container, variant)
    }
    mountedForms.add(entry)
    entry.mount()
    return () => {
      mountedForms.delete(entry)
      if (entry.dispose) { try { entry.dispose() } catch (error) {} entry.dispose = null }
    }
  }
  const offLocale = ctx.locale && typeof ctx.locale.subscribe === 'function'
    ? ctx.locale.subscribe(() => {
      if (disposed) return
      dialogTitle.textContent = t('panel.settings')
      closeBtn.setAttribute('aria-label', t('dialog.close'))
      closeBtn.setAttribute('title', t('dialog.close'))
      if (dialogOpen) dialog.setAttribute('aria-label', t('panel.settings'))
      // Keep an open editor (and its unsaved draft) intact, then remount once it closes.
      if (document.querySelector('.dwb-toolOverlay')) localeRemountPending = true
      else {
        localeRemountPending = false
        remountMountedForms()
      }
      updateChrome(engine.getSnapshot())
    })
    : null

  // --- dialog control ------------------------------------------------------------------------
  function openDialog() {
    if (dialogOpen) return
    dialogOpen = true
    try { document.documentElement.setAttribute('data-dsh-wb-overlay', 'on') } catch (error) {}
    dialog.hidden = false
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', t('panel.settings'))
    dialogBody.textContent = ''
    dialogDispose = mountSettingsForm(dialogBody, 'dialog')
    try { closeBtn.focus() } catch (error) {}
    try { if (host && host.webview && host.webview.syncLayout) host.webview.syncLayout() } catch (error) {}
  }

  function closeDialog() {
    if (!dialogOpen) return
    dialogOpen = false
    dialog.hidden = true
    dialog.removeAttribute('role')
    dialog.removeAttribute('aria-modal')
    dialog.removeAttribute('aria-label')
    if (dialogDispose) { try { dialogDispose() } catch (error) {} dialogDispose = null }
    try { dialogBody.textContent = '' } catch (error) {}
    if (!toolOverlay) { try { document.documentElement.removeAttribute('data-dsh-wb-overlay') } catch (error) {} }
    try { if (host && host.webview && host.webview.syncLayout) host.webview.syncLayout() } catch (error) {}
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
      const wantMuted = snapshot.muted === true || snapshot.prefs.muteRoom !== false
      const sig = (wantMuted ? '1' : '0') + '|' + (snapshot.url || '') + '|' + JSON.stringify(snapshot.prefs.roomRules && snapshot.prefs.roomRules[snapshot.prefs.source] || {})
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
          engine.setHealth({ playing: true, muted: Boolean(result.muted) || forceMute, hint: result.fallback === true ? 'blocked' : null })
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
    thisHost.workingTriggered = false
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

  // 总则「静音伴工室」只作用于这个伴工室 webview 的音频输出，不碰 DSH 宿主页面。
  // 优先调用 Electron webview 的原生静音（和 dsh-douyin 的 WebView 静音同一层）；
  // 原生方法不可用时退回到页面内把 video/audio.muted 置 true（和 dsh-workdouyin 同类做法）。
  function applyRoomAudioMute(thisHost, force) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    const muted = engine.getSnapshot().prefs.muteRoom !== false
    if (!force && thisHost.audioMuteApplied === muted) return
    let native = false
    try {
      if (typeof thisHost.webview.setAudioMuted === 'function') {
        thisHost.webview.setAudioMuted(muted)
        native = true
      }
    } catch (error) { native = false }
    thisHost.audioMuteNative = native
    if (!native) {
      try {
        Promise.resolve(thisHost.webview.executeJavaScript(muted ? MUTE_ROOM_SCRIPT : UNMUTE_ROOM_SCRIPT, false)).catch(() => {})
      } catch (error) {}
    }
    thisHost.audioMuteApplied = muted
  }

  function nativeBounds() {
    try {
      const snapshot = engine.getSnapshot()
      const show = supported && snapshot.enabled && snapshot.position === 'video'
        && host && host.webview && host.webview.opened && !dialogOpen && !toolOverlay && !disposed
        && document.visibilityState !== 'hidden' && document.hidden !== true
      if (!show) return [0, 0, 0, 0]
      const r = videoHost.getBoundingClientRect()
      return [Math.max(0, Math.round(r.left)), Math.max(0, Math.round(r.top)), Math.max(0, Math.round(r.width)), Math.max(0, Math.round(r.height))]
    } catch (error) { return [0, 0, 0, 0] }
  }

  // Adapter exposing the handful of Electron <webview> methods used by the playback code.
  // Host owns the helper child process; this side only sends line commands and polls events.
  function createNativeGuest(thisHost) {
    const listeners = new Map()
    let pollTimer = null
    let polling = false
    let titleBefore = ''
    let startupAppliedKey = null
    let startupBusy = false
    let startupPending = false
    let startupErrorSeen = ''
    const guest = {
      kind: 'native', url: '', muted: false, opened: false, disposed: false, remoteState: 'new',
      domReady: false, failed: false, lastBounds: '', titleId: '',
      addEventListener(name, handler, options) {
        if (typeof handler !== 'function') return
        const list = listeners.get(name) || []
        list.push(handler)
        listeners.set(name, list)
        const signal = options && options.signal
        if (signal) {
          if (signal.aborted) list.splice(list.indexOf(handler), 1)
          else signal.addEventListener('abort', () => {
            const at = list.indexOf(handler)
            if (at >= 0) list.splice(at, 1)
          }, { once: true })
        }
      },
      emit(name, event) {
        for (const fn of [...(listeners.get(name) || [])]) {
          try { fn.call(guest, event || {}) } catch (error) {}
        }
      },
      getURL() { return guest.url },
      loadURL(url) {
        guest.url = String(url || '')
        // Navigation can finish before the next poll. Mark the transition before
        // sending it, otherwise the next snapshot may already be "ready" again
        // and the did-finish-load event is lost.
        guest.remoteState = 'loading'
        void hostRequest('/native', { action: 'navigate', url: guest.url }).then((response) => {
          if (guest.disposed) return
          if (!response || response.ok !== true) {
            if (!guest.failed) { guest.failed = true; guest.emit('did-fail-load', { isMainFrame: true, errorCode: -1 }) }
          }
        })
      },
      reload() {
        if (guest.disposed) return
        // Same polling race as loadURL: a same-URL reload may go ready ->
        // loading -> ready between two polls.
        guest.remoteState = 'loading'
        void hostRequest('/native', { action: 'reload' })
      },
      setAudioMuted(muted) {
        guest.muted = Boolean(muted)
        if (!guest.disposed) void hostRequest('/native', { action: 'mute', muted: guest.muted })
      },
      executeJavaScript(code) {
        if (guest.disposed) return Promise.reject(new Error('native guest closed'))
        return hostRequest('/native', { action: 'eval', script: String(code || '') }).then((response) => {
          if (!response || response.ok !== true) throw new Error(String(response && response.error || 'native eval failed'))
          return response.value
        })
      },
      syncStartup() { void syncStartup() },
      focus() {},
      restoreTitle() {
        try {
          if (document.title === 'DSH Coffice ' + guest.titleId) document.title = titleBefore || savedDocumentTitle
        } catch (error) {}
      },
      syncLayout() {
        if (guest.disposed || !guest.opened) return
        const bounds = nativeBounds()
        const key = bounds.join(',')
        if (key === guest.lastBounds) return
        const previous = guest.lastBounds
        guest.lastBounds = key
        void hostRequest('/native', { action: 'layout', bounds }).then((response) => {
          if (guest.disposed) return
          if (!response || response.ok !== true) {
            if (guest.lastBounds === key) guest.lastBounds = previous
          }
        })
      },
      remove() {
        if (guest.disposed) return
        guest.disposed = true
        if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null }
        guest.restoreTitle()
        void hostRequest('/native', { action: 'close' })
      },
      async poll() {
        if (guest.disposed || polling || !guest.opened) return
        polling = true
        try {
          guest.syncLayout()
          const state = await hostRequest('/native', { action: 'poll' })
          if (guest.disposed) return
          if (!state || state.ok === false || state.state === 'closed') {
            guest.restoreTitle()
            if (!guest.failed) { guest.failed = true; guest.emit('did-fail-load', { isMainFrame: true, errorCode: -1 }) }
            return
          }
          if (state.state !== 'starting') guest.restoreTitle()
          if (typeof state.url === 'string' && state.url) guest.url = state.url
          if (Array.isArray(state.messages)) {
            for (const message of state.messages) guest.emit('console-message', { message: String(message || '') })
          }
          const startupError = typeof state.startupError === 'string' ? state.startupError : ''
          if (startupError && startupError !== startupErrorSeen) {
            startupErrorSeen = startupError
            warnStartupError('WebView2 registration failed', startupError)
          } else if (!startupError) startupErrorSeen = ''
          const previous = guest.remoteState
          guest.remoteState = state.state
          if (state.state === 'failed') {
            if (!guest.failed) { guest.failed = true; guest.emit('did-fail-load', { isMainFrame: true, errorCode: -1 }) }
            return
          }
          if (!guest.domReady) {
            // The native helper does not have Electron's dom-ready event. Its first
            // navigating/ready signal means the controller and document are now live, which
            // is the point where the Electron flow marked the host ready and requested layout.
            if ((state.state === 'loading' || state.state === 'ready') && (state.url || guest.url)) {
              if (state.url) guest.url = state.url
              guest.domReady = true
              guest.syncLayout()
              guest.emit('dom-ready', {})
            }
          } else {
            if (state.state === 'loading' && previous !== 'loading') {
              guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
            } else if (state.state === 'ready' && previous !== 'ready') {
              guest.emit('did-finish-load', {})
            }
          }
        } catch (error) {} finally { polling = false }
      },
    }

    async function prepareStartupPlan() {
      for (;;) {
        if (guest.disposed) return null
        const current = engine.getSnapshot()
        const key = documentStartFingerprint(current)
        let code = ''
        try {
          code = await compileDocumentStartScript(current)
        } catch (error) {
          warnStartupError('compile failed', error)
          return { key, code: '' }
        }
        if (guest.disposed) return null
        if (documentStartFingerprint(engine.getSnapshot()) !== key) continue
        if (code.length > DOCUMENT_START_MAX_CHARS) {
          warnStartupError('compiled script exceeds native limit', code.length)
          code = ''
        }
        return { key, code }
      }
    }

    async function syncStartup() {
      if (guest.disposed || !guest.opened) return
      if (startupBusy) { startupPending = true; return }
      startupBusy = true
      try {
        for (;;) {
          startupPending = false
          if (guest.disposed || !guest.opened) return
          const current = engine.getSnapshot()
          const key = documentStartFingerprint(current)
          if (key === startupAppliedKey) return
          let code = ''
          try {
            code = await compileDocumentStartScript(current)
          } catch (error) {
            warnStartupError('compile failed', error)
            return
          }
          if (guest.disposed || !guest.opened) return
          if (documentStartFingerprint(engine.getSnapshot()) !== key) continue
          if (code.length > DOCUMENT_START_MAX_CHARS) {
            warnStartupError('compiled script exceeds native limit', code.length)
            return
          }
          const response = await hostRequest('/native', { action: 'startup', script: code })
          if (guest.disposed || !guest.opened) return
          if (!response || response.ok !== true) {
            warnStartupError('registration update failed', response && response.error || 'Host unavailable')
            return
          }
          startupAppliedKey = key
          if (startupPending || documentStartFingerprint(engine.getSnapshot()) !== key) continue
          return
        }
      } finally { startupBusy = false }
    }

    const snapshot = engine.getSnapshot()
    const roomId = String(snapshot.prefs.source || '')
    const url = String(snapshot.url || '')
    if (!roomId || !/^https?:\/\//i.test(url)) {
      thisHost.webview = guest
      setTimeout(() => { if (!guest.disposed) { guest.failed = true; guest.emit('did-fail-load', { isMainFrame: true, errorCode: -1 }) } }, 0)
      return guest
    }
    let titleId = ''
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') titleId = globalThis.crypto.randomUUID()
    } catch (error) {}
    if (!titleId) titleId = '00000000-0000-4000-8000-' + String(Date.now() % 1e12).padStart(12, '0')
    guest.titleId = titleId
    if (!/^DSH Coffice /i.test(document.title)) savedDocumentTitle = document.title
    titleBefore = savedDocumentTitle
    guest.titleBefore = titleBefore
    document.title = 'DSH Coffice ' + titleId
    void (async () => {
      let plan = null
      try { plan = await prepareStartupPlan() } catch (error) { warnStartupError('compile failed', error) }
      if (guest.disposed) return
      const startupScript = plan ? plan.code : ''
      const startupKey = plan ? plan.key : documentStartFingerprint(engine.getSnapshot())
      const response = await hostRequest('/native', { action: 'open', roomId, url, titleId, startupScript })
      if (guest.disposed) return
      if (!response || response.ok !== true) {
        guest.restoreTitle()
        guest.failed = true
        guest.emit('did-fail-load', { isMainFrame: true, errorCode: -1 })
        return
      }
      guest.opened = true
      guest.remoteState = response.state || 'starting'
      startupAppliedKey = startupKey
      if (guest.remoteState !== 'starting') guest.restoreTitle()
      pollTimer = setInterval(() => { void guest.poll() }, 220)
      void guest.poll()
      void guest.syncStartup()
    })()
    return guest
  }

  function createWebview(thisHost, reservation) {
    let webview
    if (nativeMode) {
      webview = createNativeGuest(thisHost)
    } else {
      webview = document.createElement('webview')
      webview.className = 'dwb-webview'
      webview.setAttribute('name', reservation.lease)
      webview.setAttribute('partition', reservation.partition)
      webview.setAttribute('allowpopups', '')
      webview.setAttribute('useragent', UA)
      webview.setAttribute('src', 'about:blank#' + reservation.lease)
    }
    thisHost.webview = webview
    const signal = thisHost.ac.signal
    const on = (name, handler) => webview.addEventListener(name, handler, { signal })

    // Douyin's own keyboard shortcuts (Y = web fullscreen, Z = like, etc.) only fire while the
    // guest has focus. Entering or leaving HTML fullscreen can move focus back to the embedder.
    const refocusGuest = () => {
      if (host !== thisHost || thisHost.disposed) return
      setTimeout(() => {
        if (host !== thisHost || thisHost.disposed) return
        try { webview.focus() } catch (error) {}
      }, 0)
    }
    on('enter-html-full-screen', refocusGuest)
    on('leave-html-full-screen', refocusGuest)

    on('dom-ready', () => {
      if (host !== thisHost || thisHost.disposed) return
      // Must happen before loadDesired: the guest must already be silent when the site autoplays.
      applyRoomAudioMute(thisHost, true)
      thisHost.ready = true
      if (!thisHost.loaded) {
        thisHost.loaded = true
        loadDesired(thisHost)
      }
      if (playbackTimer === null) {
        playbackTimer = setInterval(() => { syncPlayback(false) }, PAUSE_TICK_MS)
      }
      installGuestShortcut(thisHost)
      let earlyUrl = ''
      try { earlyUrl = String(thisHost.webview.getURL() || '') } catch (error) {}
      if (/^https?:/i.test(earlyUrl)) runScriptRules(engine.getSnapshot(), 'basic', 'early')
      syncPlayback(true)
    })

    on('did-finish-load', () => {
      if (host !== thisHost || thisHost.disposed) return
      applyRoomAudioMute(thisHost, true)
      clearLoadTimer(thisHost)
      thisHost.retryCount = 0
      clearPlaybackTimer()
      playbackTimer = setInterval(() => { syncPlayback(false) }, PAUSE_TICK_MS)
      thisHost.ready = true
      nativeRestartCount = 0
      lastPlaySig = ''
      engine.setHealth({ loading: false, error: null, playing: false, muted: null })
      installGuestShortcut(thisHost)
      const live = engine.getSnapshot()
      let loadedUrl = ''
      try { loadedUrl = String(thisHost.webview.getURL() || '') } catch (error) {}
      if (/^https?:/i.test(loadedUrl)) {
        runScriptRules(live, 'basic', 'idle')
        if (pendingRuleGroups.has('switchOn')) {
          pendingRuleGroups.delete('switchOn')
          runScriptRules(live, 'switchOn')
        }
        // 延迟加载的伴工室（例如抖音）是在进入「干活时」的视频层后才创建 webview 的，
        // 这一次 onSnapshot 触发工作时 host 尚未 ready；页面加载完成后在这里补触发干活规则。
        if (thisHost.workingTriggered !== true && live.phase === 'running' && live.position === 'video') {
          thisHost.workingTriggered = true
          triggerCategory(live, 'working')
        }
      }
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
      thisHost.workingTriggered = false
      lastPlaySig = ''
      lastPlayTry = 0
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
      // Native helpers can disappear after sleep/resume, a WebView2 crash, or a host bundle
      // re-apply. The native adapter reports that as errorCode -1 and never recovers by itself.
      // Keep retrying in the background with a small bounded budget so an idle panel heals
      // instead of staying on "加载失败" until the user clicks 重试.
      if (nativeMode && code === -1 && nativeRestartCount < 4) {
        nativeRestartCount += 1
        if (thisHost.retryTimer) clearTimeout(thisHost.retryTimer)
        engine.setHealth({ loading: true, error: null, hint: null, playing: false })
        thisHost.retryTimer = setTimeout(() => {
          thisHost.retryTimer = null
          if (host !== thisHost || thisHost.disposed) return
          if (!engine.getSnapshot().enabled) { nativeRestartCount = 0; return }
          reloadGuest()
        }, Math.min(10000, RELOAD_DELAY_MS * nativeRestartCount))
        return
      }
      nativeRestartCount = 0
      engine.setHealth({ loading: false, error: 'load:' + code, playing: false })
    })

    on('render-process-gone', () => {
      if (host !== thisHost || thisHost.disposed) return
      engine.setHealth({ loading: false, error: 'crashed', playing: false })
    })

    on('media-started-playing', () => {
      if (host !== thisHost || thisHost.disposed) return
      const snapshot = engine.getSnapshot()
      if (snapshot.prefs.muteRoom !== false) applyRoomAudioMute(thisHost, true)
      if (snapshot.intent === 'pause') { pauseNow(thisHost); return }
      if (snapshot.intent === 'play') {
        // Douyin creates/auto-plays a fresh video after each auto-advance. Re-apply the rule's
        // mute/play choice on every media start; otherwise the next clip can become audible.
        // Keep the error path alive too: an incomplete play must still be retried by the timer.
        lastPlaySig = ''
        syncPlayback(true)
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
      if (text.startsWith(GM_MESSAGE_TOKEN)) { handleGmConsole(text); return }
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

    if (!nativeMode) videoHost.appendChild(webview)
  }

  function installGuestShortcut(thisHost) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    try {
      const pending = thisHost.webview.executeJavaScript(SHORTCUT_SCRIPT, false)
      Promise.resolve(pending).catch(() => {})
    } catch (error) {}
  }

  function runRoomHook(thisHost, hook, snapshot) {
    if (!thisHost || host !== thisHost || thisHost.disposed || !thisHost.webview) return
    const code = roomScript(snapshot || engine.getSnapshot(), hook)
    if (typeof code !== 'string' || !code) return
    try { Promise.resolve(thisHost.webview.executeJavaScript(code, true)).catch(() => {}) } catch (error) {}
  }

  function startHost() {
    if (host || !supported || (!nativeMode && !bridge)) return
    const thisHost = {
      lease: null, webview: null, ac: new AbortController(), offOpen: null,
      ready: false, loaded: false, retryCount: 0, retryTimer: null, loadTimer: null,
      playInFlight: false, pauseInFlight: false, disposed: false, urlApplied: null, opToken: 0, workingTriggered: false,
      audioMuteApplied: null, audioMuteNative: null,
    }
    host = thisHost
    engine.setHealth({ loading: true, error: null, hint: null, playing: false, muted: null })
    if (nativeMode) {
      thisHost.lease = 'native'
      try { createWebview(thisHost, { lease: 'native', partition: 'persist:native' }) } catch (error) {
        stopHost()
        engine.setHealth({ loading: false, error: 'start', hint: null, playing: false, muted: null })
      }
      return
    }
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
    if (!host.ready || (nativeMode && host.webview && (host.webview.failed || host.webview.remoteState === 'failed' || host.webview.remoteState === 'closed'))) {
      if (nativeMode) { stopHost(); startHost() }
      return
    }
    loadDesired(host)
  }

  // The title-bar refresh button reloads whatever page the guest is showing (including a page
  // reached by clicking links inside the guest). "Reload Coffice" in settings still loads the
  // configured room URL again.
  function refreshGuest() {
    if (!supported) return
    const snapshot = engine.getSnapshot()
    if (!snapshot.enabled) return
    const guest = host && host.webview
    const action = refreshGuestAction({
      hasHost: Boolean(host),
      hostReady: Boolean(host && host.ready),
      nativeMode,
      nativeState: guest && guest.remoteState,
      failed: Boolean(guest && (guest.failed || guest.remoteState === 'failed' || guest.remoteState === 'closed')),
    })
    if (action === 'start') { startHost(); return }
    if (action === 'restart') {
      if (nativeMode) { stopHost(); startHost() }
      return
    }
    if (action !== 'reload') return
    const thisHost = host
    if (!thisHost || !thisHost.webview) return
    clearLoadTimer(thisHost)
    thisHost.opToken += 1
    thisHost.playInFlight = false
    thisHost.pauseInFlight = false
    thisHost.workingTriggered = false
    lastPlaySig = ''
    lastPlayTry = 0
    engine.setHealth({ loading: true, error: null, hint: null, playing: false, muted: null })
    try { thisHost.webview.reload() } catch (error) {
      engine.setHealth({ loading: false, error: 'load:-1', playing: false })
      return
    }
    thisHost.loadTimer = setTimeout(() => {
      thisHost.loadTimer = null
      if (host !== thisHost || thisHost.disposed) return
      engine.setHealth({ loading: false, error: 'timeout', playing: false })
    }, LOAD_WATCHDOG_MS)
  }

  function handleToggle() {
    const before = engine.getSnapshot()
    if (!before.enabled) return
    pendingSessionPinFor = null
    engine.command('toggle')
  }

  // Keep the DSH sidebar alive above the video. Clicking (or keyboard-activating) anything in it
  // immediately pins the session layer, then the original sidebar action runs normally: pick a
  // conversation / panel and its content is already uncovered.
  function sidebarSessionRowId(target, sidebar) {
    try {
      const element = target && target.nodeType === 1 ? target : target && target.parentElement
      if (!element || typeof element.closest !== 'function') return undefined
      const row = element.closest('[data-row-key]')
      if (!row || typeof sidebar.contains !== 'function' || !sidebar.contains(row)) return undefined
      // Ignore row action buttons (rename, delete, …) and other controls inside the row.
      const action = element.closest('button, a[href], input, textarea, select, [contenteditable="true"], [role="button"], [role="menuitem"]')
      if (action && action !== row) return undefined
      return sessionIdFromRowKey(row.getAttribute('data-row-key'))
    } catch (error) { return undefined }
  }

  function onSidebarPointer(event) {
    try {
      if (event && typeof event.button === 'number' && event.button !== 0) return
      const snapshot = engine.getSnapshot()
      if (!snapshot.enabled) return
      const layout = getLayout()
      const sidebar = layout && layout.sidebar
      const target = event && event.target
      if (!sidebar || !target || typeof sidebar.contains !== 'function' || !sidebar.contains(target)) return
      const pickedSession = sidebarSessionRowId(target, sidebar)
      if (snapshot.position === 'video') {
        // Remember which conversation the user picked so its probe sees the manual pin on mount.
        // Navigating to a panel unmounts the probe (and its pin); if they come back to the same
        // conversation while it is still running, refreshObserved restores this manual pin so the
        // layer/status stays "已切回会话" instead of bouncing back to the video a second later.
        if (pickedSession !== undefined) pendingSessionPinFor = pickedSession
        else pendingSessionPinFor = lastProbeId !== undefined && snapshot.phase === 'running' ? lastProbeId : null
        engine.command('hide')
        return
      }
      // While reading the Coffice panel (or its dialog) on top of a conversation layer, clicking
      // another conversation should open it, not be pulled back into Coffice by the still-running
      // session's automatic switch on the next status tick.
      if (pickedSession !== undefined && (dialogOpen || currentPanelId() === PANEL_ID)) {
        pendingSessionPinFor = pickedSession
      }
    } catch (error) {}
  }

  function currentPanelId() {
    try {
      const info = ctx.layout && ctx.layout.panelInfo
      const snap = info && typeof info.getSnapshot === 'function' ? info.getSnapshot() : null
      return snap ? snap.activePanelId : undefined
    } catch (error) { return undefined }
  }

  function attentionSessionIds() {
    try {
      const list = ctx.sessions && ctx.sessions.list
      const snap = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null
      return snap && Array.isArray(snap.ids) ? snap.ids : []
    } catch (error) { return [] }
  }

  // Coffice should never keep a conversation waiting for attention hidden behind it. While
  // Coffice is showing (the video layer, its settings panel, or a dialog), any conversation
  // that has a pending interaction, a failed run, or an unread result takes priority. This
  // includes the conversation underneath the video layer and the last conversation when a
  // Coffice panel replaced it: neither is actually being read while Coffice covers the view.
  function syncAttention() {
    if (!statusService || typeof statusService.getSnapshot !== 'function') return
    let current
    try { current = statusService.getSnapshot() } catch (error) { return }
    // DSH hides completionUnread/completionFailed for the Session left open in the main view.
    // Keep the previous running values ourselves so a running → stopped transition behind
    // Coffice still brings the user back for the completion (including a failed one, whose
    // failure flag DSH also hides for the viewed Session).
    const previous = lastAttentionStatuses
    lastAttentionStatuses = current
    current = withFinishedAttention(current, previous)
    const snapshot = engine.getSnapshot()
    if (!supported || !snapshot.enabled) return
    if (!dialogOpen && currentPanelId() !== PANEL_ID && snapshot.position !== 'video') return
    const target = pickAttention(current, attentionSessionIds())
    if (!target) return
    // Setting the pin below can itself publish a status change from openSession(). Do not
    // re-enter this handler for the same target until its probe has had a chance to mount.
    if (pendingSessionPinFor === target) return
    pendingSessionPinFor = target
    // Take the video down explicitly even when its Session is already the active probe. A
    // manually opened video has pins === 'video', which otherwise keeps it on top regardless
    // of observe(); an automatic one may also still be inside its debounce window.
    if (snapshot.position === 'video') engine.command('hide')
    closeDialog()
    try {
      ctx.uiWorkspace.openSession(target)
    } catch (error) {
      if (pendingSessionPinFor === target) pendingSessionPinFor = null
    }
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
  refreshBtn.addEventListener('click', () => refreshGuest())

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
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('pointerdown', onSidebarPointer, true)
    document.addEventListener('click', onSidebarPointer, true)
  }

  // --- session probe / current viewed session ------------------------------------------------
  function stopSubmissionWatch() {
    if (submissionWatchUnsub) {
      try { submissionWatchUnsub() } catch (error) {}
      submissionWatchUnsub = null
    }
    submissionWatchId = undefined
    knownSubmissionIds = new Set()
  }

  // Sending a message is the only thing that may start an automatic switch to Coffice.
  // The session face publishes locally accepted prompt echoes in `pendingSubmissions`.
  // Subscribe to the viewed session and arm the engine only for newly accepted request ids.
  function syncSubmissionWatch() {
    if (activeProbeId === undefined) {
      stopSubmissionWatch()
      return
    }
    if (submissionWatchId === activeProbeId && submissionWatchUnsub) return
    stopSubmissionWatch()
    let binding
    try {
      binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(activeProbeId) : undefined
    } catch (error) { binding = undefined }
    const session = binding && binding.session
    if (!session || typeof session.getSnapshot !== 'function' || typeof session.subscribe !== 'function') return
    submissionWatchId = activeProbeId
    const seen = knownSubmissionIds
    const collect = (snapshot) => {
      const fresh = unseenSubmissionIds(seen, snapshot && snapshot.pendingSubmissions)
      for (const id of fresh) seen.add(id)
      return fresh.length > 0
    }
    // Existing echoes are the baseline. A send that happened before this view was opened
    // must not pull the user into Coffice.
    try { collect(session.getSnapshot()) } catch (error) {}
    try {
      submissionWatchUnsub = session.subscribe(() => {
        if (disposed || submissionWatchId !== activeProbeId) return
        let snapshot
        try { snapshot = session.getSnapshot() } catch (error) { return }
        if (collect(snapshot)) {
          try { engine.messageSubmitted() } catch (error) {}
        }
      })
    } catch (error) {
      submissionWatchUnsub = null
      submissionWatchId = undefined
      knownSubmissionIds = new Set()
    }
  }

  function refreshObserved() {
    syncSubmissionWatch()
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
        } else if (status !== undefined) {
          // The run ended while we were away; don't pin a future run.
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
    syncSubmissionWatch()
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
    syncSubmissionWatch()
    refreshObserved()
  }
  let offStatus = null
  let statusPoll = null
  if (statusService && typeof statusService.subscribe === 'function') {
    syncAttention()
    const onStatus = () => { refreshObserved(); syncAttention() }
    offStatus = statusService.subscribe(onStatus)
    // uiSession.sessionStatus normally notifies on every transition. Keep a cheap safety poll
    // as well: a missed "running → false" notification would otherwise leave the capsule stuck
    // on "干活中" after the run has finished. observe() is idempotent for an unchanged status.
    try { statusPoll = win.setInterval(onStatus, 500) } catch (error) { statusPoll = null }
  }

  // --- snapshot -> DOM / host ---------------------------------------------------------------
  function updateChrome(snapshot) {
    const layerWanted = supported && snapshot.enabled
    root.dataset.layer = layerWanted ? 'on' : 'off'
    root.dataset.position = snapshot.position
    try { root.style.setProperty('--wb-opacity', String(snapshot.prefs.sessionOpacity)) } catch (error) {}
    syncSidebarGeometry()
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
    // The browser (web) build has no usable guest, so do not leave a dead settings button
    // floating over DSH's title bar. Desktop builds get a dedicated reload-page button beside it.
    gear.hidden = !supported
    refreshBtn.hidden = !(supported && nativeMode && snapshot.enabled)
    refreshBtn.title = t('controls.refresh')
    refreshBtn.setAttribute('aria-label', t('controls.refresh'))
    try { if (host && host.webview && host.webview.syncLayout) host.webview.syncLayout() } catch (error) {}
  }

  // --- 伴工规则：网页脚本与本机命令的触发 ----------------------------------------------------
  // 规则保存在 prefs.customRules[roomId][group]。网页脚本直接注入当前伴工室；命令走 DSH
  // 同源 Host 接口 /dsh-coffice/command，并且每次都由用户明确确认后才执行。
  function hostLanguage() {
    try {
      const active = ctx.locale && typeof ctx.locale.getSnapshot === 'function' ? ctx.locale.getSnapshot().active : ''
      return /^en\b/i.test(String(active || '')) ? 'en' : 'zh-CN'
    } catch (error) { return 'zh-CN' }
  }

  function hostRequest(path, payload) {
    try {
      if (typeof fetch !== 'function') return Promise.resolve(null)
      return Promise.resolve(fetch('/dsh-coffice' + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept-Language': hostLanguage() },
        body: JSON.stringify(payload || {}),
      })).then((response) => (response && typeof response.json === 'function' ? response.json() : null)).catch(() => null)
    } catch (error) { return Promise.resolve(null) }
  }

  function stopAllCommands() {
    startedCommandIds.clear()
    try { Promise.resolve(hostRequest('/stop-all', {})).catch(() => {}) } catch (error) {}
  }

  function commandRuleActive(prefs, key) {
    if (!prefs || !prefs.enabled) return false
    const separator = key.indexOf(':')
    if (separator <= 0) return false
    const roomId = key.slice(0, separator)
    const ruleId = key.slice(separator + 1)
    for (const group of RULE_GROUPS) {
      if (!ruleGroupEnabled(prefs, group)) continue
      if (customGroupList(prefs, roomId, group).some((rule) => rule.id === ruleId && rule.enabled !== false && rule.type === 'command')) return true
    }
    return false
  }

  function syncStartedCommands(prefs) {
    for (const key of Array.from(startedCommandIds)) {
      if (commandRuleActive(prefs, key)) continue
      startedCommandIds.delete(key)
      try { Promise.resolve(hostRequest('/stop', { id: key })).catch(() => {}) } catch (error) {}
    }
  }

  function gmStorageKey(roomId, ruleId) { return String(roomId) + ':' + String(ruleId) }

  async function loadGmValues(roomId, ruleId) {
    const key = gmStorageKey(roomId, ruleId)
    if (gmLoadedKeys.has(key)) return Object.assign({}, gmValuesByKey.get(key) || {})
    let response = null
    try { response = await hostRequest('/gm/read', { roomId, ruleId }) } catch (error) { response = null }
    if (!response || response.ok !== true || !response.values || typeof response.values !== 'object' || Array.isArray(response.values)) {
      return Object.assign({}, gmValuesByKey.get(key) || {})
    }
    const values = Object.assign({}, response.values)
    gmValuesByKey.set(key, values)
    gmLoadedKeys.add(key)
    return values
  }

  function updateCachedGm(payload) {
    if (!payload || typeof payload !== 'object') return null
    if (typeof payload.roomId !== 'string' || typeof payload.ruleId !== 'string' || typeof payload.key !== 'string') return null
    const key = gmStorageKey(payload.roomId, payload.ruleId)
    const values = Object.assign({}, gmValuesByKey.get(key) || {})
    if (payload.op === 'set') values[payload.key] = payload.value
    else if (payload.op === 'delete') delete values[payload.key]
    else return null
    gmValuesByKey.set(key, values)
    gmLoadedKeys.add(key)
    return { roomId: payload.roomId, ruleId: payload.ruleId, op: payload.op, key: payload.key, ...(payload.op === 'set' ? { value: payload.value } : {}) }
  }

  function handleGmConsole(text) {
    let payload = null
    try { payload = JSON.parse(text.slice(GM_MESSAGE_TOKEN.length)) } catch (error) { return }
    const snapshot = engine.getSnapshot()
    const prefs = snapshot.prefs
    if (!snapshot.enabled || !payload || payload.roomId !== prefs.source) return
    const ownRule = RULE_GROUPS.some((group) => customGroupList(prefs, prefs.source, group).some((rule) => rule.id === payload.ruleId && rule.type === 'script' && rule.enabled !== false))
    if (!ownRule) return
    const normalized = updateCachedGm(payload)
    if (!normalized) return
    try {
      if (host && host.webview && typeof host.webview.syncStartup === 'function') host.webview.syncStartup()
    } catch (error) {}
    Promise.resolve(hostRequest('/gm/write', normalized)).then((response) => {
      if (!response || response.ok !== true) { try { console.warn('[dsh-coffice] GM 存储写入失败：' + String(response && response.error || 'Host 不可用')) } catch (error) {} }
    }).catch(() => {})
  }

  /** Map @resource entries to the GM_getResourceText / GM_getResourceURL resource map. */
  function buildGmResources(rule, room, remoteResources) {
    const out = {}
    const parsed = parseUserscript(rule.source)
    if (!parsed.hasHeader || !parsed.meta) return out
    for (const raw of parsed.meta.resources || []) {
      const match = /^(\S+)\s+(.+)$/.exec(raw)
      if (!match) continue
      const name = match[1].slice(0, 80)
      const ref = match[2].trim()
      if (/^https?:\/\//i.test(ref)) {
        if (typeof remoteResources[ref] === 'string') out[name] = { content: remoteResources[ref] }
      } else {
        const cleaned = ref.replace(/^\.\//, '').replace(/^\/+/, '')
        const available = room && room.resources && typeof room.resources === 'object' ? room.resources : {}
        const key = Object.prototype.hasOwnProperty.call(available, cleaned) ? cleaned
          : Object.prototype.hasOwnProperty.call(available, 'resources/' + cleaned) ? 'resources/' + cleaned : ''
        if (key) out[name] = { content: available[key] }
      }
    }
    return out
  }

  async function compileRuleScript(rule, snapshot, group, options) {
    const roomId = snapshot.prefs.source
    const room = (snapshot.prefs.userRooms || []).find((item) => item.id === roomId)
    const parsedScript = parseUserscript(rule.source)
    const tmMeta = parsedScript.hasHeader ? parsedScript.meta : null
    // Remote @require URLs are downloaded by the Host (not the sandboxed guest), cached under
    // the profile and then inlined exactly like local resources. The guest needs no CORS access.
    const remoteResources = {}
    const remoteRefs = new Set(parseRuleRequires(rule.source).filter((ref) => /^https?:\/\//i.test(ref)))
    if (tmMeta) {
      for (const raw of tmMeta.resources || []) {
        const resourceMatch = /^\S+\s+(.+)$/.exec(raw)
        if (resourceMatch && /^https?:\/\//i.test(resourceMatch[1].trim())) remoteRefs.add(resourceMatch[1].trim())
      }
    }
    for (const url of remoteRefs) {
      const response = await hostRequest('/resource/fetch', { url })
      if (response && response.ok === true && typeof response.content === 'string') {
        remoteResources[url] = response.content
      } else {
        try { console.warn('[dsh-coffice] 规则「' + rule.name + '」的远程资源无法加载：' + url + (response && response.error ? ' — ' + response.error : '')) } catch (error) {}
      }
    }
    const isStale = options && typeof options.isStale === 'function' ? options.isStale : null
    if (isStale && isStale()) return null
    const resolved = resolveRuleResources(rule.source, room ? room.resources || {} : {}, remoteResources)
    if (!resolved.ok) {
      try { console.warn('[dsh-coffice] 规则「' + rule.name + '」的资源无法解析：' + resolved.error) } catch (error) {}
      return null
    }
    const gmValues = await loadGmValues(roomId, rule.id)
    if (isStale && isStale()) return null
    const context = { room: room ? { id: room.id, label: room.label, url: room.url } : { id: roomId }, group, phase: snapshot.phase, position: snapshot.position, url: snapshot.url || '', title: room ? room.label : '' }
    const code = buildRuleScript(resolved.code, context, { roomId, ruleId: rule.id, meta: tmMeta, gmValues, gmResources: buildGmResources(rule, room, remoteResources) })
    return { code, meta: tmMeta }
  }

  async function compileDocumentStartScript(snapshot) {
    if (!snapshot || !snapshot.enabled || !ruleGroupEnabled(snapshot.prefs, 'basic')) return ''
    const roomId = snapshot.prefs.source
    const entries = []
    for (const rule of customGroupList(snapshot.prefs, roomId, 'basic')) {
      if (rule.enabled === false || rule.type !== 'script' || scriptTiming(rule) !== 'document-start') continue
      const built = await compileRuleScript(rule, snapshot, 'basic', {})
      if (built) entries.push({ code: built.code, meta: built.meta })
    }
    return buildDocumentStartScript(entries)
  }

  function documentStartFingerprint(snapshot) {
    const prefs = snapshot.prefs || {}
    const roomId = String(prefs.source || '')
    const rules = snapshot.enabled && ruleGroupEnabled(prefs, 'basic')
      ? customGroupList(prefs, roomId, 'basic').filter((rule) => rule.enabled !== false && rule.type === 'script' && scriptTiming(rule) === 'document-start')
      : []
    if (rules.length === 0) return JSON.stringify({ enabled: Boolean(snapshot.enabled), roomId, rules: [] })
    const room = (prefs.userRooms || []).find((item) => item.id === roomId) || null
    const gmValues = {}
    for (const rule of rules) gmValues[rule.id] = gmValuesByKey.get(gmStorageKey(roomId, rule.id)) || {}
    return JSON.stringify({
      enabled: Boolean(snapshot.enabled),
      roomId,
      rules: rules.map((rule) => ({ id: rule.id, name: rule.name, source: rule.source })),
      room: room ? { label: room.label, url: room.url, resources: room.resources || {} } : null,
      gmValues,
      context: { url: snapshot.url || '', phase: snapshot.phase, position: snapshot.position },
    })
  }

  async function runRuleScript(rule, snapshot, group) {
    const thisHost = host
    if (!supported || !thisHost || !thisHost.ready || !thisHost.webview || thisHost.disposed) return
    let pageUrl = ''
    try { pageUrl = String(thisHost.webview.getURL() || '') } catch (error) {}
    if (!/^https?:/i.test(pageUrl)) pageUrl = String(snapshot.url || '')
    const parsedScript = parseUserscript(rule.source)
    const tmMeta = parsedScript.hasHeader ? parsedScript.meta : null
    if (tmMeta && (tmMeta.matches.length > 0 || tmMeta.includes.length > 0) && !matchesUserscript(tmMeta, pageUrl)) return
    const built = await compileRuleScript(rule, snapshot, group, {
      isStale: () => disposed || host !== thisHost || !thisHost.ready || !thisHost.webview || thisHost.disposed
        || engine.getSnapshot().prefs !== snapshot.prefs || !snapshot.prefs.enabled,
    })
    if (!built) return
    const code = built.code
    try {
      const pending = thisHost.webview.executeJavaScript(code, true)
      Promise.resolve(pending).then((raw) => {
        const result = parseResult(raw)
        if (result && result.ok === false) { try { console.warn('[dsh-coffice] rule script failed: ' + rule.name + ' — ' + result.error) } catch (ignored) {} return }
        const effects = result && result.effects && typeof result.effects === 'object' ? result.effects : {}
        let changed = false
        if (effects.intent === 'play' || effects.intent === 'pause') changed = engine.setRulePlayback(effects.intent, effects.muted) || changed
        if (typeof effects.autoContinue === 'boolean') { ruleAutoContinue = effects.autoContinue; lastPlaySig = ''; changed = true }
        if (changed) syncPlayback(true)
      }).catch((error) => { try { console.warn('[dsh-coffice] rule script failed: ' + rule.name, error) } catch (ignored) {} })
    } catch (error) {}
  }

  function startCommandRule(roomId, rule) {
    if (!supported || typeof window === 'undefined' || typeof window.confirm !== 'function') return
    const mode = t(rule.service === true ? 'ruleConfirm.modeService' : 'ruleConfirm.modeOnce')
    const message = t('ruleConfirm.message', { name: rule.name, mode, command: rule.command })
    let approved = false
    try { approved = window.confirm(message) === true } catch (error) { approved = false }
    if (!approved) return
    const key = roomId + ':' + rule.id
    startedCommandIds.add(key)
    Promise.resolve(hostRequest('/command', { id: key, command: rule.command, service: rule.service === true })).then((response) => {
      if (response && response.ok === true) return
      startedCommandIds.delete(key)
      try { console.warn('[dsh-coffice] 命令规则未启动（Host 不可用或命令启动失败）', rule.name, response) } catch (ignore) {}
    }).catch(() => { startedCommandIds.delete(key) })
  }

  function runCommandRules(snapshot, group) {
    if (!supported || !snapshot.enabled || !ruleGroupEnabled(snapshot.prefs, group)) return
    const roomId = snapshot.prefs.source
    for (const rule of customGroupList(snapshot.prefs, roomId, group)) {
      if (rule.enabled !== false && rule.type === 'command') startCommandRule(roomId, rule)
    }
  }

  function runScriptRules(snapshot, group, timing) {
    if (!snapshot.enabled || !ruleGroupEnabled(snapshot.prefs, group)) return
    const roomId = snapshot.prefs.source
    for (const rule of customGroupList(snapshot.prefs, roomId, group)) {
      if (rule.enabled === false || rule.type !== 'script') continue
      if (timing) {
        const ruleTiming = scriptTiming(rule)
        if (nativeMode) {
          // Native document-start scripts are registered with WebView2 and must not also run at
          // dom-ready/did-finish-load. The Electron webview path keeps its early fallback below.
          if (ruleTiming === 'document-start' || ruleTiming !== timing) continue
        } else {
          const fallbackTiming = ruleTiming === 'document-start' ? 'early' : ruleTiming
          if (fallbackTiming !== timing) continue
        }
      }
      runRuleScript(rule, snapshot, group)
    }
  }

  function triggerCategory(snapshot, group) {
    if (!supported || !snapshot.enabled || !ruleGroupEnabled(snapshot.prefs, group)) return
    const roomId = snapshot.prefs.source
    for (const rule of customGroupList(snapshot.prefs, roomId, group)) {
      if (rule.enabled === false) continue
      if (rule.type === 'command') startCommandRule(roomId, rule)
      else runRuleScript(rule, snapshot, group)
    }
  }

  // 延迟加载由当前伴工室的规则决定：只要「干活时」启用了脚本规则，空闲时就不创建 webview、
  // 不加载站点，等真正进入干活时的视频层再加载。抖音伴工室自带「开工自动开演/自动静音」，
  // 所以不会在总开关刚打开时先响一会；没有干活脚本的普通伴工室保持原来的预加载行为。
  function shouldDeferGuestLoad(snapshot) {
    if (!snapshot || !snapshot.enabled || !ruleGroupEnabled(snapshot.prefs, 'working')) return false
    const roomId = snapshot.prefs.source
    const hasWorkingScript = customGroupList(snapshot.prefs, roomId, 'working')
      .some((rule) => rule.enabled !== false && rule.type === 'script')
    return hasWorkingScript && snapshot.position !== 'video'
  }

  function onSnapshot(snapshot) {
    if (disposed) return
    // 新建/导入的伴工室先同步进 registry，再重新发布一次快照（URL、房间名此时才齐全）。
    if (syncRooms(snapshot.prefs)) {
      if (!rooms.has(snapshot.prefs.source)) {
        const fallbackRoom = rooms.list()[0]
        if (fallbackRoom) { engine.setPrefs({ source: fallbackRoom.id }); return }
      }
      engine.setPrefs({})
      return
    }
    const previousPrefs = lastPrefs
    const previousPhase = lastRulePhase
    const previousLayer = lastLayerPosition
    const previousPins = lastPins
    const previousEnabled = wasEnabled
    wasEnabled = snapshot.enabled
    if (previousEnabled && !snapshot.enabled) stopAllCommands()
    if (snapshot.prefs !== lastPrefs) {
      lastPrefs = snapshot.prefs
      schedulePersist()
      syncStartedCommands(snapshot.prefs)
    }
    updateChrome(snapshot)
    const layerPosition = supported && snapshot.enabled ? snapshot.position : 'session'
    if (lastLayerPosition !== null && layerPosition !== lastLayerPosition && host && host.ready) {
      if (lastLayerPosition === 'video') runRoomHook(host, 'onLeave', snapshot)
      if (layerPosition === 'video') runRoomHook(host, 'onEnter', snapshot)
    }
    lastLayerPosition = layerPosition
    if (supported) {
      if (snapshot.enabled && !host) {
        if (!shouldDeferGuestLoad(snapshot)) startHost()
      }
      else if (!snapshot.enabled && host) stopHost()
      else if (host && host.ready) {
        if (snapshot.url && snapshot.url !== host.urlApplied) loadDesired(host)
        else if (!snapshot.url && host.urlApplied !== null) {
          host.urlApplied = null
          engine.setHealth({ loading: false, hint: 'invalid-url' })
        }
      }
      if (host && host.ready) applyRoomAudioMute(host, false)
      syncPlayback(false)
      if (host && host.webview && typeof host.webview.syncStartup === 'function') {
        try { host.webview.syncStartup() } catch (error) {}
      }
    }

    if (supported && snapshot.enabled) {
      const enabledNow = !previousEnabled && snapshot.enabled
      const basicNow = previousPrefs ? (!ruleGroupEnabled(previousPrefs, 'basic') && ruleGroupEnabled(snapshot.prefs, 'basic')) : false
      // 总开关打开时：switchOn 规则触发一次；基本规则的命令也在此刻逐条确认。
      if (enabledNow) {
        pendingRuleGroups.add('switchOn')
        runCommandRules(snapshot, 'switchOn')
      }
      if (enabledNow || basicNow) runCommandRules(snapshot, 'basic')
      // 基本脚本在总开关打开后的每个页面加载时运行；运行中启用该分类也立即补跑。
      if (basicNow) runScriptRules(snapshot, 'basic')
      if (previousPrefs) {
        // 干活时：进入 video 层且对话处于 running（包括完成自动切层或手动切到已浮起的层）。
        if (snapshot.phase === 'running' && layerPosition === 'video'
          && !(previousPhase === 'running' && previousLayer === 'video') && host && host.ready) {
          host.workingTriggered = true
          triggerCategory(snapshot, 'working')
        }
        // 结束后：一轮 running/waiting 结束为 done 或 error 时。
        const justEnded = (previousPhase === 'running' || previousPhase === 'waiting')
          && (snapshot.phase === 'done' || snapshot.phase === 'error')
        if (justEnded) {
          // 收工默认先停。这样即使规则脚本还没返回（或提前被销毁），也不会让上一轮的 play 意图漏到收工后。
          // 若「结束后」分类里有启用的规则，规则脚本稍后仍可调用 coffice.play() 覆盖这个默认值。
          const afterRules = customGroupList(snapshot.prefs, snapshot.prefs.source, 'after')
          const hasAfterRule = ruleGroupEnabled(snapshot.prefs, 'after') && afterRules.some((rule) => rule.enabled !== false)
          if (hasAfterRule) {
            // 先记下阶段，再同步触发 recompute，避免重入的 onSnapshot 再次命中 justEnded。
            lastRulePhase = snapshot.phase
            lastPins = snapshot.pins
            engine.setRulePlayback('pause')
          }
          triggerCategory(snapshot, 'after')
        }
        // 回到会话后：视频层从最上面退回到会话层时（不含关总开关的退场，因为那时 enabled 已为 false）。
        // 另外，若用户是经侧栏面板回到仍在干活的同一对话（会话层的 pin 被跨页恢复了），
        // 也要触发“回到会话后”规则，让“回会话后继续看”在会话层下面重新开播。
        const resumedPinnedSession = snapshot.phase === 'running' && layerPosition === 'session'
          && snapshot.pins === 'session' && previousPins !== 'session'
        // 「回到会话后」只响应用户手动切回工位（pins === 'session'）。收工后自动从视频层退回
        // 工位属于「结束后」的收尾流程：此时是否继续播放只由「收工自动暂停」等结束后规则决定，
        // 不能再触发「回会话后暂停播放」，否则关闭收工自动暂停也无法继续听。
        const manualReturnToSession = previousLayer === 'video' && layerPosition === 'session' && snapshot.pins === 'session'
        if (manualReturnToSession || resumedPinnedSession) triggerCategory(snapshot, 'returnSession')
      }
    }
    lastRulePhase = snapshot.phase
    lastPins = snapshot.pins
  }

  const unsubscribe = engine.subscribe(onSnapshot)
  const unsubPersist = engine.subscribe(schedulePersist)
  onSnapshot(engine.getSnapshot())
  // 配置在 profile 的 .dsh-coffice 目录；没有配置文件时 engine 始终处于关闭态。
  void loadWorkspace()

  let stopProbe = null
  function dispose() {
    if (disposed) return
    disposed = true
    pendingSessionPinFor = null
    stopSubmissionWatch()
    if (typeof stopProbe === 'function') { try { stopProbe() } catch (error) {} stopProbe = null }
    try { unsubscribe() } catch (error) {}
    try { unsubPersist() } catch (error) {}
    if (saveTimer !== null) clearTimeout(saveTimer)
    try { stopAllCommands() } catch (error) {}
    try { stopHost() } catch (error) {}
    clearPlaybackTimer()
    try { closeDialog() } catch (error) {}
    if (offLocale) { try { offLocale() } catch (error) {} }
    if (offStatus) { try { offStatus() } catch (error) {} offStatus = null }
    if (statusPoll !== null) { try { win.clearInterval(statusPoll) } catch (error) {} statusPoll = null }
    if (win && typeof win.removeEventListener === 'function') { try { win.removeEventListener('keydown', onKeyDown, true) } catch (error) {} }
    if (typeof document.removeEventListener === 'function') {
      try { document.removeEventListener('visibilitychange', onVisibility) } catch (error) {}
      try { document.removeEventListener('pointerdown', onSidebarPointer, true) } catch (error) {}
      try { document.removeEventListener('click', onSidebarPointer, true) } catch (error) {}
    }
    try { if (sidebarObserver) sidebarObserver.disconnect() } catch (error) {}
    sidebarObserver = null
    try { if (markedSidebar) markedSidebar.removeAttribute('data-dsh-wb-sidebar') } catch (error) {}
    markedSidebar = null
    try { document.documentElement.style.removeProperty('--dwb-sidebar-width') } catch (error) {}
    try { restoreFrame() } catch (error) {}
    try { if (window.__dshCofficeRooms === publicRooms) delete window.__dshCofficeRooms } catch (error) {}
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

// Rebuild fingerprint: split Douyin ad/live skip rules.
