import { Passkeys } from '../../../src/passkeys.js'
import { globals } from '../../globals.js'
import { hostURL } from '../../../src/utils.js'

export async function onRequest(c) {
  let p = c.params.catchall
  let passkeys = new Passkeys({
    appName: 'Passkeys demo',
    baseURL: `${hostURL(c)}/v2/auth`,
    kv: c.env.KV,
    mailer: globals.mailer,
    logger: c.data.logger,
    domainLevels: globals.domainLevels,
  })

  if (p[0] == 'email') {
    if (p[1] == 'start') {
      return await passkeys.emailStart(c)
    }
    if (p[1] == 'verify') {
      return await passkeys.emailVerify(c)
    }
  } else if (p[0] == 'passkeys') {
    if (p[1] == 'new') {
      return await passkeys.new(c)
    }
    if (p[1] == 'start') {
      return await passkeys.start(c)
    }
    if (p[1] == 'create') {
      return await passkeys.create(c)
    }
    if (p[1] == 'verify') {
      return await passkeys.verify(c)
    }
    if (p[1] == 'check') {
      return await passkeys.check(c)
    }
    if (p[1] == 'list') {
      return await passkeys.list(c)
    }
    if (p[1] == 'delete' || p[1] == 'remove') {
      return await passkeys.delete(c)
    }
  } else if (p[0] == 'signout') {
    return await passkeys.signout(c)
  }
  return Response.json({})
}
