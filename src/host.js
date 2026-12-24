// Host half of dsh-coffice: per-profile room files, command runner and archive helpers.
// It never starts a listener of its own; it only registers a prefix on DSH's existing web server.
// Every room lives under <profile>/.dsh-coffice/rooms/<id>/ (room.json + resources/); settings
// live in <profile>/.dsh-coffice/settings.json. There are no built-in rooms in code: the seed/
// directory is copied once on first run, and afterwards it is ordinary editable user data.

import { spawn, execFile, execFileSync } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { localizeHostPayload } from './host-i18n.js'

const PREFIX = '/dsh-coffice'
const ID_RE = /^[a-zA-Z0-9_.:-]{1,160}$/
const ROOM_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const ROOM_PROVIDER_KEY = Symbol.for('dsh-coffice.room-providers.v1')
const RESOURCE_MAX_FILES = 32
const RESOURCE_MAX_FILE = 65536
const RESOURCE_MAX_TOTAL = 262144
const ARCHIVE_MAX_BYTES = 2 * 1024 * 1024
const REMOTE_RESOURCE_MAX_BYTES = 512 * 1024
const REMOTE_RESOURCE_TIMEOUT_MS = 12000
const REMOTE_RESOURCE_TTL_MS = 6 * 60 * 60 * 1000
const REMOTE_RESOURCE_MAX_REDIRECTS = 4
const tasks = new Map()
let nativeHost = null
let nativeSourceDir = ''
let nativeNextEval = 1
let nativeStageRoot = ''
let disposed = false
let stateRoot = ''
let seedDir = ''
let resourceFetcher = null
const nativeFetcher = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null

function sendJson(res, status, body) {
  const text = JSON.stringify(localizeHostPayload(body, res.__dshCofficeLocale))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

async function readBody(req, maxBytes = 16 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function sameOrigin(req) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  // DSH's own webServer authentication already gates /dsh-coffice for non-app clients.
  // For browser CSRF, a cross-origin fetch cannot send application/json without a CORS
  // preflight (which this handler never grants), so require JSON on every mutating call.
  return contentType === 'application/json'
}

/** Whether a `@require` URL is safe for the Host to fetch (public http/https only). */
export function validateRemoteResourceUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2000) return { ok: false, error: '链接格式无效' }
  let url
  try { url = new URL(raw) } catch (error) { return { ok: false, error: '链接格式无效' } }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: '只支持 http/https 链接' }
  if (url.username || url.password) return { ok: false, error: '链接不能包含账号密码' }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: '不允许从本机或内网地址加载资源' }
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || /^(?:fc|fd|fe8|fe9|fea|feb|ff)/.test(host) || /^::ffff:/.test(host)) {
      return { ok: false, error: '不允许从本机或内网地址加载资源' }
    }
  } else if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split('.').map(Number)
    const [a, b] = parts
    const blocked = a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    if (blocked) return { ok: false, error: '不允许从本机或内网地址加载资源' }
  }
  return { ok: true, url: url.href }
}

async function readRemoteText(response) {
  const length = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : 0)
  if (Number.isFinite(length) && length > REMOTE_RESOURCE_MAX_BYTES) throw new Error('资源超过 512KB 上限')
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      const chunk = Buffer.from(part.value)
      total += chunk.length
      if (total > REMOTE_RESOURCE_MAX_BYTES) {
        try { await reader.cancel() } catch (error) {}
        throw new Error('资源超过 512KB 上限')
      }
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const text = String(await response.text())
  if (Buffer.byteLength(text, 'utf8') > REMOTE_RESOURCE_MAX_BYTES) throw new Error('资源超过 512KB 上限')
  return text
}

/** Read the browser-style system proxy on Windows / env. Node's fetch does not use the Windows proxy by default. */
function systemProxyEnv() {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    if (process.env[key]) {
      const value = /^[a-z][a-z0-9+.-]*:\/\//i.test(process.env[key]) ? process.env[key] : 'http://' + process.env[key]
      return { http_proxy: value, https_proxy: value, no_proxy: process.env.NO_PROXY || process.env.no_proxy || '' }
    }
  }
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out)
    if (!enabled || parseInt(enabled[1], 16) === 0) return null
    const raw = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out)
    if (!raw) return null
    let server = raw[1].trim()
    if (server.includes('=')) {
      const entries = Object.fromEntries(server.split(';').map((part) => part.split('=').map((v) => v.trim())))
      server = entries.https || entries.http || ''
    }
    if (!server) return null
    const value = /^[a-z][a-z0-9+.-]*:\/\//i.test(server) ? server : 'http://' + server
    return { http_proxy: value, https_proxy: value, no_proxy: process.env.NO_PROXY || process.env.no_proxy || '' }
  } catch (error) {
    return null
  }
}

function curlThroughProxy(url, proxyEnv) {
  return new Promise((resolve, reject) => {
    const args = [
      '-sS', '-L', '--max-redirs', String(REMOTE_RESOURCE_MAX_REDIRECTS),
      '--max-time', String(Math.ceil(REMOTE_RESOURCE_TIMEOUT_MS / 1000)),
      '--max-filesize', String(REMOTE_RESOURCE_MAX_BYTES),
      '-A', 'dsh-coffice/0.3', '-x', proxyEnv.https_proxy || proxyEnv.http_proxy, '-w', '\n%{http_code}', url,
    ]
    execFile('curl.exe', args, { encoding: 'utf8', maxBuffer: REMOTE_RESOURCE_MAX_BYTES + 65536, windowsHide: true, timeout: REMOTE_RESOURCE_TIMEOUT_MS + 2000 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message || '').trim().slice(0, 200)
        reject(new Error(detail || 'curl failed'))
        return
      }
      const cut = stdout.lastIndexOf('\n')
      const status = Number(stdout.slice(cut + 1).trim())
      const text = stdout.slice(0, cut)
      if (!Number.isFinite(status) || status < 200 || status >= 300) { reject(new Error('HTTP ' + status)); return }
      resolve(text)
    })
  })
}

async function downloadRemoteResource(validated) {
  if (typeof resourceFetcher !== 'function') throw new Error('当前环境不支持下载远程资源')
  const proxyEnv = resourceFetcher === nativeFetcher ? systemProxyEnv() : null
  if (proxyEnv && resourceFetcher === nativeFetcher && typeof http.setGlobalProxyFromEnv !== 'function') {
    return await curlThroughProxy(validated.url, proxyEnv)
  }
  let current = validated.url
  for (let hop = 0; hop <= REMOTE_RESOURCE_MAX_REDIRECTS; hop++) {
    const checked = validateRemoteResourceUrl(current)
    if (!checked.ok) throw new Error(checked.error)
    const options = {
      redirect: 'manual',
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(REMOTE_RESOURCE_TIMEOUT_MS) : undefined,
      headers: { accept: 'application/javascript, text/javascript, text/plain, */*', 'user-agent': 'dsh-coffice/0.3' },
    }
    let restore = null
    let response
    try {
      if (proxyEnv && typeof http.setGlobalProxyFromEnv === 'function') restore = http.setGlobalProxyFromEnv(proxyEnv)
      response = await resourceFetcher(checked.url, options)
    } finally {
      if (restore) { try { restore() } catch (error) {} }
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (hop === REMOTE_RESOURCE_MAX_REDIRECTS) throw new Error('重定向次数过多')
      const location = response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : ''
      if (!location) throw new Error('重定向缺少 Location')
      current = new URL(location, checked.url).href
      continue
    }
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return await readRemoteText(response)
  }
  throw new Error('重定向次数过多')
}

async function fetchRemoteResource(rawUrl) {
  const checked = validateRemoteResourceUrl(rawUrl)
  if (!checked.ok) return { ok: false, code: 'url', error: checked.error }
  const cacheDir = path.join(stateRoot, '.cache', 'remote-resources')
  const hash = crypto.createHash('sha256').update(checked.url).digest('hex')
  const cacheFile = path.join(cacheDir, hash + '.js')
  let stat = null
  try { stat = fs.statSync(cacheFile) } catch (error) {}
  if (stat && stat.isFile() && Date.now() - stat.mtimeMs < REMOTE_RESOURCE_TTL_MS) {
    try { return { ok: true, url: checked.url, content: fs.readFileSync(cacheFile, 'utf8'), cached: true } } catch (error) {}
  }
  try {
    const content = await downloadRemoteResource(checked)
    try {
      fs.mkdirSync(cacheDir, { recursive: true })
      writeAtomic(cacheFile, content)
      writeAtomic(path.join(cacheDir, hash + '.json'), JSON.stringify({ url: checked.url, fetchedAt: new Date().toISOString() }, null, 2) + '\n')
    } catch (error) {}
    return { ok: true, url: checked.url, content, cached: false }
  } catch (error) {
    if (stat && stat.isFile()) {
      try { return { ok: true, url: checked.url, content: fs.readFileSync(cacheFile, 'utf8'), cached: true, stale: true } } catch (ignored) {}
    }
    return { ok: false, code: 'fetch', error: '远程资源加载失败：' + String(error && error.message || error) }
  }
}

function taskView(task) {
  return { id: task.id, running: task.running, pid: task.pid || null, exitCode: task.exitCode, signal: task.signal || null, startedAt: task.startedAt, endedAt: task.endedAt || null, error: task.error || null }
}

function stopTask(id) {
  const task = tasks.get(id)
  if (!task || !task.running || !task.child) return false
  task.stopping = true
  const pid = task.child.pid
  if (!pid) return false
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
    } else {
      try { task.child.kill('SIGTERM') } catch (error) {}
    }
  } catch (error) { try { task.child.kill() } catch (ignored) {} }
  return true
}

function stopAll() {
  for (const id of [...tasks.keys()]) stopTask(id)
  closeNative()
}

function startTask(id, command, service) {
  const existing = tasks.get(id)
  if (existing && existing.running) {
    return { ok: false, code: 'running', error: '此命令已经在运行', task: taskView(existing) }
  }
  if (disposed) return { ok: false, code: 'disposed', error: '插件已停用' }
  const child = spawn(command, { shell: true, windowsHide: true, windowsVerbatimArguments: false, env: process.env, stdio: 'ignore' })
  const task = { id, command, service, child, running: true, stopping: false, pid: child.pid || null, startedAt: Date.now(), exitCode: null, signal: null, endedAt: null, error: null }
  tasks.set(id, task)
  child.once('error', (error) => {
    task.running = false
    task.endedAt = Date.now()
    task.error = String(error && error.message || error)
  })
  child.once('exit', (code, signal) => {
    task.running = false
    task.endedAt = Date.now()
    task.exitCode = typeof code === 'number' ? code : null
    task.signal = signal || null
  })
  return { ok: true, task: taskView(task) }
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

// ---------------------------------------------------------------------------
// Profile file store
// ---------------------------------------------------------------------------

function defaultProfileDir() {
  if (process.env.DSH_PROFILE_DIR) return path.resolve(process.env.DSH_PROFILE_DIR)
  if (process.env.DSH_HOME) return path.join(path.resolve(process.env.DSH_HOME), 'profiles', process.env.DSH_PROFILE || 'desktop')
  return path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
}

function defaultSeedDir() {
  return path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'seed')
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
  fs.writeFileSync(tmp, text, 'utf8')
  try { fs.renameSync(tmp, file) } catch (error) {
    try { fs.unlinkSync(file) } catch (ignored) {}
    fs.renameSync(tmp, file)
  }
}

function normalizeRuleGroups(raw) {
  const out = { working: true, after: true, returnSession: true, basic: true, switchOn: true }
  if (raw && typeof raw === 'object') for (const key of Object.keys(out)) if (typeof raw[key] === 'boolean') out[key] = raw[key]
  return out
}

function normalizeResourcePath(raw) {
  if (typeof raw !== 'string') return ''
  const value = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value.startsWith('resources/') || value.length > 160) return ''
  const parts = value.split('/')
  if (parts.length < 2 || parts.some((part) => !part || part === '.' || part === '..' || !/^[A-Za-z0-9._-]+$/.test(part))) return ''
  return value
}

function normalizeResources(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let count = 0
  let total = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= RESOURCE_MAX_FILES) break
    const rel = normalizeResourcePath(key)
    if (!rel || typeof value !== 'string' || value.length > RESOURCE_MAX_FILE) continue
    if (total + value.length > RESOURCE_MAX_TOTAL) break
    out[rel] = value
    count += 1
    total += value.length
  }
  return out
}

function validRoomUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  let u
  try { u = new URL(raw.trim()) } catch (error) { return '' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  const host = u.hostname.toLowerCase()
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '::1'
    || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local')
  return local ? '' : u.href
}

// Provider rooms are live contributions from another DSH host plugin. They are the only
// rooms whose actual page may be on loopback, and that actual URL is never read from disk.
function validProviderLocalUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  let u
  try { u = new URL(raw.trim()) } catch (error) { return '' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  if (u.username || u.password) return ''
  const host = u.hostname.toLowerCase()
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) return ''
  return u.href
}

function readRoomProviders() {
  let entries
  try { entries = globalThis[ROOM_PROVIDER_KEY] } catch (error) { return [] }
  return Array.isArray(entries) ? entries : []
}

let providerActivityQueue = Promise.resolve()

/**
 * Notify live providers about the global Coffice switch. Providers may ignore this optional
 * hook; serializing the calls prevents an earlier stop() from winning a race with a later start().
 */
function setRoomProvidersActive(active) {
  const run = async () => {
    await Promise.all(readRoomProviders().map(async (entry) => {
      if (!entry || typeof entry.setActive !== 'function') return
      try { await entry.setActive(Boolean(active)) } catch (error) {
        console.warn('[dsh-coffice] room provider activity failed:', error && (error.stack || error.message))
      }
    }))
  }
  providerActivityQueue = providerActivityQueue.then(run, run)
  return providerActivityQueue
}

/** Build a live-only provider room. Nothing from room.json can set `provider` or `localUrl`. */
function cleanProviderRoom(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = entry.id
  if (typeof id !== 'string' || !ROOM_ID_RE.test(id)) return null
  const virtualUrl = validRoomUrl(entry.url)
  if (!virtualUrl) return null
  let liveUrl
  try {
    liveUrl = typeof entry.getLiveUrl === 'function' ? entry.getLiveUrl() : ''
  } catch (error) { return null }
  const localUrl = validProviderLocalUrl(liveUrl)
  if (!localUrl) return null
  return {
    format: 'dsh-coffice.room.v2', id,
    label: cleanText(entry.label, 40) || id,
    desc: cleanText(entry.desc, 200),
    url: virtualUrl,
    login: false,
    ruleGroups: normalizeRuleGroups(undefined),
    rules: cleanRules({}),
    resources: {},
    provider: true,
    localUrl,
  }
}

function providerMap() {
  const out = new Map()
  for (const entry of readRoomProviders()) {
    const room = cleanProviderRoom(entry)
    if (room) out.set(room.id, room)
  }
  return out
}

function normalizeStoredSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const opacity = typeof r.sessionOpacity === 'number' && Number.isFinite(r.sessionOpacity) ? Math.min(1, Math.max(0.3, r.sessionOpacity)) : 0.85
  return {
    format: 'dsh-coffice.settings.v1',
    enabled: r.enabled === true,
    autoSwitch: r.autoSwitch !== false,
    dnd: r.dnd === true,
    autoPlay: r.autoPlay !== false,
    autoPauseOnDone: r.autoPauseOnDone !== false,
    autoMute: r.autoMute === true,
    muteRoom: r.muteRoom !== false,
    keepPlayingInSession: r.keepPlayingInSession === true,
    sessionOpacity: opacity,
    source: typeof r.source === 'string' ? r.source : '',
    loginSlot: typeof r.loginSlot === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(r.loginSlot) ? r.loginSlot : '',
  }
}

function cleanRules(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const group of ['working', 'after', 'returnSession', 'basic', 'switchOn']) {
    const list = Array.isArray(raw[group]) ? raw[group] : []
    out[group] = list.slice(0, 24).map((rule) => {
      if (!rule || typeof rule !== 'object' || typeof rule.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(rule.id)) return null
      const type = rule.type === 'command' ? 'command' : 'script'
      return {
        id: rule.id, type, enabled: rule.enabled !== false,
        name: cleanText(rule.name, 80) || rule.id,
        source: type === 'script' && typeof rule.source === 'string' ? rule.source.slice(0, 512000) : '',
        command: type === 'command' ? cleanText(rule.command, 2000) : '',
        service: rule.service === true,
      }
    }).filter(Boolean)
  }
  return out
}

function cleanStoredRoom(raw, forcedId) {
  if (!raw || typeof raw !== 'object') return null
  const id = typeof forcedId === 'string' ? forcedId : raw.id
  if (typeof id !== 'string' || !ROOM_ID_RE.test(id)) return null
  const url = validRoomUrl(raw.url)
  if (!url) return null
  const fallbackLabel = new URL(url).hostname.replace(/^www\./, '').slice(0, 40)
  return {
    format: 'dsh-coffice.room.v2', id,
    label: cleanText(raw.label, 40) || fallbackLabel,
    desc: cleanText(raw.desc, 200),
    url,
    login: raw.login === true,
    ruleGroups: normalizeRuleGroups(raw.ruleGroups),
    rules: cleanRules(raw.rules && typeof raw.rules === 'object' ? raw.rules : raw.customRules),
    resources: normalizeResources(raw.resources),
  }
}

function readRoomResources(roomDir) {
  const out = {}
  const base = path.join(roomDir, 'resources')
  if (!fs.existsSync(base)) return out
  let count = 0
  let total = 0
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (count >= RESOURCE_MAX_FILES) return
      const full = path.join(dir, entry.name)
      const rel = relBase + '/' + entry.name
      if (entry.isDirectory()) { walk(full, rel); continue }
      if (!entry.isFile()) continue
      const key = normalizeResourcePath(rel)
      if (!key) continue
      try {
        const size = fs.statSync(full).size
        if (size > RESOURCE_MAX_FILE || total + size > RESOURCE_MAX_TOTAL) continue
        const text = fs.readFileSync(full, 'utf8')
        out[key] = text
        count += 1
        total += text.length
      } catch (error) {}
    }
  }
  try { walk(base, 'resources') } catch (error) {}
  return out
}

function migrateDouyinSkipRules(room) {
  if (!room || room.id !== 'douyin') return false
  const basic = room.rules && room.rules.basic
  if (!Array.isArray(basic) || !basic.some((rule) => rule.id === 'douyin-skip-ad-live')) return false
  room.resources = room.resources || {}
  for (const name of ['douyin-skip-ad.user.js', 'douyin-skip-live.user.js']) {
    try {
      const source = fs.readFileSync(path.join(seedDir, 'rooms', 'douyin', 'resources', name), 'utf8')
      room.resources['resources/' + name] = source
    } catch (error) {}
  }
  delete room.resources['resources/douyin-skip-ad-live.user.js']
  const kept = basic.filter((rule) => !['douyin-skip-ad-live', 'douyin-skip-ad', 'douyin-skip-live'].includes(rule.id))
  const index = Math.max(0, kept.findIndex((rule) => rule.id === 'douyin-autoContinue') + 1)
  kept.splice(index, 0,
    { id: 'douyin-skip-ad', type: 'script', name: '跳过广告', enabled: true, source: '// @require ./resources/douyin-skip-ad.user.js\n// 只跳过推荐流里的广告，不影响直播。\n' },
    { id: 'douyin-skip-live', type: 'script', name: '跳过直播', enabled: true, source: '// @require ./resources/douyin-skip-live.user.js\n// 只跳过推荐流里的直播，不影响广告。\n' },
  )
  room.rules.basic = kept
  return true
}

function readStoredState() {
  const first = !fs.existsSync(stateRoot)
  if (first) {
    try {
      if (fs.existsSync(seedDir)) fs.cpSync(seedDir, stateRoot, { recursive: true })
      else fs.mkdirSync(stateRoot, { recursive: true })
    } catch (error) { fs.mkdirSync(stateRoot, { recursive: true }) }
  }
  const settingsPath = path.join(stateRoot, 'settings.json')
  let settingsRaw = {}
  try { settingsRaw = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) } catch (error) {}
  const settings = normalizeStoredSettings(settingsRaw)
  const roomsDir = path.join(stateRoot, 'rooms')
  const rooms = []
  const warnings = []
  let migrated = false
  if (fs.existsSync(roomsDir)) {
    for (const entry of fs.readdirSync(roomsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !ROOM_ID_RE.test(entry.name)) continue
      const roomDir = path.join(roomsDir, entry.name)
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(roomDir, 'room.json'), 'utf8'))
        const room = cleanStoredRoom(raw, entry.name)
        if (!room) { warnings.push(entry.name + ': invalid room.json'); continue }
        room.resources = readRoomResources(roomDir)
        if (migrateDouyinSkipRules(room)) migrated = true
        rooms.push(room)
      } catch (error) { warnings.push(entry.name + ': ' + String(error && error.message || error)) }
    }
  }
  // A provider id owns its room entry while that plugin is active. A user room with the
  // same id is left untouched on disk, but hidden until the provider is uninstalled.
  for (const [id, room] of providerMap()) {
    const index = rooms.findIndex((item) => item.id === id)
    if (index >= 0) rooms.splice(index, 1, room)
    else rooms.push(room)
  }
  if (rooms.length === 0) { settings.enabled = false; settings.source = '' }
  else if (!rooms.some((room) => room.id === settings.source)) settings.source = rooms[0].id
  const result = { ok: true, root: stateRoot, seeded: first, settings, rooms, warnings }
  if (migrated) {
    try { return writeStoredState(result) } catch (error) {}
  }
  return result
}

function writeStoredState(body) {
  if (!stateRoot) throw new Error('state root is not initialized')
  const rawSettings = body && body.settings && typeof body.settings === 'object' ? body.settings : {}
  const rawRooms = Array.isArray(body && body.rooms) ? body.rooms : []
  const providers = providerMap()
  const rooms = []
  const seen = new Set()
  for (const item of rawRooms) {
    if (!item || item.provider === true || providers.has(item.id)) continue
    const room = cleanStoredRoom(item)
    if (!room || seen.has(room.id)) continue
    seen.add(room.id)
    rooms.push(room)
  }
  const settings = normalizeStoredSettings(rawSettings)
  settings.enabled = (rooms.length > 0 || providers.size > 0) && rawSettings.enabled === true
  if (!seen.has(settings.source) && !providers.has(settings.source)) settings.source = rooms[0] ? rooms[0].id : ''
  if (rooms.length === 0 && providers.size === 0) settings.enabled = false
  fs.mkdirSync(path.join(stateRoot, 'rooms'), { recursive: true })
  writeAtomic(path.join(stateRoot, 'settings.json'), JSON.stringify(settings, null, 2) + '\n')
  for (const room of rooms) {
    const roomDir = path.join(stateRoot, 'rooms', room.id)
    fs.mkdirSync(roomDir, { recursive: true })
    const { resources, ...meta } = room
    writeAtomic(path.join(roomDir, 'room.json'), JSON.stringify(meta, null, 2) + '\n')
    const resDir = path.join(roomDir, 'resources')
    fs.rmSync(resDir, { recursive: true, force: true })
    const entries = Object.entries(resources || {})
    if (entries.length > 0) fs.mkdirSync(resDir, { recursive: true })
    for (const [key, text] of entries) {
      const rel = normalizeResourcePath(key)
      if (!rel) continue
      const target = path.resolve(roomDir, rel)
      if (!target.startsWith(path.resolve(roomDir) + path.sep)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, text, 'utf8')
    }
  }
  for (const entry of fs.readdirSync(path.join(stateRoot, 'rooms'), { withFileTypes: true })) {
    if (!entry.isDirectory() || seen.has(entry.name) || providers.has(entry.name)) continue
    if (ROOM_ID_RE.test(entry.name)) fs.rmSync(path.join(stateRoot, 'rooms', entry.name), { recursive: true, force: true })
  }
  const gmRoot = path.join(stateRoot, 'gm')
  if (fs.existsSync(gmRoot)) {
    for (const entry of fs.readdirSync(gmRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && ROOM_ID_RE.test(entry.name) && !seen.has(entry.name) && !providers.has(entry.name)) {
        fs.rmSync(path.join(gmRoot, entry.name), { recursive: true, force: true })
      }
    }
  }
  return readStoredState()
}

// ---------------------------------------------------------------------------
// Native WebView2 helper (Windows). One owned top-level window per active room.
// The executable is staged outside the workspace because DSH's desktop process
// job cannot start a WebView2 browser process directly from the plugin folder.
// ---------------------------------------------------------------------------

const NATIVE_STAGE_FILES = ['CofficeView.exe', 'Microsoft.Web.WebView2.Core.dll', 'WebView2Loader.dll']
const NATIVE_GUID_RE = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
export const NATIVE_EVAL_PREFIX = '__coffice_eval__:'
export const NATIVE_EVAL_DEFERRED = '__coffice_eval_deferred__'
export const NATIVE_STARTUP_MAX_CHARS = 4 * 1024 * 1024
const NATIVE_STARTUP_FILE = 'coffice-startup.js'

function b64(text) { return Buffer.from(String(text ?? ''), 'utf8').toString('base64') }
function unb64(text) { return Buffer.from(String(text ?? ''), 'base64').toString('utf8') }

// WebView2's ExecuteScriptAsync resolves with `{}` as soon as a script returns a Promise;
// unlike Electron's executeJavaScript it does not wait for that Promise to settle. Wrap the
// guest expression so the real result (or rejection) comes back over the WebView2 message
// bridge, and return a sentinel synchronously so the helper can finish its call.
export function wrapNativeEvalScript(script, id) {
  const source = String(script ?? '').trim().replace(/;+\s*$/, '')
  return `(function () {
  var id = ${JSON.stringify(id)};
  function reply(payload) {
    var bridge = window.chrome && window.chrome.webview;
    if (!bridge || typeof bridge.postMessage !== 'function') return;
    payload.id = id;
    bridge.postMessage(${JSON.stringify(NATIVE_EVAL_PREFIX)} + JSON.stringify(payload));
  }
  try {
    Promise.resolve(
${source}
    ).then(function (value) {
      var encoded;
      try { encoded = JSON.stringify(value); } catch (error) {
        reply({ ok: false, error: String(error && error.message || error) });
        return;
      }
      reply({ ok: true, value: encoded === undefined ? 'null' : encoded });
    }, function (error) {
      reply({ ok: false, error: String(error && error.message || error) });
    });
  } catch (error) {
    reply({ ok: false, error: String(error && error.message || error) });
  }
  return ${JSON.stringify(NATIVE_EVAL_DEFERRED)};
})()`
}

function handleNativeEvalReply(host, message) {
  if (!message.startsWith(NATIVE_EVAL_PREFIX)) return false
  let reply
  try { reply = JSON.parse(message.slice(NATIVE_EVAL_PREFIX.length)) } catch (ignored) { return true }
  if (!reply || typeof reply.id !== 'number') return true
  const item = host.pending.get(reply.id)
  if (!item) return true
  host.pending.delete(reply.id)
  clearTimeout(item.timer)
  if (reply.ok !== true) {
    item.reject(new Error(typeof reply.error === 'string' && reply.error || 'eval failed'))
    return true
  }
  try { item.resolve(JSON.parse(typeof reply.value === 'string' ? reply.value : 'null')) } catch (ignored) { item.resolve(null) }
  return true
}

function ensureNativeStage() {
  if (!nativeSourceDir || !nativeStageRoot) throw new Error('native helper source is not configured')
  fs.mkdirSync(nativeStageRoot, { recursive: true })
  for (const name of NATIVE_STAGE_FILES) {
    const from = path.join(nativeSourceDir, name)
    const to = path.join(nativeStageRoot, name)
    let current = false
    try { const a = fs.statSync(from); const b = fs.statSync(to); current = a.size === b.size && b.mtimeMs >= a.mtimeMs } catch (ignored) {}
    if (!current) fs.copyFileSync(from, to)
  }
  return path.join(nativeStageRoot, 'CofficeView.exe')
}

function rejectNativePending(host, error) {
  for (const item of host.pending.values()) { try { clearTimeout(item.timer); item.reject(error) } catch (ignored) {} }
  host.pending.clear()
}

function closeNative() {
  const host = nativeHost
  nativeHost = null
  if (!host) return
  try { host.state = 'closed' } catch (ignored) {}
  rejectNativePending(host, new Error('native helper closed'))
  try { if (!host.child.stdin.destroyed) host.child.stdin.end('close\n') } catch (ignored) {}
  const timer = setTimeout(() => { try { if (host.child.exitCode === null) host.child.kill() } catch (ignored) {} }, 2500)
  if (typeof timer.unref === 'function') timer.unref()
}

function nativeStatus(host, drain) {
  if (!host) return { ok: false, state: 'closed', visible: false, error: '', startupError: '', messages: [] }
  const messages = drain ? host.messages.splice(0) : []
  return { ok: host.state !== 'failed', state: host.state, visible: host.visible === true, error: host.error || '', startupError: host.startupError || '', url: host.url || '', messages }
}

export function nativeLine(host, rawLine) {
  const line = String(rawLine || '').replace(/\r$/, '')
  if (!line) return
  const cut = line.indexOf(' ')
  const kind = cut < 0 ? line : line.slice(0, cut)
  const payload = cut < 0 ? '' : line.slice(cut + 1)
  if (kind === 'attached') { if (host.state === 'starting') host.state = 'attached'; return }
  if (kind === 'navigating') { host.state = 'loading'; host.url = unb64(payload); return }
  if (kind === 'ready') { host.state = 'ready'; host.url = unb64(payload); return }
  if (kind === 'visibility') { host.visible = payload.trim() === 'shown'; return }
  if (kind === 'startup-error') { host.startupError = unb64(payload); return }
  if (kind === 'message') {
    const message = unb64(payload)
    if (handleNativeEvalReply(host, message)) return
    host.messages.push(message)
    if (host.messages.length > 200) host.messages.shift()
    return
  }
  if (kind === 'error') {
    host.state = 'failed'
    host.error = unb64(payload)
    rejectNativePending(host, new Error(host.error))
    return
  }
  if (kind === 'eval-result' || kind === 'eval-error') {
    const idCut = payload.indexOf(' ')
    if (idCut <= 0) return
    const id = Number(payload.slice(0, idCut))
    const item = host.pending.get(id)
    if (!item) return
    const text = unb64(payload.slice(idCut + 1))
    if (kind === 'eval-error') {
      host.pending.delete(id)
      clearTimeout(item.timer)
      item.reject(new Error(text || 'eval failed'))
      return
    }
    let value
    try { value = JSON.parse(text) } catch (ignored) { value = null }
    if (value === NATIVE_EVAL_DEFERRED) return
    host.pending.delete(id)
    clearTimeout(item.timer)
    item.resolve(value)
  }
}

function setNativeStartup(host, script) {
  fs.writeFileSync(host.startupPath, script, 'utf8')
  host.child.stdin.write('startup ' + b64(script) + '\n')
  host.startupScript = script
  host.startupError = ''
}

function openNative(body) {
  if (process.platform !== 'win32') return { status: 501, body: { ok: false, code: 'unsupported', error: 'native WebView2 requires Windows' } }
  const roomId = cleanText(body && body.roomId, 32)
  const url = String(body && body.url || '').trim()
  const titleId = String(body && body.titleId || '')
  let parsed
  try { parsed = new URL(url) } catch (error) { parsed = null }
  if (!ROOM_ID_RE.test(roomId) || !parsed || !/^https?:$/.test(parsed.protocol) || url.length > 2048) return { status: 400, body: { ok: false, code: 'input', error: 'invalid native room request' } }
  if (!NATIVE_GUID_RE.test(titleId)) return { status: 400, body: { ok: false, code: 'input', error: 'invalid native title id' } }
  const startupScript = body && body.startupScript !== undefined ? body.startupScript : ''
  if (typeof startupScript !== 'string' || startupScript.length > NATIVE_STARTUP_MAX_CHARS) return { status: 400, body: { ok: false, code: 'startup', error: 'invalid native startup script' } }
  if (nativeHost) {
    if (nativeHost.roomId === roomId && nativeHost.url === url && nativeHost.state !== 'failed' && nativeHost.child.exitCode === null) {
      if (startupScript !== nativeHost.startupScript) {
        try { setNativeStartup(nativeHost, startupScript) } catch (error) { return { status: 500, body: { ok: false, code: 'startup', error: String(error && error.message || error) } } }
      }
      return { status: 200, body: { ok: true, ...nativeStatus(nativeHost, false) } }
    }
    closeNative()
  }
  let exe
  try { exe = ensureNativeStage() } catch (error) { return { status: 500, body: { ok: false, code: 'stage', error: String(error && error.message || error) } } }
  const profileDir = path.join(stateRoot, 'webview2', roomId)
  const startupPath = path.join(profileDir, NATIVE_STARTUP_FILE)
  try {
    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(startupPath, startupScript, 'utf8')
  } catch (error) { return { status: 500, body: { ok: false, code: 'startup', error: String(error && error.message || error) } } }
  let child
  try {
    child = spawn(exe, [titleId, b64(url), b64(profileDir), b64(startupPath)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: process.env })
  } catch (error) { return { status: 500, body: { ok: false, code: 'spawn', error: String(error && error.message || error) } } }
  const host = { child, roomId, url, state: 'starting', visible: false, error: '', startupScript, startupPath, startupError: '', messages: [], pending: new Map(), buffer: '' }
  nativeHost = host
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    host.buffer += chunk
    for (;;) {
      const at = host.buffer.indexOf('\n')
      if (at < 0) break
      const line = host.buffer.slice(0, at)
      host.buffer = host.buffer.slice(at + 1)
      nativeLine(host, line)
    }
  })
  child.stdin.on('error', () => { if (nativeHost === host) { host.state = 'failed'; host.error = 'helper-stdin'; rejectNativePending(host, new Error('native helper input closed')) } })
  child.on('error', (error) => { host.state = 'failed'; host.error = String(error && error.message || error); rejectNativePending(host, error) })
  child.on('exit', (code) => {
    if (host.state === 'closed') return
    host.state = 'failed'
    host.error = 'helper-exit:' + String(code)
    rejectNativePending(host, new Error(host.error))
  })
  return { status: 200, body: { ok: true, ...nativeStatus(host, false) } }
}

function nativeEval(host, script) {
  return new Promise((resolve, reject) => {
    if (!host || host.state === 'failed' || host.child.exitCode !== null) { reject(new Error('native helper is not ready')); return }
    const id = nativeNextEval++
    const timer = setTimeout(() => { if (host.pending.delete(id)) reject(new Error('native eval timeout')) }, 15000)
    host.pending.set(id, { resolve, reject, timer })
    try { host.child.stdin.write('eval ' + id + ' ' + b64(wrapNativeEvalScript(script, id)) + '\n') } catch (error) { clearTimeout(timer); host.pending.delete(id); reject(error) }
  })
}

async function handleNative(body) {
  const action = cleanText(body && body.action, 20)
  if (action === 'open') return openNative(body)
  const host = nativeHost
  if (!host) return { status: 200, body: { ok: false, state: 'closed', error: 'native helper is not running', messages: [] } }
  if (action === 'poll') return { status: 200, body: { ok: true, ...nativeStatus(host, true) } }
  if (action === 'close') { closeNative(); return { status: 200, body: { ok: true, state: 'closed', messages: [] } } }
  if (action === 'layout') {
    const bounds = body && body.bounds
    if (!Array.isArray(bounds) || bounds.length !== 4 || bounds.some(n => !Number.isInteger(n) || n < 0 || n > 65535)) return { status: 400, body: { ok: false, error: 'invalid bounds' } }
    try { host.child.stdin.write(bounds.join(' ') + '\n') } catch (error) { return { status: 500, body: { ok: false, error: String(error && error.message || error) } } }
    return { status: 200, body: { ok: true } }
  }
  if (action === 'mute') {
    try { host.child.stdin.write('mute ' + (body && body.muted ? '1' : '0') + '\n') } catch (error) {}
    return { status: 200, body: { ok: true } }
  }
  if (action === 'reload') { try { host.child.stdin.write('reload\n') } catch (error) {} return { status: 200, body: { ok: true } } }
  if (action === 'startup') {
    const script = body && body.script
    if (typeof script !== 'string' || script.length > NATIVE_STARTUP_MAX_CHARS) return { status: 400, body: { ok: false, code: 'startup', error: 'invalid native startup script' } }
    if (host.state === 'failed' || host.child.exitCode !== null) return { status: 200, body: { ok: false, code: 'startup', error: 'native helper is not running' } }
    try { setNativeStartup(host, script) } catch (error) { return { status: 500, body: { ok: false, code: 'startup', error: String(error && error.message || error) } } }
    return { status: 200, body: { ok: true } }
  }
  if (action === 'navigate') {
    const url = String(body && body.url || '')
    let parsed
    try { parsed = new URL(url) } catch (error) { parsed = null }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || url.length > 2048) return { status: 400, body: { ok: false, error: 'invalid url' } }
    try { host.child.stdin.write('navigate ' + b64(url) + '\n') } catch (error) { return { status: 500, body: { ok: false, error: String(error && error.message || error) } } }
    return { status: 200, body: { ok: true } }
  }
  if (action === 'eval') {
    const script = typeof body.script === 'string' ? body.script : ''
    if (!script) return { status: 400, body: { ok: false, error: 'missing script' } }
    try { const value = await nativeEval(host, script); return { status: 200, body: { ok: true, value } } } catch (error) { return { status: 200, body: { ok: false, error: String(error && error.message || error) } } }
  }
  return { status: 400, body: { ok: false, error: 'unknown native action' } }
}

// ---------------------------------------------------------------------------
// Minimal ZIP reader/writer for room archives (stored or deflate, UTF-8 names).
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function makeZip(entries) {
  // entries: [{ name, data: Buffer }]
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const deflated = zlib.deflateRawSync(data)
    const useDeflate = deflated.length < data.length
    const body = useDeflate ? deflated : data
    const method = useDeflate ? 8 : 0
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28)
    locals.push(local, name, body)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(method, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + body.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBuf, end])
}

function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('zip too small')
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('zip end not found')
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (count > 256 || cdOffset + cdSize > buf.length) throw new Error('zip directory invalid')
  const entries = []
  let p = cdOffset
  let totalOut = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip entry invalid')
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const compSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if (size > ARCHIVE_MAX_BYTES || totalOut + size > ARCHIVE_MAX_BYTES) throw new Error('zip archive too large')
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('zip local header invalid')
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + lNameLen + lExtraLen
    if (start + compSize > buf.length) throw new Error('zip data truncated')
    const compressed = buf.subarray(start, start + compSize)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) data = zlib.inflateRawSync(compressed)
    else throw new Error('unsupported zip method')
    if (data.length !== size || crc32(data) !== crc) throw new Error('zip checksum failed')
    totalOut += data.length
    entries.push({ name, data })
  }
  return entries
}

function safeArchiveName(raw) {
  const name = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return ''
  const parts = name.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return ''
  return parts.join('/')
}

/** Accept a zip that is either a whole room directory (room.json at root or in one folder) or a single room.json. */
function roomFromArchive(base64) {
  const entries = readZip(Buffer.from(String(base64 || ''), 'base64'))
  const files = new Map()
  for (const entry of entries) {
    const name = safeArchiveName(entry.name)
    if (!name || name.endsWith('/')) continue
    files.set(name, entry.data)
  }
  let root = ''
  if (!files.has('room.json')) {
    const candidates = [...files.keys()].filter((name) => name.endsWith('/room.json'))
    const roots = new Set(candidates.map((name) => name.slice(0, -'/room.json'.length)))
    if (roots.size !== 1) throw new Error('archive must contain one room.json or one room directory')
    root = [...roots][0] + '/'
  }
  const roomRaw = JSON.parse(files.get(root + 'room.json').toString('utf8'))
  const resources = {}
  for (const [name, data] of files.entries()) {
    if (!name.startsWith(root + 'resources/')) continue
    const rel = name.slice(root.length)
    if (data.length > RESOURCE_MAX_FILE) continue
    resources[rel] = data.toString('utf8')
  }
  roomRaw.resources = resources
  const room = cleanStoredRoom(roomRaw, roomRaw.id)
  if (!room) throw new Error('archive room.json is invalid')
  return room
}

function roomToArchive(room) {
  const { resources, ...meta } = room
  const entries = [{ name: 'room.json', data: Buffer.from(JSON.stringify(meta, null, 2) + '\n', 'utf8') }]
  for (const [key, text] of Object.entries(resources || {})) entries.push({ name: key, data: Buffer.from(String(text), 'utf8') })
  return makeZip(entries)
}

function archiveFilename(id) {
  return 'dsh-coffice-' + id + '.zip'
}

// ---------------------------------------------------------------------------
// Tampermonkey-style GM storage: one JSON file per (room, rule).
// ---------------------------------------------------------------------------

const GM_RULE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const GM_KEY_MAX = 200
const GM_VALUE_MAX_CHARS = 100000
const GM_TOTAL_MAX_CHARS = 300000

function gmFilePath(roomId, ruleId) {
  if (!ROOM_ID_RE.test(String(roomId || '')) || !GM_RULE_ID_RE.test(String(ruleId || ''))) return null
  if (!stateRoot) return null
  const base = path.resolve(stateRoot, 'gm', roomId)
  const file = path.resolve(base, ruleId + '.json')
  return file.startsWith(base + path.sep) ? file : null
}

function readGmValues(roomId, ruleId) {
  const file = gmFilePath(roomId, ruleId)
  if (!file) return {}
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out = {}
    for (const key of Object.keys(raw).slice(0, 200)) out[key] = raw[key]
    return out
  } catch (error) { return {} }
}

function writeGmValues(roomId, ruleId, values) {
  const file = gmFilePath(roomId, ruleId)
  if (!file) return null
  if (Object.keys(values).length === 0) {
    try { fs.rmSync(file, { force: true }) } catch (error) {}
    return {}
  }
  writeAtomic(file, JSON.stringify(values, null, 2) + '\n')
  return values
}

function applyGmOp(body) {
  const roomId = cleanText(body && body.roomId, 40)
  const ruleId = cleanText(body && body.ruleId, 80)
  const file = gmFilePath(roomId, ruleId)
  if (!file) return { ok: false, code: 'input', error: '伴工室或规则标识无效' }
  const op = body && body.op === 'delete' ? 'delete' : body && body.op === 'set' ? 'set' : ''
  if (!op) return { ok: false, code: 'input', error: '存储操作无效' }
  const values = readGmValues(roomId, ruleId)
  if (op === 'set') {
    if (typeof body.key !== 'string' || body.key.length === 0 || body.key.length > GM_KEY_MAX) return { ok: false, code: 'input', error: '存储键无效' }
    let encoded
    try { encoded = JSON.stringify(body.value === undefined ? null : body.value) } catch (error) { return { ok: false, code: 'input', error: '存储值必须是 JSON 数据' } }
    if (typeof encoded !== 'string' || encoded.length > GM_VALUE_MAX_CHARS) return { ok: false, code: 'input', error: '单个存储值超过 100KB 上限' }
    values[body.key] = JSON.parse(encoded)
    let total = 0
    try { total = JSON.stringify(values).length } catch (error) { return { ok: false, code: 'input', error: '存储值无法序列化' } }
    if (Object.keys(values).length > 200 || total > GM_TOTAL_MAX_CHARS) return { ok: false, code: 'input', error: '该规则的 GM 存储总量超过 300KB 上限' }
  } else {
    if (typeof body.key !== 'string' || body.key.length === 0 || body.key.length > GM_KEY_MAX) return { ok: false, code: 'input', error: '存储键无效' }
    delete values[body.key]
  }
  try { return { ok: true, values: writeGmValues(roomId, ruleId, values) || {} } } catch (error) { return { ok: false, code: 'store', error: String(error && error.message || error) } }
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

async function handle(req, res) {
  res.__dshCofficeLocale = /^en\b/i.test(String(req.headers['accept-language'] || '').trim()) ? 'en' : 'zh'
  const url = new URL(req.url || '/', 'http://localhost')
  const pathname = url.pathname
  if (pathname === PREFIX + '/status' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, tasks: [...tasks.values()].map(taskView) })
    return
  }
  if (pathname === PREFIX + '/state' && req.method === 'GET') {
    try {
      const before = readStoredState()
      await setRoomProvidersActive(before.settings.enabled)
      // Read again after the optional provider lifecycle hook: a resumed provider may have
      // changed port, while a stopped provider keeps its last loopback URL for the room list.
      sendJson(res, 200, readStoredState())
    } catch (error) { sendJson(res, 500, { ok: false, error: String(error && error.message || error) }) }
    return
  }
  if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
  if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, code: 'origin', error: '请求格式不受支持' }); return }
  if (pathname === PREFIX + '/native') {
    let payload
    try { payload = await readBody(req, 8 * 1024 * 1024) } catch (error) { sendJson(res, 400, { ok: false, code: 'body', error: 'invalid request body' }); return }
    const result = await handleNative(payload)
    sendJson(res, result.status, result.body)
    return
  }
  let body
  try { body = await readBody(req, pathname === PREFIX + '/state' || pathname === PREFIX + '/room/import' ? 4 * 1024 * 1024 : pathname === PREFIX + '/gm/write' ? 350 * 1024 : 16 * 1024) } catch (error) { sendJson(res, 400, { ok: false, code: 'body', error: '请求体无效' }); return }
  if (pathname === PREFIX + '/state') {
    try {
      // Providers that own a loopback service start it when the global switch is turned on,
      // and stop it before the off response is sent. This is an optional provider hook so
      // existing providers that only implement getLiveUrl keep working unchanged.
      await setRoomProvidersActive(Boolean(body && body.settings && body.settings.enabled === true))
      sendJson(res, 200, { ok: true, ...writeStoredState(body) })
    } catch (error) { sendJson(res, 400, { ok: false, code: 'state', error: String(error && error.message || error) }) }
    return
  }
  if (pathname === PREFIX + '/room/import') {
    try {
      const room = roomFromArchive(body && body.archive)
      sendJson(res, 200, { ok: true, room })
    } catch (error) { sendJson(res, 400, { ok: false, code: 'archive', error: String(error && error.message || error) }) }
    return
  }
  if (pathname === PREFIX + '/room/export') {
    try {
      const id = cleanText(body && body.id, 32)
      if (!ROOM_ID_RE.test(id)) { sendJson(res, 400, { ok: false, code: 'input', error: '房间标识无效' }); return }
      let room = body && body.room ? cleanStoredRoom(body.room, id) : null
      if (!room) room = readStoredState().rooms.find((item) => item.id === id)
      if (!room) { sendJson(res, 404, { ok: false, code: 'missing', error: '伴工室不存在' }); return }
      const archive = roomToArchive(room)
      sendJson(res, 200, { ok: true, id, filename: archiveFilename(id), archive: archive.toString('base64') })
    } catch (error) { sendJson(res, 500, { ok: false, code: 'export', error: String(error && error.message || error) }) }
    return
  }
  if (pathname === PREFIX + '/resource/fetch') {
    const result = await fetchRemoteResource(body && body.url)
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }
  if (pathname === PREFIX + '/gm/read') {
    const roomId = cleanText(body && body.roomId, 40)
    const ruleId = cleanText(body && body.ruleId, 80)
    if (!gmFilePath(roomId, ruleId)) { sendJson(res, 400, { ok: false, code: 'input', error: '伴工室或规则标识无效' }); return }
    sendJson(res, 200, { ok: true, values: readGmValues(roomId, ruleId) })
    return
  }
  if (pathname === PREFIX + '/gm/write') {
    const result = applyGmOp(body)
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }
  if (pathname === PREFIX + '/command') {
    const id = cleanText(body && body.id, 160)
    const command = cleanText(body && body.command, 2000)
    if (!ID_RE.test(id) || !command || /[\u0000\r\n]/.test(command)) { sendJson(res, 400, { ok: false, code: 'input', error: '命令或规则标识无效' }); return }
    const result = startTask(id, command, body && body.service === true)
    sendJson(res, result.ok ? 200 : 409, result)
    return
  }
  if (pathname === PREFIX + '/stop') {
    const id = cleanText(body && body.id, 160)
    if (!ID_RE.test(id)) { sendJson(res, 400, { ok: false, code: 'input', error: '规则标识无效' }); return }
    const stopped = stopTask(id)
    sendJson(res, 200, { ok: true, stopped })
    return
  }
  if (pathname === PREFIX + '/stop-all') {
    stopAll()
    sendJson(res, 200, { ok: true })
    return
  }
  sendJson(res, 404, { ok: false, error: 'not found' })
}

export function apply(ctx, options = {}) {
  // DSH can re-apply a host bundle in the same process (hot reload / plugin switch).
  // A previous dispose must not permanently brick command launching.
  stopAll()
  disposed = false
  tasks.clear()
  resourceFetcher = typeof options.fetcher === 'function' ? options.fetcher : nativeFetcher
  stateRoot = options.stateRoot ? path.resolve(options.stateRoot) : path.join(options.profileDir ? path.resolve(options.profileDir) : defaultProfileDir(), '.dsh-coffice')
  seedDir = options.seedDir ? path.resolve(options.seedDir) : defaultSeedDir()
  nativeSourceDir = options.nativeDir ? path.resolve(options.nativeDir) : path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'native', 'win-x64')
  nativeStageRoot = options.nativeStageDir ? path.resolve(options.nativeStageDir) : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DeepSeekHarness', 'dsh-coffice', 'bin')
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const dispose = webCtx.webServer.register({ kind: 'prefix', path: PREFIX, handler: handle })
      return () => {
        disposed = true
        stopAll()
        try { if (typeof dispose === 'function') dispose() } catch (error) {}
      }
    }, 'dsh-coffice:web-bridge')
  })
}
