import { parse } from 'cookie-es'
import { nanoid } from 'nanoid'
import { PASSKEY_CHALLENGE_COOKIE, cookieDomain, hostname, hostURL, serializePasskeyChallengeCookie } from './utils.js'
import { getSession, setSession } from './sessions.js'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { isoBase64URL, isoUint8Array } from '@simplewebauthn/server/helpers'
import { ConsoleLogger } from 'console-logger'
import { APIError } from 'api'

const PASSKEY_CHALLENGE_PREFIX = 'auth-challenge-'
const PASSKEY_CHALLENGE_TTL = 300
const DEFAULT_APP_NAME = 'your account'

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function resolveAppName(appName, baseURL) {
  if (typeof appName === 'string' && appName.trim()) {
    return appName.trim()
  }
  if (typeof baseURL === 'string' && baseURL.trim()) {
    try {
      const parsed = new URL(baseURL)
      if (parsed.hostname) {
        return parsed.hostname
      }
    } catch {}
  }
  return DEFAULT_APP_NAME
}

function buildMagicLinkEmail({ appName, url }) {
  const safeAppName = escapeHtml(appName)
  const safeUrl = escapeHtml(url)
  const subject = `Sign in to ${appName}`
  const body = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background-color:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2328;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#ffffff;border:1px solid #d0d7de;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="padding:32px 28px;">
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#1f2328;">Sign in to ${safeAppName}</h1>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#424a53;">Click the button below to finish signing in to ${safeAppName}.</p>
          <p style="margin:0 0 24px;">
            <a href="${safeUrl}" style="display:inline-block;padding:12px 22px;background-color:#1a73e8;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;border-radius:8px;">Sign in to ${safeAppName}</a>
          </p>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#424a53;">This sign-in link expires in 1 hour and can only be used once.</p>
          <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#57606a;">If the button doesn&#39;t work, copy and paste this link into your browser:</p>
          <p style="margin:0 0 24px;font-size:13px;line-height:1.5;word-break:break-all;">
            <a href="${safeUrl}" style="color:#1a73e8;text-decoration:underline;">${safeUrl}</a>
          </p>
          <hr style="border:none;border-top:1px solid #d8dee4;margin:20px 0;" />
          <p style="margin:0;font-size:12px;line-height:1.5;color:#57606a;">If you didn&#39;t request this email, you can safely ignore it.</p>
        </td>
      </tr>
    </table>
  </body>
</html>`
  const text = [
    `Sign in to ${appName}`,
    '',
    `Use the link below to sign in to ${appName}:`,
    url,
    '',
    'This sign-in link expires in 1 hour and can only be used once.',
    '',
    "If you didn't request this email, you can safely ignore it.",
  ].join('\n')

  return { subject, body, text }
}

function getStoredCredentialId(record) {
  if (!record || typeof record !== 'object') return null
  const raw = record.id ?? record.credentialID
  if (typeof raw === 'string' && raw) return raw
  if (raw && typeof raw === 'object') {
    try {
      const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(Object.values(raw))
      if (bytes.length > 0) {
        return isoBase64URL.fromBuffer(bytes)
      }
    } catch {}
  }
  return null
}

function matchesAuthenticatedUserId(providedUserId, authUserId) {
  if (typeof providedUserId === 'number' && Number.isFinite(providedUserId)) {
    return String(providedUserId) === authUserId
  }
  if (typeof providedUserId !== 'string' || !providedUserId) return false
  if (providedUserId === authUserId) return true
  const trimmed = isoBase64URL.trimPadding(providedUserId)
  if (trimmed && isoBase64URL.isBase64URL(trimmed)) {
    try {
      if (isoBase64URL.toUTF8String(trimmed) === authUserId) return true
    } catch {}
  }
  return false
}

function assertMethod(c, allowedMethods) {
  const rawMethod = c?.request?.method
  if (typeof rawMethod !== 'string' || !rawMethod.trim()) {
    return null
  }
  const method = rawMethod.trim().toUpperCase()
  if (!allowedMethods.includes(method)) {
    return Response.json(
      { error: { message: 'Method not allowed' } },
      { status: 405, headers: { Allow: allowedMethods.join(', ') } },
    )
  }
  return null
}

async function parseJsonObjectBody(c) {
  let data
  try {
    data = await c.request.json()
  } catch {
    return { data: null, error: Response.json({ error: { message: 'Invalid JSON body' } }, { status: 400 }) }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { data: null, error: Response.json({ error: { message: 'Invalid JSON body' } }, { status: 400 }) }
  }
  return { data, error: null }
}

/**
 * @typedef {Object} PasskeysOptions
 * @property {String} [appName] - the name of your app (defaults to the baseURL hostname)
 * @property {String} baseURL - the base URL of the app / API used for passkey workflows
 * @property {String} [afterEmailVerifyURL] - the URL to redirect to after email verification
 * @property {Object} kv - a key value store object with put() and get() methods.
 * @property {Object} [mailer] - an object with a send({ to, subject, body, text }) method
 * @property {Object} [logger] - a logger object with a log() method
 * @property {Number} [domainLevels] - number of domain levels to use for cookies and rpID, default is full domain
 * @property {Function} [emailStart]
 * @property {Function} [emailSend]
 * @property {Function} [emailVerified]
 * @property {Function} [passkeyVerified]
 */

export class Passkeys {
  /**
   * @param {PasskeysOptions} [opts]
   */
  constructor(opts) {
    /** @type {PasskeysOptions} */
    this.opts = /** @type {PasskeysOptions} */ (opts || {})
    if (!this.opts.baseURL) throw new Error('baseURL is required')
    if (!this.opts.kv) throw new Error('kv is required')
    if (!this.opts.logger) {
      this.opts.logger = new ConsoleLogger()
    }
  }

  getAppName() {
    return resolveAppName(this.opts.appName, this.opts.baseURL)
  }

  c2(c) {
    return {
      request: c.request,
      kv: this.opts.kv,
      logger: this.opts.logger,
      env: c.env,
    }
  }

  async emailStart(c) {
    const methodError = assertMethod(c, ['POST'])
    if (methodError) return methodError

    const { data: input, error: bodyError } = await parseJsonObjectBody(c)
    if (bodyError) return bodyError
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    if (!email) {
      return Response.json({ error: { message: 'Email is required' } }, { status: 400 })
    }

    // todo: callback to let implementor create a user
    let userId = null
    if (this.opts.emailStart) {
      let ur = await this.opts.emailStart({ email })
      if (ur) {
        userId = ur.userId
      }
    }
    if (!userId) {
      userId = email // nanoid()
    }

    let token = nanoid(30)

    let r = await this.opts.kv.put(
      `email-token-${token}`,
      JSON.stringify({
        token,
        email,
        userId: userId,
        afterLoginHref: input.afterLoginHref || input.redir || input.redirect,
      }),
      { expirationTtl: 60 * 60 },
    )

    let url = `${this.opts.baseURL}/email/verify?token=${token}`
    this.opts.logger.log('auth link:', url) // get the link from the console
    if (this.opts.mailer) {
      const { subject, body, text } = buildMagicLinkEmail({
        appName: this.getAppName(),
        url,
      })
      await this.opts.mailer.send({
        to: email,
        subject,
        body,
        text,
      })
      return Response.json({ message: 'Check your email to continue.' })
    } else if (this.opts.emailSend) {
      // callback to send your own email
      await this.opts.emailSend({ userId, email, token, url })
      return Response.json({ message: 'Check your email to continue.' })
    } else {
      // send link back to client, for demo
      return Response.json({
        message: 'Click link below to verify. This would normally be sent via email, but no mailer is configured.',
        link: url,
      })
    }
  }

  async emailVerify(c) {
    const methodError = assertMethod(c, ['GET'])
    if (methodError) return methodError

    const { searchParams } = new URL(c.request.url)
    let token = searchParams.get('token')?.trim()
    if (!token) {
      return Response.json({ error: { message: 'Verification token is required' } }, { status: 400 })
    }
    // we're checking if this token exists in the kv store, if so, then it's verified
    let r = await this.opts.kv.get(`email-token-${token}`)
    if (!r) throw new APIError('auth token not found, please try signing in again', { status: 401 })
    let rr = JSON.parse(r)
    if (typeof this.opts.kv.delete === 'function') {
      try {
        await this.opts.kv.delete(`email-token-${token}`)
      } catch (e) {
        this.opts.logger.log('Failed to delete email token:', e)
      }
    }

    // let user = await this.opts.getUserByEmail(rr.email)
    let { cookies } = await setSession(
      this.c2(c),
      { userId: rr.userId, email: rr.email },
      { domainLevels: this.opts.domainLevels, rotate: true },
    )

    if (this.opts.emailVerified) {
      await this.opts.emailVerified({ email: rr.email, userId: rr.userId })
    }

    let url =
      searchParams.get('redir') ||
      searchParams.get('redirect') ||
      searchParams.get('afterLoginHref') ||
      rr.afterLoginHref ||
      rr.redir ||
      rr.redirect ||
      this.opts.afterEmailVerifyURL ||
      `${hostURL(c)}/signin`
    let headers = new Headers({
      Location: url,
      'Cache-Control': 'private, no-store',
    })
    for (let cookie of cookies) {
      headers.append('Set-Cookie', cookie)
    }
    return new Response('Email Verified', {
      headers,
      status: 302,
    })
  }

  async getAuthenticatedUser(c) {
    const sess = await getSession(this.c2(c))
    if (sess.userId !== undefined && sess.userId !== null && String(sess.userId) !== '') {
      return {
        userId: String(sess.userId),
        email: sess.email || undefined,
      }
    }
    const ctxUserId = c.data?.user?.id ?? c.data?.userId ?? c.data?.userID
    if (ctxUserId !== undefined && ctxUserId !== null && String(ctxUserId) !== '') {
      return {
        userId: String(ctxUserId),
        email: c.data?.user?.email || undefined,
      }
    }
    return null
  }

  async new(c) {
    const methodError = assertMethod(c, ['POST'])
    if (methodError) return methodError

    const authUser = await this.getAuthenticatedUser(c)
    if (!authUser) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    const { userId, email } = authUser
    const emailOrId = email || userId

    let user = null
    let r = await this.opts.kv.get(`users-${userId}`)
    if (r) {
      user = JSON.parse(r)
    }

    const excludeCredentials =
      user && Array.isArray(user.passkeys)
        ? user.passkeys.map((authenticator) => ({
            id: authenticator.id,
            transports: authenticator.transports,
          }))
        : []

    let options = {
      rpName: this.getAppName(),
      rpID: cookieDomain(this.c2(c), this.opts.domainLevels),
      userID: isoUint8Array.fromUTF8String(userId),
      userName: emailOrId || 'user',
      userDisplayName: emailOrId || 'user', // - can add this for a real username
      /** @type {'none'} */
      attestationType: 'none',
      excludeCredentials,
      // See "Guiding use of authenticators via authenticatorSelection" below
      authenticatorSelection: {
        /** @type {'required'} */
        residentKey: 'required',
        /** @type {'preferred'} */
        userVerification: 'preferred',
        // authenticatorAttachment: 'platform',
      },
    }
    const res = await generateRegistrationOptions(options)

    await this.putChallenge(c, userId, emailOrId, res.challenge)

    return Response.json(res)
  }

  async putChallenge(c, userId, emailOrId, challenge) {
    let key = `challenge-${emailOrId}`
    await this.opts.kv.put(
      key,
      JSON.stringify({
        challenge: challenge,
        userId: userId,
        username: emailOrId,
      }),
      { expirationTtl: 60 * 60 },
    )
  }

  async create(c) {
    const methodError = assertMethod(c, ['POST'])
    if (methodError) return methodError

    const authUser = await this.getAuthenticatedUser(c)
    if (!authUser) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    const { userId, email } = authUser

    const { data: input, error: bodyError } = await parseJsonObjectBody(c)
    if (bodyError) return bodyError

    if (input.userId !== undefined && input.userId !== null && !matchesAuthenticatedUserId(input.userId, userId)) {
      return Response.json({ error: { message: 'Forbidden' } }, { status: 403 })
    }
    if (!input.credential || typeof input.credential !== 'object' || Array.isArray(input.credential)) {
      return Response.json({ error: { message: 'Invalid credential' } }, { status: 400 })
    }

    const emailOrId = email || userId
    let challengeKey = `challenge-${emailOrId}`
    let r = await this.opts.kv.get(challengeKey)
    if (!r && emailOrId !== userId) {
      challengeKey = `challenge-${userId}`
      r = await this.opts.kv.get(challengeKey)
    }
    if (!r) {
      throw new APIError('Registration challenge expired or missing. Please try again.', { status: 400 })
    }
    try {
      r = JSON.parse(r)
    } catch {
      throw new APIError('Invalid registration challenge. Please try again.', { status: 400 })
    }
    if (!r || !r.challenge || !r.userId || String(r.userId) !== userId) {
      throw new APIError('Invalid registration challenge. Please try again.', { status: 400 })
    }
    let verification
    try {
      verification = await verifyRegistrationResponse({
        response: input.credential,
        expectedChallenge: r.challenge,
        expectedOrigin: hostURL(c),
        expectedRPID: cookieDomain(this.c2(c), this.opts.domainLevels),
        requireUserVerification: false,
      })
    } catch (error) {
      return Response.json({ error: { message: error?.message || 'Passkey verification failed' } }, { status: 400 })
    }
    if (!verification.verified) return Response.json({ error: { message: 'verification failed' } }, { status: 401 })

    // store authenticator info in db
    const { registrationInfo } = verification
    const { credential, credentialDeviceType, credentialBackedUp } = registrationInfo
    const existingPasskey = await this.opts.kv.get(`passkeys-${credential.id}`)
    if (existingPasskey) {
      return Response.json({ error: { message: 'Passkey credential already registered' } }, { status: 409 })
    }

    const newPasskey = {
      // Bound to the authenticated user ID
      webAuthnUserID: userId,
      // A unique identifier for the credential
      id: credential.id,
      name: input.name || (credentialDeviceType === 'multiDevice' ? 'Passkey' : 'Security Key'),
      createdAt: new Date().toISOString(),
      // The public key bytes, used for subsequent authentication signature verification
      publicKey: credential.publicKey,
      // The number of times the authenticator has been used on this site so far
      counter: credential.counter,
      // How the browser can talk with this credential's authenticator
      transports: credential.transports,
      // Whether the passkey is single-device or multi-device
      deviceType: credentialDeviceType,
      // Whether the passkey has been backed up in some way
      backedUp: credentialBackedUp,
    }
    await this.opts.kv.put(`passkeys-${newPasskey.id}`, JSON.stringify(newPasskey))

    // also store all passkeys for user to find them later
    let user = null
    let rUser = await this.opts.kv.get(`users-${userId}`)
    if (rUser) {
      user = JSON.parse(rUser)
    }
    if (!user) {
      user = {
        id: userId,
        email,
        passkeys: [],
      }
    }
    if (!Array.isArray(user.passkeys)) {
      user.passkeys = []
    }
    if (email && !user.email) {
      user.email = email
    }
    const existingIndex = user.passkeys.findIndex((pk) => pk.id === newPasskey.id)
    if (existingIndex >= 0) {
      user.passkeys[existingIndex] = newPasskey
    } else {
      user.passkeys.push(newPasskey)
    }
    await this.opts.kv.put(`users-${userId}`, JSON.stringify(user))

    if (typeof this.opts.kv.delete === 'function') {
      try {
        await this.opts.kv.delete(challengeKey)
      } catch (e) {
        this.opts.logger.log('Failed to delete registration challenge:', e)
      }
    }

    return Response.json({ verified: verification.verified })
  }

  async start(c) {
    const methodError = assertMethod(c, ['POST'])
    if (methodError) return methodError

    const options = await generateAuthenticationOptions({
      rpID: cookieDomain(this.c2(c), this.opts.domainLevels),
      // Require users to use a previously-registered authenticator
      // allowCredentials: userAuthenticators.map(authenticator => ({
      //     id: authenticator.credentialID,
      //     type: 'public-key',
      //     transports: authenticator.transports,
      // })),
      // allowCredentials: [],
      userVerification: 'preferred',
    })

    const challengeId = nanoid(40)
    await this.opts.kv.put(
      `${PASSKEY_CHALLENGE_PREFIX}${challengeId}`,
      JSON.stringify({ challenge: options.challenge }),
      { expirationTtl: PASSKEY_CHALLENGE_TTL },
    )

    const challengeCookie = serializePasskeyChallengeCookie(challengeId, {
      domain: cookieDomain(this.c2(c), this.opts.domainLevels),
      maxAge: PASSKEY_CHALLENGE_TTL,
    })

    let response = Response.json(options, { headers: { 'Cache-Control': 'private, no-store' } })
    response.headers.append('Set-Cookie', challengeCookie)
    return response
  }

  async verify(c) {
    const methodError = assertMethod(c, ['POST'])
    if (methodError) return methodError

    const { data: input, error: bodyError } = await parseJsonObjectBody(c)
    if (bodyError) return bodyError

    const credId = input?.credential?.id
    const rawUserHandle = input?.credential?.response?.userHandle
    if (typeof credId !== 'string' || !credId.trim() || typeof rawUserHandle !== 'string' || !rawUserHandle.trim()) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }

    const cleanUserHandle = isoBase64URL.trimPadding(rawUserHandle)
    if (!cleanUserHandle || !isoBase64URL.isBase64URL(cleanUserHandle)) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }

    let claimedUserId
    try {
      claimedUserId = isoBase64URL.toUTF8String(cleanUserHandle)
    } catch {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    if (!claimedUserId) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }

    const cookieHeader = c.request.headers.get('cookie') || ''
    const parsedCookies = parse(cookieHeader)
    const challengeId = parsedCookies[PASSKEY_CHALLENGE_COOKIE]
    if (!challengeId) {
      return Response.json({ error: { message: 'Authentication challenge expired or missing' } }, { status: 401 })
    }
    const challengeKey = `${PASSKEY_CHALLENGE_PREFIX}${challengeId}`
    const challengeRaw = await this.opts.kv.get(challengeKey)
    if (!challengeRaw) {
      return Response.json({ error: { message: 'Authentication challenge expired or missing' } }, { status: 401 })
    }
    let challengeRecord
    try {
      challengeRecord = JSON.parse(challengeRaw)
    } catch {
      return Response.json({ error: { message: 'Authentication challenge expired or missing' } }, { status: 401 })
    }
    let challenge = challengeRecord?.challenge
    if (!challenge) {
      return Response.json({ error: { message: 'Authentication challenge expired or missing' } }, { status: 401 })
    }

    let passkeyRaw = await this.opts.kv.get(`passkeys-${credId}`)
    if (!passkeyRaw) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    let passkey
    try {
      passkey = JSON.parse(passkeyRaw)
    } catch {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    const storedId = getStoredCredentialId(passkey)
    if (
      !passkey ||
      typeof passkey.webAuthnUserID !== 'string' ||
      !passkey.webAuthnUserID ||
      passkey.webAuthnUserID !== claimedUserId ||
      !storedId ||
      storedId !== credId ||
      !passkey.publicKey
    ) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }

    const userId = passkey.webAuthnUserID
    const credentialId = storedId
    const shallowCopy = { ...passkey, id: credentialId }

    const credentialResponse =
      cleanUserHandle !== rawUserHandle
        ? {
            ...input.credential,
            response: {
              ...input.credential.response,
              userHandle: cleanUserHandle,
            },
          }
        : input.credential

    passkey.id = credentialId
    passkey.publicKey = Uint8Array.from(Object.values(passkey.publicKey))
    let vdata = {
      response: credentialResponse,
      expectedChallenge: challenge,
      expectedOrigin: hostURL(c),
      expectedRPID: cookieDomain(c, this.opts.domainLevels),
      credential: {
        id: passkey.id,
        publicKey: passkey.publicKey,
        counter: passkey.counter,
        transports: passkey.transports,
      },
      requireUserVerification: false,
    }
    let verification = null
    try {
      verification = await verifyAuthenticationResponse(vdata)
    } catch (error) {
      console.error(error)
      return Response.json({ error: { message: error.message } }, { status: 401 })
    }

    if (!verification.verified) return Response.json({ error: { message: 'verification failed' } }, { status: 401 })

    if (typeof this.opts.kv.delete === 'function') {
      try {
        await this.opts.kv.delete(challengeKey)
      } catch (e) {
        this.opts.logger.log('Failed to delete auth challenge:', e)
      }
    }

    // update counter
    shallowCopy.counter = verification.authenticationInfo.newCounter
    await this.opts.kv.put(`passkeys-${shallowCopy.id}`, JSON.stringify(shallowCopy))

    let user = null
    let userStr = await this.opts.kv.get(`users-${userId}`)
    if (userStr) {
      user = JSON.parse(userStr)
      if (Array.isArray(user.passkeys)) {
        let pk = user.passkeys.find((p) => p.id === shallowCopy.id)
        if (pk) {
          pk.counter = shallowCopy.counter
          await this.opts.kv.put(`users-${userId}`, JSON.stringify(user))
        }
      }
    }

    let email = user?.email
    if (!email) {
      const existingSession = await getSession(this.c2(c))
      if (
        existingSession.userId !== undefined &&
        existingSession.userId !== null &&
        String(existingSession.userId) === userId
      ) {
        email = existingSession.email
      }
    }
    if (this.opts.passkeyVerified) {
      await this.opts.passkeyVerified({ userId, email })
    }

    const newSessionData = email ? { userId, email } : { userId }
    let { cookies } = await setSession(this.c2(c), newSessionData, {
      domainLevels: this.opts.domainLevels,
      rotate: true,
    })

    const clearChallengeCookie = serializePasskeyChallengeCookie('', {
      domain: cookieDomain(this.c2(c), this.opts.domainLevels),
      maxAge: 0,
    })

    let response = Response.json(
      { verified: verification.verified },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
    for (let cookie of cookies) {
      response.headers.append('Set-Cookie', cookie)
    }
    response.headers.append('Set-Cookie', clearChallengeCookie)
    return response
  }

  async check(c) {
    const methodError = assertMethod(c, ['GET', 'POST'])
    if (methodError) return methodError

    const authUser = await this.getAuthenticatedUser(c)
    if (!authUser) {
      throw new APIError(`Not logged in`, { status: 401 })
    }
    const { userId } = authUser
    let user = await this.opts.kv.get(`users-${userId}`)
    if (!user) {
      return Response.json({ message: '0 passkeys found', numPasskeys: 0 })
    }
    user = JSON.parse(user)
    const numPasskeys = user.passkeys ? user.passkeys.length : 0
    return Response.json({ message: `${numPasskeys} passkeys found`, numPasskeys })
  }

  async list(c) {
    const methodError = assertMethod(c, ['GET'])
    if (methodError) return methodError

    const authUser = await this.getAuthenticatedUser(c)
    if (!authUser) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    const { userId } = authUser
    let userRaw = await this.opts.kv.get(`users-${userId}`)
    let passkeysList = []
    if (userRaw) {
      let parsed = JSON.parse(userRaw)
      passkeysList = parsed.passkeys || []
    }
    return Response.json({
      passkeys: passkeysList.map((pk) => ({
        id: pk.id,
        name: pk.name || (pk.deviceType === 'multiDevice' ? 'Passkey' : 'Security Key'),
        deviceType: pk.deviceType,
        backedUp: pk.backedUp,
        createdAt: pk.createdAt || null,
        transports: pk.transports || [],
      })),
    })
  }

  async delete(c) {
    const methodError = assertMethod(c, ['POST', 'DELETE'])
    if (methodError) return methodError

    const authUser = await this.getAuthenticatedUser(c)
    if (!authUser) {
      return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    }
    const { userId } = authUser
    let passkeyId = c.params?.catchall?.[2] || c.params?.id
    if (!passkeyId) {
      try {
        let req = typeof c.request.clone === 'function' ? c.request.clone() : c.request
        let body = await req.json()
        passkeyId = body?.id
      } catch (e) {}
    }
    if (!passkeyId && c.request?.url) {
      try {
        const url = new URL(c.request.url)
        passkeyId = url.searchParams.get('id')
      } catch (e) {}
    }
    if (!passkeyId) {
      return Response.json({ error: { message: 'Passkey ID is required' } }, { status: 400 })
    }

    let userRaw = await this.opts.kv.get(`users-${userId}`)
    if (!userRaw) {
      return Response.json({ error: { message: 'User not found' } }, { status: 404 })
    }
    let userObj = JSON.parse(userRaw)
    let existingList = userObj.passkeys || []
    if (!existingList.some((pk) => pk.id === passkeyId)) {
      return Response.json({ error: { message: 'Passkey not found for user' } }, { status: 404 })
    }

    await this.opts.kv.delete(`passkeys-${passkeyId}`)
    userObj.passkeys = existingList.filter((pk) => pk.id !== passkeyId)
    await this.opts.kv.put(`users-${userId}`, JSON.stringify(userObj))
    return Response.json({ success: true, message: 'Passkey deleted' })
  }

  async remove(c) {
    return await this.delete(c)
  }
}
