// Host half of dsh-coffice: per-profile room files, command runner and archive helpers.
// It never starts a listener of its own; it only registers a prefix on DSH's existing web server.
// Every room lives under <profile>/.dsh-coffice/rooms/<id>/ (room.json + resources/); settings
// live in <profile>/.dsh-coffice/settings.json. There are no built-in rooms in code: the seed/
// directory is copied once on first run, and afterwards it is ordinary editable user data.

import { spawn, execFile } from 'node:child_process'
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
const RESOURCE_MAX_FILES = 32
const RESOURCE_MAX_FILE = 65536
const RESOURCE_MAX_TOTAL = 262144
const ARCHIVE_MAX_BYTES = 2 * 1024 * 1024
const REMOTE_RESOURCE_MAX_BYTES = 512 * 1024
const REMOTE_RESOURCE_TIMEOUT_MS = 12000
const REMOTE_RESOURCE_TTL_MS = 6 * 60 * 60 * 1000
const REMOTE_RESOURCE_MAX_REDIRECTS = 4
const tasks = new Map()
let disposed = false
let stateRoot = ''
let seedDir = ''
let resourceFetcher = null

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

async function downloadRemoteResource(validated) {
  if (typeof resourceFetcher !== 'function') throw new Error('当前环境不支持下载远程资源')
  let current = validated.url
  for (let hop = 0; hop <= REMOTE_RESOURCE_MAX_REDIRECTS; hop++) {
    const checked = validateRemoteResourceUrl(current)
    if (!checked.ok) throw new Error(checked.error)
    const response = await resourceFetcher(checked.url, {
      redirect: 'manual',
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(REMOTE_RESOURCE_TIMEOUT_MS) : undefined,
      headers: { accept: 'application/javascript, text/javascript, text/plain, */*', 'user-agent': 'dsh-coffice/0.3' },
    })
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
        source: type === 'script' && typeof rule.source === 'string' ? rule.source.slice(0, 60000) : '',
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
  if (fs.existsSync(roomsDir)) {
    for (const entry of fs.readdirSync(roomsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !ROOM_ID_RE.test(entry.name)) continue
      const roomDir = path.join(roomsDir, entry.name)
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(roomDir, 'room.json'), 'utf8'))
        const room = cleanStoredRoom(raw, entry.name)
        if (!room) { warnings.push(entry.name + ': invalid room.json'); continue }
        room.resources = readRoomResources(roomDir)
        rooms.push(room)
      } catch (error) { warnings.push(entry.name + ': ' + String(error && error.message || error)) }
    }
  }
  if (rooms.length === 0) { settings.enabled = false; settings.source = '' }
  else if (!rooms.some((room) => room.id === settings.source)) settings.source = rooms[0].id
  return { ok: true, root: stateRoot, seeded: first, settings, rooms, warnings }
}

function writeStoredState(body) {
  if (!stateRoot) throw new Error('state root is not initialized')
  const rawSettings = body && body.settings && typeof body.settings === 'object' ? body.settings : {}
  const rawRooms = Array.isArray(body && body.rooms) ? body.rooms : []
  const rooms = []
  const seen = new Set()
  for (const item of rawRooms) {
    const room = cleanStoredRoom(item)
    if (!room || seen.has(room.id)) continue
    seen.add(room.id)
    rooms.push(room)
  }
  const settings = normalizeStoredSettings(rawSettings)
  settings.enabled = rooms.length > 0 && rawSettings.enabled === true
  if (!seen.has(settings.source)) settings.source = rooms[0] ? rooms[0].id : ''
  if (rooms.length === 0) settings.enabled = false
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
    if (!entry.isDirectory() || seen.has(entry.name)) continue
    if (ROOM_ID_RE.test(entry.name)) fs.rmSync(path.join(stateRoot, 'rooms', entry.name), { recursive: true, force: true })
  }
  const gmRoot = path.join(stateRoot, 'gm')
  if (fs.existsSync(gmRoot)) {
    for (const entry of fs.readdirSync(gmRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && ROOM_ID_RE.test(entry.name) && !seen.has(entry.name)) {
        fs.rmSync(path.join(gmRoot, entry.name), { recursive: true, force: true })
      }
    }
  }
  return readStoredState()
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
    try { sendJson(res, 200, readStoredState()) } catch (error) { sendJson(res, 500, { ok: false, error: String(error && error.message || error) }) }
    return
  }
  if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
  if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, code: 'origin', error: '请求格式不受支持' }); return }
  let body
  try { body = await readBody(req, pathname === PREFIX + '/state' || pathname === PREFIX + '/room/import' ? 4 * 1024 * 1024 : pathname === PREFIX + '/gm/write' ? 350 * 1024 : 16 * 1024) } catch (error) { sendJson(res, 400, { ok: false, code: 'body', error: '请求体无效' }); return }
  if (pathname === PREFIX + '/state') {
    try { sendJson(res, 200, { ok: true, ...writeStoredState(body) }) } catch (error) { sendJson(res, 400, { ok: false, code: 'state', error: String(error && error.message || error) }) }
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
  resourceFetcher = typeof options.fetcher === 'function' ? options.fetcher : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
  stateRoot = options.stateRoot ? path.resolve(options.stateRoot) : path.join(options.profileDir ? path.resolve(options.profileDir) : defaultProfileDir(), '.dsh-coffice')
  seedDir = options.seedDir ? path.resolve(options.seedDir) : defaultSeedDir()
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
