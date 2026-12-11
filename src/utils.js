import { serialize } from 'cookie-es'
import { cookieDomain as cookieDomainForHost, sliceDomain } from '../public/js/cookies.js'

export { sliceDomain }

export function extractHost(c) {
  let req = c.request
  let h = req.headers.get('x-forwarded-host') || req.headers.get('host')
  let ret = {}
  if (!h) {
    let url = new URL(c.request.url)
    ret.hostname = url.hostname
    ret.port = url.port
  } else {
    let split = h.split(':')
    ret.hostname = split[0]
    ret.port = split[1]
  }
  return ret
}

export function hostname(c) {
  return extractHost(c).hostname
}

export function hostURL(c) {
  let h2 = extractHost(c)
  let h = h2.hostname
  if (h.includes('localhost') || h.includes('127.0.0.1')) {
    h = 'http://' + h + (h2.port ? ':' + h2.port : '')
  } else {
    h = 'https://' + h
  }
  return h
}

/**
 * @param {Object} c - the context object
 * @param {number} [domainLevels] - number of domain levels to use for cookies and rpID, default is full domain
 * @returns {string} the cookie domain
 */
export function cookieDomain(c, domainLevels) {
  return cookieDomainForHost(hostname(c), domainLevels)
}

export const PASSKEY_CHALLENGE_COOKIE = 'passkey_challenge'

export function serializePasskeyChallengeCookie(value, { domain, maxAge }) {
  return serialize(PASSKEY_CHALLENGE_COOKIE, value, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    domain,
    maxAge,
  })
}

export function isSecureRequest(c) {
  const req = c?.request
  if (!req) return true
  const forwardedProto = req.headers?.get?.('x-forwarded-proto')
  if (forwardedProto) {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https'
  }
  try {
    return new URL(req.url).protocol === 'https:'
  } catch {
    return hostURL(c).startsWith('https://')
  }
}

export function deleteCookies(c, options = {}) {
  const secure = isSecureRequest(c)
  const host = hostname(c)
  const scopedDomain = cookieDomain(c, options.domainLevels)
  const baseOptions = {
    path: '/',
    maxAge: 0,
    expires: new Date(0),
    secure,
  }
  const cookies = [serialize('session', '', baseOptions)]
  const domains = new Set()
  if (scopedDomain) domains.add(scopedDomain)
  if (host) domains.add(host)
  for (const domain of domains) {
    cookies.push(
      serialize('session', '', {
        ...baseOptions,
        domain,
      }),
    )
  }
  cookies.push(serializePasskeyChallengeCookie('', { domain: scopedDomain, maxAge: 0 }))
  return cookies
}
