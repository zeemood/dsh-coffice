// Room registry for dsh-work-backdrop.
// A "room" bundles a URL, declarative settings (shown in 伴工室规章制度) and optional
// guest-script hooks. Built-in 抖音 / 自定义链接 rooms use the same API as third-party rooms.

export const ROOM_API_VERSION = 1
export const ROOM_HOOKS = ['play', 'pause', 'onLoad', 'onEnter', 'onLeave']
export const ROOM_RULE_TYPES = ['toggle', 'text', 'textarea', 'select', 'number']

export const CORE_RULE_FIELDS = Object.freeze([
  { key: 'enabled', type: 'toggle', labelKey: 'settings.enabled', descKey: 'settings.enabledDesc' },
  { key: 'autoSwitch', type: 'toggle', labelKey: 'settings.autoSwitch', descKey: 'settings.autoSwitchDesc' },
  { key: 'autoPlay', type: 'toggle', labelKey: 'settings.autoPlay', descKey: 'settings.autoPlayDesc' },
  { key: 'autoPauseOnDone', type: 'toggle', labelKey: 'settings.autoPause', descKey: 'settings.autoPauseDesc' },
  { key: 'keepPlayingInSession', type: 'toggle', labelKey: 'settings.keepPlayingInSession', descKey: 'settings.keepPlayingInSessionDesc' },
  { key: 'autoMute', type: 'toggle', labelKey: 'settings.autoMute', descKey: 'settings.autoMuteDesc' },
  { key: 'dnd', type: 'toggle', labelKey: 'settings.dnd', descKey: 'settings.dndDesc' },
])

function roomText(value, max) {
  return typeof value === 'string' ? value.slice(0, max || 2000) : ''
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function roomResources(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let total = 0
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string' || value.length > 100000) continue
    if (total + value.length > 1000000) break
    const clean = key.replace(/\\/g, '/').replace(/^\.\//, '')
    const parts = clean.split('/')
    if (!clean.startsWith('resources/') || clean.length > 160) continue
    if (parts.length < 2 || !parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part))) continue
    out[clean] = value
    total += value.length
  }
  return out
}

export function normalizeRoomRule(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(raw.key)) return null
  const type = ROOM_RULE_TYPES.includes(raw.type) ? raw.type : 'toggle'
  const rule = {
    key: raw.key,
    type,
    labelKey: roomText(raw.labelKey, 120),
    label: roomText(raw.label, 120),
    descKey: roomText(raw.descKey, 120),
    desc: roomText(raw.desc, 500),
    placeholder: roomText(raw.placeholder, 200),
  }
  if (type === 'toggle') {
    rule.default = raw.default === true
  } else if (type === 'select') {
    const list = Array.isArray(raw.options) ? raw.options.slice(0, 30) : []
    const options = []
    for (const item of list) {
      if (typeof item === 'string') options.push({ value: item.slice(0, 120), label: item.slice(0, 120) })
      else if (item && typeof item === 'object' && item.value !== undefined) {
        options.push({ value: String(item.value).slice(0, 120), label: roomText(item.label, 120) || String(item.value).slice(0, 120) })
      }
    }
    if (options.length === 0) options.push({ value: '', label: '' })
    rule.options = options
    rule.default = options.some((o) => o.value === String(raw.default)) ? String(raw.default) : options[0].value
  } else if (type === 'number') {
    rule.min = finiteOr(raw.min, -1e12)
    rule.max = finiteOr(raw.max, 1e12)
    if (rule.max < rule.min) { const tmp = rule.min; rule.min = rule.max; rule.max = tmp }
    rule.step = Math.abs(finiteOr(raw.step, 1)) || 1
    rule.default = Math.min(rule.max, Math.max(rule.min, finiteOr(raw.default, 0)))
  } else {
    rule.default = roomText(raw.default, type === 'textarea' ? 4000 : 500)
    rule.maxLength = Math.max(1, Math.min(4000, Math.round(finiteOr(raw.maxLength, type === 'textarea' ? 2000 : 200))))
  }
  return rule
}

/** Validate and copy a third-party room definition. Returns null when unusable. */
export function normalizeRoomDefinition(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(raw.id)) return null
  const rules = []
  const seen = new Set()
  if (Array.isArray(raw.rules)) {
    for (const item of raw.rules) {
      if (rules.length >= 24) break
      const rule = normalizeRoomRule(item)
      if (!rule || seen.has(rule.key)) continue
      seen.add(rule.key)
      rules.push(rule)
    }
  }
  const scripts = {}
  if (raw.scripts && typeof raw.scripts === 'object') {
    for (const hook of ROOM_HOOKS) {
      const value = raw.scripts[hook]
      if (typeof value === 'function' || typeof value === 'string') scripts[hook] = value
    }
  }
  const room = {
    id: raw.id,
    builtin: raw.builtin === true,
    labelKey: roomText(raw.labelKey, 120),
    label: roomText(raw.label, 120) || raw.id,
    descKey: roomText(raw.descKey, 120),
    desc: roomText(raw.desc, 500),
    url: roomText(raw.url, 2048),
    login: raw.login === true,
    resources: roomResources(raw.resources),
    rules,
    scripts,
  }
  if (typeof raw.resolveUrl === 'function') room.resolveUrl = raw.resolveUrl
  return room
}

/** Current value of one declarative rule, normalized to its declared type. */
export function getRoomRuleValue(room, stored, field) {
  const values = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  const raw = Object.prototype.hasOwnProperty.call(values, field.key) ? values[field.key] : undefined
  if (field.type === 'toggle') return typeof raw === 'boolean' ? raw : field.default === true
  if (field.type === 'number') {
    const n = finiteOr(raw, field.default)
    return Math.min(field.max, Math.max(field.min, n))
  }
  if (field.type === 'select') {
    const s = raw === undefined ? field.default : String(raw)
    return field.options.some((o) => o.value === s) ? s : field.default
  }
  if (typeof raw === 'string') return raw.slice(0, field.maxLength || 4000)
  return field.default
}

export function getRoomRuleValues(room, stored) {
  const out = {}
  if (!room || !Array.isArray(room.rules)) return out
  for (const field of room.rules) out[field.key] = getRoomRuleValue(room, stored, field)
  return out
}

/** Build a registry. Each plugin runtime owns one; third-party rooms register through it. */
export function createRoomRegistry(options = {}) {
  const validateUrl = typeof options.validateUrl === 'function' ? options.validateUrl : null
  const rooms = new Map()
  const listeners = new Set()

  function emit() {
    for (const fn of [...listeners]) { try { fn(list()) } catch (error) { /* listener must not break the registry */ } }
  }

  function list() { return [...rooms.values()] }

  function checkedUrl(def) {
    if (!def.url || !validateUrl) return
    let result
    try { result = validateUrl(def.url) } catch (error) { throw new Error('invalid room url: ' + def.url) }
    if (result && result.ok === false) throw new Error('invalid room url: ' + def.url)
  }

  function register(raw) {
    const def = normalizeRoomDefinition(raw)
    if (!def) throw new TypeError('invalid room definition')
    const existing = rooms.get(def.id)
    if (existing && existing.builtin && def.builtin !== true) throw new Error('room id is built-in: ' + def.id)
    checkedUrl(def)
    rooms.set(def.id, def)
    emit()
    return () => unregister(def.id)
  }

  function unregister(id) {
    const existing = rooms.get(id)
    if (!existing || existing.builtin) return false
    rooms.delete(id)
    emit()
    return true
  }

  function get(id) { return rooms.get(id) || null }
  function has(id) { return rooms.has(id) }
  function subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } }

  function resolveUrl(prefs) {
    if (!prefs || typeof prefs !== 'object') return null
    const room = rooms.get(prefs.source)
    if (!room) return null
    if (typeof room.resolveUrl === 'function') {
      try { const url = room.resolveUrl(prefs); return typeof url === 'string' && url ? url : null } catch (error) { return null }
    }
    return room.url || null
  }

  return { apiVersion: ROOM_API_VERSION, register, unregister, get, has, list, subscribe, resolveUrl }
}

/** Resolve one guest-script hook for a room. Hook exceptions never escape into the host. */
export function resolveRoomScript(room, hook, context) {
  if (!room || !room.scripts) return null
  const value = room.scripts[hook]
  if (typeof value === 'string') return value
  if (typeof value === 'function') {
    try { const result = value(context || {}); return typeof result === 'string' && result ? result : null } catch (error) { return null }
  }
  return null
}

export function createDouyinRoom({ douyinUrl, buildPlayScript, pauseScript }) {
  return {
    id: 'douyin',
    builtin: true,
    labelKey: 'room.douyin',
    descKey: 'room.douyinDesc',
    url: douyinUrl,
    login: true,
    rules: [
      {
        key: 'autoContinue',
        type: 'toggle',
        default: true,
        labelKey: 'room.douyin.autoContinue',
        descKey: 'room.douyin.autoContinueDesc',
      },
    ],
    scripts: {
      play: (context) => buildPlayScript({ muted: context.muted === true, autoContinue: context.rules.autoContinue !== false }),
      pause: pauseScript,
    },
  }
}

export function createCustomRoom({ validateUrl, buildPlayScript, pauseScript }) {
  return {
    id: 'custom',
    builtin: true,
    labelKey: 'room.custom',
    descKey: 'room.customDesc',
    login: false,
    rules: [],
    resolveUrl: (prefs) => {
      const result = validateUrl(prefs.customUrl)
      return result && result.ok === true ? result.url : null
    },
    scripts: {
      play: (context) => buildPlayScript({ muted: context.muted === true, autoContinue: false }),
      pause: pauseScript,
    },
  }
}
