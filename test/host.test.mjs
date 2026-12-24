import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  apply,
  validateRemoteResourceUrl,
  wrapNativeEvalScript,
  nativeLine,
  NATIVE_EVAL_PREFIX,
  NATIVE_EVAL_DEFERRED,
} from '../src/host.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SEED = path.resolve(HERE, '..', 'seed')
const PREFIX = '/dsh-coffice'

function mount(t, profileDir, extra = {}) {
  const root = profileDir || fs.mkdtempSync(path.join(os.tmpdir(), 'coffice-host-'))
  if (!profileDir) t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let handler = null
  const ctx = {
    inject(names, callback) {
      if (!names.includes('webServer')) return
      callback({
        effect(run) { run() },
        webServer: { register(entry) { handler = entry.handler; return () => {} } },
      })
    },
  }
  apply(ctx, { profileDir: root, seedDir: SEED, ...extra })
  assert.equal(typeof handler, 'function')
  async function request(method, pathname, body, contentType = 'application/json', extraHeaders = {}) {
    const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const req = Readable.from(payload)
    req.method = method
    req.url = pathname
    req.headers = { ...extraHeaders }
    if (contentType) req.headers['content-type'] = contentType
    const res = {
      status: 0, text: '',
      writeHead(status) { this.status = status },
      end(text) { this.text = text ?? '' },
    }
    await handler(req, res)
    let json = null
    try { json = JSON.parse(res.text) } catch (error) { /* leave null */ }
    return { status: res.status, body: json, text: res.text }
  }
  return { root, stateDir: path.join(root, '.dsh-coffice'), request }
}

test('first GET /state copies the seed exactly once and creates profile .dsh-coffice', async (t) => {
  const h = mount(t)
  const first = await h.request('GET', PREFIX + '/state')
  assert.equal(first.status, 200)
  assert.equal(first.body.ok, true)
  assert.equal(first.body.settings.enabled, false)
  assert.equal(first.body.rooms.length, 1)
  assert.equal(first.body.rooms[0].id, 'douyin')
  assert.ok(first.body.rooms[0].rules.working[0].source.includes('startDouyinPlayback'))
  assert.ok(first.body.rooms[0].resources['resources/douyin-actions.js'].includes('function startDouyinPlayback'))
  const settingsFile = path.join(h.stateDir, 'settings.json')
  const roomFile = path.join(h.stateDir, 'rooms', 'douyin', 'room.json')
  const resourceFile = path.join(h.stateDir, 'rooms', 'douyin', 'resources', 'douyin-actions.js')
  assert.ok(fs.existsSync(settingsFile) && fs.existsSync(roomFile) && fs.existsSync(resourceFile))
  const rawSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  assert.equal(rawSettings.format, 'dsh-coffice.settings.v1')
  assert.equal('userRooms' in rawSettings, false)
  // Editing the seeded files is normal: a later read returns the edited data, not the seed.
  const edited = first.body
  edited.rooms[0].label = '我的抖音'
  edited.settings.enabled = true
  const saved = await h.request('POST', PREFIX + '/state', edited)
  assert.equal(saved.status, 200)
  assert.equal(saved.body.ok, true)
  const again = await h.request('GET', PREFIX + '/state')
  assert.equal(again.body.rooms[0].label, '我的抖音')
  assert.equal(again.body.settings.enabled, true)
  assert.equal(JSON.parse(fs.readFileSync(roomFile, 'utf8')).label, '我的抖音')
})

test('host-issued provider rooms survive state saves without writing loopback links to disk', async (t) => {
  const key = Symbol.for('dsh-coffice.room-providers.v1')
  const previous = globalThis[key]
  const live = 'http://127.0.0.1:43117/s/token/'
  globalThis[key] = [
    ...(Array.isArray(previous) ? previous.filter((entry) => entry?.id !== 'hongguo') : []),
    { id: 'hongguo', label: '红果短剧', desc: '测试房间', url: 'http://hongguo.dsh-coffice.invalid/', getLiveUrl: () => live },
  ]
  t.after(() => {
    if (previous === undefined) delete globalThis[key]
    else globalThis[key] = previous
  })
  const h = mount(t)
  const state = (await h.request('GET', PREFIX + '/state')).body
  const room = state.rooms.find((item) => item.id === 'hongguo')
  assert.equal(room.provider, true)
  assert.equal(room.localUrl, live)
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.stateDir, 'rooms', 'douyin', 'room.json'), 'utf8')).provider, undefined)
  // A provider id must keep its selection even though no room directory is written for it.
  state.settings.enabled = true
  state.settings.source = 'hongguo'
  const saved = await h.request('POST', PREFIX + '/state', state)
  assert.equal(saved.status, 200)
  assert.equal(saved.body.settings.source, 'hongguo')
  assert.equal(saved.body.settings.enabled, true)
  assert.equal(saved.body.rooms.find((item) => item.id === 'hongguo').localUrl, live)
  assert.equal(fs.existsSync(path.join(h.stateDir, 'rooms', 'hongguo')), false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.stateDir, 'settings.json'), 'utf8')).source, 'hongguo')

  // A hand-written room.json can look like a provider, but the host must never treat it as one.
  const forgedDir = path.join(h.stateDir, 'rooms', 'hongguo')
  fs.mkdirSync(forgedDir, { recursive: true })
  fs.writeFileSync(path.join(forgedDir, 'room.json'), JSON.stringify({
    format: 'dsh-coffice.room.v2', id: 'hongguo', label: '伪造房间',
    url: 'https://example.com/', provider: true, localUrl: live,
  }), 'utf8')
  const overridden = (await h.request('GET', PREFIX + '/state')).body.rooms.find((item) => item.id === 'hongguo')
  assert.equal(overridden.label, '红果短剧', 'the live provider overrides a same-id disk room')
  assert.equal(overridden.localUrl, live)
  globalThis[key] = globalThis[key].filter((entry) => entry.id !== 'hongguo')
  const uninstalled = (await h.request('GET', PREFIX + '/state')).body.rooms.find((item) => item.id === 'hongguo')
  assert.equal(uninstalled.label, '伪造房间')
  assert.equal(uninstalled.provider, undefined)
  assert.equal(uninstalled.localUrl, undefined)
  assert.equal(uninstalled.url, 'https://example.com/')
})

test('the global switch drives optional provider services before the state response is sent', async (t) => {
  const key = Symbol.for('dsh-coffice.room-providers.v1')
  const previous = globalThis[key]
  const live = 'http://127.0.0.1:43117/s/token/'
  const calls = []
  let active = true
  globalThis[key] = [
    ...(Array.isArray(previous) ? previous.filter((entry) => entry?.id !== 'hongguo') : []),
    {
      id: 'hongguo', label: '红果短剧', desc: '测试房间', url: 'http://hongguo.dsh-coffice.invalid/',
      // A stopped provider may keep its last URL so the room stays visible while Coffice is off.
      getLiveUrl: () => live,
      async setActive(next) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        calls.push(next)
        active = next
      },
    },
  ]
  t.after(() => {
    if (previous === undefined) delete globalThis[key]
    else globalThis[key] = previous
  })
  const h = mount(t)

  const first = await h.request('GET', PREFIX + '/state')
  assert.equal(first.status, 200)
  assert.deepEqual(calls, [false], 'a default-off profile pauses the provider on its first read')
  assert.equal(active, false)
  assert.equal(first.body.rooms.find((room) => room.id === 'hongguo').localUrl, live)

  first.body.settings.enabled = true
  first.body.settings.source = 'hongguo'
  const on = await h.request('POST', PREFIX + '/state', first.body)
  assert.equal(on.status, 200)
  assert.deepEqual(calls, [false, true])
  assert.equal(active, true)
  assert.equal(on.body.settings.enabled, true)
  assert.equal(on.body.settings.source, 'hongguo')
  assert.equal(on.body.rooms.find((room) => room.id === 'hongguo').localUrl, live)

  on.body.settings.enabled = false
  const off = await h.request('POST', PREFIX + '/state', on.body)
  assert.equal(off.status, 200)
  assert.deepEqual(calls, [false, true, false])
  assert.equal(active, false)
  assert.equal(off.body.settings.enabled, false)

  // Rapid changes are serialized, so the final provider state matches the last write.
  const enabling = h.request('POST', PREFIX + '/state', { ...off.body, settings: { ...off.body.settings, enabled: true } })
  const disabling = h.request('POST', PREFIX + '/state', off.body)
  await Promise.all([enabling, disabling])
  assert.deepEqual(calls.slice(-2), [true, false])
  assert.equal(active, false)
})

test('mutating endpoints require JSON content-type; state survives a host re-apply', async (t) => {
  const h = mount(t)
  const state = (await h.request('GET', PREFIX + '/state')).body
  const forbidden = await h.request('POST', PREFIX + '/state', state, 'text/plain')
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.body.ok, false)
  const badMethod = await h.request('PUT', PREFIX + '/state', state)
  assert.equal(badMethod.status, 405)
  state.settings.enabled = true
  state.settings.sessionOpacity = 0.61
  state.settings.muteRoom = false
  state.settings.autoPlay = false
  state.settings.autoPauseOnDone = false
  state.settings.keepPlayingInSession = true
  const saved = await h.request('POST', PREFIX + '/state', state)
  assert.equal(saved.status, 200)
  const settings = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'settings.json'), 'utf8'))
  assert.equal(settings.enabled, true)
  assert.equal(settings.sessionOpacity, 0.61)
  assert.equal(settings.muteRoom, false)
  assert.equal(settings.autoPlay, false)
  assert.equal(settings.autoPauseOnDone, false)
  assert.equal(settings.keepPlayingInSession, true)
  // Simulate DSH hot reload: same profile, a fresh registration.
  const h2 = mount(t, h.root)
  const reread = await h2.request('GET', PREFIX + '/state')
  assert.equal(reread.body.settings.sessionOpacity, 0.61)
  assert.equal(reread.body.settings.muteRoom, false)
  assert.equal(reread.body.settings.autoPlay, false)
  assert.equal(reread.body.settings.autoPauseOnDone, false)
  assert.equal(reread.body.settings.keepPlayingInSession, true)
  assert.equal(reread.body.rooms[0].id, 'douyin')
})

test('room export and import are ZIP archives containing room.json plus resource files', async (t) => {
  const h = mount(t)
  const state = (await h.request('GET', PREFIX + '/state')).body
  const room = { ...state.rooms[0], id: 'lunch', label: '午休', rules: { ...state.rooms[0].rules } }
  const exported = await h.request('POST', PREFIX + '/room/export', { id: 'lunch', room })
  assert.equal(exported.status, 200)
  assert.equal(exported.body.ok, true)
  assert.ok(exported.body.filename.endsWith('.zip'))
  const bytes = Buffer.from(exported.body.archive, 'base64')
  assert.equal(bytes[0], 0x50)
  assert.equal(bytes[1], 0x4b, 'zip magic')
  const imported = await h.request('POST', PREFIX + '/room/import', { archive: exported.body.archive })
  assert.equal(imported.status, 200)
  assert.equal(imported.body.ok, true)
  assert.equal(imported.body.room.id, 'lunch')
  assert.equal(imported.body.room.label, '午休')
  assert.equal(imported.body.room.rules.working[0].id, 'douyin-autoPlay')
  assert.ok(imported.body.room.resources['resources/douyin-actions.js'].includes('startDouyinPlayback'))
  const bad = await h.request('POST', PREFIX + '/room/import', { archive: 'not-base64!!!' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.ok, false)
})

test('command endpoint validates input and stop-all clears tracked tasks', async (t) => {
  const h = mount(t)
  const bad = await h.request('POST', PREFIX + '/command', { id: 'x', command: 'echo hi\necho second' })
  assert.equal(bad.status, 400)
  const started = await h.request('POST', PREFIX + '/command', { id: 'test:wait', command: 'node -e "setTimeout(() => {}, 3000)"', service: false })
  assert.equal(started.status, 200)
  assert.equal(started.body.ok, true)
  const status = await h.request('GET', PREFIX + '/status')
  assert.equal(status.status, 200)
  assert.ok(status.body.tasks.some((task) => task.id === 'test:wait'))
  const stopped = await h.request('POST', PREFIX + '/stop-all', {})
  assert.equal(stopped.status, 200)
  let live = []
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    live = (await h.request('GET', PREFIX + '/status')).body.tasks.filter((task) => task.running)
    if (live.length === 0) break
  }
  assert.deepEqual(live, [], 'stop-all terminates every task it started')
})

test('the Host localizes error responses from Accept-Language', async (t) => {
  const h = mount(t)
  const payload = { url: 'http://127.0.0.1/steal.js' }
  const english = await h.request('POST', PREFIX + '/resource/fetch', payload, 'application/json', { 'accept-language': 'en-US' })
  assert.equal(english.status, 400)
  assert.equal(english.body.error, 'Local and private-network addresses are not allowed')
  const chinese = await h.request('POST', PREFIX + '/resource/fetch', payload, 'application/json', { 'accept-language': 'zh-CN' })
  assert.equal(chinese.status, 400)
  assert.equal(chinese.body.error, '不允许从本机或内网地址加载资源')
  const missing = await h.request('POST', PREFIX + '/room/export', { id: 'missing' }, 'application/json', { 'accept-language': 'en' })
  assert.equal(missing.status, 404)
  assert.equal(missing.body.error, 'Coffice not found')
})

test('remote @require resources are fetched by the Host, cached in the profile and never use guest CORS', async (t) => {
  assert.equal(validateRemoteResourceUrl('https://cdn.test/lib.js').ok, true)
  assert.equal(validateRemoteResourceUrl('http://127.0.0.1/a.js').ok, false)
  assert.equal(validateRemoteResourceUrl('http://192.168.1.5/a.js').ok, false)
  assert.equal(validateRemoteResourceUrl('http://localhost/a.js').ok, false)
  assert.equal(validateRemoteResourceUrl('file:///C:/a.js').ok, false)
  let calls = 0
  const fetcher = async (url) => {
    calls += 1
    assert.equal(url, 'https://cdn.test/lib.js')
    return new Response('window.remoteHelper = () => 42', { status: 200, headers: { 'content-type': 'application/javascript' } })
  }
  const h = mount(t, null, { fetcher })
  const first = await h.request('POST', PREFIX + '/resource/fetch', { url: 'https://cdn.test/lib.js' })
  assert.equal(first.status, 200)
  assert.equal(first.body.ok, true)
  assert.equal(first.body.content, 'window.remoteHelper = () => 42')
  assert.equal(first.body.cached, false)
  assert.equal(calls, 1)
  const second = await h.request('POST', PREFIX + '/resource/fetch', { url: 'https://cdn.test/lib.js' })
  assert.equal(second.body.ok, true)
  assert.equal(second.body.cached, true)
  assert.equal(calls, 1, 'fresh cache avoids downloading on every rule trigger')
  const cacheFiles = fs.readdirSync(path.join(h.stateDir, '.cache', 'remote-resources'))
  assert.ok(cacheFiles.some((name) => name.endsWith('.js')) && cacheFiles.some((name) => name.endsWith('.json')))
  const rejected = await h.request('POST', PREFIX + '/resource/fetch', { url: 'http://127.0.0.1/steal.js' })
  assert.equal(rejected.status, 400)
  assert.equal(rejected.body.ok, false)
  assert.equal(calls, 1, 'private addresses are rejected before any network call')
})

test('GM storage is persisted per room/rule under profile .dsh-coffice/gm, with validation and room cleanup', async (t) => {
  const h = mount(t)
  await h.request('GET', PREFIX + '/state')
  const empty = await h.request('POST', PREFIX + '/gm/read', { roomId: 'douyin', ruleId: 'gm-test' })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body.values, {})
  const set = await h.request('POST', PREFIX + '/gm/write', { roomId: 'douyin', ruleId: 'gm-test', op: 'set', key: 'count', value: { n: 2 } })
  assert.equal(set.status, 200)
  assert.equal(set.body.ok, true)
  assert.deepEqual(set.body.values, { count: { n: 2 } })
  const file = path.join(h.stateDir, 'gm', 'douyin', 'gm-test.json')
  assert.ok(fs.existsSync(file))
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { count: { n: 2 } })
  // A second rule in the same room must have an independent value file.
  await h.request('POST', PREFIX + '/gm/write', { roomId: 'douyin', ruleId: 'other', op: 'set', key: 'count', value: 99 })
  const reread = await h.request('POST', PREFIX + '/gm/read', { roomId: 'douyin', ruleId: 'gm-test' })
  assert.deepEqual(reread.body.values, { count: { n: 2 } })
  const removed = await h.request('POST', PREFIX + '/gm/write', { roomId: 'douyin', ruleId: 'gm-test', op: 'delete', key: 'count' })
  assert.deepEqual(removed.body.values, {})
  assert.equal(fs.existsSync(file), false, 'empty GM store removes its file')
  for (const bad of [
    { roomId: '../x', ruleId: 'gm-test', op: 'set', key: 'k', value: 1 },
    { roomId: 'douyin', ruleId: '../gm-test', op: 'set', key: 'k', value: 1 },
    { roomId: 'douyin', ruleId: 'gm-test', op: 'clear', key: 'k' },
    { roomId: 'douyin', ruleId: 'gm-test', op: 'set', key: '', value: 1 },
    { roomId: 'douyin', ruleId: 'gm-test', op: 'set', key: 'k'.repeat(201), value: 1 },
    { roomId: 'douyin', ruleId: 'gm-test', op: 'set', key: 'k', value: 'x'.repeat(100001) },
  ]) {
    const response = await h.request('POST', PREFIX + '/gm/write', bad)
    assert.equal(response.status, 400, JSON.stringify(bad).slice(0, 80))
    assert.equal(response.body.ok, false)
  }
  // Removing the room with a normal state save also removes all of its GM files.
  const state = (await h.request('GET', PREFIX + '/state')).body
  const removedRoom = await h.request('POST', PREFIX + '/state', { ...state, rooms: [] })
  assert.equal(removedRoom.status, 200)
  assert.equal(fs.existsSync(path.join(h.stateDir, 'gm', 'douyin')), false)
})

test('native eval waits for a promise returned by guest code', async () => {
  const posted = []
  const context = vm.createContext({
    window: { chrome: { webview: { postMessage(message) { posted.push(message) } } } },
    Promise, JSON, String, Error, setTimeout, clearTimeout,
  })
  const script = `(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return JSON.stringify({ ok: true, effects: { autoContinue: true } });
  })()`
  const immediate = vm.runInContext(wrapNativeEvalScript(script, 7), context)
  assert.equal(immediate, NATIVE_EVAL_DEFERRED)
  assert.deepEqual(posted, [], 'the async result must not be mistaken for the placeholder')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(posted.length, 1)
  assert.ok(posted[0].startsWith(NATIVE_EVAL_PREFIX))
  const reply = JSON.parse(posted[0].slice(NATIVE_EVAL_PREFIX.length))
  assert.equal(reply.id, 7)
  assert.equal(reply.ok, true)
  assert.equal(JSON.parse(reply.value), '{"ok":true,"effects":{"autoContinue":true}}')
})

test('native eval reports promise rejections as errors', async () => {
  const posted = []
  const context = vm.createContext({
    window: { chrome: { webview: { postMessage(message) { posted.push(message) } } } },
    Promise, JSON, String, Error, setTimeout, clearTimeout,
  })
  const immediate = vm.runInContext(wrapNativeEvalScript(`Promise.reject(new Error('guest rejected'))`, 9), context)
  assert.equal(immediate, NATIVE_EVAL_DEFERRED)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(posted.length, 1)
  const reply = JSON.parse(posted[0].slice(NATIVE_EVAL_PREFIX.length))
  assert.equal(reply.id, 9)
  assert.equal(reply.ok, false)
  assert.equal(reply.error, 'guest rejected')
})

test('nativeLine keeps an eval pending on the WebView2 placeholder and completes on its deferred reply', () => {
  const pending = new Map()
  let resolved = null
  let rejected = null
  const timer = setTimeout(() => {}, 1000)
  timer.unref()
  pending.set(5, { resolve: (value) => { resolved = value }, reject: (error) => { rejected = error }, timer })
  const host = { pending, messages: [], state: 'ready' }
  nativeLine(host, 'eval-result 5 ' + Buffer.from(JSON.stringify(NATIVE_EVAL_DEFERRED)).toString('base64'))
  assert.ok(host.pending.has(5), 'the placeholder must not settle the eval')
  const result = '{"ok":true,"effects":{"autoContinue":true}}'
  const reply = NATIVE_EVAL_PREFIX + JSON.stringify({ id: 5, ok: true, value: JSON.stringify(result) })
  nativeLine(host, 'message ' + Buffer.from(reply).toString('base64'))
  assert.equal(host.pending.has(5), false)
  assert.equal(resolved, result)
  assert.equal(rejected, null)
  assert.deepEqual(host.messages, [], 'eval replies are not room console messages')
})
