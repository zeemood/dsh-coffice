import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_PREFS, DEBOUNCE_MS, DOUYIN_URL, normalizePrefs, validateCustomUrl, resolveUrl,
  phaseOfStatus, decide, createEngine, workspaceKeyFor, isToggleShortcut,
  normalizeCustomRules, normalizeUserRooms, normalizeResources, parseRuleRequires,
  resolveRuleResources, workspaceToStored, workspaceFromStored, exportRoomPack, parseRoomPack,
  RULE_GROUPS, DEFAULT_RULE_GROUPS, ruleGroupEnabled,
} from '../src/logic.js'
import { buildRuleScript, buildShortcutScript, SHORTCUT_TOKEN } from '../src/scripts.js'

function makeScheduler() {
  let next = 0
  const pending = new Map()
  return {
    setTimeout(fn, ms) { const id = ++next; pending.set(id, { fn, ms }); return id },
    clearTimeout(id) { pending.delete(id) },
    pendingCount() { return pending.size },
    pendingMs() { return [...pending.values()].map((p) => p.ms) },
    fire() { const items = [...pending.values()]; pending.clear(); for (const item of items) item.fn() },
  }
}

const ROOM = { id: 'douyin', label: '抖音', url: DOUYIN_URL, ruleGroups: { ...DEFAULT_RULE_GROUPS } }
const seeded = () => normalizePrefs({ enabled: true, source: 'douyin', userRooms: [ROOM] })

test('defaults: no rooms in memory means the master switch cannot be enabled', () => {
  assert.equal(DEFAULT_PREFS.enabled, false)
  assert.equal(DEFAULT_PREFS.source, '')
  assert.deepEqual(normalizePrefs({}).userRooms, [])
  assert.equal(normalizePrefs({ enabled: true }).enabled, false, 'no room files → switch stays off')
  assert.equal(normalizePrefs({ enabled: true, source: 'douyin' }).source, '')
  const p = seeded()
  assert.equal(p.enabled, true)
  assert.equal(p.source, 'douyin')
  assert.equal(p.sessionOpacity, 0.85)
  assert.equal(normalizePrefs({ ...p, sessionOpacity: 0.1 }).sessionOpacity, 0.3)
  const bad = normalizePrefs({ enabled: true, source: 'ghost', userRooms: [ROOM] })
  assert.equal(bad.source, 'douyin', 'invalid active room falls back to the first saved room')
})

test('URL validation and resolution only use user room files', () => {
  assert.equal(validateCustomUrl('').ok, false)
  assert.equal(validateCustomUrl('not a url').ok, false)
  assert.equal(validateCustomUrl('ftp://example.com').ok, false)
  assert.equal(validateCustomUrl('http://localhost:3000').ok, false)
  assert.equal(validateCustomUrl('http://127.0.0.1').ok, false)
  assert.equal(validateCustomUrl('https://example.com/video').ok, true)
  assert.equal(resolveUrl(normalizePrefs({})), null, 'no hard-coded Douyin fallback')
  assert.equal(resolveUrl(normalizePrefs({ source: 'douyin' })), null)
  const p = normalizePrefs({ source: 'demo', userRooms: [{ id: 'demo', label: 'Demo', url: 'https://example.com/v' }] })
  assert.equal(resolveUrl(p), 'https://example.com/v')
  assert.equal(resolveUrl(normalizePrefs({ source: 'custom', customUrl: 'https://example.com/v' })), null)
})

test('phase and shortcut helpers', () => {
  assert.equal(phaseOfStatus(undefined), 'idle')
  assert.equal(phaseOfStatus({ running: true }), 'running')
  assert.equal(phaseOfStatus({ running: false, pendingInteraction: { id: 'q' } }), 'waiting')
  assert.equal(phaseOfStatus({ running: false }), 'idle')
  assert.equal(isToggleShortcut({ type: 'keydown', ctrlKey: true, altKey: true, code: 'KeyD' }), true)
  assert.equal(isToggleShortcut({ type: 'keydown', ctrlKey: true, altKey: false, code: 'KeyD' }), false)
  const guest = buildShortcutScript('tok-1')
  assert.ok(guest.includes('tok-1') && guest.includes('KeyD') && guest.includes('ctrlKey'))
})

test('rule-driven engine: layer auto-switches on running, playback is controlled by rules', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.setSession('s1')
  engine.observe({ running: true })
  assert.equal(snap().phase, 'running')
  assert.equal(snap().position, 'session', 'debounced before switching')
  assert.deepEqual(scheduler.pendingMs(), [DEBOUNCE_MS])
  assert.equal(snap().intent, 'pause', 'no rule has requested play yet')
  scheduler.fire()
  assert.equal(snap().position, 'video')
  assert.equal(snap().intent, 'pause')
  assert.equal(engine.setRulePlayback('play', true), true)
  assert.equal(snap().intent, 'play')
  assert.equal(snap().muted, true)
  assert.equal(snap().mode, 'auto-play')
  engine.setVisible(false)
  assert.equal(snap().mode, 'hidden')
  assert.equal(snap().intent, 'pause')
  engine.setVisible(true)
  assert.equal(snap().intent, 'play', 'rule intent is preserved while hidden')
  engine.observe({ running: false })
  scheduler.fire()
  assert.equal(snap().position, 'session')
  assert.equal(snap().mode, 'session-play')
  engine.setRulePlayback('pause')
  assert.equal(snap().mode, 'below-paused')
  assert.equal(snap().intent, 'pause')
  engine.dispose()
})

test('rule-driven engine: manual pins, sessions and disabling', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.command('show')
  assert.equal(snap().position, 'video')
  assert.equal(snap().mode, 'manual-play')
  assert.equal(snap().intent, 'play')
  engine.command('hide')
  assert.equal(snap().position, 'session')
  engine.setRulePlayback('play')
  assert.equal(snap().mode, 'session-play')
  engine.setRulePlayback('play')
  assert.equal(engine.setRulePlayback('pause'), true)
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'video')
  assert.equal(snap().intent, 'pause')
  engine.setPrefs({ enabled: false })
  assert.equal(snap().mode, 'off')
  assert.equal(snap().position, 'session')
  engine.setPrefs({ enabled: true })
  engine.setPrefs({ autoSwitch: false })
  engine.setSession('s2')
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'session', 'autoSwitch off keeps the session layer')
  engine.dispose()
})

test('legacy decision table still has safe behaviour when ruleDriven is false', () => {
  const p = { ...seeded(), autoMute: false }
  assert.equal(decide({ prefs: p, phase: 'running', position: 'video' }).mode, 'auto-play')
  assert.equal(decide({ prefs: { ...p, enabled: false }, phase: 'running', position: 'video' }).mode, 'off')
  assert.equal(decide({ prefs: p, phase: 'running', position: 'video', visible: false }).intent, 'pause')
  assert.equal(decide({ prefs: p, phase: 'idle', position: 'video', pins: 'video' }).mode, 'manual-play')
})

test('resource files and @require imports', () => {
  assert.equal(normalizeResources({ 'resources/a.js': 'x', 'a.js': 'no', '../x': 'no' })['resources/a.js'], 'x')
  assert.equal(Object.keys(normalizeResources({ 'a.js': 'no', 'resources/../x': 'no' })).length, 0)
  const source = '// @require ./resources/actions.js\n// @require ./resources/lib/util.js\nreturn coffice.play({ muted: true })'
  assert.deepEqual(parseRuleRequires(source), ['./resources/actions.js', './resources/lib/util.js'])
  const r = resolveRuleResources(source, { 'resources/actions.js': 'const a = 1', 'resources/lib/util.js': 'const b = 2' })
  assert.equal(r.ok, true)
  assert.ok(r.code.indexOf('const a = 1') >= 0 && r.code.indexOf('const b = 2') >= 0)
  assert.equal(resolveRuleResources('// @require ./resources/missing.js', {}).ok, false)
  assert.equal(resolveRuleResources('// @require https://x.test/a.js', {}).error, 'require-remote-missing:https://x.test/a.js')
  assert.equal(resolveRuleResources('// @require ftp://x.test/a.js', {}).error, 'require-url')
  const remote = resolveRuleResources('// @require https://cdn.test/lib.js\nreturn coffice.play()', {}, { 'https://cdn.test/lib.js': 'function helper() { return 1 }' })
  assert.equal(remote.ok, true)
  assert.ok(remote.code.indexOf('function helper()') >= 0 && remote.code.indexOf('function helper()') < remote.code.indexOf('return coffice.play()'))
  const mixed = resolveRuleResources('// @require ./resources/a.js\n// @require https://cdn.test/lib.js\nreturn 1', { 'resources/a.js': 'const a = 1' }, { 'https://cdn.test/lib.js': 'const b = 2' })
  assert.equal(mixed.ok, true)
  assert.ok(mixed.code.indexOf('const a = 1') >= 0 && mixed.code.indexOf('const b = 2') > mixed.code.indexOf('const a = 1'))
  const code = buildRuleScript('return coffice.play({ muted: true }).autoContinue')
  assert.ok(code.includes('coffice') && code.includes('setAutoContinue'))
})

test('rule wrapper applies coffice effects in an async guest context', async () => {
  const code = buildRuleScript('coffice.setAutoContinue(true); coffice.context = undefined; return coffice.play({ muted: true })', { group: 'working' })
  const result = JSON.parse(await new Function('return (' + code + ')')())
  assert.equal(result.ok, true)
  assert.equal(result.effects.intent, 'play')
  assert.equal(result.effects.muted, true)
  assert.equal(result.effects.autoContinue, true)
})

test('custom rules cover all five categories and stay isolated per room', () => {
  assert.deepEqual(RULE_GROUPS, ['working', 'after', 'returnSession', 'basic', 'switchOn'])
  assert.deepEqual({ ...DEFAULT_RULE_GROUPS }, { working: true, after: true, returnSession: true, basic: true, switchOn: true })
  const raw = { demo: {
    working: [{ id: 'w1', type: 'script', name: 'Play', source: 'return coffice.play()' }],
    after: [{ id: 'a1', type: 'script', name: 'Pause', source: 'return coffice.pause()' }],
    returnSession: [{ id: 'r1', type: 'script', name: 'Continue', source: 'return coffice.play()' }],
    basic: [{ id: 'b1', type: 'script', name: 'Theme', source: 'document.body.dataset.x="1"', enabled: false }],
    switchOn: [{ id: 's1', type: 'command', name: 'Echo', command: 'echo hello', service: true }],
  } }
  const rules = normalizeCustomRules(raw)
  assert.equal(rules.demo.switchOn[0].command, 'echo hello')
  assert.equal(rules.demo.switchOn[0].service, true)
  assert.equal(rules.demo.basic[0].enabled, false)
  assert.equal(normalizeCustomRules({ demo: { working: [{ id: 'bad', type: 'command', command: 'a\nb' }] } }).demo, undefined)
})

test('profile workspace round-trips settings, rooms, rules and resources (no localStorage involved)', () => {
  const p = seeded()
  p.customRules = normalizeCustomRules({ douyin: {
    working: [{ id: 'play', type: 'script', name: '开工自动开演', source: '// @require ./resources/actions.js\nreturn coffice.play({ muted: false })' }],
    after: [{ id: 'pause', type: 'script', name: '收工自动暂停', source: 'return coffice.pause()' }],
    switchOn: [{ id: 'hello', type: 'command', name: 'Hello', command: 'echo hi' }],
  } })
  p.userRooms[0].ruleGroups = { ...p.userRooms[0].ruleGroups, after: false }
  p.userRooms[0].resources = normalizeResources({ 'resources/actions.js': 'async function noop() { return coffice.play({ muted: true }) }' })
  p.sessionOpacity = 0.72
  const stored = workspaceToStored(p)
  assert.equal(stored.settings.enabled, true)
  assert.equal(stored.rooms.length, 1)
  assert.equal(stored.rooms[0].id, 'douyin')
  assert.equal(stored.rooms[0].rules.working[0].id, 'play')
  assert.ok(stored.rooms[0].resources['resources/actions.js'].includes('noop'))
  assert.equal('userRooms' in stored.settings, false, 'stored settings are not the old localStorage blob')
  const restored = workspaceFromStored(JSON.parse(JSON.stringify(stored)))
  assert.equal(restored.enabled, true)
  assert.equal(restored.sessionOpacity, 0.72)
  assert.equal(restored.source, 'douyin')
  assert.equal(ruleGroupEnabled(restored, 'after'), false)
  assert.equal(restored.userRooms[0].resources['resources/actions.js'].includes('noop'), true)
  assert.equal(restored.customRules.douyin.switchOn[0].command, 'echo hi')
  assert.equal(resolveRuleResources(restored.customRules.douyin.working[0].source, restored.userRooms[0].resources).ok, true)
  const off = workspaceToStored({ ...p, enabled: true, userRooms: [] })
  assert.equal(off.settings.enabled, false)
  assert.equal(off.settings.source, '')
})

test('room export/import pack is data-only and keeps rules + resources', () => {
  const p = seeded()
  p.userRooms[0].resources = normalizeResources({ 'resources/a.js': 'const x = 1' })
  p.customRules = normalizeCustomRules({ douyin: { switchOn: [{ id: 's', type: 'script', name: 'S', source: '// @require ./resources/a.js\nreturn coffice.play()' }] } })
  const pack = exportRoomPack(p, 'douyin')
  assert.equal(pack.format, 'dsh-coffice.room.v1')
  assert.equal(pack.room.resources['resources/a.js'], 'const x = 1')
  assert.equal(pack.rules.switchOn[0].id, 's')
  const parsed = parseRoomPack(pack)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.pack.room.id, 'douyin')
  assert.equal(parsed.pack.room.resources['resources/a.js'], 'const x = 1')
  assert.equal(parsed.pack.rules.switchOn[0].id, 's', 'export preserves the selected category')
  assert.equal(parseRoomPack({ format: 'dsh-coffice.room.v1', id: 'bad', label: 'X', url: 'http://127.0.0.1' }).ok, false)
})

test('shipped Douyin example is ordinary seed data and its rules are editable scripts + resources', () => {
  const file = fileURLToPath(new URL('../seed/rooms/douyin/room.json', import.meta.url))
  const room = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(room.id, 'douyin')
  assert.equal(room.url, DOUYIN_URL)
  const actionFile = fileURLToPath(new URL('../seed/rooms/douyin/resources/douyin-actions.js', import.meta.url))
  assert.equal(existsSync(actionFile), true)
  const helper = readFileSync(actionFile, 'utf8')
  assert.ok(helper.includes('coffice.setAutoContinue'))
  const rules = normalizeCustomRules({ douyin: room.rules }).douyin
  assert.equal(rules.working[0].type, 'script')
  assert.ok(rules.basic.some((rule) => rule.source.includes('setAutoContinue')))
  const resolved = resolveRuleResources(rules.working[0].source, { 'resources/douyin-actions.js': helper })
  assert.equal(resolved.ok, true)
  assert.ok(resolved.code.includes('function startDouyinPlayback'))
  for (const group of RULE_GROUPS) assert.ok(Array.isArray(rules[group]), group)
})

test('login slot still produces a separate workspace key', () => {
  assert.equal(workspaceKeyFor(''), 'dsh-coffice')
  assert.notEqual(workspaceKeyFor('a'), workspaceKeyFor('b'))
})
