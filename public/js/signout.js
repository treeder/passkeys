import { cookieDomain } from './cookies.js'

export function resolveSignoutURL({ baseURL = '/auth', url, signoutURL } = {}) {
  for (const candidate of [url, signoutURL]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  const normalizedBase = typeof baseURL === 'string' ? baseURL.trim().replace(/\/+$/, '') : '/auth'
  return `${normalizedBase}/signout`
}

/**
 * Signs out by POSTing to the server sign-out endpoint to revoke the KV session
 * and clear HttpOnly cookies, followed by best-effort legacy document.cookie cleanup.
 *
 * Supports both options-object and backwards-compatible positional signatures:
 * - `signOut({ baseURL = '/auth', url, signoutURL, domainLevels, credentials, fetch })`
 * - `signOut(domainLevels, { baseURL, url, signoutURL, credentials, fetch })`
 *
 * @param {number|Object} [domainLevelsOrOptions]
 * @param {Object} [options]
 * @returns {Promise<Response|null>}
 */
export async function signOut(domainLevelsOrOptions, options = {}) {
  let domainLevels
  let opts = options && typeof options === 'object' ? options : {}

  if (domainLevelsOrOptions && typeof domainLevelsOrOptions === 'object') {
    opts = domainLevelsOrOptions
    domainLevels = opts.domainLevels
  } else {
    domainLevels = domainLevelsOrOptions
    if (domainLevels === undefined && opts.domainLevels !== undefined) {
      domainLevels = opts.domainLevels
    }
  }

  const endpoint = resolveSignoutURL(opts)
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : globalThis.fetch
  let response = null

  if (typeof fetchImpl === 'function') {
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        credentials: opts.credentials || 'include',
      })
    } catch (e) {
      // Fall through to best-effort legacy cookie cleanup below.
    }
  }

  // Best-effort cleanup for any legacy non-HttpOnly session cookies during migration.
  if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.location?.hostname) {
    let domain = cookieDomain(window.location.hostname, domainLevels)
    let c = `session=; expires=Thu, 01 Jan 1970 00:00:01 UTC; Secure; SameSite=Lax; Domain=${domain}; Path=/;`
    document.cookie = c
  }

  return response
}
