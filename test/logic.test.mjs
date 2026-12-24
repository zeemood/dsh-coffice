import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  DEFAULT_PREFS, DEBOUNCE_MS, DOUYIN_URL, normalizePrefs, validateCustomUrl, validateProviderLocalUrl, normalizeRuleImportUrl, resolveUrl,
  phaseOfStatus, decide, createEngine, workspaceKeyFor, isToggleShortcut,
  sessionIdFromRowKey, pickAttention, refreshGuestAction, unseenSubmissionIds,
  normalizeCustomRules, normalizeUserRooms, normalizeResources, parseRuleRequires,
  resolveRuleResources, workspaceToStored, workspaceFromStored, exportRoomPack, parseRoomPack,
  RULE_GROUPS, DEFAULT_RULE_GROUPS, ruleGroupEnabled,
} from '../src/logic.js'
import { buildRuleScript, buildShortcutScript, SHORTCUT_TOKEN, GM_MESSAGE_TOKEN } from '../src/scripts.js'
import { parseUserscript, inspectRuleScript, ruleScriptApplies, scriptTiming, buildDocumentStartScript } from '../src/userscripts.js'
import { createRoomRegistry } from '../src/rooms.js'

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
  assert.equal(p.muteRoom, true, '静音伴工室 defaults on')
  assert.equal(normalizePrefs({ ...p, muteRoom: false }).muteRoom, false)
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

test('provider rooms accept only host-supplied loopback navigation metadata', () => {
  const virtual = 'http://hongguo.dsh-coffice.invalid/'
  const live = 'http://127.0.0.1:43117/s/token/'
  assert.equal(validateProviderLocalUrl(live).ok, true)
  assert.equal(validateProviderLocalUrl('http://127.0.0.1.evil.example/').ok, false)
  assert.equal(validateProviderLocalUrl('https://example.com/').ok, false)
  assert.equal(validateProviderLocalUrl('http://user:pass@127.0.0.1/').ok, false)
  const untrusted = normalizeUserRooms([{ id: 'fake', url: 'https://example.com/', localUrl: live }])[0]
  assert.equal(untrusted.localUrl, undefined, 'localUrl without the trusted marker is ignored')
  assert.equal(untrusted.provider, undefined)
  assert.equal(normalizeUserRooms([{ id: 'fake', url: virtual, provider: true, localUrl: 'https://example.com/' }]).length, 0,
    'provider marker cannot smuggle a remote URL')
  const prefs = normalizePrefs({
    enabled: true,
    source: 'hongguo',
    userRooms: [
      { id: 'douyin', label: '抖音', url: 'https://www.douyin.com/' },
      { id: 'hongguo', label: '红果短剧', url: virtual, provider: true, localUrl: live },
    ],
  })
  assert.equal(resolveUrl(prefs), live, 'the guest navigates to the provider live URL')
  const stored = workspaceToStored(prefs)
  assert.deepEqual(stored.rooms.map((room) => room.id), ['douyin'], 'provider rooms are never written as user rooms')
  assert.equal(stored.settings.source, 'hongguo', 'an active provider remains the selected source')
  const restored = workspaceFromStored({
    settings: stored.settings,
    rooms: [...stored.rooms, { ...prefs.userRooms[1], provider: true, localUrl: live }],
  })
  assert.equal(restored.userRooms.find((room) => room.id === 'hongguo').localUrl, live)
  assert.equal(resolveUrl(restored), live)
  assert.equal(workspaceFromStored({
    settings: { ...stored.settings, source: 'hongguo' },
    rooms: stored.rooms,
  }).source, 'douyin', 'an uninstalled provider leaves no dangling active room')
})

test('rule script import links normalize GitHub blob pages and reject non-http schemes', () => {
  assert.deepEqual(normalizeRuleImportUrl(''), { ok: false, error: 'empty' })
  assert.deepEqual(normalizeRuleImportUrl('not a url'), { ok: false, error: 'invalid' })
  assert.deepEqual(normalizeRuleImportUrl('file:///C:/script.user.js'), { ok: false, error: 'protocol' })
  assert.deepEqual(normalizeRuleImportUrl('javascript:alert(1)'), { ok: false, error: 'protocol' })
  assert.equal(normalizeRuleImportUrl('https://example.com/a.user.js#section').url, 'https://example.com/a.user.js')
  assert.equal(
    normalizeRuleImportUrl('https://github.com/acme/rules/blob/main/douyin%20helper.user.js?raw=1').url,
    'https://raw.githubusercontent.com/acme/rules/main/douyin%20helper.user.js',
  )
  assert.equal(normalizeRuleImportUrl('https://raw.githubusercontent.com/acme/rules/main/a.user.js').url, 'https://raw.githubusercontent.com/acme/rules/main/a.user.js')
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

test('rule-driven engine: a submitted message auto-switches for that run, playback is controlled by rules', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.setSession('s1')
  engine.observe({ running: true })
  assert.equal(snap().phase, 'running')
  assert.equal(snap().position, 'session', 'debounced before switching')
  assert.deepEqual(scheduler.pendingMs(), [], 'watching a running session is not a send trigger')
  scheduler.fire()
  assert.equal(snap().position, 'session')
  engine.messageSubmitted()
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
  assert.equal(snap().intent, 'play')
  assert.equal(snap().mode, 'auto-play', 'entering the room manually starts playback')
  engine.command('hide')
  assert.equal(snap().intent, 'play', 'manual layer switch does not override rule playback intent')
  engine.setRulePlayback('pause')
  engine.command('hide')
  assert.equal(snap().position, 'session')
  engine.setRulePlayback('play')
  assert.equal(snap().mode, 'session-play')
  engine.setRulePlayback('play')
  assert.equal(engine.setRulePlayback('pause'), true)
  engine.observe({ running: true })
  engine.messageSubmitted()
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
  engine.messageSubmitted()
  scheduler.fire()
  assert.equal(snap().position, 'session', 'autoSwitch off keeps the session layer')
  engine.dispose()
})

test('rule-driven engine: manual entry plays even when an idle/done task was auto-paused', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.observe({ running: true })
  engine.messageSubmitted()
  scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.setRulePlayback('play')
  engine.observe({ running: false, phase: 'completed' })
  scheduler.fire()
  engine.setRulePlayback('pause') // 收工自动暂停
  assert.equal(snap().position, 'session')
  assert.equal(snap().intent, 'pause')
  engine.command('show')
  assert.equal(snap().position, 'video')
  assert.equal(snap().intent, 'play', 'manual entry must be watchable after 收工自动暂停')
  assert.equal(snap().mode, 'auto-play')
  engine.dispose()
})

test('rule-driven engine: a sent message switches in, a manual return cancels until the next send', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.setSession('s1')
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'session', 'opening an already-running session stays put')
  engine.messageSubmitted()
  scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.command('hide')
  scheduler.fire()
  assert.equal(snap().position, 'session', 'the user can leave the video layer during the run')
  engine.messageSubmitted()
  scheduler.fire()
  assert.equal(snap().position, 'video', 'another sent message may switch in again')
  engine.dispose()
})

test('rule-driven engine: a message trigger belongs to one run and expires on waiting or completion', () => {
  const scheduler = makeScheduler()
  const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
  const snap = () => engine.getSnapshot()
  engine.setSession('s1')
  engine.observe({ running: true })
  engine.messageSubmitted()
  engine.observe({ running: false, pendingInteraction: { id: 'approval-1' } })
  scheduler.fire()
  assert.equal(snap().position, 'session', 'waiting for approval goes back to the session')
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'session', 'continuing after approval is not a new send')
  engine.observe({ running: false })
  engine.messageSubmitted()
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'video')
  engine.observe({ running: false })
  scheduler.fire()
  assert.equal(snap().position, 'session')
  engine.observe({ running: true })
  scheduler.fire()
  assert.equal(snap().position, 'session', 'a later run started externally does not auto-enter')
  engine.dispose()
})

test('pending submission watcher reports only unseen request ids', () => {
  const seen = new Set(['old'])
  const pending = [
    { requestId: 'old' },
    { requestId: 'fresh-1' },
    { requestId: 'fresh-1' },
    { requestId: 'fresh-2' },
    null,
    {},
  ]
  assert.deepEqual(unseenSubmissionIds(seen, pending), ['fresh-1', 'fresh-2'])
  assert.equal(unseenSubmissionIds(new Set(), undefined).length, 0)
  assert.equal(unseenSubmissionIds(new Set(), []).length, 0)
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
  p.autoPlay = false
  p.autoPauseOnDone = false
  p.autoMute = true
  p.keepPlayingInSession = true
  p.muteRoom = false
  const stored = workspaceToStored(p)
  assert.equal(stored.settings.enabled, true)
  assert.equal(stored.settings.autoPlay, false)
  assert.equal(stored.settings.autoPauseOnDone, false)
  assert.equal(stored.settings.autoMute, true)
  assert.equal(stored.settings.keepPlayingInSession, true)
  assert.equal(stored.settings.muteRoom, false)
  assert.equal(stored.rooms.length, 1)
  assert.equal(stored.rooms[0].id, 'douyin')
  assert.equal(stored.rooms[0].rules.working[0].id, 'play')
  assert.ok(stored.rooms[0].resources['resources/actions.js'].includes('noop'))
  assert.equal('userRooms' in stored.settings, false, 'stored settings are not the old localStorage blob')
  const restored = workspaceFromStored(JSON.parse(JSON.stringify(stored)))
  assert.equal(restored.enabled, true)
  assert.equal(restored.sessionOpacity, 0.72)
  assert.equal(restored.source, 'douyin')
  assert.equal(restored.autoPlay, false)
  assert.equal(restored.autoPauseOnDone, false)
  assert.equal(restored.autoMute, true)
  assert.equal(restored.keepPlayingInSession, true)
  assert.equal(restored.muteRoom, false)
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
  const skipAd = readFileSync(fileURLToPath(new URL('../seed/rooms/douyin/resources/douyin-skip-ad.user.js', import.meta.url)), 'utf8')
  const skipLive = readFileSync(fileURLToPath(new URL('../seed/rooms/douyin/resources/douyin-skip-live.user.js', import.meta.url)), 'utf8')
  const seedResources = { 'resources/douyin-actions.js': helper, 'resources/douyin-skip-ad.user.js': skipAd, 'resources/douyin-skip-live.user.js': skipLive }
  for (const [id, label, helperSource] of [['douyin-skip-ad', '跳过广告', skipAd], ['douyin-skip-live', '跳过直播', skipLive]]) {
    const rule = room.rules.basic.find((item) => item.id === id)
    assert.ok(rule && rule.enabled && rule.name === label, 'simplified Douyin rule ships separately and enabled')
    const meta = parseUserscript(helperSource)
    assert.equal(meta.hasHeader, true)
    assert.deepEqual(meta.meta.grants, ['none'], 'simplified skip script needs no privileged GM grants')
    assert.equal(meta.meta.requires.length, 0, 'simplified skip script has no extra dependencies')
    assert.ok(meta.meta.matches.includes('https://www.douyin.com/*'))
    assert.doesNotThrow(() => new Function(helperSource), 'simplified skip script compiles as plain JavaScript')
  }
  assert.equal(room.rules.basic.some((rule) => rule.id === 'douyin-skip-ad-live'), false, 'combined rule is no longer installed')
  const rules = normalizeCustomRules({ douyin: room.rules }).douyin
  assert.equal(rules.working[0].type, 'script')
  assert.ok(rules.basic.some((rule) => rule.source.includes('setAutoContinue')))
  const resolved = resolveRuleResources(rules.working[0].source, seedResources)
  assert.equal(resolved.ok, true)
  assert.ok(resolved.code.includes('function startDouyinPlayback'))
  for (const group of RULE_GROUPS) assert.ok(Array.isArray(rules[group]), group)
  // Every seed script must resolve its helper imports, including after and returnSession hooks.
  for (const rule of RULE_GROUPS.flatMap((group) => rules[group])) {
    if (rule.type !== 'script') continue
    const checked = resolveRuleResources(rule.source, seedResources)
    assert.equal(checked.ok, true, rule.name + ': ' + checked.error)
    if (/startDouyinPlayback|stopDouyinPlayback/.test(rule.source)) {
      assert.ok(checked.code.includes('function startDouyinPlayback'), rule.name)
    }
  }
  const autoPlay = rules.working.find((rule) => rule.id === 'douyin-autoPlay')
  assert.ok(!autoPlay.source.includes('muted: false'), 'autoPlay must not overwrite the mute rule')
  assert.ok(rules.working.find((rule) => rule.id === 'douyin-autoMute').source.includes('muted: true'))
})

test('room registry keeps resource files visible after workspace restore', () => {
  const file = fileURLToPath(new URL('../seed/rooms/douyin/room.json', import.meta.url))
  const room = JSON.parse(readFileSync(file, 'utf8'))
  const helper = readFileSync(fileURLToPath(new URL('../seed/rooms/douyin/resources/douyin-actions.js', import.meta.url)), 'utf8')
  const restored = workspaceFromStored({ settings: { enabled: true }, rooms: [{ ...room, resources: { 'resources/douyin-actions.js': helper } }] })
  const registry = createRoomRegistry()
  registry.register({ ...restored.userRooms[0], builtin: false })
  assert.equal(registry.get('douyin').resources['resources/douyin-actions.js'], helper)
})

test('mute rule and generic play rule are order-independent', () => {
  for (const order of [['play', 'mute'], ['mute', 'play']]) {
    const scheduler = makeScheduler()
    const engine = createEngine({ prefs: seeded(), scheduler, ruleDriven: true })
    engine.observe({ running: true })
    scheduler.fire()
    for (const step of order) {
      if (step === 'mute') engine.setRulePlayback('play', true)
      else engine.setRulePlayback('play', undefined)
    }
    assert.equal(engine.getSnapshot().intent, 'play')
    assert.equal(engine.getSnapshot().muted, true, order.join(' -> '))
    engine.setRulePlayback('pause')
    assert.equal(engine.getSnapshot().muted, null)
    engine.dispose()
  }
})

test('Tampermonkey metadata is parsed, inspected and matched against the current page', () => {
  const source = [
    '// ==UserScript==',
    '// @name        暖场助手',
    '// @version     1.4.0',
    '// @description 控制播放节奏',
    '// @match       https://www.douyin.com/*',
    '// @exclude     https://www.douyin.com/user/*',
    '// @run-at      document-start',
    '// @grant       GM_getValue',
    '// @grant       GM_setValue',
    '// @resource    theme ./resources/theme.css',
    '// @resource    lib https://cdn.test/lib.js',
    '// @require     https://cdn.test/helper.js',
    '// ==/UserScript==',
    'coffice.play()',
  ].join('\n')
  const parsed = parseUserscript(source)
  assert.equal(parsed.hasHeader, true)
  assert.equal(parsed.meta.name, '暖场助手')
  assert.equal(parsed.meta.version, '1.4.0')
  assert.equal(parsed.meta.runAt, 'document-start')
  assert.deepEqual(parsed.meta.grants, ['GM_getValue', 'GM_setValue'])
  assert.equal(parsed.meta.resources.length, 2)
  assert.equal(parsed.meta.requires[0], 'https://cdn.test/helper.js')
  const info = inspectRuleScript(source)
  assert.equal(info.tampermonkey, true)
  assert.equal(info.runAt, 'document-start')
  assert.equal(info.name, '暖场助手')
  assert.ok(info.matches.includes('https://www.douyin.com/*'))
  assert.equal(inspectRuleScript('coffice.pause()').tampermonkey, false)
  assert.equal(ruleScriptApplies(source, 'https://www.douyin.com/?recommend=1'), true)
  assert.equal(ruleScriptApplies(source, 'https://www.douyin.com/user/me'), false, '@exclude removes the page')
  assert.equal(ruleScriptApplies(source, 'https://example.com/'), false, '@match limits the page')
  assert.equal(ruleScriptApplies('coffice.pause()', 'https://example.com/'), true, 'plain scripts are site-agnostic')
  assert.equal(ruleScriptApplies('// ==UserScript==\n// @name X\n// ==/UserScript==\n1', 'https://example.com/'), true, 'no patterns means all pages')
  assert.equal(parseUserscript('// ==UserScript==\n// @name X\n// @require https://x.test/a.js\n// ==/UserScript==\n').meta.runAt, 'document-idle')
})

test('scriptTiming separates true document-start from early fallback and idle rules', () => {
  const header = (runAt) => [
    '// ==UserScript==',
    '// @name Timing',
    '// @match https://www.yuque.com/*',
    `// @run-at ${runAt}`,
    '// ==/UserScript==',
    'globalThis.__timing = true',
  ].join('\n')
  assert.equal(scriptTiming({ source: header('document-start') }), 'document-start')
  assert.equal(scriptTiming({ source: header('document-body') }), 'early')
  assert.equal(scriptTiming({ source: header('document-end') }), 'early')
  assert.equal(scriptTiming({ source: header('document-idle') }), 'idle')
  assert.equal(scriptTiming({ source: 'globalThis.__plain = true' }), 'idle')
  assert.equal(scriptTiming({ source: '// ==UserScript==\n// @name No timing\n// ==/UserScript==\nglobalThis.__plain = true' }), 'idle')
})

test('document-start runtime wrapper gates URL and frame, runs synchronously, and isolates failures', async () => {
  const source = (match, exclude) => [
    '// ==UserScript==',
    '// @name Runtime guard',
    `// @match ${match}`,
    ...(exclude ? [`// @exclude ${exclude}`] : []),
    '// @run-at document-start',
    '// ==/UserScript==',
    'globalThis.__unused = true',
  ].join('\n')
  const meta = parseUserscript(source('https://www.yuque.com/*', 'https://www.yuque.com/private/*')).meta
  const script = buildDocumentStartScript([
    { code: "(globalThis.__runs.push('first'), (() => { throw new Error('first failed') })())", meta },
    { code: "(globalThis.__runs.push('second'), undefined)", meta },
    { code: 'Promise.reject(new Error("later failed"))', meta },
    { code: "globalThis.__runs.push('plain')", meta: parseUserscript('// ==UserScript==\n// @name All pages\n// @run-at document-start\n// ==/UserScript==\nx').meta },
  ])
  assert.equal(typeof script, 'string')
  assert.ok(script.length > 0)
  const run = (href, frame = false) => {
    const warnings = []
    const sandbox = { URL, console: { warn: (...parts) => warnings.push(parts.join(' ')) }, location: { href }, __runs: [] }
    sandbox.window = sandbox
    sandbox.top = frame ? {} : sandbox
    vm.runInNewContext(script, sandbox)
    return { sandbox, warnings }
  }
  const matched = run('https://www.yuque.com/docs/abc')
  assert.deepEqual([...matched.sandbox.__runs], ['first', 'second', 'plain'], 'runs synchronously and a failure does not stop later rules')
  assert.ok(matched.warnings.some((line) => line.includes('first failed')))
  assert.deepEqual([...run('https://example.com/docs').sandbox.__runs], ['plain'], 'only the unrestricted rule applies off-site')
  assert.deepEqual([...run('https://www.yuque.com/private/abc').sandbox.__runs], ['plain'], '@exclude wins for the restricted rule')
  assert.deepEqual([...run('https://www.yuque.com/docs/abc', true).sandbox.__runs], [], 'iframes do not run')
  assert.equal(buildDocumentStartScript([]), '')
  await new Promise((resolve) => setImmediate(resolve))
})

test('GM_* shims read initial values, persist mutations as console payloads and expose resources', async () => {
  const source = [
    '// ==UserScript==',
    '// @name        GM 测试脚本',
    '// @version     2.0',
    '// @run-at      document-idle',
    '// @grant       GM_getValue',
    '// @grant       GM_setValue',
    '// @grant       GM_deleteValue',
    '// @grant       GM_listValues',
    '// @grant       GM_getResourceText',
    '// @grant       GM_getResourceURL',
    '// @resource    theme ./resources/theme.css',
    '// @resource    lib https://cdn.test/lib.js',
    '// ==/UserScript==',
    "const next = GM_getValue('count', 0) + 1;",
    "GM_setValue('count', next);",
    "GM_deleteValue('obsolete');",
    'await GM.setValue("modern", { ok: true });',
    "globalThis.__cofficeGmTest = {",
    '  count: GM_getValue("count", 0), obsolete: GM_getValue("obsolete", "missing"), fallback: GM_getValue("none", "d"),',
    '  keys: GM_listValues().sort(), theme: GM_getResourceText("theme"), lib: GM_getResourceText("lib"),',
    '  dataUrl: GM_getResourceURL("theme").startsWith("data:text/plain;charset=utf-8,"),',
    '  modernValue: await GM.getValue("modern", null), name: GM_info.script.name, runAt: GM_info.script.runAt,',
    '};',
    'return coffice.play({ muted: true });',
  ].join('\n')
  const meta = parseUserscript(source).meta
  const code = buildRuleScript(source, { group: 'basic' }, {
    roomId: 'douyin', ruleId: 'gm-test', meta, gmValues: { count: 1, obsolete: 'x' },
    gmResources: { theme: { content: 'body{color:red}' }, lib: { content: 'window.lib = 1' } },
  })
  const logs = []
  const originalLog = console.log
  console.log = (...parts) => { logs.push(parts.join(' ')) }
  try { await new Function('return (' + code + ')')() } finally { console.log = originalLog }
  const result = globalThis.__cofficeGmTest
  delete globalThis.__cofficeGmTest
  assert.equal(result.count, 2)
  assert.equal(result.obsolete, 'missing')
  assert.equal(result.fallback, 'd')
  assert.deepEqual(result.keys, ['count', 'modern'])
  assert.equal(result.theme, 'body{color:red}')
  assert.equal(result.lib, 'window.lib = 1')
  assert.equal(result.dataUrl, true)
  assert.deepEqual(result.modernValue, { ok: true })
  assert.equal(result.name, 'GM 测试脚本')
  assert.equal(result.runAt, 'document-idle')
  const messages = logs.filter((line) => line.startsWith(GM_MESSAGE_TOKEN)).map((line) => JSON.parse(line.slice(GM_MESSAGE_TOKEN.length)))
  assert.ok(messages.some((m) => m.op === 'set' && m.key === 'count' && m.value === 2 && m.roomId === 'douyin' && m.ruleId === 'gm-test'))
  assert.ok(messages.some((m) => m.op === 'delete' && m.key === 'obsolete'))
  assert.ok(messages.some((m) => m.op === 'set' && m.key === 'modern' && m.value && m.value.ok === true))
  const blocked = JSON.parse(await new Function('return (' + buildRuleScript('return coffice.play()', {}, { roomId: 'x', ruleId: 'y' }) + ')')())
  assert.equal(blocked.ok, true)
})

test('login slot still produces a separate workspace key', () => {
  assert.equal(workspaceKeyFor(''), 'dsh-coffice')
  assert.notEqual(workspaceKeyFor('a'), workspaceKeyFor('b'))
})

test('bundled Hongguo preset is a valid Coffice room pack', () => {
  const preset = readFileSync(new URL('../../dsh-coffice-hongguo/presets/hongguo.room.json', import.meta.url), 'utf8')
  const parsed = parseRoomPack(preset)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.pack.room.id, 'hongguo')
  assert.equal(parsed.pack.room.label, '红果短剧')
  assert.equal(parsed.pack.room.provider, undefined, 'the import preset must not claim a trusted provider marker')
  assert.equal(parsed.pack.room.localUrl, undefined, 'the import preset must not carry a loopback URL')
})

test('sessionIdFromRowKey reads only session rows', () => {
  assert.equal(sessionIdFromRowKey('session:abc-123'), 'abc-123')
  assert.equal(sessionIdFromRowKey('session:session_1'), 'session_1')
  for (const key of [undefined, null, 42, '', 'session:', 'workspace:abc', 'abc']) {
    assert.equal(sessionIdFromRowKey(key), undefined)
  }
})

test('pickAttention reports any session needing attention, preferring pending over failure over unread', () => {
  const running = { running: true, completionUnread: false, completionFailed: false }
  const failed = { running: false, completionUnread: true, completionFailed: true }
  const unread = { running: false, completionUnread: true, completionFailed: false }
  const pending = { running: false, pendingInteraction: { kind: 'approval' }, completionUnread: false, completionFailed: false }
  const current = new Map([['a', failed], ['b', pending], ['c', running], ['d', unread]])
  const withoutPending = new Map([['a', failed], ['c', running], ['d', unread]])

  assert.equal(pickAttention(current, ['c', 'b', 'a', 'd']), 'b')
  assert.equal(pickAttention(current, ['c', 'a', 'd', 'b']), 'b')
  assert.equal(pickAttention(current, ['c', 'a', 'd'], 'b'), 'a', 'failure outranks unread regardless of sidebar order')
  assert.equal(pickAttention(current, ['c', 'd', 'a'], 'b'), 'a', 'priority beats sidebar order')
  assert.equal(pickAttention(withoutPending, ['c', 'd'], 'a'), 'd')
  assert.equal(pickAttention(withoutPending, ['c', 'd', 'a'], 'a'), 'd')
  assert.equal(pickAttention(new Map([['a', failed], ['c', running]]), ['c', 'a'], 'a'), null)
  assert.equal(pickAttention(withoutPending, ['c'], undefined), 'a', 'map entries outside the sidebar still count')
  assert.equal(pickAttention(current, ['c', 'a', 'd'], 'a'), 'b')
})

test('pickAttention excludes the conversation already on screen and survives stale attention flags', () => {
  const running = { running: true }
  const pending = { pendingInteraction: { kind: 'approval' } }
  const unread = { completionUnread: true, completionFailed: false }
  const current = new Map([
    ['running', running],
    ['stale-failure', { completionUnread: false, completionFailed: true }],
    ['resolved-pending', { pendingInteraction: null, completionUnread: false, completionFailed: false }],
    ['invalid', null],
    ['unread', unread],
    ['pending', pending],
  ])

  assert.equal(pickAttention(null, ['pending']), null)
  assert.equal(pickAttention(new Map(), ['pending']), null)
  const quiet = new Map([
    ['running', running],
    ['stale-failure', { completionUnread: false, completionFailed: true }],
    ['resolved-pending', { pendingInteraction: null, completionUnread: false, completionFailed: false }],
    ['invalid', null],
  ])
  assert.equal(pickAttention(quiet, ['running', 'stale-failure', 'resolved-pending', 'invalid']), null)
  assert.equal(pickAttention(current, ['running', 'unread', 'pending'], 'pending'), 'unread')
  assert.equal(pickAttention(current, ['running', 'unread', 'pending'], 'unread'), 'pending')
  assert.equal(pickAttention(current, ['running', 'unread', 'pending'], 'running'), 'pending')
  assert.equal(pickAttention(new Map([['extra', unread]]), ['running']), 'extra')
})

test('refreshGuestAction separates starting, restarting, waiting, and reloading', () => {
  const base = { hasHost: true, hostReady: true, nativeMode: true, nativeState: 'ready', failed: false }
  assert.equal(refreshGuestAction({ ...base, hasHost: false }), 'start')
  assert.equal(refreshGuestAction({ ...base, hostReady: false }), 'restart')
  assert.equal(refreshGuestAction({ ...base, failed: true }), 'restart')
  assert.equal(refreshGuestAction({ ...base, nativeState: 'starting' }), 'wait')
  assert.equal(refreshGuestAction({ ...base, nativeState: 'loading' }), 'wait')
  assert.equal(refreshGuestAction({ ...base, nativeState: 'idle' }), 'wait')
  assert.equal(refreshGuestAction(base), 'reload')
  assert.equal(refreshGuestAction({ ...base, nativeMode: false, hostReady: false }), 'none')
  assert.equal(refreshGuestAction({ ...base, nativeMode: false, failed: true }), 'none')
  assert.equal(refreshGuestAction({ ...base, nativeMode: false, nativeState: 'loading' }), 'reload')
})
