import { cookieDomain } from './cookies.js'

export function signOut(domainLevels) {
  const hostname = window.location.hostname
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  const base = `session=; expires=Thu, 01 Jan 1970 00:00:01 UTC; Max-Age=0; Path=/${secure}`

  document.cookie = base

  const domains = new Set([hostname])
  if (domainLevels) {
    domains.add(cookieDomain(hostname, domainLevels))
  } else if (!/^\d+(\.\d+){3}$/.test(hostname) && !hostname.includes(':')) {
    const parts = hostname.split('.')
    if (parts.length > 2) {
      for (let levels = 2; levels < parts.length; levels++) {
        domains.add(cookieDomain(hostname, levels))
      }
    }
  }

  for (const domain of domains) {
    document.cookie = `${base}; Domain=${domain}`
  }
}
