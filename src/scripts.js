// JavaScript snippets evaluated inside the sandboxed <webview> guest.
// Each snippet is an async IIFE that resolves to a JSON string, so the result stays
// plain data across Electron's executeJavaScript boundary.

export function buildPlayScript({ muted, autoContinue = true }) {
  const wantMuted = muted ? 'true' : 'false'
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
    if (!target.paused && Boolean(target.muted) === wantMuted) {
      return JSON.stringify({ ok: true, muted: Boolean(target.muted), fallback: false, tag: target.tagName, already: true });
    }
    if (wantMuted) {
      target.muted = true;
    } else {
      target.muted = false;
      try {
        await target.play();
        if (!target.paused) return JSON.stringify({ ok: true, muted: Boolean(target.muted), fallback: false, tag: target.tagName });
      } catch (error) {
        target.muted = true;
      }
    }
    try {
      await target.play();
    } catch (error) {
      return JSON.stringify({ ok: false, reason: (error && error.name === 'NotAllowedError') ? 'blocked' : 'play-failed', detail: String((error && error.message) || error) });
    }
    if (target.paused) {
      return JSON.stringify({ ok: false, reason: 'play-failed', detail: 'media stayed paused' });
    }
    return JSON.stringify({ ok: true, muted: Boolean(target.muted), fallback: !wantMuted, tag: target.tagName });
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
      } catch (error) {}
    };
    window.__dshWorkBackdropShortcutInstalled = true;
    window.addEventListener('keydown', onKeyDown, true);
    return 'installed';
  } catch (error) { return 'failed'; }
})()`
}

export const SHORTCUT_SCRIPT = buildShortcutScript(SHORTCUT_TOKEN)

/**
 * Wrap a user rule in a small guest-side runtime. Rules are ordinary JavaScript like
 * Tampermonkey scripts, with a tiny `coffice` API to control playback:
 *   coffice.play({ muted?: boolean }), coffice.pause(), coffice.setAutoContinue(bool),
 *   coffice.context = { room, group, phase, position, url }.
 * Resource imports (@require) are already prepended by resolveRuleResources().
 */
export function buildRuleScript(source, context = {}) {
  const ctx = JSON.stringify(context && typeof context === 'object' ? context : {}).replace(/</g, '\\u003c')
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
