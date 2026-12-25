// Pure logic for dsh-coffice: preferences, validation, rule bundles, phase folding and the layer/playback state machine.
// No DOM and no timers except those injected by the caller, so every branch can be unit-tested in Node.

export const PLUGIN_ID = 'dsh-coffice'
export const PREFS_KEY = 'dsh-coffice.prefs.v1'
export const LEGACY_PREFS_KEY = 'dsh-work-backdrop.prefs.v1'
export const WORKSPACE_KEY = 'dsh-coffice'
export const LEGACY_WORKSPACE_KEY = 'dsh-work-backdrop'
export const LOGIN_SLOT_KEY = 'dsh-coffice.login-slot.v1'
export const LEGACY_LOGIN_SLOT_KEY = 'dsh-work-backdrop.login-slot.v1'
export const ROOM_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
export const USERSCRIPT_SOURCE_MAX = 120000
export const USERSCRIPT_MAX_COUNT = 30
export const ROOM_RULES_MAX_ROOMS = 24
export const ROOM_RULES_MAX_FIELDS = 32
export const RULE_SOURCE_MAX = 512000
export const COMMAND_MAX_LENGTH = 2000
export const MAX_CUSTOM_RULES_PER_GROUP = 24
export const MAX_PACKS = 16
export const RESOURCE_MAX_FILES = 32
export const RESOURCE_MAX_FILE = 65536
export const RESOURCE_MAX_TOTAL = 262144
export const RULE_GROUPS = Object.freeze(['working', 'after', 'returnSession', 'basic', 'switchOn'])
export const DEFAULT_RULE_GROUPS = Object.freeze({ working: true, after: true, returnSession: true, basic: true, switchOn: true })
// Every room, including the bundled Douyin example, is an ordinary user room loaded from disk.
// There are no reserved ids or built-in rooms in the new design.
export const RESERVED_ROOM_IDS = Object.freeze([])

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
  enabled: false,
  autoSwitch: true,
  autoPlay: true,
  autoPauseOnDone: true,
  sessionOpacity: 0.85,
  source: '',
  customUrl: '',
  autoMute: false,
  dnd: false,
  // 总则：整个伴工室（仅 webview 音频）静音，不碰 DSH 会话通知音。
  muteRoom: true,
  keepPlayingInSession: false,
  roomRules: {},
  userscripts: [],
  ruleGroups: { ...DEFAULT_RULE_GROUPS },
  userRooms: [],
  roomPacks: [],
  customRules: {},
  loginSlot: '',
})

const BOOLEAN_KEYS = ['enabled', 'autoSwitch', 'autoPlay', 'autoPauseOnDone', 'autoMute', 'dnd', 'muteRoom', 'keepPlayingInSession']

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
  out.ruleGroups = normalizeRuleGroups(raw.ruleGroups)
  out.userRooms = normalizeUserRooms(raw.userRooms)
  out.roomPacks = normalizeRoomPacks(raw.roomPacks)
  out.customRules = normalizeCustomRules(raw.customRules)
  out.loginSlot = normalizeLoginSlot(raw.loginSlot)
  if (out.userRooms.length === 0) {
    out.enabled = false
    out.source = ''
  } else if (!out.userRooms.some((room) => room.id === out.source)) {
    out.source = out.userRooms[0].id
  }
  return out
}

/** Per-category master switches. Missing or malformed values are on (backwards compatible). */
export function normalizeRuleGroups(raw) {
  const out = { ...DEFAULT_RULE_GROUPS }
  if (!raw || typeof raw !== 'object') return out
  for (const group of RULE_GROUPS) if (typeof raw[group] === 'boolean') out[group] = raw[group]
  return out
}

export function ruleGroupEnabled(prefs, group) {
  return Boolean(prefs && prefs.ruleGroups && prefs.ruleGroups[group] === true)
}

function plainText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function validRoomId(value) {
  return typeof value === 'string' && ROOM_ID_RE.test(value)
}

/** Normalize a relative resource file key. Only files below `resources/` are allowed. */
export function normalizeResourcePath(raw) {
  if (typeof raw !== 'string') return ''
  let value = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value.startsWith('resources/')) return ''
  if (value.length > 160) return ''
  const parts = value.split('/')
  if (parts.length < 2 || parts.some((part) => part === '' || part === '.' || part === '..')) return ''
  if (!parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part))) return ''
  return value
}

/** Resource files shipped with a room. Keys are relative to the room directory. */
export function normalizeResources(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let count = 0
  let total = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= RESOURCE_MAX_FILES) break
    const path = normalizeResourcePath(key)
    if (!path || typeof value !== 'string' || value.length > RESOURCE_MAX_FILE) continue
    if (total + value.length > RESOURCE_MAX_TOTAL) break
    out[path] = value
    count += 1
    total += value.length
  }
  return out
}

/** Extract `// @require ./resources/foo.js` references from a rule source. */
export function parseRuleRequires(source) {
  if (typeof source !== 'string') return []
  const out = []
  const seen = new Set()
  for (const line of source.split(/\r?\n/)) {
    const m = /^\s*\/\/\s*@require\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const ref = m[1].replace(/^['"]|['"]$/g, '').trim()
    if (!ref || seen.has(ref)) continue
    seen.add(ref)
    out.push(ref)
  }
  return out
}

/**
 * Resolve @require lines against a room's resources. Each dependency is prepended once.
 * Local relative paths live under resources/; http(s) URLs are looked up by exact URL in
 * `remoteResources` (the Host downloads and caches them so the guest never needs network/CORS).
 * @returns {{ok: true, code: string, requires: string[]} | {ok: false, error: string, requires: string[]}}
 */
export function resolveRuleResources(source, resources, remoteResources) {
  const refs = parseRuleRequires(source)
  const map = resources && typeof resources === 'object' ? resources : {}
  const remote = remoteResources && typeof remoteResources === 'object' ? remoteResources : {}
  const chunks = []
  const seen = new Set()
  for (const ref of refs) {
    let candidate = ref.replace(/\\/g, '/')
    if (/^https?:\/\//i.test(candidate)) {
      const content = remote[ref]
      if (typeof content !== 'string') return { ok: false, error: 'require-remote-missing:' + ref, requires: refs }
      if (!seen.has(ref)) {
        seen.add(ref)
        chunks.push('/* @require ' + ref.replace(/\*\//g, '* /') + ' */\n' + content)
      }
      continue
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) || candidate.startsWith('//')) return { ok: false, error: 'require-url', requires: refs }
    candidate = candidate.replace(/^\.\//, '')
    const key = normalizeResourcePath(candidate)
    if (!key) return { ok: false, error: 'require-path', requires: refs }
    const content = map[key]
    if (typeof content !== 'string') return { ok: false, error: 'require-missing:' + key, requires: refs }
    if (!seen.has(key)) {
      seen.add(key)
      chunks.push('/* @require ' + key + ' */\n' + content)
    }
  }
  return { ok: true, code: chunks.length ? chunks.join('\n;\n') + '\n;\n' + source : source, requires: refs }
}

/** User rooms. They are ordinary registry entries, stored one per directory in the profile. */
export function normalizeUserRooms(raw) {
  const out = []
  if (!Array.isArray(raw)) return out
  const seen = new Set()
  for (const item of raw) {
    if (out.length >= 24) break
    if (!item || typeof item !== 'object') continue
    if (!validRoomId(item.id) || seen.has(item.id)) continue
    const checked = validateCustomUrl(typeof item.url === 'string' ? item.url : '')
    if (!checked.ok) continue
    // A room contributed live by another DSH host plugin is the only kind allowed to
    // navigate to loopback. The marker and localUrl come from Coffice's host state;
    // room files, room packs and the manual URL form never populate them.
    const provider = item.provider === true
    const live = provider ? validateProviderLocalUrl(item.localUrl) : null
    if (provider && !live.ok) continue
    let label = plainText(item.label, 40)
    if (!label) label = new URL(checked.url).hostname.replace(/^www\./, '').slice(0, 40)
    seen.add(item.id)
    const room = {
      id: item.id, label, url: checked.url, desc: plainText(item.desc, 200),
      login: item.login === true,
      ruleGroups: normalizeRuleGroups(item.ruleGroups),
      resources: normalizeResources(item.resources),
    }
    if (provider) {
      room.provider = true
      room.localUrl = live.url
    }
    out.push(room)
  }
  return out
}

/** One rule authored by a user or imported from a room package. */
export function normalizeCustomRule(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw.id)) return null
  const type = raw.type === 'command' ? 'command' : 'script'
  const rule = {
    id: raw.id,
    type,
    name: plainText(raw.name, 80) || (type === 'command' ? '未命名命令' : '未命名脚本'),
    enabled: raw.enabled !== false,
    source: '',
    command: '',
    service: raw.service === true,
  }
  if (type === 'command') {
    rule.command = plainText(raw.command, COMMAND_MAX_LENGTH)
    rule.service = raw.service === true
    if (!rule.command || /[\u0000\r\n]/.test(rule.command)) return null
  } else {
    rule.source = typeof raw.source === 'string' ? raw.source.slice(0, RULE_SOURCE_MAX) : ''
  }
  return rule
}

/** Rules are stored per room, grouped into the four lifecycle categories. */
export function normalizeCustomRules(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let roomsCount = 0
  for (const roomId of Object.keys(raw)) {
    if (roomsCount >= ROOM_RULES_MAX_ROOMS) break
    if (!validRoomId(roomId)) continue
    const source = raw[roomId]
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    const groups = {}
    let hasRules = false
    for (const group of RULE_GROUPS) {
      const list = []
      const seen = new Set()
      const input = Array.isArray(source[group]) ? source[group] : []
      for (const item of input) {
        if (list.length >= MAX_CUSTOM_RULES_PER_GROUP) break
        const rule = normalizeCustomRule(item)
        if (!rule || seen.has(rule.id)) continue
        seen.add(rule.id)
        list.push(rule)
      }
      groups[group] = list
      if (list.length > 0) hasRules = true
    }
    if (hasRules) { out[roomId] = groups; roomsCount += 1 }
  }
  return out
}

function packMeta(raw) {
  const id = raw.id
  return { id, name: plainText(raw.name, 60) || id, version: plainText(raw.version, 24), author: plainText(raw.author, 60), description: plainText(raw.description, 400) }
}

/** Metadata for an installed room package (rules live in prefs.customRules after installation). */
export function normalizeRoomPackMeta(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!validRoomId(raw.id) || RESERVED_ROOM_IDS.includes(raw.id)) return null
  const roomRaw = raw.room && typeof raw.room === 'object' ? raw.room : raw
  const room = normalizeUserRooms([{ ...roomRaw, id: raw.id }])[0]
  if (!room) return null
  return { ...packMeta(raw), room }
}

export function normalizeRoomPacks(raw) {
  const out = []
  if (!Array.isArray(raw)) return out
  const seen = new Set()
  for (const item of raw) {
    if (out.length >= MAX_PACKS) break
    const meta = normalizeRoomPackMeta(item)
    if (!meta || seen.has(meta.id)) continue
    seen.add(meta.id)
    out.push(meta)
  }
  return out
}

/**
 * Parse an importable room/plugin bundle. Rules in all four categories are validated but only
 * stored in prefs.customRules when the package is installed by the client.
 */
export function parseRoomPack(input) {
  let raw = input
  if (typeof input === 'string') {
    try { raw = JSON.parse(input) } catch (error) { return { ok: false, error: 'json' } }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid' }
  if (raw.format !== undefined && raw.format !== 'dsh-coffice.room.v1') return { ok: false, error: 'format' }
  const roomRaw = raw.room && typeof raw.room === 'object' ? raw.room : { id: raw.id, label: raw.name, url: raw.url, desc: raw.description }
  const id = roomRaw.id || raw.id
  if (!validRoomId(id)) return { ok: false, error: 'id' }
  if (RESERVED_ROOM_IDS.includes(id)) return { ok: false, error: 'reserved' }
  const room = normalizeUserRooms([{ ...roomRaw, id }])[0]
  if (!room) return { ok: false, error: 'url' }
  const rules = normalizeCustomRules({ [id]: raw.rules && typeof raw.rules === 'object' ? raw.rules : {} })[id] || { working: [], after: [], returnSession: [], basic: [] }
  const meta = packMeta({ ...raw, id })
  return { ok: true, pack: { ...meta, room, rules } }
}

/** Build an exportable/shareable package from the current preferences of one room. */
export function exportRoomPack(prefs, roomId) {
  const pref = normalizePrefs(prefs)
  const room = pref.userRooms.find((item) => item.id === roomId) || (pref.roomPacks.find((item) => item.id === roomId) || {}).room
  if (!room) return null
  const meta = pref.roomPacks.find((item) => item.id === roomId) || { id: room.id, name: room.label, version: '1.0.0' }
  return {
    format: 'dsh-coffice.room.v1',
    id: room.id, name: meta.name || room.label, version: meta.version || '1.0.0', author: meta.author || '',
    description: meta.description || room.desc || '', room,
    rules: pref.customRules[roomId] || { working: [], after: [], returnSession: [], basic: [] },
  }
}

/**
 * Split normalized preferences into the on-disk shape: settings.json + one object per
 * rooms/<id>/room.json directory. Resources stay in each room's `resources` map.
 */
export function workspaceToStored(prefs) {
  const p = normalizePrefs(prefs)
  // Provider rooms are live registrations from other plugins, not user data. Their
  // navigation URL lives only for this run, so never write them into room.json.
  const rooms = p.userRooms.filter((room) => room.provider !== true).map((room) => ({
    format: 'dsh-coffice.room.v2',
    id: room.id, label: room.label, desc: room.desc, url: room.url,
    login: room.login === true,
    ruleGroups: normalizeRuleGroups(room.ruleGroups),
    rules: p.customRules[room.id] || { working: [], after: [], returnSession: [], basic: [] },
    resources: normalizeResources(room.resources),
  }))
  const ids = new Set(p.userRooms.map((room) => room.id))
  const source = ids.has(p.source) ? p.source : (rooms[0] ? rooms[0].id : '')
  return {
    settings: {
      format: 'dsh-coffice.settings.v1',
      enabled: p.enabled === true && rooms.length > 0,
      autoSwitch: p.autoSwitch !== false,
      dnd: p.dnd === true,
      // 这些是总则开关；漏存会让“静音 / 回会话续播 / 播放策略”在重载后被悄悄重置。
      autoPlay: p.autoPlay !== false,
      autoPauseOnDone: p.autoPauseOnDone !== false,
      autoMute: p.autoMute === true,
      muteRoom: p.muteRoom !== false,
      keepPlayingInSession: p.keepPlayingInSession === true,
      sessionOpacity: p.sessionOpacity,
      source,
      loginSlot: normalizeLoginSlot(p.loginSlot),
    },
    rooms,
  }
}

/**
 * Build complete runtime preferences from the host's { settings, rooms } read.
 * The active room's ruleGroups become the live per-category switches; all rules remain
 * ordinary customRules. With no rooms the total switch is always forced off.
 */
export function workspaceFromStored(data) {
  const raw = data && typeof data === 'object' ? data : {}
  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {}
  const list = Array.isArray(raw.rooms) ? raw.rooms : []
  const rooms = []
  const customRules = {}
  for (const item of list) {
    if (!item || typeof item !== 'object' || !validRoomId(item.id)) continue
    if (rooms.some((room) => room.id === item.id)) continue
    const room = { id: item.id, label: item.label, url: item.url, desc: item.desc, login: item.login === true, ruleGroups: normalizeRuleGroups(item.ruleGroups), resources: normalizeResources(item.resources) }
    if (item.provider === true) {
      room.provider = true
      room.localUrl = item.localUrl
    }
    rooms.push(room)
    customRules[item.id] = item.rules && typeof item.rules === 'object' ? item.rules : (item.customRules && typeof item.customRules === 'object' ? item.customRules : {})
  }
  // One-time repair of the old bundled Douyin template. Older runs can write these legacy
  // rule bodies back over the profile, so match the shipped text narrowly and leave user edits alone.
  const legacy = customRules.douyin
  if (legacy && typeof legacy === 'object') {
    const repair = (group, id, oldText, newText) => {
      const list = Array.isArray(legacy[group]) ? legacy[group] : []
      legacy[group] = list.map((rule) => rule && rule.id === id && typeof rule.source === 'string' && rule.source === oldText ? { ...rule, source: newText } : rule)
    }
    repair('working', 'douyin-autoPlay',
      '// @require ./resources/douyin-actions.js\n// 干活时把视频浮到最上面并开始播放。想静音播放就把 muted 改成 true。\nstartDouyinPlayback({ muted: false });\n',
      '// @require ./resources/douyin-actions.js\n// 干活时把视频浮到最上面并开始播放；是否静音由「开工自动静音」规则控制。\nstartDouyinPlayback();\n')
    repair('after', 'douyin-autoPause',
      '// 这一轮干活结束后暂停视频。\nstopDouyinPlayback();\n',
      '// @require ./resources/douyin-actions.js\n// 这一轮干活结束后暂停视频。\nstopDouyinPlayback();\n')
    const returnRules = Array.isArray(legacy.returnSession) ? legacy.returnSession : []
    const pausedOnReturn = {
      id: 'douyin-pauseOnReturn', type: 'script', name: '回会话后暂停播放', enabled: true,
      source: '// @require ./resources/douyin-actions.js\n// 回到会话层后暂停伴工室里的播放（例如视频在后台继续播时）。\nstopDouyinPlayback();\n',
    }
    const withoutLegacyKeep = returnRules.filter((rule) => !(rule && rule.id === 'douyin-keepPlayingInSession'))
    const hasPauseOnReturn = withoutLegacyKeep.some((rule) => rule && rule.id === 'douyin-pauseOnReturn')
    if (withoutLegacyKeep.length !== returnRules.length || (returnRules.some((rule) => rule && rule.id === 'douyin-pauseOnReturn') && !!returnRules.some((rule) => rule && rule.id === 'douyin-keepPlayingInSession'))) {
      legacy.returnSession = hasPauseOnReturn ? withoutLegacyKeep : [...withoutLegacyKeep, pausedOnReturn]
    }
  }
  const normalizedRooms = normalizeUserRooms(rooms)
  const ids = new Set(normalizedRooms.map((room) => room.id))
  let source = typeof rawSettings.source === 'string' && ids.has(rawSettings.source) ? rawSettings.source : (normalizedRooms[0] ? normalizedRooms[0].id : 'douyin')
  const active = normalizedRooms.find((room) => room.id === source)
  const prefs = normalizePrefs({
    ...rawSettings,
    source,
    enabled: normalizedRooms.length > 0 && rawSettings.enabled === true,
    ruleGroups: active ? active.ruleGroups : normalizeRuleGroups(rawSettings.ruleGroups),
    userRooms: normalizedRooms,
    customRules,
    roomPacks: [],
    userscripts: [],
  })
  return prefs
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
 * Normalize a link used to import a rule script from a URL. Direct .user.js links are returned
 * as-is; GitHub "blob" links (which open an HTML page) are converted to their raw file URL.
 * The Host still enforces its SSRF guard before fetching anything.
 * @returns {{ok: true, url: string} | {ok: false, error: 'empty'|'invalid'|'protocol'}}
 */
export function normalizeRuleImportUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'empty' }
  let parsed
  try { parsed = new URL(raw.trim()) } catch (error) { return { ok: false, error: 'invalid' } }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, error: 'protocol' }
  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
    const match = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(parsed.pathname)
    if (match) {
      const converted = new URL('https://raw.githubusercontent.com/' + match[1] + '/' + match[2] + '/' + match[3])
      converted.search = ''
      return { ok: true, url: converted.href }
    }
  }
  if (parsed.hash) parsed.hash = ''
  return { ok: true, url: parsed.href }
}

/**
 * Validate a user room link. Only http(s), and never loopback / LAN / link-local hosts.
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

/**
 * A DSH host plugin may contribute a live room whose actual page is served on loopback.
 * This is intentionally narrower than validateCustomUrl: only an explicit loopback host,
 * no embedded credentials, and only when the host marked the room as a provider room.
 */
export function validateProviderLocalUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'empty' }
  let u
  try { u = new URL(raw.trim()) } catch (error) { return { ok: false, error: 'invalid' } }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'protocol' }
  if (u.username || u.password) return { ok: false, error: 'credentials' }
  const host = u.hostname.toLowerCase()
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) return { ok: false, error: 'remote' }
  return { ok: true, url: u.href }
}

/** Effective URL the guest should load, or null when a custom link is invalid (keep the previous page). */
export function resolveUrl(prefs) {
  // Every room, including the example Douyin room, comes from the profile's .dsh-coffice
  // workspace; there are no hard-coded rooms to fall back to.
  if (!prefs || !Array.isArray(prefs.userRooms)) return null
  const room = prefs.userRooms.find((item) => item.id === prefs.source)
  if (!room) return null
  return room.provider === true && room.localUrl ? room.localUrl : room.url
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

/** Session ID of a workspace sidebar row, or undefined for workspace/other rows. */
export function sessionIdFromRowKey(key) {
  if (typeof key !== 'string' || !key.startsWith('session:')) return undefined
  const id = key.slice('session:'.length)
  return id.length > 0 ? id : undefined
}

function attentionKind(status) {
  if (!status || typeof status !== 'object') return null
  if (status.pendingInteraction !== undefined && status.pendingInteraction !== null) return 'pending'
  if (status.completionUnread !== true) return null
  // DSH only marks completionFailed on an unread completion; treat a failure as more
  // urgent than an ordinary unread result.
  return status.completionFailed === true ? 'failed' : 'unread'
}

/**
 * Find the session that currently needs the user's attention. Any pending approval or
 * question wins over a failed completion, which wins over an ordinary unread result.
 * `excludeId` is the conversation already on screen; it must never pull focus from itself.
 * Ties keep the sidebar order, and status-map entries absent from the sidebar still count.
 */
export function pickAttention(current, ids, excludeId) {
  if (!current || typeof current.get !== 'function') return null
  const order = ids && typeof ids[Symbol.iterator] === 'function' ? ids : current.keys()
  const rank = { pending: 0, failed: 1, unread: 2 }
  let picked = null
  let pickedRank = 3
  const seen = new Set()
  function consider(id) {
    if (id === excludeId) return
    const kind = attentionKind(current.get(id))
    if (!kind || rank[kind] >= pickedRank) return
    picked = id
    pickedRank = rank[kind]
  }
  for (const id of order) {
    if (seen.has(id)) continue
    seen.add(id)
    consider(id)
    if (pickedRank === 0) break
  }
  if (pickedRank !== 0) {
    for (const id of current.keys()) {
      if (!seen.has(id)) consider(id)
      if (pickedRank === 0) break
    }
  }
  return picked
}

/**
 * DSH hides unread/completionFailed for the open main-view Session while the page is
 * visible and focused. Coffice's overlay leaves that view open underneath it, so a
 * run that ends behind the overlay needs an explicit completion candidate here.
 * Only mark it when it had no stronger attention already (for example, a pending
 * approval) so its priority does not move down.
 */
export function withCompletionAttention(current, sessionId) {
  if (!current || typeof current.get !== 'function' || sessionId === undefined || sessionId === null) return current
  const status = current.get(sessionId)
  if (!status || typeof status !== 'object' || attentionKind(status) !== null) return current
  const next = new Map(current)
  next.set(sessionId, { ...status, completionUnread: true })
  return next
}

/**
 * DSH also hides an open main-view Session's completion while Coffice still covers it.
 * A running → stopped transition tells us that Session finished behind the overlay even
 * though the status table no longer carries an unread reminder. Do this for every
 * Session, not only the guest's active one: the Coffice settings panel can replace the
 * conversation while DSH still keeps that conversation as its open main view.
 */
export function withFinishedAttention(current, previous) {
  if (!current || typeof current.get !== 'function'
    || !previous || typeof previous.entries !== 'function') return current
  let next = current
  for (const [id, status] of previous) {
    const now = current.get(id)
    if (status && status.running === true && now && now.running === false) {
      next = withCompletionAttention(next, id)
    }
  }
  return next
}

/** Decide how the refresh button should recover/refresh the current guest. */
export function refreshGuestAction(state) {
  const { hasHost, hostReady, nativeMode, nativeState, failed } = state || {}
  if (!hasHost) return 'start'
  if (!hostReady || failed === true) return nativeMode ? 'restart' : 'none'
  // The native helper exits when reload is sent before its document is ready.
  if (nativeMode && nativeState !== 'ready') return 'wait'
  return 'reload'
}

/** Accepted prompt echoes that were not present on the previous snapshot baseline. */
export function unseenSubmissionIds(seen, pendingSubmissions) {
  const fresh = []
  const found = new Set()
  if (!seen || typeof seen.has !== 'function' || !pendingSubmissions || typeof pendingSubmissions[Symbol.iterator] !== 'function') return fresh
  for (const submission of pendingSubmissions) {
    const id = submission && submission.requestId
    if (typeof id !== 'string' || id === '' || seen.has(id) || found.has(id)) continue
    found.add(id)
    fresh.push(id)
  }
  return fresh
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
    const play = Boolean(prefs.autoPlay) && ruleGroupEnabled(prefs, 'working')
    return { position: 'video', intent: play ? 'play' : 'none', muted: play ? Boolean(prefs.autoMute) : null, mode: 'auto-play' }
  }
  // Session layer on top, video layer below.
  // A manual "back to session" during an active run may leave the video playing underneath
  // when the user opts in. Waiting, done, error, idle and a hidden window still pause.
  const manualContinue = pins === 'session' && phase === 'running'
    && prefs.keepPlayingInSession === true && ruleGroupEnabled(prefs, 'returnSession')
  if (manualContinue) return { position: 'session', intent: 'play', muted: Boolean(prefs.autoMute), mode: 'session-play' }
  // "Auto pause when done" owns the completion moment, whether the session layer is on top
  // because automation returned it or because the user manually switched back to it.
  const afterglow = prefs.autoSwitch === true && prefs.dnd !== true
    && phase === 'done' && !(prefs.autoPauseOnDone === true && ruleGroupEnabled(prefs, 'after'))
  if (afterglow) return { position: 'session', intent: 'play', muted: true, mode: 'afterglow' }
  return { position: 'session', intent: 'pause', muted: null, mode: 'below-paused' }
}

/** Load preferences from a localStorage-like object, tolerating absence and corrupt data. */
export function loadPrefs(storage) {
  try {
    let raw = storage && typeof storage.getItem === 'function' ? storage.getItem(PREFS_KEY) : null
    if (!raw && storage && typeof storage.getItem === 'function') raw = storage.getItem(LEGACY_PREFS_KEY)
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
  const ruleDriven = options.ruleDriven === true
  let ruleIntent = 'pause'
  let ruleMuted = null
  let sessionId
  let phase = 'idle'
  let sawRunning = false
  let pins = null
  let autoPosition = 'session'
  // Opening a running session is not a request to leave it. Only an accepted message
  // submission may start the automatic switch to the video layer.
  let messageTriggered = false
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
    if (prefs.autoSwitch && !prefs.dnd && phase === 'running' && messageTriggered) return 'video'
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
    let mode = decision.mode
    let intent = decision.intent
    let muted = decision.muted
    if (ruleDriven) {
      if (!prefs.enabled) {
        mode = 'off'; intent = 'pause'; muted = null
      } else if (!visible) {
        mode = 'hidden'; intent = 'pause'; muted = null
      } else {
        // 规则驱动模式下，手动切换图层只改 position/pin，不改播放意图：
        // 已暂停（例如收工后）手动拉来视频层仍保持暂停，只有规则脚本或页内原生播放可开始播放。
        const play = ruleIntent === 'play'
        intent = play ? 'play' : 'pause'
        muted = play ? (ruleMuted === null ? Boolean(prefs.autoMute) : ruleMuted) : null
        mode = play ? (decision.position === 'video' ? 'auto-play' : 'session-play') : 'below-paused'
      }
    }
    return Object.freeze({
      prefs,
      phase,
      sessionId,
      pins,
      visible,
      position: decision.position,
      intent,
      muted,
      mode,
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

  /** The user sent a message in the currently viewed session; allow one auto entry for this run. */
  function messageSubmitted() {
    if (!prefs.enabled || !prefs.autoSwitch || prefs.dnd) return false
    messageTriggered = true
    // A follow-up sent while this run is active is an explicit request even if the
    // user had previously chosen to stay in the conversation view.
    if (phase === 'running' && pins === 'session') pins = null
    recompute()
    return true
  }

  /** Feed the raw SessionStatus of the currently viewed session (or undefined/null for none). */
  function observe(status) {
    const raw = phaseOfStatus(status)
    if (raw === 'running') {
      if (phase !== 'running') {
        const isNewInterval = phase === 'idle' || phase === 'done' || phase === 'error'
        phase = 'running'
        sawRunning = true
        ruleIntent = 'pause'
        ruleMuted = null
        if (isNewInterval && pins === 'session') {
          pins = null
          autoPosition = 'session'
        }
      }
    } else if (raw === 'waiting') {
      messageTriggered = false
      phase = 'waiting'
      sawRunning = true
    } else if (phase === 'running' || phase === 'waiting') {
      messageTriggered = false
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
    messageTriggered = false
    cancelTimer()
    // Without a mounted conversation (plugin panel, empty screen, loading) there is nothing to
    // put the video layer under: fall back to the session position so the video pauses.
    autoPosition = next !== undefined && prefs.enabled ? wasCommitted : 'session'
    recompute()
  }

  function setPrefs(patch) {
    const prev = prefs
    prefs = normalizePrefs({ ...prefs, ...(patch || {}) })
    if (!prefs.enabled || !prefs.autoSwitch || prefs.dnd) messageTriggered = false
    if (prev.source !== prefs.source || prev.enabled !== prefs.enabled) {
      ruleIntent = 'pause'
      ruleMuted = null
    }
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
    if (!prefs.enabled) return
    const pos = currentPosition()
    cancelTimer()
    const target = type === 'toggle'
      ? (pos === 'video' ? 'session' : 'video')
      : type === 'show' ? 'video' : type === 'hide' ? 'session' : null
    if (target === null) return
    messageTriggered = false
    if (target === 'video') {
      pins = 'video'
      // Entering the room manually is an explicit request to watch, whether the
      // conversation is idle or a finished task had auto-paused the video.
      if (ruleDriven) {
        ruleIntent = 'play'
        ruleMuted = null
      }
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

  /** Rule scripts decide whether the guest plays or pauses (Tampermonkey-like behavior). */
  function setRulePlayback(intent, muted) {
    if (!ruleDriven || (intent !== 'play' && intent !== 'pause')) return false
    // coffice.play() without an explicit muted flag means "start/keep playing, leave mute state
    // alone". This makes an independent mute rule (e.g. 开工自动静音 calling play({muted:true}))
    // order-independent with the generic auto-play rule; with no mute rule the default is unmuted.
    const nextMuted = intent === 'play'
      ? (typeof muted === 'boolean' ? muted : (ruleIntent === 'play' ? ruleMuted : null))
      : null
    if (ruleIntent === intent && ruleMuted === nextMuted) return false
    ruleIntent = intent
    ruleMuted = nextMuted
    recompute()
    return true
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

  return { getSnapshot, subscribe, observe, setSession, setPrefs, command, setVisible, setHealth, setRulePlayback, messageSubmitted, dispose }
}
