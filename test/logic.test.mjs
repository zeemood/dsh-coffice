import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PREFS, DEBOUNCE_MS, DOUYIN_URL, PREFS_KEY, WORKSPACE_KEY,
  normalizePrefs, validateCustomUrl, resolveUrl, phaseOfStatus, decide,
  loadPrefs, savePrefs, createEngine, normalizeLoginSlot, workspaceKeyFor,
  isToggleShortcut, normalizeRoomRules, normalizeUserscripts,
} from '../src/logic.js'
import { buildPlayScript, buildShortcutScript, SHORTCUT_TOKEN } from '../src/scripts.js'
import {
  CORE_RULE_FIELDS, createCustomRoom, createDouyinRoom, createRoomRegistry,
  getRoomRuleValue, getRoomRuleValues, normalizeRoomRule, resolveRoomScript,
} from '../src/rooms.js'
import {
  buildUserscriptBootstrap, formatUserscriptMatch, generateUserscriptId, GM_MESSAGE_PREFIX,
  gmValuesFor, matchInclude, matchPattern, matchesUserscript, normalizeGmStore,
  parseGmMessage, parseUserscript, USERSCRIPT_HEADER_MISSING, USERSCRIPT_PATTERN_MISSING,
  userscriptTemplate, userscriptsForUrl,
} from '../src/userscripts.js'

function makeScheduler() {
  let next = 0
  const pending = new Map()
  return {
    setTimeout(fn, ms) { const id = ++next; pending.set(id, { fn, ms }); return id },
    clearTimeout(id) { pending.delete(id) },
    pendingCount() { return pending.size },
    pendingMs() { return [...pending.values()].map((p) => p.ms) },
    fire() {
      const items = [...pending.values()]
      pending.clear()
      for (const item of items) item.fn()
    },
  }
}

function setup(overrides = {}, options = {}) {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: overrides, scheduler, ...options })
  const seen = []
  engine.subscribe((snap) => seen.push(snap))
  return { engine, scheduler, seen, snap: () => engine.getSnapshot() }
}

function running(engine) {
  engine.setSession('s1')
  engine.observe({ running: true, pendingInteraction: null })
  return engine.getSnapshot()
}

test('defaults, normalization and corrupt values', () => {
  assert.deepEqual(normalizePrefs({}), DEFAULT_PREFS)
  assert.equal(DEFAULT_PREFS.enabled, true)
  assert.equal(DEFAULT_PREFS.autoSwitch, true)
  assert.equal(DEFAULT_PREFS.autoPlay, true)
  assert.equal(DEFAULT_PREFS.autoPauseOnDone, true)
  assert.equal(DEFAULT_PREFS.autoMute, false)
  assert.equal(DEFAULT_PREFS.keepPlayingInSession, false)
  assert.equal(DEFAULT_PREFS.dnd, false)
  assert.equal(DEFAULT_PREFS.source, 'douyin')
  assert.equal(DEFAULT_PREFS.sessionOpacity, 0.85)

  const normalized = normalizePrefs({ enabled: 'no', autoSwitch: 0, autoPauseOnDone: false, dnd: true, source: 'custom', customUrl: '  https://x.test/a  ', sessionOpacity: 0.1, extra: 'drop me' })
  assert.equal(normalized.enabled, true, 'non-boolean keeps default')
  assert.equal(normalized.autoSwitch, true)
  assert.equal(normalized.autoPauseOnDone, false)
  assert.equal(normalized.dnd, true)
  assert.equal(normalized.source, 'custom')
  assert.equal(normalized.customUrl, 'https://x.test/a')
  assert.equal(normalized.sessionOpacity, 0.3, 'opacity clamps to minimum')
  assert.equal('extra' in normalized, false)
  assert.equal(normalizePrefs({ sessionOpacity: 5 }).sessionOpacity, 1)
  assert.equal(normalizePrefs({ sessionOpacity: 'oops' }).sessionOpacity, 0.85)
  assert.equal(normalizePrefs({ source: 'youtube' }).source, 'youtube', 'registered room ids stay selectable')
  assert.equal(normalizePrefs({ source: 'Not A Room!' }).source, 'douyin', 'malformed room id falls back')
  assert.equal(normalizePrefs({ keepPlayingInSession: true }).keepPlayingInSession, true)
  assert.equal(normalizePrefs(null).enabled, true)
})

test('validateCustomUrl and resolveUrl', () => {
  assert.equal(validateCustomUrl('').ok, false)
  assert.equal(validateCustomUrl('not a url').ok, false)
  assert.equal(validateCustomUrl('ftp://example.com').ok, false)
  assert.equal(validateCustomUrl('http://localhost:3000').ok, false)
  assert.equal(validateCustomUrl('http://127.0.0.1').ok, false)
  assert.equal(validateCustomUrl('https://www.douyin.com/?recommend=1').ok, true)
  assert.equal(validateCustomUrl('https://example.com/video').ok, true)
  assert.equal(resolveUrl(normalizePrefs({})), DOUYIN_URL)
  assert.equal(resolveUrl(normalizePrefs({ source: 'custom', customUrl: 'https://example.com/v' })), 'https://example.com/v')
  assert.equal(resolveUrl(normalizePrefs({ source: 'custom', customUrl: 'javascript:alert(1)' })), null)
  assert.equal(resolveUrl(normalizePrefs({ source: 'custom', customUrl: '' })), null)
  assert.equal(validateCustomUrl('javascript:alert(1)').error, 'protocol')
  assert.equal(validateCustomUrl('').error, 'empty')
})

test('phaseOfStatus classifies statuses', () => {
  assert.equal(phaseOfStatus(undefined), 'idle')
  assert.equal(phaseOfStatus(null), 'idle')
  assert.equal(phaseOfStatus({}), 'idle')
  assert.equal(phaseOfStatus({ running: true }), 'running')
  assert.equal(phaseOfStatus({ running: false }), 'idle')
  assert.equal(phaseOfStatus({ running: true, pendingInteraction: { id: 'approval-1' } }), 'waiting')
  assert.equal(phaseOfStatus({ running: false, pendingInteraction: { id: 'question' } }), 'waiting')
  assert.equal(phaseOfStatus({ running: true, pendingInteraction: null }), 'running')
})

test('decide() decision table', () => {
  const prefs = normalizePrefs({})
  assert.equal(decide({ prefs, phase: 'running', position: 'session' }).position, 'session')
  assert.equal(decide({ prefs, phase: 'running', position: 'video' }).intent, 'play')
  assert.equal(decide({ prefs: { ...prefs, enabled: false }, phase: 'running', position: 'video' }).mode, 'off')
  assert.equal(decide({ prefs, phase: 'running', position: 'video', visible: false }).intent, 'pause')
  assert.equal(decide({ prefs, phase: 'done', position: 'video' }).intent, 'play', 'committed position is kept during debounce')
  assert.equal(decide({ prefs, phase: 'idle', position: 'session' }).intent, 'pause')
  assert.equal(decide({ prefs, phase: 'waiting', position: 'session' }).intent, 'pause')
  assert.equal(decide({ prefs: { ...prefs, autoPlay: false }, phase: 'running', position: 'video' }).intent, 'none')
  assert.equal(decide({ prefs: { ...prefs, autoMute: true }, phase: 'running', position: 'video' }).muted, true)
  assert.equal(decide({ prefs, phase: 'idle', position: 'video', pins: 'video' }).mode, 'manual-play')
  assert.equal(decide({ prefs, phase: 'done', position: 'session', pins: null, autoPauseOnDone: false }).mode, 'below-paused')
  assert.equal(decide({ prefs: { ...prefs, autoPauseOnDone: false }, phase: 'done', position: 'session' }).mode, 'afterglow')
  assert.equal(decide({ prefs: { ...prefs, autoPauseOnDone: false }, phase: 'done', position: 'session' }).muted, true)
  assert.equal(decide({ prefs: { ...prefs, autoPauseOnDone: false, dnd: true }, phase: 'done', position: 'session' }).mode, 'below-paused')
  assert.equal(decide({ prefs: { ...prefs, autoPauseOnDone: false, autoSwitch: false }, phase: 'done', position: 'session' }).mode, 'below-paused')
  assert.equal(decide({ prefs: { ...prefs, autoPlay: false }, phase: 'idle', position: 'video' }).intent, 'none')
})

test('A (default): running raises the video layer after debounce, finish lowers it and pauses', () => {
  const { engine, scheduler, snap } = setup()
  assert.equal(snap().position, 'session')
  assert.equal(snap().phase, 'idle')
  engine.setSession('s1')
  engine.observe({ running: true })
  let s = snap()
  assert.equal(s.phase, 'running')
  assert.equal(s.position, 'session', 'not raised before the debounce')
  assert.deepEqual(scheduler.pendingMs(), [DEBOUNCE_MS])
  assert.equal(s.intent, 'pause')
  scheduler.fire()
  s = snap()
  assert.equal(s.position, 'video')
  assert.equal(s.intent, 'play')
  assert.equal(s.mode, 'auto-play')
  assert.equal(s.muted, false)

  engine.observe({ running: false })
  s = snap()
  assert.equal(s.phase, 'done')
  assert.equal(s.position, 'video', 'finish is debounced too')
  assert.equal(scheduler.pendingCount(), 1)
  scheduler.fire()
  s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.intent, 'pause')
  assert.equal(s.mode, 'below-paused')
  assert.equal(scheduler.pendingCount(), 0)
})

test('pending approval/question lowers the layer and pauses; resumed running raises it again', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.observe({ running: true, pendingInteraction: { id: 'approval' } })
  assert.equal(snap().phase, 'waiting')
  assert.equal(snap().position, 'video', 'debounced while the overlay is still up')
  scheduler.fire()
  assert.equal(snap().position, 'session')
  assert.equal(snap().intent, 'pause')
  // Resuming via a pending interaction clears: waiting -> running is a continuation.
  engine.observe({ running: true, pendingInteraction: null })
  assert.equal(snap().phase, 'running')
  scheduler.fire()
  assert.equal(snap().position, 'video')
  assert.equal(snap().intent, 'play')
})

test('completionFailed is treated as error and also lowers/pauses', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  engine.observe({ running: false, completionFailed: true })
  assert.equal(snap().phase, 'error')
  scheduler.fire()
  assert.equal(snap().position, 'session')
  assert.equal(snap().intent, 'pause')
})

test('B (autoPauseOnDone off): session layer returns, video keeps playing muted below', () => {
  const { engine, scheduler, snap } = setup({ autoPauseOnDone: false })
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.observe({ running: false })
  assert.equal(snap().phase, 'done')
  scheduler.fire()
  let s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.mode, 'afterglow')
  assert.equal(s.intent, 'play')
  assert.equal(s.muted, true)
  assert.equal(s.prefs.autoPauseOnDone, false)

  engine.setPrefs({ autoPauseOnDone: true })
  s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.mode, 'below-paused')
  assert.equal(s.intent, 'pause')
})

test('manual toggle wins over automation; a new running interval clears the session pin', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.command('toggle')
  assert.equal(snap().position, 'session')
  assert.equal(snap().pins, 'session')
  assert.equal(snap().intent, 'pause')
  // While pinned to the session layer, going waiting/running does not schedule any switch.
  engine.observe({ running: true, pendingInteraction: { id: 'question' } })
  scheduler.fire()
  assert.equal(snap().position, 'session')
  engine.observe({ running: false })
  assert.equal(snap().phase, 'done')
  assert.equal(snap().pins, 'session')
  // Next distinct running interval releases the manual pin.
  engine.observe({ running: true })
  assert.equal(snap().pins, null)
  scheduler.fire()
  assert.equal(snap().position, 'video')
})

test('keepPlayingInSession: manual session switch keeps playing while running and pauses for waiting/done/error', () => {
  const { engine, scheduler, snap } = setup({ keepPlayingInSession: true, autoMute: true })
  running(engine); scheduler.fire()
  engine.command('toggle')
  let s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.pins, 'session')
  assert.equal(s.mode, 'session-play')
  assert.equal(s.intent, 'play')
  assert.equal(s.muted, true, 'follows the autoMute preference')

  engine.observe({ running: true, pendingInteraction: { id: 'question' } })
  s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.mode, 'below-paused')
  assert.equal(s.intent, 'pause', 'waiting still pauses even under a manual session pin')

  engine.observe({ running: true, pendingInteraction: null })
  s = snap()
  assert.equal(s.mode, 'session-play')
  assert.equal(s.intent, 'play', 'continuing the same run resumes underneath the session layer')

  engine.observe({ running: false })
  s = snap()
  assert.equal(s.phase, 'done')
  assert.equal(s.mode, 'below-paused')
  assert.equal(s.intent, 'pause', 'completion pauses unless the separate afterglow option is on')

  engine.observe({ running: true })
  s = snap()
  assert.equal(s.pins, null)
  scheduler.fire()
  s = snap()
  assert.equal(s.position, 'video', 'the next run returns to automatic switching')
  assert.equal(s.mode, 'auto-play')
})

test('keepPlayingInSession only applies to a manual session pin while running', () => {
  const prefs = normalizePrefs({ keepPlayingInSession: true, autoMute: false })
  let d = decide({ prefs, phase: 'running', position: 'session', pins: 'session' })
  assert.equal(d.mode, 'session-play')
  assert.equal(d.intent, 'play')
  assert.equal(d.muted, false)
  assert.equal(decide({ prefs, phase: 'running', position: 'session', pins: null }).intent, 'pause')
  assert.equal(decide({ prefs, phase: 'idle', position: 'session', pins: 'session' }).intent, 'pause')
  assert.equal(decide({ prefs, phase: 'done', position: 'session', pins: 'session' }).intent, 'pause')
  assert.equal(decide({ prefs, phase: 'error', position: 'session', pins: 'session' }).intent, 'pause')
  assert.equal(decide({ prefs: { ...prefs, dnd: true }, phase: 'running', position: 'session', pins: 'session' }).intent, 'play')
  assert.equal(decide({ prefs, phase: 'running', position: 'session', pins: 'session', visible: false }).mode, 'hidden')

  const { engine, scheduler, snap } = setup({ keepPlayingInSession: true })
  running(engine); scheduler.fire()
  engine.command('toggle')
  assert.equal(snap().intent, 'play')
  engine.setPrefs({ keepPlayingInSession: false })
  assert.equal(snap().position, 'session')
  assert.equal(snap().intent, 'pause')
  assert.equal(snap().mode, 'below-paused')
})

test('completion is governed by autoPauseOnDone even after a manual return to the session layer', () => {
  const keep = normalizePrefs({ keepPlayingInSession: true })
  let d = decide({ prefs: keep, phase: 'done', position: 'session', pins: 'session' })
  assert.equal(d.mode, 'below-paused')
  assert.equal(d.intent, 'pause', 'A pauses at completion')

  const keepAndB = normalizePrefs({ keepPlayingInSession: true, autoPauseOnDone: false })
  d = decide({ prefs: keepAndB, phase: 'done', position: 'session', pins: 'session' })
  assert.equal(d.mode, 'afterglow')
  assert.equal(d.intent, 'play', 'B applies to the completion moment despite the manual pin')
  assert.equal(d.muted, true)
  assert.equal('keepPlayingInSession' in d, false)

  const bOnly = normalizePrefs({ autoPauseOnDone: false })
  d = decide({ prefs: bOnly, phase: 'done', position: 'session', pins: 'session' })
  assert.equal(d.mode, 'afterglow', 'B also applies when the user manually returned with keep-playing off')

  for (const overrides of [{ dnd: true }, { autoSwitch: false }]) {
    d = decide({ prefs: normalizePrefs({ keepPlayingInSession: true, autoPauseOnDone: false, ...overrides }), phase: 'done', position: 'session', pins: 'session' })
    assert.equal(d.mode, 'below-paused', 'DND / auto-switch-off still block the automatic B afterglow')
  }
})

test('manual return with keepPlayingInSession on: A pauses when done, B continues muted and is cleared by the next run', () => {
  const { engine, scheduler, snap } = setup({ keepPlayingInSession: true, autoMute: true, autoPauseOnDone: false })
  running(engine); scheduler.fire()
  engine.command('toggle')
  let s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.mode, 'session-play')
  assert.equal(s.intent, 'play')
  assert.equal(s.muted, true)
  engine.observe({ running: false })
  s = snap()
  assert.equal(s.phase, 'done')
  assert.equal(s.position, 'session')
  assert.equal(s.mode, 'afterglow')
  assert.equal(s.intent, 'play')
  assert.equal(s.muted, true)
  assert.equal(s.pins, 'session', 'the manual layer pin still survives completion')
  engine.observe({ running: true })
  s = snap()
  assert.equal(s.pins, null)
  scheduler.fire()
  s = snap()
  assert.equal(s.position, 'video')
  assert.equal(s.mode, 'auto-play')
})

test('manual show during idle/done pins the video layer on top and plays', () => {
  const { engine, scheduler, snap } = setup({ autoMute: true })
  engine.setSession('s1')
  engine.command('toggle')
  let s = snap()
  assert.equal(s.position, 'video')
  assert.equal(s.pins, 'video')
  assert.equal(s.mode, 'manual-play')
  assert.equal(s.intent, 'play')
  assert.equal(s.muted, true)
  engine.observe({ running: false })
  assert.equal(snap().position, 'video', 'video pin is sticky through completion')
  assert.equal(scheduler.pendingCount(), 0)
  engine.command('hide')
  s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.pins, 'session')
  assert.equal(s.intent, 'pause')
})

test('autoSwitch off never raises automatically; autoPlay off raises but never plays', () => {
  let h = setup({ autoSwitch: false })
  running(h.engine)
  assert.equal(h.scheduler.pendingCount(), 0)
  assert.equal(h.snap().position, 'session')

  h = setup({ autoPlay: false })
  running(h.engine); h.scheduler.fire()
  assert.equal(h.snap().position, 'video')
  assert.equal(h.snap().mode, 'auto-play')
  assert.equal(h.snap().intent, 'none')
  assert.equal(h.snap().muted, null)

  const m = setup({ autoMute: true })
  running(m.engine); m.scheduler.fire()
  assert.equal(m.snap().intent, 'play')
  assert.equal(m.snap().muted, true)
})

test('do-not-disturb blocks both auto raise and afterglow', () => {
  const { engine, scheduler, snap } = setup({ dnd: true, autoPauseOnDone: false })
  running(engine)
  assert.equal(scheduler.pendingCount(), 0)
  engine.observe({ running: false })
  scheduler.fire()
  assert.equal(snap().position, 'session')
  assert.equal(snap().mode, 'below-paused')
  assert.equal(snap().intent, 'pause')
})

test('hidden window pauses; visible window resumes the same layer/intent', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().intent, 'play')
  engine.setVisible(false)
  assert.equal(snap().mode, 'hidden')
  assert.equal(snap().position, 'video')
  assert.equal(snap().intent, 'pause')
  engine.setVisible(true)
  assert.equal(snap().mode, 'auto-play')
  assert.equal(snap().intent, 'play')
})

test('leaving / switching conversations resets pins and lowers the video layer', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  // Switch to another (idle) conversation: stays on video only until debounce settles.
  engine.setSession('s2')
  assert.equal(snap().sessionId, 's2')
  assert.equal(snap().position, 'video')
  scheduler.fire()
  assert.equal(snap().position, 'session')
  assert.equal(snap().phase, 'idle')
  // Manual video pin is dropped when the viewed conversation goes away.
  engine.command('toggle')
  assert.equal(snap().position, 'video')
  engine.setSession(undefined)
  assert.equal(snap().sessionId, undefined)
  assert.equal(snap().position, 'session')
  assert.equal(snap().intent, 'pause')
})

test('disabling returns to the session layer at once; enabling does not raise while idle', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.setPrefs({ enabled: false })
  let s = snap()
  assert.equal(s.enabled, false)
  assert.equal(s.position, 'session')
  assert.equal(s.intent, 'pause')
  assert.equal(s.mode, 'off')
  engine.setPrefs({ enabled: true })
  s = snap()
  assert.equal(s.enabled, true)
  assert.equal(s.position, 'session')
  assert.equal(scheduledPending(scheduler), 1, 'was running: right after re-enable the auto target is debounced')
  scheduler.fire()
  s = snap()
  assert.equal(s.position, 'video')
})

function scheduledPending(scheduler) { return scheduler.pendingCount() }

test('prefs persistence tolerates missing/corrupt storage', () => {
  const data = new Map()
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, v) }
  assert.deepEqual(loadPrefs(storage), DEFAULT_PREFS)
  savePrefs(storage, { ...DEFAULT_PREFS, autoPauseOnDone: false, sessionOpacity: 0.5, extra: 1 })
  assert.equal(JSON.parse(data.get(PREFS_KEY)).autoPauseOnDone, false)
  assert.equal(JSON.parse(data.get(PREFS_KEY)).sessionOpacity, 0.5)
  assert.equal('extra' in JSON.parse(data.get(PREFS_KEY)), false)
  assert.equal(loadPrefs(storage).autoPauseOnDone, false)
  data.set(PREFS_KEY, '{broken json')
  assert.deepEqual(loadPrefs(storage), DEFAULT_PREFS)
  assert.deepEqual(loadPrefs(null), DEFAULT_PREFS)
  const throwing = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.deepEqual(loadPrefs(throwing), DEFAULT_PREFS)
  assert.doesNotThrow(() => savePrefs(throwing, DEFAULT_PREFS))
})

test('login slots select independent workspace identities', () => {
  assert.equal(normalizeLoginSlot('abc-123'), 'abc-123')
  assert.equal(normalizeLoginSlot(' bad slot '), '')
  assert.equal(normalizeLoginSlot(12), '')
  assert.equal(workspaceKeyFor(''), WORKSPACE_KEY)
  assert.equal(workspaceKeyFor('bad/slot'), WORKSPACE_KEY)
  assert.equal(workspaceKeyFor('abc-123'), WORKSPACE_KEY + ':login:abc-123')
  assert.notEqual(workspaceKeyFor('one'), workspaceKeyFor('two'))
})

test('a manual session pin during running survives completion and is cleared by the next new run', () => {
  const { engine, scheduler, snap } = setup()
  running(engine); scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.command('hide')
  let s = snap()
  assert.equal(s.position, 'session')
  assert.equal(s.pins, 'session')
  assert.equal(s.intent, 'pause')
  engine.observe({ running: false })
  assert.equal(snap().position, 'session')
  engine.observe({ running: true })
  s = snap()
  assert.equal(s.pins, null)
  scheduler.fire()
  assert.equal(snap().position, 'video')
})

test('Ctrl+Alt+D is recognized for host keydown events', () => {
  // Host page KeyboardEvent shape.
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: 'KeyD', ctrlKey: true, altKey: true }), true)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'D', code: 'KeyD', ctrlKey: true, altKey: true }), true)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: '', ctrlKey: true, altKey: true }), true)
  // Must not fire for key up, auto-repeat, plain D, or a different chord.
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: 'KeyD', ctrlKey: true, altKey: true, repeat: true }), false)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: 'KeyD' }), false)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: 'KeyD', ctrlKey: true }), false)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'd', code: 'KeyD', altKey: true }), false)
  assert.equal(isToggleShortcut({ type: 'keydown', key: 'e', code: 'KeyE', ctrlKey: true, altKey: true }), false)
  assert.equal(isToggleShortcut({ type: 'keyup', key: 'd', code: 'KeyD', ctrlKey: true, altKey: true }), false)
  assert.equal(isToggleShortcut(null), false)
  assert.equal(isToggleShortcut(undefined), false)
})

test('guest shortcut script forwards Ctrl+Alt+D to the host once per press and blocks page handlers', () => {
  const window = new EventTarget()
  const seen = []
  const hostConsole = { log(message) { seen.push(message) } }
  const run = new Function('window', 'console', buildShortcutScript(SHORTCUT_TOKEN))
  run(window, hostConsole)
  assert.equal(window.__dshWorkBackdropShortcutInstalled, true)
  run(window, hostConsole) // re-install after dom-ready + did-finish-load must not add a second listener
  let pageSaw = 0
  window.addEventListener('keydown', () => { pageSaw += 1 })
  const press = (props) => {
    const ev = new Event('keydown', { cancelable: true })
    Object.assign(ev, props)
    window.dispatchEvent(ev)
    return ev
  }
  const ev = press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true, repeat: false })
  assert.deepEqual(seen, [SHORTCUT_TOKEN])
  assert.equal(ev.defaultPrevented, true)
  assert.equal(pageSaw, 0, 'page bubble listeners must not run for the shortcut')
  press({ key: 'D', code: 'KeyD', ctrlKey: true, altKey: true, repeat: true })
  press({ key: 'e', code: 'KeyE', ctrlKey: true, altKey: true, repeat: false })
  press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: false, repeat: false })
  assert.deepEqual(seen, [SHORTCUT_TOKEN], 'repeats / other chords do nothing')
})

test('prefs normalize extensible room rules and userscript records', () => {
  assert.deepEqual(normalizeRoomRules(null), {})
  assert.deepEqual(normalizeRoomRules([]), {})
  const rules = normalizeRoomRules({
    douyin: { autoContinue: false, bad: { nested: true }, long: 'x'.repeat(4500) },
    'Bad Room': { a: true },
    other: { n: 2, s: 'ok' },
  })
  assert.equal(rules.douyin.autoContinue, false)
  assert.equal('bad' in rules.douyin, false)
  assert.equal(rules.douyin.long.length, 4000)
  assert.equal(rules['Bad Room'], undefined)
  assert.deepEqual(rules.other, { n: 2, s: 'ok' })

  const scripts = normalizeUserscripts([
    { id: 'a1', enabled: false, source: 'first' },
    { id: 'a1', enabled: true, source: 'duplicate' },
    { id: 'bad id', source: 'nope' },
    { id: 'b2', source: 'second' },
    { id: 'c3', enabled: true },
  ])
  assert.deepEqual(scripts, [
    { id: 'a1', enabled: false, source: 'first' },
    { id: 'b2', enabled: true, source: 'second' },
  ])
  const saved = normalizePrefs({ roomRules: { douyin: { autoContinue: false } }, userscripts: scripts })
  assert.equal(saved.roomRules.douyin.autoContinue, false)
  assert.deepEqual(saved.userscripts, scripts)
  assert.deepEqual(normalizePrefs({}).roomRules, {})
  assert.deepEqual(normalizePrefs({}).userscripts, [])
})

test('room registry: builtins, external rooms, declarative rules and script hooks', () => {
  const registry = createRoomRegistry({ validateUrl: validateCustomUrl })
  const douyin = createDouyinRoom({ douyinUrl: DOUYIN_URL, buildPlayScript, pauseScript: 'window.pause()' })
  const custom = createCustomRoom({ validateUrl: validateCustomUrl, buildPlayScript, pauseScript: 'window.pause()' })
  registry.register(douyin)
  registry.register(custom)
  assert.equal(CORE_RULE_FIELDS.length, 7)
  assert.equal(CORE_RULE_FIELDS[0].type, 'toggle')
  assert.equal(registry.list().length, 2)
  assert.equal(registry.resolveUrl(normalizePrefs({})), DOUYIN_URL)
  assert.equal(registry.resolveUrl(normalizePrefs({ source: 'custom', customUrl: 'https://example.com/v' })), 'https://example.com/v')
  assert.equal(registry.resolveUrl(normalizePrefs({ source: 'custom', customUrl: 'javascript:alert(1)' })), null)
  assert.equal(registry.resolveUrl(normalizePrefs({ source: 'missing-room' })), null)

  const autoContinue = douyin.rules[0]
  assert.equal(autoContinue.key, 'autoContinue')
  assert.equal(getRoomRuleValue(douyin, undefined, autoContinue), true)
  assert.equal(getRoomRuleValue(douyin, { autoContinue: false }, autoContinue), false)
  assert.deepEqual(getRoomRuleValues(douyin, { autoContinue: false }), { autoContinue: false })
  const autoOff = resolveRoomScript(douyin, 'play', { muted: false, rules: { autoContinue: false } })
  const autoOn = resolveRoomScript(douyin, 'play', { muted: false, rules: { autoContinue: true } })
  assert.match(autoOff, /false && auto && sw/)
  assert.match(autoOn, /true && auto && sw/)
  assert.equal(resolveRoomScript(douyin, 'pause', {}), 'window.pause()')
  assert.equal(resolveRoomScript(custom, 'play', { muted: true, rules: {} }).includes('false && auto && sw'), true)
  assert.equal(resolveRoomScript(douyin, 'missing', {}), null)
  const throws = { scripts: { play() { throw new Error('boom') } } }
  assert.equal(resolveRoomScript(throws, 'play', {}), null)

  const select = normalizeRoomRule({ key: 'mode', type: 'select', label: '模式', options: ['a', { value: 'b', label: 'B' }], default: 'b' })
  assert.deepEqual(select.options, [{ value: 'a', label: 'a' }, { value: 'b', label: 'B' }])
  assert.equal(getRoomRuleValue({ rules: [select] }, { mode: 'a' }, select), 'a')
  assert.equal(getRoomRuleValue({ rules: [select] }, { mode: 'zzz' }, select), 'b')
  const number = normalizeRoomRule({ key: 'n', type: 'number', min: 0, max: 5, step: 0.5, default: 9 })
  assert.equal(getRoomRuleValue({ rules: [number] }, { n: 99 }, number), 5)
  assert.equal(getRoomRuleValue({ rules: [number] }, { n: 'x' }, number), 5)
  assert.equal(getRoomRuleValue({ rules: [number] }, { n: 2 }, number), 2)

  let changes = 0
  const off = registry.subscribe(() => { changes += 1 })
  const remove = registry.register({
    id: 'moyu', label: '摸鱼页', desc: 'third party room', url: 'https://example.com/fish',
    rules: [
      { key: 'autoContinue', type: 'toggle', default: false, label: '自动连播' },
      { key: 'mode', type: 'select', label: '模式', options: ['quiet', 'loud'], default: 'quiet' },
      { key: 'note', type: 'text', label: '备注', default: '' },
    ],
    scripts: { play: 'startPlay()', onEnter: (context) => '// ' + context.roomId },
  })
  const moyu = registry.get('moyu')
  assert.equal(moyu.builtin, false)
  assert.equal(moyu.label, '摸鱼页')
  assert.equal(moyu.rules.length, 3)
  assert.deepEqual(getRoomRuleValues(moyu, { mode: 'loud', note: 'hi' }), { autoContinue: false, mode: 'loud', note: 'hi' })
  assert.equal(resolveRoomScript(moyu, 'onEnter', { roomId: 'moyu' }), '// moyu')
  assert.equal(registry.resolveUrl(normalizePrefs({ source: 'moyu' })), 'https://example.com/fish')
  assert.equal(changes, 1)
  off()
  assert.throws(() => registry.register({ id: 'douyin', label: 'fake', url: 'https://evil.test/' }), /built-in/)
  assert.throws(() => registry.register({ id: 'evil', label: 'x', url: 'javascript:alert(1)' }), /invalid room url/)
  assert.equal(registry.unregister('douyin'), false)
  assert.equal(registry.unregister('moyu'), true)
  assert.equal(registry.get('moyu'), null)
  assert.equal(changes, 1)
  remove()
})

test('engine resolves URLs through the injected room resolver', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({
    prefs: { source: 'moyu' }, scheduler, visible: true,
    resolveRoomUrl: (prefs) => prefs.source === 'moyu' ? 'https://example.com/fish' : null,
  })
  assert.equal(engine.getSnapshot().url, 'https://example.com/fish')
})

test('userscript metadata parsing and matching', () => {
  const source = [
    '// ==UserScript==',
    '// @name         Demo Script',
    '// @namespace    local',
    '// @version      1.2.3',
    '// @description  useful helpers',
    '// @match        https://www.douyin.com/*',
    '// @include      /^https:\\/\\/example\\.test\\/user\\//',
    '// @exclude      https://www.douyin.com/live/*',
    '// @run-at       document-idle',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    '// ==/UserScript==',
    "console.log('hi')",
  ].join('\n')
  const parsed = parseUserscript(source)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.meta.name, 'Demo Script')
  assert.equal(parsed.meta.version, '1.2.3')
  assert.deepEqual(parsed.meta.matches, ['https://www.douyin.com/*'])
  assert.deepEqual(parsed.meta.includes, ['/^https:\\/\\/example\\.test\\/user\\//'])
  assert.deepEqual(parsed.meta.excludes, ['https://www.douyin.com/live/*'])
  assert.equal(parsed.meta.runAt, 'document-idle')
  assert.deepEqual(parsed.meta.grants, ['GM_getValue', 'GM_setValue'])
  assert.equal(parseUserscript('console.log(1)').error, USERSCRIPT_HEADER_MISSING)
  const noPattern = parseUserscript('// ==UserScript==\r\n// @name X\r\n// ==/UserScript==\r\n')
  assert.equal(noPattern.ok, false)
  assert.equal(noPattern.error, USERSCRIPT_PATTERN_MISSING)
  assert.equal(noPattern.meta.name, 'X')

  assert.equal(matchPattern('<all_urls>', 'https://example.com/x'), true)
  assert.equal(matchPattern('<all_urls>', 'file:///C:/x'), true)
  assert.equal(matchPattern('<all_urls>', 'javascript:alert(1)'), false)
  assert.equal(matchInclude('/^https:\\/\\/example\\.test\\/user\\//', 'https://example.test/user/7'), true)
  assert.equal(matchInclude('*://*.example.test/*', 'https://a.example.test/path'), true)
  assert.equal(matchInclude('*://*.example.test/*', 'https://example.org/path'), false)

  const meta = parsed.meta
  assert.equal(matchesUserscript(meta, 'https://www.douyin.com/?x=1'), true)
  assert.equal(matchesUserscript(meta, 'https://www.douyin.com/live/123'), false)
  assert.equal(matchesUserscript(meta, 'https://example.test/user/7'), true)
  assert.equal(matchesUserscript(meta, 'https://example.test/other'), false)
  assert.equal(matchesUserscript({ matches: [], includes: [] }, 'https://www.douyin.com/'), false)

  const records = [
    { id: 'us-1', enabled: true, source },
    { id: 'us-2', enabled: false, source },
    { id: 'us-3', enabled: true, source: '// ==UserScript==\n// @name No match\n// ==/UserScript==\n' },
  ]
  const hits = userscriptsForUrl(records, 'https://www.douyin.com/?x=1')
  assert.deepEqual(hits.map((h) => h.record.id), ['us-1'])
  assert.equal(formatUserscriptMatch(meta), 'https://www.douyin.com/* , /^https:\\/\\/example\\.test\\/user\\//')
  assert.equal(formatUserscriptMatch({ matches: ['a', 'b', 'c'], includes: [] }), 'a , b …')
  assert.match(generateUserscriptId(), /^us-[a-z0-9]+-[a-z0-9]+$/)
  const template = userscriptTemplate('https://www.douyin.com/user/self')
  const templateParsed = parseUserscript(template)
  assert.equal(templateParsed.ok, true)
  assert.deepEqual(templateParsed.meta.matches, ['https://www.douyin.com/*'])
})

test('userscript GM bootstrap runs source and emits host messages', async () => {
  const vm = await import('node:vm')
  const logs = []
  const sandbox = {
    console: { log(...args) { logs.push(args.map(String).join(' ')) }, warn(...args) { logs.push('WARN ' + args.map(String).join(' ')) } },
    document: { createElement() { return { textContent: '' } }, head: { appendChild() {} } },
  }
  sandbox.window = sandbox
  const record = {
    id: 'us-test',
    source: [
      "GM_setValue('n', GM_getValue('n', 0) + 1)",
      "GM_setValue('obj', { a: 1 })",
      "GM_log('from-user-script')",
      'console.log("unsafe", typeof unsafeWindow, GM_info.script.name)',
    ].join('\n'),
  }
  const meta = parseUserscript('// ==UserScript==\n// @name GM Test\n// @match *://*/*\n// ==/UserScript==\n' + record.source).meta
  const code = buildUserscriptBootstrap({ record, meta, values: { n: 4 }, token: 'tok-1' })
  assert.doesNotThrow(() => new vm.Script(code))
  vm.runInNewContext(code, sandbox)

  assert.equal(sandbox.GM_getValue('n'), 5)
  assert.equal(sandbox.GM_getValue('missing', 'fallback'), 'fallback')
  assert.deepEqual(Array.from(sandbox.GM_listValues()).sort(), ['n', 'obj'])
  assert.ok(logs.includes('from-user-script'))
  assert.ok(logs.some((l) => l === 'unsafe object GM Test'))
  const messages = logs.filter((l) => l.startsWith(GM_MESSAGE_PREFIX + 'tok-1|')).map((l) => parseGmMessage(l, 'tok-1'))
  assert.ok(messages.length >= 2)
  const nMsg = messages.find((m) => m && m.key === 'n')
  assert.deepEqual(nMsg, { scriptId: 'us-test', op: 'set', key: 'n', value: 5 })
  const objMsg = messages.find((m) => m && m.key === 'obj')
  assert.deepEqual(objMsg.value, { a: 1 })
  assert.equal(parseGmMessage('__dsh_work_lounge_gm__wrong|{}', 'tok-1'), null)
  assert.equal(parseGmMessage('not json', 'tok-1'), null)
  assert.equal(parseGmMessage(GM_MESSAGE_PREFIX + 'tok-1|{bad', 'tok-1'), null)
  sandbox.GM_deleteValue('obj')
  assert.equal(sandbox.GM_listValues().includes('obj'), false)

  const store = normalizeGmStore({ 'us-test': { n: 5, obj: { a: 1 } }, 'bad id': { x: 1 }, other: 'x' })
  assert.deepEqual(Object.keys(store), ['us-test'])
  assert.deepEqual(gmValuesFor(store, 'us-test'), { n: 5, obj: { a: 1 } })
  assert.deepEqual(gmValuesFor(normalizeGmStore({ a: { nested: { ok: true }, n: 1 } }), 'a'), { nested: { ok: true }, n: 1 })
})
