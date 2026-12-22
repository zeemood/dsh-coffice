/**
 * Host half of dsh-work-backdrop.
 *
 * Deliberately client-only: the non-session video layer lives in the DSH Desktop renderer and uses
 * the public Desktop browser bridge (dshDesktop.browser) for its sandboxed <webview>.
 * This host entry registers nothing, starts no server, and stores no cookies or credentials.
 */
export function apply() {}
