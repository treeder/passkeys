import { D1 } from 'flaregun'
import { globals, init } from './globals.js'
import { auth } from '../src/auth.js'
import { deleteCookies } from '../src/utils.js'

export async function onRequest(c) {
  await init(c)

  c.data.rend = globals.rend
  c.data.d1 = new D1(c.env.D1)
  c.data.kv = c.env.KV

  // c.data.mailer = globals.mailer

  try {
    await auth(c)
  } catch (e) {
    if (e.status == 401) {
      let cookies = deleteCookies(c, { domainLevels: globals.domainLevels })
      let headers = new Headers()
      for (let cookie of cookies) {
        headers.append('Set-Cookie', cookie)
      }
      return new Response(e.message, { status: e.status, headers })
    }
    throw e
  }
  let res = await c.next()
  if (c.data.staleSessionCookie) {
    let hasSetCookie =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie().length > 0
        : Boolean(res.headers.get('Set-Cookie'))
    if (!hasSetCookie) {
      let headers = new Headers(res.headers)
      let cookies = deleteCookies(c, { domainLevels: globals.domainLevels })
      for (let cookie of cookies) {
        headers.append('Set-Cookie', cookie)
      }
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      })
    }
  }
  return res
}
