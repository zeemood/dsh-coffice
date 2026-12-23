// ==UserScript==
// @name         抖音净化（只跳过直播）
// @namespace    dsh-coffice
// @version      0.1.0
// @description  只跳过推荐流里的直播；不会跳过广告。无设置面板、无第三方依赖、无 GM 权限。
// @license      MIT
// @match        https://www.douyin.com/*
// @match        https://douyin.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict'
  if (!/(^|\.)douyin\.com$/.test(location.hostname) || location.hostname === 'live.douyin.com') return

  const INTERVAL_MS = 650
  const COOLDOWN_MS = 1200
  let pauseUntil = 0
  let toastTimer = 0

  function inViewport(el) {
    if (!(el instanceof HTMLElement)) return false
    const r = el.getBoundingClientRect()
    const vw = window.innerWidth || document.documentElement.clientWidth
    const vh = window.innerHeight || document.documentElement.clientHeight
    return r.top >= 0 && r.bottom <= vh && r.left < vw * 0.66 && r.width > 10 && r.height > 10
  }

  function showToast(message) {
    let node = document.getElementById('dsh-coffice-live-toast')
    if (!node) {
      node = document.createElement('div')
      node.id = 'dsh-coffice-live-toast'
      node.style.cssText = 'position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:999px;background:rgba(22,24,35,.88);color:#fff;font:13px/1.4 system-ui,sans-serif;pointer-events:none;transition:opacity .2s;'
      ;(document.body || document.documentElement).appendChild(node)
    }
    node.textContent = message
    node.style.opacity = '1'
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => { node.style.opacity = '0' }, 1200)
  }

  function skip(message) {
    const now = Date.now()
    if (now < pauseUntil) return true
    pauseUntil = now + COOLDOWN_MS
    showToast(message)
    const target = (document.activeElement instanceof HTMLElement ? document.activeElement : document.body) || document.documentElement
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true }))
    return true
  }

  function isLive() {
    const hits = document.evaluate("//*[text()='直播中']", document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
    for (let i = 0; i < hits.snapshotLength; i++) {
      const el = hits.snapshotItem(i)
      if (el && inViewport(el) && el.offsetParent !== null) return skip('已跳过直播')
    }
    return false
  }

  function scan() {
    if (Date.now() < pauseUntil) return
    try { isLive() } catch (error) { /* DOM may briefly change while routing. */ }
  }

  if (document.body) scan()
  window.setInterval(scan, INTERVAL_MS)
})()
