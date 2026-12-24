// Tampermonkey-style userscript metadata and compatibility helpers for dsh-coffice.
// Pure parsing / matching lives here so it can be unit-tested in Node.

export const GM_STORE_KEY = 'dsh-coffice.gm.v1'
export const GM_MESSAGE_PREFIX = '__dsh_work_lounge_gm__'
export const USERSCRIPT_HEADER_MISSING = 'header-missing'
export const USERSCRIPT_PATTERN_MISSING = 'pattern-missing'
export const USERSCRIPT_RUN_AT = ['document-start', 'document-body', 'document-end', 'document-idle']

/** Parse a Tampermonkey metadata block. Matching directives are optional here; the rule
 * editor uses this to map @name/@run-at and the runtime checks @match/@include/@exclude. */
export function parseUserscript(source) {
  const text = String(source === undefined || source === null ? '' : source).replace(/\r\n?/g, '\n')
  const header = /\/\/\s*==UserScript==\s*([\s\S]*?)\/\/\s*==\/UserScript==/i.exec(text)
  if (!header) return { hasHeader: false, meta: null }
  const meta = {
    name: '', namespace: '', version: '', description: '', author: '',
    matches: [], includes: [], excludes: [], grants: [], requires: [], resources: [],
    connects: [], updateUrl: '', downloadUrl: '', runAt: 'document-idle',
  }
  for (const rawLine of header[1].split('\n')) {
    const line = rawLine.replace(/^\s*\/\/\s?/, '').trim()
    if (!line.startsWith('@')) continue
    const m = /^@([^\s]+)(?:\s+(.*))?$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = (m[2] || '').trim()
    if (!value) continue
    if (key === 'name' && !meta.name) meta.name = value.slice(0, 120)
    else if (key === 'namespace') meta.namespace = value.slice(0, 200)
    else if (key === 'version') meta.version = value.slice(0, 40)
    else if (key === 'description') meta.description = value.slice(0, 500)
    else if (key === 'author') meta.author = value.slice(0, 120)
    else if (key === 'match') meta.matches.push(value)
    else if (key === 'include') meta.includes.push(value)
    else if (key === 'exclude') meta.excludes.push(value)
    else if (key === 'require') meta.requires.push(value.slice(0, 500))
    else if (key === 'resource') meta.resources.push(value.slice(0, 500))
    else if (key === 'connect') meta.connects.push(value)
    else if (key === 'updateurl') meta.updateUrl = value.slice(0, 500)
    else if (key === 'downloadurl') meta.downloadUrl = value.slice(0, 500)
    else if (key === 'grant') {
      for (const g of value.split(/[\s,]+/)) if (g) meta.grants.push(g)
    }
    else if (key === 'run-at') meta.runAt = USERSCRIPT_RUN_AT.includes(value.toLowerCase()) ? value.toLowerCase() : 'document-idle'
  }
  for (const key of ['matches', 'includes', 'excludes', 'grants', 'requires', 'resources', 'connects']) meta[key] = [...new Set(meta[key])]
  if (!meta.name) meta.name = meta.namespace || '未命名脚本'
  return { hasHeader: true, meta }
}

/** Metadata summary for the rule editor; plain JS rules report hasHeader=false. */
export function inspectRuleScript(source) {
  const parsed = parseUserscript(source)
  const meta = parsed.meta
  return {
    tampermonkey: parsed.hasHeader,
    name: meta ? meta.name : '',
    version: meta ? meta.version : '',
    description: meta ? meta.description : '',
    runAt: meta ? meta.runAt : 'document-idle',
    matches: meta ? [...meta.matches, ...meta.includes] : [],
    excludes: meta ? meta.excludes : [],
    grants: meta ? meta.grants : [],
    hasPatterns: Boolean(meta && (meta.matches.length > 0 || meta.includes.length > 0)),
  }
}

/** A plain rule snippet always applies; a metadata block restricts by @match/@include/@exclude.
 * If a header exists without @match/@include, it is treated as room-wide rather than silently skipped. */
export function ruleScriptApplies(source, url) {
  const info = inspectRuleScript(source)
  if (!info.tampermonkey || !info.hasPatterns) return true
  return matchesUserscript(parseUserscript(source).meta, url)
}

/** Where the page lifecycle should try to start a rule script. */
export function scriptTiming(rule) {
  const info = inspectRuleScript(rule && rule.source)
  if (!info.tampermonkey) return 'idle'
  if (info.runAt === 'document-start') return 'document-start'
  return info.runAt !== 'document-idle' ? 'early' : 'idle'
}

/** One WebView2 document-start payload: top-frame only, URL-filtered, failure-isolated. */
export function buildDocumentStartScript(entries) {
  const prepared = (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && typeof entry.code === 'string' && entry.code)
  if (prepared.length === 0) return ''
  const guard = (meta) => {
    const hasPatterns = Boolean(meta && ((meta.matches || []).length > 0 || (meta.includes || []).length > 0))
    if (!hasPatterns) return 'true'
    const encoded = JSON.stringify(meta).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    return 'matchesUserscript(' + encoded + ', __cofficeStartupUrl)'
  }
  const calls = prepared.map((entry) => [
    '  (function () {',
    '    if (!(' + guard(entry.meta) + ')) return;',
    '    var name = ' + JSON.stringify(entry.meta && entry.meta.name || '') + ';',
    '    try {',
    '      var value = (',
    entry.code,
    '      );',
    '      Promise.resolve(value).catch(function (error) { warn(name, error); });',
    '    } catch (error) { warn(name, error); }',
    '  })();',
  ].join('\n')).join('\n')
  return [
    '(function () {',
    '  if (window.top !== window) return;',
    '  var __cofficeStartupUrl = String(window.location.href || "");',
    '  function warn(name, error) { try { console.warn("[dsh-coffice] document-start script failed: " + name, error); } catch (ignored) {} }',
    ...['globSource', 'onePattern', 'matchPattern', 'matchInclude', 'matchesUserscript'].map((name) => {
      const fn = { globSource, onePattern, matchPattern, matchInclude, matchesUserscript }[name]
      return '  ' + fn.toString()
    }),
    calls,
    '})();',
  ].join('\n')
}

/** Legacy-ish helper retained for callers that require an explicit @match/@include header. */
export function parseExplicitUserscript(source) {
  const parsed = parseUserscript(source)
  if (!parsed.hasHeader) return { ok: false, error: USERSCRIPT_HEADER_MISSING, meta: null }
  if (parsed.meta.matches.length === 0 && parsed.meta.includes.length === 0) return { ok: false, error: USERSCRIPT_PATTERN_MISSING, meta: parsed.meta }
  return { ok: true, error: null, meta: parsed.meta }
}

function globSource(pattern) {
  let out = ''
  for (const ch of String(pattern)) {
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += ch.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  }
  return out
}

/** Chrome-style match pattern, including <all_urls>, hosts and *.example.com wildcards. */
export function matchPattern(pattern, url) {
  if (typeof pattern !== 'string' || !pattern) return false
  let u
  try { u = new URL(String(url)) } catch (error) { return false }
  if (pattern === '<all_urls>') return /^(https?|file|ftp):$/.test(u.protocol)
  if (pattern === '*') return /^https?:$/.test(u.protocol)
  const m = /^(\*|https?|ftp|file):\/\/([^/]*)(\/.*)?$/.exec(pattern)
  if (!m) return false
  const scheme = m[1]
  const host = m[2].toLowerCase()
  const path = m[3] || '/*'
  if (scheme === '*') { if (!/^https?:$/.test(u.protocol)) return false }
  else if (u.protocol !== scheme + ':') return false
  const target = u.hostname.toLowerCase()
  if (host !== '*') {
    if (host.startsWith('*.')) {
      const base = host.slice(2)
      if (target !== base && !target.endsWith('.' + base)) return false
    } else if (target !== host) return false
  }
  const targetPath = (u.pathname || '/') + (u.search || '')
  try { return new RegExp('^' + globSource(path) + '$').test(targetPath) } catch (error) { return false }
}

export function matchInclude(pattern, url) {
  if (typeof pattern !== 'string' || !pattern) return false
  const regex = /^\/(.*)\/([dgimsuvy]*)$/.exec(pattern)
  if (regex) {
    try { const rx = new RegExp(regex[1], regex[2]); rx.lastIndex = 0; return rx.test(String(url)) } catch (error) { return false }
  }
  try { return new RegExp('^' + globSource(pattern) + '$').test(String(url)) } catch (error) { return false }
}

function onePattern(pattern, url) {
  return matchPattern(pattern, url) || matchInclude(pattern, url)
}

export function matchesUserscript(meta, url) {
  if (!meta || !url) return false
  const positive = (meta.matches || []).some((p) => matchPattern(p, url))
    || (meta.includes || []).some((p) => matchInclude(p, url))
  if (!positive) return false
  if ((meta.excludes || []).some((p) => onePattern(p, url))) return false
  return true
}

/** Enabled, parseable scripts whose @match / @include cover url. */
export function userscriptsForUrl(records, url) {
  const out = []
  if (!Array.isArray(records)) return out
  for (const record of records) {
    if (!record || record.enabled === false) continue
    const parsed = parseExplicitUserscript(record.source)
    if (!parsed.ok) continue
    if (matchesUserscript(parsed.meta, url)) out.push({ record, meta: parsed.meta })
  }
  return out
}

export function formatUserscriptMatch(meta) {
  if (!meta) return ''
  const all = [...(meta.matches || []), ...(meta.includes || [])]
  return all.length > 2 ? all.slice(0, 2).join(' , ') + ' …' : all.join(' , ')
}

export function generateUserscriptId() {
  return 'us-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
}

export function userscriptTemplate(url) {
  let match = 'https://www.douyin.com/*'
  try {
    if (typeof url === 'string' && /^https?:/i.test(url)) match = new URL(url).origin + '/*'
  } catch (error) { /* keep the default */ }
  return [
    '// ==UserScript==',
    '// @name         我的脚本',
    '// @namespace    local',
    '// @version      0.1',
    '// @description  在当前伴工室页面中执行的脚本',
    '// @match        ' + match,
    '// @run-at       document-idle',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    '// ==/UserScript==',
    '',
    '(function () {',
    "  'use strict'",
    '  const count = GM_getValue(\'count\', 0) + 1',
    '  GM_setValue(\'count\', count)',
    '  console.log(\'script ran\', count)',
    '})()',
    '',
  ].join('\n')
}

function cloneJson(value, max) {
  try {
    const text = JSON.stringify(value)
    if (text === undefined || text.length > max) return undefined
    return JSON.parse(text)
  } catch (error) { return undefined }
}

export function normalizeGmStore(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const scriptId of Object.keys(raw)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(scriptId)) continue
    const source = raw[scriptId]
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    const values = {}
    let count = 0
    for (const key of Object.keys(source)) {
      if (count >= 200) break
      const value = cloneJson(source[key], 100000)
      if (value === undefined && source[key] !== undefined) continue
      values[key] = value
      count += 1
    }
    out[scriptId] = values
  }
  return out
}

export function gmValuesFor(store, scriptId) {
  const source = store && store[scriptId]
  if (!source || typeof source !== 'object') return {}
  return cloneJson(source, 300000) || {}
}

export function parseGmMessage(text, token) {
  if (typeof text !== 'string' || typeof token !== 'string') return null
  const prefix = GM_MESSAGE_PREFIX + token + '|'
  if (!text.startsWith(prefix)) return null
  try {
    const payload = JSON.parse(text.slice(prefix.length))
    if (!payload || typeof payload !== 'object') return null
    if (typeof payload.scriptId !== 'string' || typeof payload.op !== 'string') return null
    return payload
  } catch (error) { return null }
}

/**
 * Build the script evaluated inside the guest after page ready.
 * The userscript source is executed through new Function with GM_* shims injected.
 */
export function buildUserscriptBootstrap(context) {
  const record = context.record
  const meta = context.meta
  const token = JSON.stringify(String(context.token || ''))
  const prefix = JSON.stringify(GM_MESSAGE_PREFIX)
  const scriptId = JSON.stringify(record.id)
  const valuesJson = JSON.stringify(context.values || {})
  const metaJson = JSON.stringify(meta || {})
  const sourceJson = JSON.stringify(record.source || '')
  return `(() => {
  var __dwbPrefix = ${prefix};
  var __dwbToken = ${token};
  var __dwbScriptId = ${scriptId};
  var __dwbValues = ${valuesJson};
  var __dwbMeta = ${metaJson};
  function __dwbSend(payload) {
    try {
      payload.scriptId = __dwbScriptId;
      var line = __dwbPrefix + __dwbToken + '|' + JSON.stringify(payload);
      try { console.log(line); } catch (error) {}
      try { if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') window.chrome.webview.postMessage(line); } catch (error) {}
    } catch (error) {}
  }
  function GM_getValue(key, defaultValue) {
    try { return Object.prototype.hasOwnProperty.call(__dwbValues, key) ? __dwbValues[key] : defaultValue; }
    catch (error) { return defaultValue; }
  }
  function GM_setValue(key, value) {
    try {
      var clone; try { var text = JSON.stringify(value); if (text === undefined || text.length > 100000) return; clone = JSON.parse(text); } catch (error) { return; }
      __dwbValues[key] = clone;
      __dwbSend({ op: 'set', key: String(key), value: clone });
    } catch (error) {}
  }
  function GM_deleteValue(key) {
    try { delete __dwbValues[key]; __dwbSend({ op: 'delete', key: String(key) }); } catch (error) {}
  }
  function GM_listValues() {
    try { return Object.keys(__dwbValues); } catch (error) { return []; }
  }
  function GM_addStyle(css) {
    try {
      var style = document.createElement('style');
      style.textContent = String(css);
      (document.head || document.documentElement).appendChild(style);
      return style;
    } catch (error) { return null; }
  }
  function GM_log() {
    try { console.log.apply(console, arguments); } catch (error) {}
  }
  function GM_openInTab(url) {
    try { return window.open(String(url), '_blank'); } catch (error) { return null; }
  }
  function GM_xmlhttpRequest(details) {
    var controller = null;
    try { if (typeof AbortController === 'function') controller = new AbortController(); } catch (error) {}
    if (!details || typeof details.url !== 'string') return { abort: function () {} };
    var opts = { method: String(details.method || 'GET').toUpperCase(), headers: details.headers || {}, credentials: details.anonymous ? 'omit' : 'include', signal: controller ? controller.signal : undefined };
    if (details.data !== undefined) opts.body = details.data;
    Promise.resolve().then(function () { return fetch(details.url, opts); }).then(function (res) {
      return res.text().then(function (text) {
        var payload = { status: res.status, statusText: res.statusText, responseText: text, finalUrl: res.url, responseHeaders: '' };
        var response = text;
        if (details.responseType === 'json') { try { response = JSON.parse(text); } catch (error) { response = null; } }
        payload.response = response;
        try { if (typeof details.onload === 'function') details.onload(payload); else if (typeof details.onreadystatechange === 'function') details.onreadystatechange(payload); } catch (error) {}
      });
    }).catch(function (error) {
      try { if (typeof details.onerror === 'function') details.onerror({ error: String((error && error.message) || error), status: 0, responseText: '' }); } catch (err) {}
    });
    return { abort: function () { try { if (controller) controller.abort(); } catch (error) {} } };
  }
  var GM_info = { script: __dwbMeta, scriptHandler: 'dsh-work-lounge', version: '1.0' };
  var GM = {
    getValue: function (k, d) { return Promise.resolve(GM_getValue(k, d)); },
    setValue: function (k, v) { return Promise.resolve(GM_setValue(k, v)); },
    deleteValue: function (k) { return Promise.resolve(GM_deleteValue(k)); },
    listValues: function () { return Promise.resolve(GM_listValues()); },
    addStyle: GM_addStyle,
    xmlHttpRequest: GM_xmlhttpRequest,
    info: GM_info,
  };
  var unsafeWindow = window;
  try {
    window.GM_getValue = GM_getValue; window.GM_setValue = GM_setValue; window.GM_deleteValue = GM_deleteValue;
    window.GM_listValues = GM_listValues; window.GM_addStyle = GM_addStyle; window.GM_log = GM_log;
    window.GM_openInTab = GM_openInTab; window.GM_xmlhttpRequest = GM_xmlhttpRequest; window.GM_info = GM_info;
    window.GM = GM; window.unsafeWindow = window;
  } catch (error) {}
  try {
    var __dwbFn = new Function('GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addStyle', 'GM_log', 'GM_openInTab', 'GM_xmlhttpRequest', 'GM_info', 'GM', 'unsafeWindow', ${sourceJson});
    var __dwbResult = __dwbFn(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addStyle, GM_log, GM_openInTab, GM_xmlhttpRequest, GM_info, GM, unsafeWindow);
    if (__dwbResult && typeof __dwbResult.then === 'function') {
      __dwbResult.catch(function (error) { try { console.warn('[dsh-work-lounge] userscript failed: ' + __dwbMeta.name, error); } catch (err) {} });
    }
  } catch (error) {
    try { console.warn('[dsh-work-lounge] userscript failed: ' + __dwbMeta.name, error); } catch (err) {}
  }
  return 'ok';
})()`
}
