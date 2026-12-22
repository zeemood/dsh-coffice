// Pure logic for dsh-work-backdrop: preferences, validation, phase folding and the layer/playback state machine.
// No DOM and no timers except those injected by the caller, so every branch can be unit-tested in Node.

export const PLUGIN_ID = 'dsh-work-backdrop'
export const PREFS_KEY = 'dsh-work-backdrop.prefs.v1'
export const WORKSPACE_KEY = 'dsh-work-backdrop'
export const LOGIN_SLOT_KEY = 'dsh-work-backdrop.login-slot.v1'
export const ROOM_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
export const USERSCRIPT_SOURCE_MAX = 120000
export const USERSCRIPT_MAX_COUNT = 30
export const ROOM_RULES_MAX_ROOMS = 24
export const ROOM_RULES_MAX_FIELDS = 32

/** A login slot selects an independent in-memory browser partition (DSH workspace identity). */
export function normalizeLoginSlot(raw) {
  return typeof raw === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(raw) ? raw : ''
}

/** Stable workspace identity for the current login slot; the empty slot keeps the original partition. */
export function workspaceKeyFor(slot) {
  const clean = normalizeLoginSlot(slot)
  return clean === '' ? WORKSPACE_KEY : WORKSPACE_KEY + ':login:' + clean
}
// Direct visits to /?recommend=1 now redirect to the curated /jingxuan grid. The `from_nav=1`
// entry is what Douyin's own "推荐" nav item uses to land on the full-screen video feed.
export const DOUYIN_URL = 'https://www.douyin.com/?recommend=1&from_nav=1'
export const DEBOUNCE_MS = 1000
export const OPACITY_MIN = 0.30
export const OPACITY_MAX = 1

export const DEFAULT_PREFS = Object.freeze({
  enabled: true,
  autoSwitch: true,
  autoPlay: true,
  autoPauseOnDone: true,
  sessionOpacity: 0.85,
  source: 'douyin',
  customUrl: '',
  autoMute: false,
  dnd: false,
  keepPlayingInSession: false,
  roomRules: {},
  userscripts: [],
})

const BOOLEAN_KEYS = ['enabled', 'autoSwitch', 'autoPlay', 'autoPauseOnDone', 'autoMute', 'dnd', 'keepPlayingInSession']

/** Merge stored values over defaults, dropping wrong types. Always returns a fresh object. */
export function normalizePrefs(raw) {
  const out = { ...DEFAULT_PREFS }
  if (!raw || typeof raw !== 'object') return out
  for (const key of BOOLEAN_KEYS) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key]
  }
  if (typeof raw.sessionOpacity === 'number' && Number.isFinite(raw.sessionOpacity)) {
    out.sessionOpacity = Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, raw.sessionOpacity))
  }
  // Any syntactically valid room id may be selected; the room registry decides which ones exist.
  if (typeof raw.source === 'string' && ROOM_ID_RE.test(raw.source)) out.source = raw.source
  if (typeof raw.customUrl === 'string') out.customUrl = raw.customUrl.trim().slice(0, 2048)
  out.roomRules = normalizeRoomRules(raw.roomRules)
  out.userscripts = normalizeUserscripts(raw.userscripts)
  return out
}

/** Keep only plain, bounded values keyed by a room id (per-room rule values). */
export function normalizeRoomRules(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let rooms = 0
  for (const roomId of Object.keys(raw)) {
    if (!ROOM_ID_RE.test(roomId)) continue
    if (rooms >= ROOM_RULES_MAX_ROOMS) break
    const source = raw[roomId]
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    const values = {}
    let count = 0
    for (const key of Object.keys(source)) {
      if (clearRuleKey(key) === false) continue
      if (count >= ROOM_RULES_MAX_FIELDS) break
      const value = source[key]
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
        values[key] = value
        count += 1
      } else if (typeof value === 'string') {
        values[key] = value.slice(0, 4000)
        count += 1
      }
    }
    if (count > 0) { out[roomId] = values; rooms += 1 }
  }
  return out
}

function clearRuleKey(key) {
  return typeof key === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(key)
}

/** Normalize persisted userscript records; the source text is kept verbatim up to a generous cap. */
export function normalizeUserscripts(raw) {
  const out = []
  if (!Array.isArray(raw)) return out
  const seen = new Set()
  for (const item of raw) {
    if (out.length >= USERSCRIPT_MAX_COUNT) break
    if (!item || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || seen.has(item.id)) continue
    if (typeof item.source !== 'string') continue
    seen.add(item.id)
    out.push({ id: item.id, enabled: item.enabled !== false, source: item.source.slice(0, USERSCRIPT_SOURCE_MAX) })
  }
  return out
}

/**
 * Validate a user-supplied custom link. Only http(s), and never loopback / LAN / link-local hosts.
 * @returns {{ok: true, url: string} | {ok: false, error: 'empty'|'invalid'|'protocol'|'local', message: string}}
 */
export function validateCustomUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, error: 'empty', message: '请输入链接' }
  }
  let u
  try { u = new URL(raw.trim()) } catch (error) {
    return { ok: false, error: 'invalid', message: '链接格式不正确' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: 'protocol', message: '仅支持 http / https 链接' }
  }
  const host = u.hostname.toLowerCase()
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '::1'
    || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local')
  if (local) return { ok: false, error: 'local', message: '不支持本机或内网链接' }
  return { ok: true, url: u.href }
}

/** Effective URL the guest should load, or null when a custom link is invalid (keep the previous page). */
export function resolveUrl(prefs) {
  if (prefs.source === 'custom') {
    const v = validateCustomUrl(prefs.customUrl)
    return v.ok ? v.url : null
  }
  if (prefs.source === 'douyin') return DOUYIN_URL
  return null
}

/** Match the layer-toggle shortcut (Ctrl+Alt+D) on a host KeyboardEvent-like object. */
export function isToggleShortcut(event) {
  if (!event || typeof event !== 'object') return false
  const type = typeof event.type === 'string' ? event.type.toLowerCase() : ''
  if (type !== 'keydown') return false
  if (event.repeat === true) return false
  if (event.ctrlKey !== true || event.altKey !== true) return false
  const code = typeof event.code === 'string' ? event.code : ''
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
  return code === 'KeyD' || key === 'd'
}

/** Raw browser-side phase: a pending interaction always wins over running. */
export function phaseOfStatus(status) {
  if (status === undefined || status === null) return 'idle'
  if (status.pendingInteraction !== undefined && status.pendingInteraction !== null) return 'waiting'
  if (status.running === true) return 'running'
  return 'idle'
}

/**
 * Pure decision table for one snapshot.
 * position is the layer currently committed by the engine (before/after debounce).
 * mode: 'off' | 'hidden' | 'manual-play' | 'auto-play' | 'afterglow' | 'session-play' | 'below-paused'
 */
export function decide(input) {
  const { prefs, phase = 'idle', pins = null, position = 'session', visible = true } = input || {}
  if (!prefs || !prefs.enabled) return { position: 'session', intent: 'pause', muted: null, mode: 'off' }
  if (!visible) return { position, intent: 'pause', muted: null, mode: 'hidden' }
  if (position === 'video') {
    if (pins === 'video') {
      // Manual "go to video layer": always plays, regardless of autoPlay.
      return { position: 'video', intent: 'play', muted: Boolean(prefs.autoMute), mode: 'manual-play' }
    }
    const play = Boolean(prefs.autoPlay)
    return { position: 'video', intent: play ? 'play' : 'none', muted: play ? Boolean(prefs.autoMute) : null, mode: 'auto-play' }
  }
  // Session layer on top, video layer below.
  // A manual "back to session" during an active run may leave the video playing underneath
  // when the user opts in. Waiting, done, error, idle and a hidden window still pause.
  const manualContinue = pins === 'session' && phase === 'running'
    && prefs.keepPlayingInSession === true
  if (manualContinue) return { position: 'session', intent: 'play', muted: Boolean(prefs.autoMute), mode: 'session-play' }
  // "Auto pause when done" owns the completion moment, whether the session layer is on top
  // because automation returned it or because the user manually switched back to it.
  const afterglow = prefs.autoSwitch === true && prefs.dnd !== true
    && phase === 'done' && prefs.autoPauseOnDone === false
  if (afterglow) return { position: 'session', intent: 'play', muted: true, mode: 'afterglow' }
  return { position: 'session', intent: 'pause', muted: null, mode: 'below-paused' }
}

/** Load preferences from a localStorage-like object, tolerating absence and corrupt data. */
export function loadPrefs(storage) {
  try {
    const raw = storage && typeof storage.getItem === 'function' ? storage.getItem(PREFS_KEY) : null
    if (!raw) return normalizePrefs({})
    return normalizePrefs(JSON.parse(raw))
  } catch (error) {
    return normalizePrefs({})
  }
}

/** Persist normalized preferences. Never throws. */
export function savePrefs(storage, prefs) {
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(PREFS_KEY, JSON.stringify(normalizePrefs(prefs)))
    }
  } catch (error) { /* storage may be unavailable; preferences stay in memory */ }
}

/**
 * Create the layer/playback state machine.
 * @param {{prefs?: object, visible?: boolean, scheduler?: {setTimeout: Function, clearTimeout: Function}, now?: () => number}} [options]
 */
export function createEngine(options = {}) {
  const scheduler = options.scheduler || {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  }

  let prefs = normalizePrefs(options.prefs)
  let visible = options.visible !== false
  let sessionId
  let phase = 'idle'
  let sawRunning = false
  let pins = null
  let autoPosition = 'session'
  let timerId = null
  let timerTarget = null
  let health = { loading: false, error: null, hint: null, playing: false, muted: null }
  let snapshot = null
  const listeners = new Set()
  const resolveRoomUrl = typeof options.resolveRoomUrl === 'function' ? options.resolveRoomUrl : resolveUrl

  function currentPosition() {
    if (!prefs.enabled) return 'session'
    if (pins === 'video') return 'video'
    if (pins === 'session') return 'session'
    return autoPosition
  }

  function autoDesired() {
    if (!prefs.enabled) return 'session'
    if (prefs.autoSwitch && !prefs.dnd && phase === 'running') return 'video'
    return 'session'
  }

  function cancelTimer() {
    if (timerId !== null) {
      try { scheduler.clearTimeout(timerId) } catch (error) { /* ignore */ }
      timerId = null
      timerTarget = null
    }
  }

  function syncAutoTimer() {
    if (!prefs.enabled || pins !== null) { cancelTimer(); return }
    const target = autoDesired()
    if (target === autoPosition) { cancelTimer(); return }
    if (timerId !== null && timerTarget === target) return
    cancelTimer()
    timerTarget = target
    timerId = scheduler.setTimeout(() => {
      timerId = null
      const next = timerTarget
      timerTarget = null
      if (!prefs.enabled || pins !== null || next === null) return
      autoPosition = next
      recompute()
    }, DEBOUNCE_MS)
  }

  function buildSnapshot() {
    const committed = currentPosition()
    const decision = decide({ prefs, phase, pins, position: committed, visible })
    return Object.freeze({
      prefs,
      phase,
      sessionId,
      pins,
      visible,
      position: decision.position,
      intent: decision.intent,
      muted: decision.muted,
      mode: decision.mode,
      url: resolveRoomUrl(prefs),
      health: Object.freeze({ ...health }),
      enabled: prefs.enabled,
    })
  }

  function publish() {
    snapshot = buildSnapshot()
    for (const fn of [...listeners]) {
      try { fn(snapshot) } catch (error) { console.warn('[dsh-work-backdrop] listener failed', error) }
    }
  }

  function recompute() {
    syncAutoTimer()
    publish()
  }

  /** Feed the raw SessionStatus of the currently viewed session (or undefined/null for none). */
  function observe(status) {
    const raw = phaseOfStatus(status)
    if (raw === 'running') {
      if (phase !== 'running') {
        const isNewInterval = phase === 'idle' || phase === 'done' || phase === 'error'
        phase = 'running'
        sawRunning = true
        if (isNewInterval && pins === 'session') {
          pins = null
          autoPosition = 'session'
        }
      }
    } else if (raw === 'waiting') {
      phase = 'waiting'
      sawRunning = true
    } else if (phase === 'running' || phase === 'waiting') {
      const failed = Boolean(status && status.completionFailed === true)
      phase = failed ? 'error' : 'done'
      sawRunning = false
    } else if (phase === 'done' && status && status.completionFailed === true) {
      phase = 'error'
    } else if (phase !== 'done' && phase !== 'error') {
      phase = 'idle'
    }
    recompute()
  }

  /** Switch the viewed session. Pins are per-session; leaving/arriving keeps the committed layer until the debounce settles. */
  function setSession(id) {
    const next = id === undefined || id === null ? undefined : String(id)
    if (next === sessionId) return
    const wasCommitted = currentPosition()
    sessionId = next
    phase = 'idle'
    sawRunning = false
    pins = null
    cancelTimer()
    // Without a mounted conversation (plugin panel, empty screen, loading) there is nothing to
    // put the video layer under: fall back to the session position so the video pauses.
    autoPosition = next !== undefined && prefs.enabled ? wasCommitted : 'session'
    recompute()
  }

  function setPrefs(patch) {
    const prev = prefs
    prefs = normalizePrefs({ ...prefs, ...(patch || {}) })
    if (prev.enabled !== prefs.enabled) {
      cancelTimer()
      if (!prefs.enabled) {
        pins = null
        autoPosition = 'session'
        health = { ...health, hint: null, playing: false }
      } else {
        pins = null
        autoPosition = 'session'
      }
    }
    recompute()
  }

  /** Manual layer toggle: takes over immediately and sets the matching pin. */
  function command(type) {
    if (type !== 'toggle' && type !== 'show' && type !== 'hide') return
    if (!prefs.enabled) return
    const pos = currentPosition()
    cancelTimer()
    const target = type === 'toggle' ? (pos === 'video' ? 'session' : 'video') : type
    if (target === 'video') {
      pins = 'video'
    } else {
      pins = 'session'
      autoPosition = 'session'
    }
    recompute()
  }

  function setVisible(next) {
    const value = next !== false
    if (value === visible) return
    visible = value
    recompute()
  }

  function setHealth(patch) {
    let changed = false
    for (const key of Object.keys(patch || {})) {
      if (health[key] !== patch[key]) { changed = true; break }
    }
    if (!changed) return
    health = { ...health, ...patch }
    publish()
  }

  function dispose() {
    cancelTimer()
    listeners.clear()
  }

  function getSnapshot() {
    if (snapshot === null) snapshot = buildSnapshot()
    return snapshot
  }

  function subscribe(fn) {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  recompute()

  return { getSnapshot, subscribe, observe, setSession, setPrefs, command, setVisible, setHealth, dispose }
}
