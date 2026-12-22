// Injected stylesheet for the video underlay, the always-on-top controls, and the settings form.
// Everything is namespaced with the dwb- prefix, except the html/body/#root hooks guarded by data-dsh-wb.

export const STYLES = `
html[data-dsh-wb="on"] #root { position: relative; z-index: 3; }
/* The titlebar controls now live in DSH's overlay slot inside #root, which is a stacking context.
   While the opaque video layer is on top, lift that context above the video host and leave only
   our controls subtree visible: the titlebar capsule/gear and the settings dialog stay clickable
   over the video, every other DSH element stays hidden behind it. */
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root {
  z-index: 2147482500;
  pointer-events: none !important;
}
/* Some DSH sidebar headings declare visibility: visible themselves, so hide every descendant
   explicitly (a plain inherited hide is not enough) and then re-enable only our controls. */
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root * { visibility: hidden !important; }
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root .dwb-controlsHost,
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root .dwb-controlsHost *,
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root [data-dsh-wb-sidebar="1"],
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root [data-dsh-wb-sidebar="1"] * { visibility: visible !important; }
/* The DSH sidebar stays visible and interactive above the video layer. A click inside it
   switches back to the session layer (see onSidebarPointer). */
html[data-dsh-wb="on"][data-dsh-wb-top="video"] #root [data-dsh-wb-sidebar="1"] { pointer-events: auto !important; }
html[data-dsh-wb="on"][data-dsh-wb-translucent="on"] body { --dsw-alias-bg-base: transparent !important; }
html[data-dsh-wb="on"][data-dsh-wb-translucent="on"] body { background-color: transparent !important; }

#dsh-coffice-root { position: static; }

.dwb-video-host {
  position: fixed;
  top: var(--dsh-windows-titlebar-height, 0px);
  /* Only the main pane is the non-session layer: the DSH sidebar stays uncovered and usable. */
  left: var(--dwb-sidebar-width, 0px);
  right: 0; bottom: 0;
  z-index: 1;
  display: none;
  overflow: hidden;
  background: #000;
  pointer-events: none;
}
#dsh-coffice-root[data-layer="on"] .dwb-video-host { display: block; }
#dsh-coffice-root[data-layer="on"][data-position="video"] .dwb-video-host {
  z-index: 2147482000;
  pointer-events: auto;
}
.dwb-video-host webview {
  display: flex;
  width: 100%;
  height: 100%;
  border: 0;
  background: #000;
}

.dwb-veil {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  background: rgb(255 255 255 / var(--wb-opacity, 0.85));
}
body[data-ds-dark-theme] .dwb-veil { background: rgb(21 21 23 / var(--wb-opacity, 0.85)); }
#dsh-coffice-root[data-layer="on"][data-position="session"] .dwb-veil { display: block; }

.dwb-controls {
  position: fixed;
  /* Sit in the native title bar strip, left of the Windows caption buttons, so the floating
     capsule/gear never cover the Douyin page's avatar menu (sign out / switch account). */
  top: max(4px, calc(var(--dsh-windows-titlebar-height, 0px) - 36px));
  right: 150px;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  -webkit-app-region: no-drag;
  font-family: var(--dsw-font-family-text, system-ui, -apple-system, "Segoe UI", sans-serif);
  line-height: 1.4;
}
.dwb-controlsHost {
  position: fixed;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  pointer-events: none !important;
}
.dwb-controls > * { pointer-events: auto; }
.dwb-controls button { -webkit-app-region: no-drag; }

.dwb-capsule, .dwb-action, .dwb-gear, .dwb-btn, .dwb-close {
  box-sizing: border-box;
  font: inherit;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-module-platform, #ffffff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
  cursor: pointer;
  transition: background-color 0.15s ease, opacity 0.15s ease, transform 0.1s ease;
}
.dwb-capsule:hover, .dwb-action:hover, .dwb-gear:hover, .dwb-btn:hover, .dwb-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); }
.dwb-capsule:active, .dwb-action:active, .dwb-gear:active, .dwb-btn:active, .dwb-close:active { transform: scale(0.97); }
.dwb-capsule:focus-visible, .dwb-action:focus-visible, .dwb-gear:focus-visible, .dwb-btn:focus-visible, .dwb-close:focus-visible { outline: 2px solid #2f7cf6; outline-offset: 2px; }

.dwb-capsule {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
  backdrop-filter: blur(12px);
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dwb-capsule[hidden], .dwb-action[hidden] { display: none; }
.dwb-dot {
  flex: 0 0 auto;
  width: 8px; height: 8px;
  border-radius: 50%;
  background: #9ca3af;
}
.dwb-capsule[data-tone="playing"] .dwb-dot { background: #22c55e; box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.18); }
.dwb-capsule[data-tone="loading"] .dwb-dot { background: #f59e0b; animation: dwb-pulse 1.2s ease-in-out infinite; }
.dwb-capsule[data-tone="error"] .dwb-dot { background: #ef4444; }
.dwb-capsule[data-tone="paused"] .dwb-dot { background: #9ca3af; }
@keyframes dwb-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .dwb-capsule[data-tone="loading"] .dwb-dot { animation: none; } }

.dwb-action { height: 32px; padding: 0 12px; border-radius: 999px; font-size: 12px; white-space: nowrap; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12); }
.dwb-gear { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border-radius: 50%; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12); }
.dwb-gear svg { width: 16px; height: 16px; display: block; }

.dwb-dialog {
  position: fixed;
  inset: 0;
  z-index: 2147483500;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.35);
  pointer-events: auto;
  box-sizing: border-box;
}
.dwb-dialog[hidden] { display: none; }
.dwb-card {
  width: min(560px, 100%);
  max-height: min(80vh, 760px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 22px 24px;
  border-radius: 16px;
  background: var(--dsw-alias-bg-module-platform, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.32);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
}
.dwb-dialogHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 4px; }
.dwb-close { width: 28px; height: 28px; border-radius: 8px; font-size: 16px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; padding: 0; }

.dwb-panelHost {
  height: 100%;
  overflow-y: auto;
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-base, #ffffff));
  color: var(--dsw-alias-label-primary, #1f2328);
  box-sizing: border-box;
}
.dwb-panel { max-width: 760px; margin: 0 auto; padding: 28px 24px 64px; box-sizing: border-box; }

.dwb-title { margin: 0 0 4px; font-size: 20px; font-weight: 600; letter-spacing: 0.01em; }
.dwb-sub { margin: 0 0 14px; font-size: 13px; opacity: 0.7; line-height: 1.6; }
.dwb-statusBar {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 12px; margin-bottom: 16px;
  font-size: 13px; line-height: 1.5;
  border-radius: 10px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
}
.dwb-statusDot { width: 8px; height: 8px; border-radius: 50%; background: #9ca3af; flex: 0 0 auto; }
.dwb-statusBar[data-tone="playing"] .dwb-statusDot { background: #22c55e; }
.dwb-statusBar[data-tone="loading"] .dwb-statusDot { background: #f59e0b; }
.dwb-statusBar[data-tone="error"] .dwb-statusDot { background: #ef4444; }

.dwb-section { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2)); }
.dwb-sectionTitle { margin: 0 0 6px; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.6; }
.dwb-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; padding: 9px 0; }
.dwb-rowText { min-width: 0; }
.dwb-rowLabel { display: block; font-size: 14px; font-weight: 500; line-height: 1.45; cursor: pointer; }
.dwb-rowDesc { display: block; margin-top: 2px; font-size: 12px; line-height: 1.5; opacity: 0.65; }
.dwb-inline { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; }
.dwb-value { min-width: 44px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; opacity: 0.75; }
.dwb-range { width: 170px; accent-color: #2f7cf6; cursor: pointer; }
.dwb-select, .dwb-input {
  box-sizing: border-box;
  font: inherit; font-size: 13px;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35));
  border-radius: 8px;
  padding: 7px 9px;
  min-height: 34px;
}
.dwb-select { min-width: 150px; }
.dwb-input { width: 100%; margin-top: 8px; }
.dwb-input:focus-visible, .dwb-select:focus-visible { outline: 2px solid #2f7cf6; outline-offset: 1px; }
.dwb-inputWrap { width: 100%; padding-top: 2px; }
.dwb-msg { min-height: 18px; margin-top: 5px; font-size: 12px; line-height: 1.5; opacity: 0.75; }
.dwb-msg[data-kind="error"] { color: #dc2626; opacity: 1; }
.dwb-msg[data-kind="ok"] { color: #16a34a; opacity: 1; }

.dwb-switch { position: relative; display: inline-flex; flex: 0 0 auto; width: 38px; height: 22px; }
.dwb-check { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; z-index: 1; }
.dwb-slider { position: absolute; inset: 0; border-radius: 999px; background: var(--dsw-alias-border-l2, #c9c9cf); transition: background-color 0.15s ease; pointer-events: none; }
.dwb-slider::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #ffffff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: transform 0.15s ease; }
.dwb-check:checked + .dwb-slider { background: #2f7cf6; }
.dwb-check:checked + .dwb-slider::after { transform: translateX(16px); }
.dwb-check:focus-visible + .dwb-slider { outline: 2px solid #2f7cf6; outline-offset: 2px; }
.dwb-check:disabled + .dwb-slider { opacity: 0.4; }
.dwb-check:disabled { cursor: not-allowed; }
@media (prefers-reduced-motion: reduce) { .dwb-slider, .dwb-slider::after, .dwb-capsule, .dwb-btn, .dwb-gear, .dwb-close { transition: none; } }

.dwb-banner { padding: 10px 12px; margin: 10px 0 2px; border-radius: 10px; font-size: 13px; line-height: 1.55; background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.35); }
.dwb-btnRow { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.dwb-btn { padding: 7px 12px; border-radius: 8px; font-size: 13px; }
.dwb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.dwb-foot { margin-top: 18px; font-size: 12px; line-height: 1.65; opacity: 0.6; }
.dwb-kbd { display: inline-block; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35)); font-size: 11px; font-family: ui-monospace, Consolas, monospace; opacity: 0.9; }

.dwb-panelHost .dwb-form { max-width: 760px; margin: 0 auto; padding: 28px 24px 64px; box-sizing: border-box; }
.dwb-dialogBody .dwb-form { padding-bottom: 4px; }
.dwb-capsuleText { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dwb-statusText { flex: 1 1 auto; min-width: 0; }
.dwb-roomRules { margin-top: 4px; }
.dwb-ruleField { padding-top: 8px; }
.dwb-textarea { min-height: 110px; resize: vertical; font: 12px/1.55 ui-monospace, Consolas, monospace; box-sizing: border-box; padding: 8px 10px; }
.dwb-usList { margin-top: 8px; }
.dwb-usCard { margin-top: 10px; padding: 10px 12px 12px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25)); border-radius: 12px; }
.dwb-usHead { display: flex; align-items: center; gap: 8px; }
.dwb-usIndex { font-size: 12px; font-weight: 600; opacity: 0.65; margin-right: auto; }
.dwb-usSwitch { position: relative; display: inline-flex; flex: 0 0 auto; width: 34px; height: 20px; }
.dwb-usSwitch .dwb-check { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; z-index: 1; }
.dwb-usSwitch .dwb-slider::after { width: 14px; height: 14px; }
.dwb-usSwitch .dwb-check:checked + .dwb-slider::after { transform: translateX(14px); }
.dwb-usEnabled { font-size: 12px; opacity: 0.75; }
.dwb-usMeta { min-height: 16px; font-size: 12px; line-height: 1.5; opacity: 0.75; word-break: break-all; }
.dwb-usMeta[data-kind="error"] { color: #dc2626; opacity: 1; }
.dwb-usMeta[data-kind="ok"] { color: #16a34a; opacity: 1; }
.dwb-usSource { width: 100%; margin-top: 6px; }
.dwb-usLinkRow { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.dwb-usLinkRow .dwb-usLinkInput { flex: 1 1 auto; width: auto; min-width: 0; margin-top: 0; }
.dwb-usLinkRow .dwb-btn { flex: 0 0 auto; white-space: nowrap; }
.dwb-usActions { display: flex; gap: 8px; margin-top: 8px; }

/* 伴工室配置：总则 / 伴工室标签 / 四类规则 / 浮层编辑器 */
.dwb-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0 14px; padding-bottom: 10px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22)); }
.dwb-tab { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font-size: 13px; line-height: 1.35; white-space: nowrap; border: 1px solid transparent; background: transparent; color: inherit; cursor: pointer; }
.dwb-tab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); }
.dwb-tab.is-active { background: #2f7cf6; border-color: #2f7cf6; color: #fff; font-weight: 600; }
.dwb-tab.is-enabled:not(.is-active) { border-color: rgba(47, 124, 246, 0.35); background: rgba(47, 124, 246, 0.08); }
.dwb-tabBadge { padding: 0 5px; border-radius: 999px; background: rgba(47, 124, 246, 0.13); color: #2f7cf6; font-size: 10px; line-height: 1.6; font-weight: 500; }
.dwb-tab.is-active .dwb-tabBadge { background: rgba(255, 255, 255, 0.22); color: #fff; }
.dwb-tabTool { border: 1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.4)); font-size: 12px; opacity: 0.85; }
.dwb-paneHost { min-width: 0; }
.dwb-firstSection { margin-top: 0; padding-top: 0; border-top: 0; }
.dwb-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; line-height: 1.5; background: rgba(128, 128, 128, 0.14); white-space: nowrap; }
.dwb-pillWarn { background: rgba(245, 158, 11, 0.18); color: #b45309; }
.dwb-kicker { margin: 2px 0 10px; font-size: 12px; line-height: 1.5; opacity: 0.65; }
.dwb-roomHead { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
.dwb-roomTitle { margin: 0 0 2px; font-size: 19px; font-weight: 600; }
.dwb-ruleGroup { margin-top: 14px; padding: 13px 14px 11px; border-radius: 14px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25)); background: rgba(128, 128, 128, 0.04); }
.dwb-groupHead { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 6px; }
.dwb-groupTitleRow { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.dwb-groupTitle { display: block; font-size: 15px; font-weight: 600; line-height: 1.45; cursor: pointer; }
.dwb-help { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 20px; height: 20px; padding: 0; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35)); border-radius: 50%; background: transparent; color: inherit; font: inherit; font-size: 12px; font-weight: 600; line-height: 1; cursor: pointer; opacity: 0.72; }
.dwb-help:hover { opacity: 1; background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); }
.dwb-help[aria-expanded="true"] { opacity: 1; color: #2f7cf6; border-color: rgba(47, 124, 246, 0.45); background: rgba(47, 124, 246, 0.1); }
.dwb-help:focus-visible { outline: 2px solid #2f7cf6; outline-offset: 2px; }
.dwb-ruleHelp { margin: 4px 0 8px; padding: 7px 9px; border-radius: 8px; font-size: 12px; line-height: 1.55; opacity: 0.78; background: rgba(128, 128, 128, 0.08); }
.dwb-ruleRow { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16)); }
.dwb-ruleCard { margin-top: 8px; padding: 9px 10px 8px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22)); background: var(--dsw-alias-bg-module-platform, rgba(255, 255, 255, 0.04)); }
.dwb-ruleCardHead { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.dwb-ruleName { font-size: 13px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.dwb-ruleSpacer { flex: 1 1 auto; }
.dwb-rulePreview { display: block; margin-top: 6px; font: 11px/1.5 ui-monospace, Consolas, monospace; opacity: 0.72; white-space: pre-wrap; word-break: break-all; }
.dwb-btn { border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3)); background: transparent; color: inherit; cursor: pointer; line-height: 1.4; }
.dwb-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); }
.dwb-btnSmall { padding: 4px 8px; border-radius: 7px; font-size: 12px; }
.dwb-btnPrimary { background: #2f7cf6; border-color: #2f7cf6; color: #fff; }
.dwb-btnPrimary:hover:not(:disabled) { background: #2468d8; }
.dwb-btnDanger { color: #dc2626; border-color: rgba(220, 38, 38, 0.35); }
.dwb-warning { margin-top: 10px; padding: 8px 10px; border-radius: 9px; font-size: 12px; line-height: 1.6; background: rgba(245, 158, 11, 0.13); border: 1px solid rgba(245, 158, 11, 0.32); }
.dwb-toolOverlay { z-index: 2147483600; }
.dwb-toolCard { width: min(640px, 100%); }
.dwb-toolCard .dwb-btnRow { align-items: center; }
.dwb-toolCard label.dwb-btn { display: inline-flex; }

`

export const GEAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01A1.7 1.7 0 0 0 10.04 3V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.03z"/></svg>'
