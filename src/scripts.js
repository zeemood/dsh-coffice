// JavaScript snippets evaluated inside the sandboxed <webview> guest.
// Each snippet is an async IIFE that resolves to a JSON string, so the result stays
// plain data across Electron's executeJavaScript boundary.

export function buildPlayScript({ muted, autoContinue = true } = {}) {
  // Leave the player's mute state alone unless a mute rule is explicit.
  // Otherwise we would overwrite the mute that the user (or Douyin itself)
  // already chose; a third-party player gets this right by never calling
  // `muted = false` in its autoplay path.
  const wantMuted = muted === true ? 'true' : muted === false ? 'false' : 'null'
  const wantAutoContinue = autoContinue === false ? 'false' : 'true'
  return `(async () => {
  try {
    const media = Array.from(document.querySelectorAll('video,audio'));
    if (media.length === 0) return JSON.stringify({ ok: false, reason: 'no-video' });
    // The Douyin feed keeps offscreen neighbours mounted (previous / next videos are stacked
    // above and below the viewport). Always drive the video that is actually visible on screen.
    const area = (m) => {
      try {
        const r = m.getBoundingClientRect();
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
        const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
        return w * h;
      } catch (error) { return 0; }
    };
    const videos = media.filter((m) => m.tagName === 'VIDEO');
    const pool = videos.length > 0 ? videos : media;
    let target = null;
    let best = -1;
    for (const m of pool) {
      const a = area(m);
      if (a > best) { best = a; target = m; }
    }
    if (!target || best <= 0) {
      let bestRaw = -1;
      for (const m of pool) {
        let raw = 0;
        try { const r = m.getBoundingClientRect(); raw = Math.max(0, r.width || 0) * Math.max(0, r.height || 0); } catch (error) {}
        if (raw > bestRaw) { bestRaw = raw; target = m; }
      }
    }
    for (const m of pool) if (area(m) > area(target)) target = m;
    // Douyin's feed starts with its own "连播" switch off. Turn it on once so the
    // site keeps advancing to the next recommended/followed video by itself.
    // The switch can take a moment to settle, so never re-click it in a tight loop.
    try {
      const auto = document.querySelector('[data-e2e="video-player-auto-play"]');
      const sw = auto && auto.querySelector('button');
      const last = Number(window.__dshAutoContinuityClickAt || 0);
      if (${wantAutoContinue} && auto && sw && auto.getAttribute('data-e2e-state') === 'video-player-no-auto-play' && Date.now() - last > 5000) {
        window.__dshAutoContinuityClickAt = Date.now();
        sw.click();
      }
    } catch (error) {}
    const wantMuted = ${wantMuted};
    if (wantMuted !== null) target.muted = wantMuted;
    if (!target.paused) {
      return JSON.stringify({ ok: true, muted: Boolean(target.muted), fallback: false, tag: target.tagName, already: true });
    }
    try {
      await target.play();
    } catch (error) {
      // Unmuted autoplay may be blocked. Fall back to muted playback, but
      // never undo a mute the page or the user already selected.
      if (!target.muted) {
        target.muted = true;
        try {
          await target.play();
        } catch (retryError) {
          return JSON.stringify({ ok: false, reason: (retryError && retryError.name === 'NotAllowedError') ? 'blocked' : 'play-failed', detail: String((retryError && retryError.message) || retryError) });
        }
      } else if (error) {
        return JSON.stringify({ ok: false, reason: (error.name === 'NotAllowedError') ? 'blocked' : 'play-failed', detail: String((error && error.message) || error) });
      }
    }
    if (target.paused) {
      return JSON.stringify({ ok: false, reason: 'play-failed', detail: 'media stayed paused' });
    }
    return JSON.stringify({ ok: true, muted: Boolean(target.muted), fallback: false, tag: target.tagName });
  } catch (error) {
    return JSON.stringify({ ok: false, reason: 'play-failed', detail: String((error && error.message) || error) });
  }
})()`
}

export const PAUSE_SCRIPT = `(() => {
  try {
    const media = Array.from(document.querySelectorAll('video,audio'));
    for (const m of media) {
      try { if (!m.paused) m.pause(); } catch (error) {}
    }
    return JSON.stringify({ ok: true, paused: media.length });
  } catch (error) {
    return JSON.stringify({ ok: false, reason: 'pause-failed', detail: String((error && error.message) || error) });
  }
})()`

// 总则「静音伴工室」的页面级兜底。它只操作伴工室 webview 里的媒体元素，
// 不触碰 DSH 宿主页面，因此不会影响会话审批、完成等通知提示音。
export const MUTE_ROOM_SCRIPT = `(() => {
  try {
    let count = 0;
    for (const media of document.querySelectorAll('video,audio')) {
      if (!media.muted) { media.muted = true; count += 1; }
    }
    return JSON.stringify({ ok: true, count });
  } catch (error) { return JSON.stringify({ ok: false, count: 0 }); }
})()`

export const UNMUTE_ROOM_SCRIPT = `(() => {
  try {
    let count = 0;
    for (const media of document.querySelectorAll('video,audio')) {
      if (media.muted) { media.muted = false; count += 1; }
    }
    return JSON.stringify({ ok: true, count });
  } catch (error) { return JSON.stringify({ ok: false, count: 0 }); }
})()`

// Focus inside the Douyin guest never bubbles keydown to the host window, and Electron's
// <webview> tag does not forward webContents' before-input-event. Install a capture-phase
// listener in the guest instead and forward the shortcut to the host through console-message.
export const SHORTCUT_TOKEN = '__dsh_work_backdrop_toggle_shortcut__'

export function buildShortcutScript(token) {
  const emit = JSON.stringify(String(token || SHORTCUT_TOKEN))
  return `(() => {
  try {
    if (window.__dshWorkBackdropShortcutInstalled === true) return 'already';
    const emit = ${emit};
    const onKeyDown = (event) => {
      try {
        if (!event || event.repeat === true) return;
        if (event.ctrlKey !== true || event.altKey !== true) return;
        const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
        if (event.code !== 'KeyD' && key !== 'd') return;
        event.preventDefault();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        try { console.log(emit); } catch (error) {}
        try { if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') window.chrome.webview.postMessage(emit); } catch (error) {}
      } catch (error) {}
    };
    window.__dshWorkBackdropShortcutInstalled = true;
    window.addEventListener('keydown', onKeyDown, true);
    return 'installed';
  } catch (error) { return 'failed'; }
})()`
}

export const SHORTCUT_SCRIPT = buildShortcutScript(SHORTCUT_TOKEN)

export const GM_MESSAGE_TOKEN = '__dsh_coffice_gm_v1__'

/**
 * Wrap a user rule in a small guest-side runtime. Besides the coffice API
 * (coffice.play / pause / setAutoContinue / context), Tampermonkey scripts get common GM_*
 * functions. Values live in the guest for the page lifetime and are mirrored to the DSH
 * Host through GM_MESSAGE_TOKEN console messages so they survive page reloads.
 * Resource imports (@require) are already prepended by resolveRuleResources().
 */
export function buildRuleScript(source, context = {}, options = {}) {
  const embed = (value) => JSON.stringify(value === undefined ? null : value).replace(/</g, '\\u003c')
  const ctx = embed(context && typeof context === 'object' ? context : {})
  const meta = options && options.meta && typeof options.meta === 'object' ? options.meta : null
  const gmInfo = embed({
    scriptHandler: 'DSH Coffice', version: '0.3.0',
    script: meta ? Object.assign({}, meta, { name: meta.name || '', version: meta.version || '' }) : { name: '', version: '' },
  })
  const gmValues = embed(options && options.gmValues && typeof options.gmValues === 'object' ? options.gmValues : {})
  const gmResources = embed(options && options.gmResources && typeof options.gmResources === 'object' ? options.gmResources : {})
  const route = embed({ roomId: String(options.roomId || ''), ruleId: String(options.ruleId || '') })
  const token = embed(GM_MESSAGE_TOKEN)
  return `(async () => {
  const __effects = {};
  const coffice = Object.freeze({
    context: ${ctx},
    play(opts) {
      __effects.intent = 'play';
      if (opts && typeof opts.muted === 'boolean') __effects.muted = opts.muted;
      return __effects;
    },
    pause() { __effects.intent = 'pause'; return __effects; },
    setAutoContinue(value) { __effects.autoContinue = value !== false; return __effects; },
  });
  // ---- Tampermonkey-compatible shims -------------------------------------------------------
  var unsafeWindow = typeof window !== 'undefined' ? window : globalThis;
  var GM_info = ${gmInfo};
  var __gmToken = ${token};
  var __gmRoute = ${route};
  var __gmValues = ${gmValues};
  var __gmResources = ${gmResources};
  function __gmClone(value) {
    try { const text = JSON.stringify(value); return text === undefined ? { ok: false } : { ok: true, value: JSON.parse(text) }; }
    catch (error) { return { ok: false }; }
  }
  function __gmEmit(op, key, value) {
    try {
      const payload = { roomId: __gmRoute.roomId, ruleId: __gmRoute.ruleId, op: op, key: key === undefined ? '' : String(key) };
      if (op === 'set') payload.value = value;
      const line = __gmToken + JSON.stringify(payload);
      try { console.log(line); } catch (error) {}
      try { if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') window.chrome.webview.postMessage(line); } catch (error) {}
    } catch (error) {}
  }
  function GM_getValue(key, defaultValue) {
    const k = String(key);
    if (Object.prototype.hasOwnProperty.call(__gmValues, k)) {
      const copy = __gmClone(__gmValues[k]);
      return copy.ok ? copy.value : __gmValues[k];
    }
    return defaultValue;
  }
  function GM_setValue(key, value) {
    const copy = __gmClone(value);
    if (!copy.ok) throw new Error('GM_setValue: value must be JSON-serializable');
    __gmValues[String(key)] = copy.value;
    __gmEmit('set', key, copy.value);
  }
  function GM_deleteValue(key) {
    const k = String(key);
    if (Object.prototype.hasOwnProperty.call(__gmValues, k)) { delete __gmValues[k]; __gmEmit('delete', k); }
  }
  function GM_listValues() { return Object.keys(__gmValues); }
  function __gmResource(name) {
    const r = __gmResources[String(name)];
    if (typeof r === 'string') return r;
    return r && typeof r.content === 'string' ? r.content : null;
  }
  function GM_getResourceText(name) { return __gmResource(name); }
  function GM_getResourceURL(name) {
    const content = __gmResource(name);
    if (content === null) return '';
    const r = __gmResources[String(name)];
    if (r && typeof r === 'object' && typeof r.dataUrl === 'string') return r.dataUrl;
    return 'data:text/plain;charset=utf-8,' + encodeURIComponent(content);
  }
  function GM_addStyle(css) {
    const style = document.createElement('style');
    style.textContent = String(css);
    (document.head || document.documentElement).appendChild(style);
    return style;
  }
  function GM_log() { try { console.log.apply(console, arguments); } catch (error) {} }
  function GM_openInTab(url) { try { return window.open(String(url), '_blank'); } catch (error) { return null; } }
  function GM_setClipboard(text, info) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(String(text));
    } catch (error) {}
    try {
      const area = document.createElement('textarea'); area.value = String(text); area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
    } catch (error) {}
    return Promise.resolve();
  }
  function GM_notification(details, ondone) {
    try {
      const title = details && typeof details === 'object' ? details.title : '';
      const text = details && typeof details === 'object' ? (details.text || '') : String(details || '');
      if (window.Notification && Notification.permission === 'granted') {
        const n = new Notification(String(title || '伴工室'), { body: String(text) });
        if (typeof ondone === 'function') n.onclose = ondone;
        return { close: function () { try { n.close(); } catch (error) {} } };
      }
    } catch (error) {}
    return { close: function () {} };
  }
  var __gmMenuSeq = 0;
  var __gmMenuCommands = {};
  function GM_registerMenuCommand(name, fn) { const id = ++__gmMenuSeq; __gmMenuCommands[id] = { name: String(name), fn: fn }; return id; }
  function GM_unregisterMenuCommand(id) { delete __gmMenuCommands[id]; }
  function GM_download(url, name) {
    try {
      const a = document.createElement('a'); a.href = typeof url === 'string' ? url : url.url;
      a.download = typeof name === 'string' ? name : (url && url.name) || ''; a.style.display = 'none';
      (document.body || document.documentElement).appendChild(a); a.click(); a.remove();
    } catch (error) {}
  }
  function GM_xmlhttpRequest(details) {
    details = details || {};
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = typeof details.timeout === 'number' && details.timeout > 0 ? details.timeout : 0;
    let timer = null;
    const headerObj = details.headers || {};
    const request = fetch(String(details.url), {
      method: String(details.method || 'GET').toUpperCase(), headers: headerObj,
      body: details.data === undefined ? undefined : details.data, credentials: details.anonymous === true ? 'omit' : 'include',
      signal: controller ? controller.signal : undefined,
    }).then(async (response) => {
      if (timer) clearTimeout(timer);
      const responseType = details.responseType || 'text';
      const raw = responseType === 'arraybuffer' ? await response.arrayBuffer() : responseType === 'blob' ? await response.blob() : await response.text();
      let responseText = '';
      let responseData = raw;
      if (responseType === 'text' || responseType === 'json') { responseText = String(raw); responseData = responseText; }
      if (responseType === 'json') { try { responseData = JSON.parse(responseText); } catch (error) {} }
      const out = { status: response.status, statusText: response.statusText, readyState: 4, response: responseData, responseText: responseText,
        responseHeaders: Array.from(response.headers.entries()).map(function (pair) { return pair[0] + ': ' + pair[1]; }).join('\\r\\n'), finalUrl: response.url };
      if (typeof details.onload === 'function') details.onload(out);
      return out;
    }).catch((error) => {
      if (timer) clearTimeout(timer);
      const out = { status: 0, statusText: '', readyState: 4, error: String((error && error.message) || error) };
      if (typeof details.onerror === 'function') details.onerror(out);
      else if (typeof details.ontimeout === 'function' && error && error.name === 'AbortError') details.ontimeout(out);
      return out;
    });
    if (timeout && controller) timer = setTimeout(function () { try { controller.abort(); } catch (error) {} }, timeout);
    return { abort: function () { if (controller) controller.abort(); if (timer) clearTimeout(timer); } };
  }
  var GM = Object.freeze({
    info: GM_info,
    getValue: function (key, defaultValue) { return Promise.resolve(GM_getValue(key, defaultValue)); },
    setValue: function (key, value) { return Promise.resolve(GM_setValue(key, value)); },
    deleteValue: function (key) { return Promise.resolve(GM_deleteValue(key)); },
    listValues: function () { return Promise.resolve(GM_listValues()); },
    getResourceText: function (name) { return Promise.resolve(GM_getResourceText(name)); },
    getResourceUrl: function (name) { return Promise.resolve(GM_getResourceURL(name)); },
    addStyle: function (css) { return Promise.resolve(GM_addStyle(css)); },
    xmlHttpRequest: function (details) {
      return new Promise(function (resolve, reject) {
        const d = Object.assign({}, details, { onload: resolve, onerror: reject, ontimeout: reject });
        GM_xmlhttpRequest(d);
      });
    },
  });
  // ---- rule body --------------------------------------------------------------------------
  try {
    const __result = await (async () => {
${String(source == null ? '' : source)}
    })();
    if (__result && typeof __result === 'object') {
      if (__result.intent === 'play' || __result.intent === 'pause') __effects.intent = __result.intent;
      if (typeof __result.muted === 'boolean') __effects.muted = __result.muted;
      if (typeof __result.autoContinue === 'boolean') __effects.autoContinue = __result.autoContinue;
    }
    return JSON.stringify({ ok: true, effects: __effects });
  } catch (error) {
    return JSON.stringify({ ok: false, error: String((error && error.message) || error) });
  }
})()`
}
