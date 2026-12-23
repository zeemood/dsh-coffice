// ==UserScript==
// @name         抖音净化（精简版：只跳过广告和直播）
// @namespace    dsh-coffice
// @version      0.1.0
// @description  信息流刷到广告或直播时自动按一次方向下键跳走。无设置面板、无 @require、无 GM 权限。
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
  const AD_BADGE = 'M9.492 2.004'
  const AD_LABEL = /(^|[·|｜/\\\-【[(（])(?:广告|品牌广告)([·|｜/\\\-】\])）]|$)/
  const AD_CTA = /推广|赞助|立即(?:了解|查看|领取|体验|下载|预约|咨询|购买)|去看看|查看详情|了解详情/
  let pauseUntil = 0
  let toastTimer = 0

  function inViewport(el) {
    if (!(el instanceof HTMLElement)) return false
    const r = el.getBoundingClientRect()
    const vw = window.innerWidth || document.documentElement.clientWidth
    const vh = window.innerHeight || document.documentElement.clientHeight
    return r.top >= 0 && r.bottom <= vh && r.left < vw * 0.66 && r.width > 10 && r.height > 10
  }

  function inSidebar(el) {
    return Boolean(el.closest('[class*="drawer"], [class*="sideslip"], [class*="UserPanel"]'))
  }

  function textOf(el) {
    return (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim()
  }

  function showToast(message) {
    let node = document.getElementById('dsh-coffice-skip-toast')
    if (!node) {
      node = document.createElement('div')
      node.id = 'dsh-coffice-skip-toast'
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

  function isAd() {
    for (const path of document.querySelectorAll('path[d^="' + AD_BADGE + '"]')) {
      const svg = path.closest('svg')
      if (svg && inViewport(svg) && !inSidebar(svg)) return skip('已跳过广告')
    }
    for (const el of document.querySelectorAll('button, a, div, span')) {
      if (!inViewport(el) || inSidebar(el)) continue
      const text = textOf(el).replace(/[\s\u200b-\u200f\ufeff]+/g, '')
      if (!text || text.length > 24) continue
      const r = el.getBoundingClientRect()
      if ((AD_LABEL.test(text) && r.width < 120 && r.height < 48) || (AD_CTA.test(text) && r.width < 220 && r.height < 64)) {
        return skip('已跳过广告')
      }
    }
    return false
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
    try {
      if (!isAd()) isLive()
    } catch (error) {
      // 页面切路由时 DOM 可能瞬时失效；下一轮继续。
    }
  }

  if (document.body) scan()
  window.setInterval(scan, INTERVAL_MS)
})()
