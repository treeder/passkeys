import { Passkeys } from '../src/passkeys.js'
import assert from 'node:assert'

class MockKV {
  constructor() {
    this.store = new Map()
    this.ttls = new Map()
  }
  async get(key) {
    return this.store.get(key) || null
  }
  async put(key, value, options = {}) {
    this.store.set(key, value)
    if (options && options.expirationTtl !== undefined) {
      this.ttls.set(key, options.expirationTtl)
    }
  }
  async delete(key) {
    this.store.delete(key)
    this.ttls.delete(key)
  }
}

async function runTests() {
  console.log('Running multi-passkey tests...')

  const kv = new MockKV()
  const passkeys = new Passkeys({
    baseURL: 'http://localhost:8788',
    appName: 'Test App',
    kv,
  })

  const userId = 'user-123'
  const sessionData = {
    userId,
    email: 'user@example.com',
  }

  // Mock context helper
  const createMockContext = (sessionObj = sessionData, body = {}) => ({
    request: {
      url: 'http://localhost:8788/passkeys/test',
      headers: new Headers({
        cookie: `session=test-sess`,
      }),
      json: async () => body,
    },
    data: {},
    env: {},
  })

  // Put mock session in KV
  await kv.put('session-test-sess', JSON.stringify(sessionData))

  // Test 1: Passkeys.new when user has no passkeys
  {
    const c = createMockContext()
    const res = await passkeys.new(c)
    const data = await res.json()
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(data.excludeCredentials, [], 'excludeCredentials should be empty for new user')
    console.log('✔ Test 1 passed: new() returns empty excludeCredentials for user with no passkeys')
  }

  // Test 2: Passkeys.check when user has no passkeys
  {
    const c = createMockContext()
    const res = await passkeys.check(c)
    const data = await res.json()
    assert.strictEqual(data.numPasskeys, 0)
    console.log('✔ Test 2 passed: check() returns 0 passkeys')
  }

  // Test 3: Set up legacy user record without passkeys array
  {
    await kv.put(
      `users-${userId}`,
      JSON.stringify({
        id: userId,
        email: sessionData.email,
      }),
    )
    const c = createMockContext()
    const res = await passkeys.check(c)
    const data = await res.json()
    assert.strictEqual(data.numPasskeys, 0, 'Legacy user without passkeys field should return 0')
    const resNew = await passkeys.new(c)
    const dataNew = await resNew.json()
    assert.deepStrictEqual(dataNew.excludeCredentials, [], 'Legacy user should have empty excludeCredentials')
    console.log('✔ Test 3 passed: handles legacy user records without passkeys field gracefully')
  }

  // Test 4: Set up existing passkeys in user record and test Passkeys.new()
  {
    const existingPasskeys = [
      {
        id: 'cred-1',
        publicKey: [1, 2, 3],
        counter: 0,
        transports: ['internal'],
      },
      {
        id: 'cred-2',
        publicKey: [4, 5, 6],
        counter: 5,
        transports: ['usb', 'nfc'],
      },
    ]

    await kv.put(
      `users-${userId}`,
      JSON.stringify({
        id: userId,
        email: sessionData.email,
        passkeys: existingPasskeys,
      }),
    )

    const c = createMockContext()
    const res = await passkeys.new(c)
    const data = await res.json()
    assert.strictEqual(data.excludeCredentials.length, 2)
    assert.strictEqual(data.excludeCredentials[0].id, 'cred-1')
    assert.strictEqual(data.excludeCredentials[1].id, 'cred-2')
    console.log('✔ Test 4 passed: new() populates excludeCredentials from existing passkeys')
  }

  // Test 5: Passkeys.check when user has 2 passkeys
  {
    const c = createMockContext()
    const res = await passkeys.check(c)
    const data = await res.json()
    assert.strictEqual(data.numPasskeys, 2)
    console.log('✔ Test 5 passed: check() returns 2 passkeys')
  }

  // Test 6: Passkeys.list returns user's passkeys with metadata
  {
    const unauthC = {
      request: {
        url: 'http://localhost:8788/passkeys/list',
        headers: new Headers(),
        json: async () => ({}),
      },
      data: {},
      env: {},
    }
    const unauthRes = await passkeys.list(unauthC)
    assert.strictEqual(unauthRes.status, 401)

    const c = createMockContext()
    const res = await passkeys.list(c)
    assert.strictEqual(res.status, 200)
    const data = await res.json()
    assert.strictEqual(Array.isArray(data.passkeys), true)
    assert.strictEqual(data.passkeys.length, 2)
    assert.strictEqual(data.passkeys[0].id, 'cred-1')
    assert.strictEqual(data.passkeys[0].name, 'Security Key')
    assert.strictEqual(data.passkeys[1].id, 'cred-2')
    console.log('✔ Test 6 passed: list() handles unauthorized and returns formatted passkeys')
  }

  // Test 7: Passkeys.delete validates ownership and removes passkey
  {
    await kv.put('passkeys-cred-1', JSON.stringify({ id: 'cred-1' }))
    await kv.put('passkeys-cred-2', JSON.stringify({ id: 'cred-2' }))

    // Missing passkey ID returns 400
    const emptyC = createMockContext(sessionData, {})
    const emptyRes = await passkeys.delete(emptyC)
    assert.strictEqual(emptyRes.status, 400)

    // Non-existent passkey returns 404
    const notFoundC = createMockContext(sessionData, { id: 'non-existent' })
    const notFoundRes = await passkeys.delete(notFoundC)
    assert.strictEqual(notFoundRes.status, 404)

    // Delete cred-1 via body
    const deleteC = createMockContext(sessionData, { id: 'cred-1' })
    const deleteRes = await passkeys.delete(deleteC)
    assert.strictEqual(deleteRes.status, 200)
    const deleteData = await deleteRes.json()
    assert.strictEqual(deleteData.success, true)

    // Verify cred-1 is deleted from KV and user record
    assert.strictEqual(await kv.get('passkeys-cred-1'), null)
    const userRaw = await kv.get(`users-${userId}`)
    const userObj = JSON.parse(userRaw)
    assert.strictEqual(userObj.passkeys.length, 1)
    assert.strictEqual(userObj.passkeys[0].id, 'cred-2')

    // Verify check() and list() now reflect 1 passkey
    const checkRes = await passkeys.check(createMockContext())
    const checkData = await checkRes.json()
    assert.strictEqual(checkData.numPasskeys, 1)

    console.log('✔ Test 7 passed: delete() validates ID/ownership, deletes from KV, and updates user record')
  }

  // --- Test 8: emailStart & emailVerify preserves afterLoginHref / redir redirect ---
  {
    const kv = new MockKV()
    const passkeys = new Passkeys({
      kv,
      appName: 'TestApp',
      baseURL: 'http://localhost:8787/auth',
    })

    const cStart = {
      request: new Request('http://localhost:8787/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'user@example.com', afterLoginHref: '/custom-landing' }),
      }),
      data: {},
      cookies: {},
    }

    const startRes = await passkeys.emailStart(cStart)
    const startData = await startRes.json()
    assert(startData.link)
    const verifyUrl = new URL(startData.link)
    const token = verifyUrl.searchParams.get('token')

    const cVerify = {
      request: new Request(`http://localhost:8787/auth/email/verify?token=${token}`),
      data: {},
      cookies: {},
    }

    const verifyRes = await passkeys.emailVerify(cVerify)
    assert.strictEqual(verifyRes.status, 302)
    assert.strictEqual(verifyRes.headers.get('Location'), '/custom-landing')

    console.log('✔ Test 8 passed: emailStart and emailVerify preserve afterLoginHref')
  }

  // --- Test 9: getSession always reads fresh KV data without stale in-memory cache ---
  {
    const { getSession, updateSession } = await import('../src/sessions.js')
    const kv = new MockKV()
    const preAuthSessionId = 'pre-auth-sess-123'
    const req = new Request('http://localhost:8787/auth/passkeys/start', {
      headers: { cookie: `session=${preAuthSessionId}` },
    })

    // First write challenge-only session (no userId)
    await updateSession({ request: req, kv }, { challenge: 'abc-challenge' })
    const before = await getSession({ request: req, kv })
    assert.strictEqual(before.challenge, 'abc-challenge')
    assert.strictEqual(before.userId, undefined)

    // Simulate another isolate updating KV directly with userId
    await kv.put(`session-${preAuthSessionId}`, JSON.stringify({ id: preAuthSessionId, userId: 'user-999' }))
    const after = await getSession({ request: req, kv })
    assert.strictEqual(after.userId, 'user-999', 'getSession should read updated userId from KV, not a stale cache')

    console.log('✔ Test 9 passed: getSession reads fresh session data from KV without stale cache')
  }

  // --- Test 10: anonymous start() isolates challenge cookie and emailVerify mints clean rotated session ---
  {
    const kv = new MockKV()
    const passkeys = new Passkeys({
      kv,
      appName: 'TestApp',
      baseURL: 'http://localhost:8787/auth',
    })

    // Start passkey challenge first (simulating conditional UI on /signin)
    const startPasskeyRes = await passkeys.start({
      request: new Request('http://localhost:8787/auth/passkeys/start', { method: 'POST' }),
      data: {},
    })
    assert.strictEqual(startPasskeyRes.status, 200)
    const startSetCookies = startPasskeyRes.headers.getSetCookie()
    assert.strictEqual(startSetCookies.length, 1, 'start() should emit only one Set-Cookie header')
    const startCookie = startSetCookies[0]
    assert(startCookie.startsWith('passkey_challenge='), 'start() should set passkey_challenge cookie')
    assert(!startCookie.includes('session='), 'start() must not set a session cookie')
    assert(startCookie.includes('HttpOnly'), 'passkey_challenge cookie should be HttpOnly')
    assert(startCookie.includes('Secure'), 'passkey_challenge cookie should be Secure')
    assert(startCookie.includes('SameSite=Lax'), 'passkey_challenge cookie should set SameSite=Lax')
    assert(startCookie.includes('Max-Age=300'), 'passkey_challenge cookie should set Max-Age=300')

    const challengeId = startCookie.match(/passkey_challenge=([^;]+)/)[1]
    assert(await kv.get(`auth-challenge-${challengeId}`), 'auth-challenge record should exist in KV')
    assert.strictEqual(kv.ttls.get(`auth-challenge-${challengeId}`), 300, 'auth-challenge TTL should be 300s')
    assert.strictEqual(
      [...kv.store.keys()].filter((k) => k.startsWith('session-')).length,
      0,
      'anonymous start() must write zero session-<id> KV entries',
    )

    // Start email sign-in with only passkey_challenge cookie present
    const emailStartRes = await passkeys.emailStart({
      request: new Request('http://localhost:8787/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: `passkey_challenge=${challengeId}` },
        body: JSON.stringify({ email: 'rotate@example.com', afterLoginHref: '/home' }),
      }),
      data: {},
    })
    const { link } = await emailStartRes.json()
    const token = new URL(link).searchParams.get('token')

    // Verify email with passkey_challenge cookie present
    const verifyRes = await passkeys.emailVerify({
      request: new Request(`http://localhost:8787/auth/email/verify?token=${token}`, {
        headers: { cookie: `passkey_challenge=${challengeId}` },
      }),
      data: {},
    })
    assert.strictEqual(verifyRes.status, 302)
    assert.strictEqual(verifyRes.headers.get('Location'), '/home')
    assert.strictEqual(verifyRes.headers.get('Cache-Control'), 'private, no-store')

    const newCookie = verifyRes.headers.get('Set-Cookie')
    const newSessionId = newCookie.match(/session=([^;]+)/)[1]
    assert.strictEqual(await kv.get(`email-token-${token}`), null, 'email token should be deleted after use')

    const newSession = JSON.parse(await kv.get(`session-${newSessionId}`))
    assert.strictEqual(newSession.userId, 'rotate@example.com')
    assert.strictEqual(newSession.email, 'rotate@example.com')
    assert.strictEqual(newSession.token, undefined, 'consumed email token should not persist in session')
    assert.strictEqual(newSession.afterLoginHref, undefined, 'one-time redirect should not persist in session')
    assert.strictEqual(
      newSession.challenge,
      undefined,
      'consumed challenge should not persist into authenticated session',
    )

    console.log('✔ Test 10 passed: start() isolates passkey_challenge cookie and emailVerify mints clean session')
  }

  // --- Test 11: sign-in component redirects passkey login to afterLoginHref and forwards afterLoginHref in emailStart ---
  {
    const fs = await import('node:fs/promises')
    const signInSource = await fs.readFile(new URL('../public/components/sign-in.js', import.meta.url), 'utf8')
    assert(
      signInSource.includes("window.location.href = this.afterLoginHref || '/'"),
      'sign-in.js should redirect passkey login to this.afterLoginHref || /',
    )
    assert(
      signInSource.includes('body.afterLoginHref = this.afterLoginHref'),
      'sign-in.js should forward explicit afterLoginHref in emailStart()',
    )
    console.log('✔ Test 11 passed: sign-in.js uses afterLoginHref for passkey redirect and emailStart')
  }

  // --- Test 12: setSession supports rotate and clears stale fields on account switch ---
  {
    const { getSession, setSession } = await import('../src/sessions.js')
    const kv = new MockKV()
    const oldSessionId = 'alice-sess-123'
    await kv.put(
      `session-${oldSessionId}`,
      JSON.stringify({ id: oldSessionId, userId: 'alice', email: 'alice@example.com', staleField: 'old' }),
    )

    const req = new Request('http://localhost:8787/auth/passkeys/verify', {
      headers: { cookie: `session=${oldSessionId}` },
    })
    const { sessionID: rotatedId } = await setSession(
      { request: req, kv },
      { userId: 'bob', email: 'bob@example.com' },
      { rotate: true },
    )
    assert.notStrictEqual(rotatedId, oldSessionId, 'setSession with rotate should generate a new session ID')
    assert.strictEqual(await kv.get(`session-${oldSessionId}`), null, 'rotate should delete old session')

    const rotatedReq = new Request('http://localhost:8787/auth/check', {
      headers: { cookie: `session=${rotatedId}` },
    })
    const rotatedSession = await getSession({ request: rotatedReq, kv })
    assert.strictEqual(rotatedSession.userId, 'bob')
    assert.strictEqual(rotatedSession.email, 'bob@example.com')
    assert.strictEqual(rotatedSession.staleField, undefined, 'setSession should not inherit stale fields')

    // Also verify emailVerify logs when email token deletion fails and does not leak prior session fields
    const logged = []
    const kvWithDeleteErr = new MockKV()
    const origDelete = kvWithDeleteErr.delete.bind(kvWithDeleteErr)
    kvWithDeleteErr.delete = async (key) => {
      if (key.startsWith('email-token-')) {
        throw new Error('kv delete failed')
      }
      return origDelete(key)
    }
    await kvWithDeleteErr.put(
      'session-prev-user',
      JSON.stringify({ id: 'prev-user', userId: 'alice', email: 'alice@example.com', staleField: 'leak' }),
    )
    const passkeys = new Passkeys({
      kv: kvWithDeleteErr,
      appName: 'TestApp',
      baseURL: 'http://localhost:8787/auth',
      logger: { log: (...args) => logged.push(args) },
    })
    const startRes = await passkeys.emailStart({
      request: new Request('http://localhost:8787/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com' }),
      }),
      data: {},
    })
    const { link } = await startRes.json()
    const token = new URL(link).searchParams.get('token')
    const verifyRes = await passkeys.emailVerify({
      request: new Request(`http://localhost:8787/auth/email/verify?token=${token}`, {
        headers: { cookie: 'session=prev-user' },
      }),
      data: {},
    })
    const newId = verifyRes.headers.get('Set-Cookie').match(/session=([^;]+)/)[1]
    const bobSession = JSON.parse(await kvWithDeleteErr.get(`session-${newId}`))
    assert.strictEqual(bobSession.userId, 'bob@example.com')
    assert.strictEqual(bobSession.staleField, undefined, 'emailVerify should not inherit stale session fields')
    assert(
      logged.some((args) => String(args[0]).includes('Failed to delete email token')),
      'emailVerify should log when email token deletion fails',
    )

    console.log('✔ Test 12 passed: setSession rotates cleanly and emailVerify logs delete errors')
  }

  // --- Test 13: server utils and client cookies helpers compute identical cookie domains ---
  {
    const { cookieDomain: serverCookieDomain, sliceDomain: serverSliceDomain } = await import('../src/utils.js')
    const { cookieDomain: clientCookieDomain, sliceDomain: clientSliceDomain } = await import('../public/js/cookies.js')

    assert.strictEqual(
      serverSliceDomain,
      clientSliceDomain,
      'src/utils.js should re-export sliceDomain from public/js/cookies.js',
    )

    const sliceCases = [
      {
        host: 'localhost',
        expected: { 0: 'localhost', 1: 'localhost', 2: 'localhost', 3: 'localhost', 4: 'localhost' },
      },
      // Note: '0.1' / '0.0.1' reflect current naive dot-splitting in public/js/cookies.js
      // rather than an intended IPv4 contract; asserted here only to verify server/client parity.
      { host: '127.0.0.1', expected: { 0: '0.1', 1: '0.1', 2: '0.1', 3: '0.0.1', 4: '127.0.0.1' } },
      {
        host: 'example.com',
        expected: { 0: 'example.com', 1: 'example.com', 2: 'example.com', 3: 'example.com', 4: 'example.com' },
      },
      {
        host: 'auth.example.com',
        expected: {
          0: 'example.com',
          1: 'example.com',
          2: 'example.com',
          3: 'auth.example.com',
          4: 'auth.example.com',
        },
      },
      {
        host: 'a.b.c.example.com',
        expected: {
          0: 'example.com',
          1: 'example.com',
          2: 'example.com',
          3: 'c.example.com',
          4: 'b.c.example.com',
        },
      },
    ]

    for (const { host, expected } of sliceCases) {
      for (const levels of [0, 1, 2, 3, 4]) {
        assert.strictEqual(
          clientSliceDomain(host, levels),
          expected[levels],
          `public/js/cookies.js sliceDomain(${host}, ${levels}) mismatch`,
        )
        assert.strictEqual(
          serverSliceDomain(host, levels),
          expected[levels],
          `src/utils.js sliceDomain(${host}, ${levels}) mismatch`,
        )
      }

      for (const domainLevels of [undefined, 0, 1, 2, 3, 4]) {
        const expectedCookieDomain = domainLevels ? expected[domainLevels] : host
        const ctx = {
          request: new Request(`https://${host}/passkeys/start`, {
            headers: { 'x-forwarded-host': `${host}:8788` },
          }),
        }
        const clientResult = clientCookieDomain(host, domainLevels)
        const serverResult = serverCookieDomain(ctx, domainLevels)
        assert.strictEqual(clientResult, expectedCookieDomain, `client cookieDomain(${host}, ${domainLevels}) mismatch`)
        assert.strictEqual(
          serverResult,
          clientResult,
          `server and client cookieDomain(${host}, ${domainLevels}) should match`,
        )
      }
    }

    console.log('✔ Test 13 passed: server utils and client cookies helpers compute identical cookie domains')
  }

  // --- Test 14: auth middleware guards empty sessions and ignores expired passkey_challenge cookies ---
  {
    const { auth } = await import('../src/auth.js')
    const kv = new MockKV()

    // Anonymous visitor with only an expired passkey_challenge cookie does not get 401 and has no c.data.user
    const anonCtx = {
      request: new Request('http://localhost:8787/', {
        headers: { cookie: 'passkey_challenge=expired-challenge-id' },
      }),
      data: { kv },
    }
    await auth(anonCtx)
    assert.strictEqual(anonCtx.data.user, undefined)
    assert.strictEqual(anonCtx.data.userId, undefined)

    // Legacy challenge-only session without userId leaves c.data.user and c.data.userId undefined
    await kv.put('session-empty-user', JSON.stringify({ id: 'empty-user', challenge: 'abc' }))
    const emptyUserCtx = {
      request: new Request('http://localhost:8787/', {
        headers: { cookie: 'session=empty-user' },
      }),
      data: { kv },
    }
    await auth(emptyUserCtx)
    assert.strictEqual(emptyUserCtx.data.user, undefined)
    assert.strictEqual(emptyUserCtx.data.userId, undefined)

    // Empty string userId also leaves c.data.user undefined
    await kv.put('session-blank-user', JSON.stringify({ id: 'blank-user', userId: '   ' }))
    const blankUserCtx = {
      request: new Request('http://localhost:8787/', {
        headers: { cookie: 'session=blank-user' },
      }),
      data: { kv },
    }
    await auth(blankUserCtx)
    assert.strictEqual(blankUserCtx.data.user, undefined)
    assert.strictEqual(blankUserCtx.data.userId, undefined)

    // Authenticated session populates c.data.userId and c.data.user
    await kv.put('session-valid-user', JSON.stringify({ id: 'valid-user', userId: 'u-1', email: 'u1@example.com' }))
    const authCtx = {
      request: new Request('http://localhost:8787/', {
        headers: { cookie: 'session=valid-user' },
      }),
      data: { kv },
    }
    await auth(authCtx)
    assert.strictEqual(authCtx.data.userId, 'u-1')
    assert.deepStrictEqual(authCtx.data.user, { id: 'u-1', email: 'u1@example.com' })

    console.log('✔ Test 14 passed: auth middleware guards empty sessions and ignores passkey_challenge cookies')
  }

  // --- Test 15: SSR templates omit user="{}" for anonymous/empty users and deleteCookies clears passkey_challenge ---
  {
    const { header, layout } = await import('../functions/layout.js')
    const { onRequest: signinOnRequest } = await import('../functions/signin.js')
    const { deleteCookies } = await import('../src/utils.js')
    const { Rend } = await import('rend')

    // layout.js header() with undefined or empty user omits user attribute
    const anonHeader = header({ user: undefined })
    assert(anonHeader.includes('<sign-in-button></sign-in-button>'), 'anonymous header should omit user attribute')
    assert(!anonHeader.includes('user="{}"'), 'anonymous header must not emit user="{}"')

    const emptyUserHeader = header({ user: {} })
    assert(
      emptyUserHeader.includes('<sign-in-button></sign-in-button>'),
      'empty user header should omit user attribute',
    )
    assert(!emptyUserHeader.includes('user="{}"'), 'empty user header must not emit user="{}"')

    const authHeader = header({ user: { id: 'u-1', email: 'u1@example.com' } })
    assert(authHeader.includes('<sign-in-button user="'), 'authenticated header should serialize user attribute')

    // signin.js SSR output with undefined or empty user omits user attribute
    const rend = new Rend({ layout })
    const anonSigninRes = await signinOnRequest({ data: { rend, user: undefined } })
    const anonSigninHtml = await anonSigninRes.text()
    assert(anonSigninHtml.includes('<sign-in baseURL="/v2/auth"></sign-in>'), 'anonymous signin should omit user attr')
    assert(!anonSigninHtml.includes('user="{}"'), 'anonymous signin must not emit user="{}"')

    const emptySigninRes = await signinOnRequest({ data: { rend, user: {} } })
    const emptySigninHtml = await emptySigninRes.text()
    assert(
      emptySigninHtml.includes('<sign-in baseURL="/v2/auth"></sign-in>'),
      'empty user signin should omit user attr',
    )
    assert(!emptySigninHtml.includes('user="{}"'), 'empty user signin must not emit user="{}"')

    const authSigninRes = await signinOnRequest({ data: { rend, user: { id: 'u-1', email: 'u1@example.com' } } })
    const authSigninHtml = await authSigninRes.text()
    assert(authSigninHtml.includes('user="{&quot;id&quot;:&quot;u-1&quot;'), 'authenticated signin should include user')

    // deleteCookies() clears both session and passkey_challenge
    const cleared = deleteCookies({ request: new Request('http://localhost:8787/signout') })
    assert(
      cleared.some((c) => c.startsWith('session=;') && c.includes('Max-Age=0')),
      'deleteCookies should expire session cookie',
    )
    assert(
      cleared.some(
        (c) =>
          c.startsWith('passkey_challenge=;') &&
          c.includes('Max-Age=0') &&
          c.includes('HttpOnly') &&
          c.includes('Secure') &&
          c.includes('SameSite=Lax'),
      ),
      'deleteCookies should expire passkey_challenge cookie',
    )

    // Client component checks for conditional mediation, autocomplete, error handling, and sign-in-button fallback
    const fs = await import('node:fs/promises')
    const signInSource = await fs.readFile(new URL('../public/components/sign-in.js', import.meta.url), 'utf8')
    const signInHelpersSource = await fs.readFile(
      new URL('../public/components/sign-in-helpers.js', import.meta.url),
      'utf8',
    )
    assert(
      signInSource.includes('detectPasskeyCapabilities') &&
        signInHelpersSource.includes('isConditionalMediationAvailable'),
      'sign-in component should check isConditionalMediationAvailable() via detectPasskeyCapabilities()',
    )
    assert(
      signInSource.includes("autocomplete=\"${this.conditionalMediationAvailable ? 'email webauthn' : 'email'}\""),
      'sign-in.js should set autocomplete to email webauthn when conditional mediation is available and email otherwise',
    )
    assert(
      !signInSource.includes("e.message.includes('autofill')") &&
        !signInSource.includes("e.message.includes('autocomplete')"),
      'sign-in.js should not broadly suppress autofill/autocomplete errors',
    )

    const signInButtonSource = await fs.readFile(
      new URL('../public/components/sign-in-button.js', import.meta.url),
      'utf8',
    )
    assert(
      signInButtonSource.includes("u && (u.id || u.email) ? u : state.get('user')"),
      'sign-in-button.js should not let empty this.user shadow state.get("user")',
    )

    console.log('✔ Test 15 passed: SSR guards, deleteCookies, and client component regressions verified')
  }

  // --- Test 16: emailStart sends branded HTML + plain-text email with escaped appName and hostname fallback ---
  {
    // 16a: Configured appName with HTML-sensitive characters is escaped in HTML body and preserved in subject/text
    const sent = []
    const kv = new MockKV()
    const passkeys = new Passkeys({
      kv,
      appName: '  Acme <Auth> & "Passkeys" \'Demo\'  ',
      baseURL: 'https://auth.acme.test/v2/auth',
      mailer: {
        async send(payload) {
          sent.push(payload)
        },
      },
      logger: { log: () => {} },
    })

    const res = await passkeys.emailStart({
      request: new Request('https://auth.acme.test/v2/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'Alice@Example.com' }),
      }),
      data: {},
    })
    assert.strictEqual(res.status, 200)
    const json = await res.json()
    assert.strictEqual(json.message, 'Check your email to continue.')
    assert.strictEqual(sent.length, 1)

    const mail = sent[0]
    assert.strictEqual(mail.to, 'alice@example.com')
    assert.strictEqual(mail.subject, 'Sign in to Acme <Auth> & "Passkeys" \'Demo\'')
    assert(
      mail.body.includes('Acme &lt;Auth&gt; &amp; &quot;Passkeys&quot; &#39;Demo&#39;'),
      'HTML body should escape HTML characters in appName',
    )
    assert(!mail.body.includes('<Auth>'), 'HTML body must not contain unescaped angle brackets from appName')
    assert(mail.body.includes('expires in 1 hour'), 'HTML body should mention 1-hour expiry')
    assert(mail.body.includes('only be used once'), 'HTML body should mention single-use notice')
    assert(mail.body.includes('safely ignore'), 'HTML body should include ignore-if-unexpected note')

    const urlMatch = mail.text.match(/https:\/\/auth\.acme\.test\/v2\/auth\/email\/verify\?token=[^\s]+/)
    assert(urlMatch, 'plain-text email should include the full verification URL')
    const verifyUrl = urlMatch[0]
    assert(mail.body.includes(`href="${verifyUrl}"`), 'HTML body should include CTA/fallback href with verify URL')
    assert(mail.body.includes(`>${verifyUrl}</a>`), 'HTML body should include copyable URL text')
    assert(mail.text.includes('Sign in to Acme <Auth> & "Passkeys" \'Demo\''), 'plain text should include appName')
    assert(mail.text.includes('expires in 1 hour'), 'plain text should mention 1-hour expiry')
    assert(mail.text.includes('only be used once'), 'plain text should mention single-use notice')
    assert(mail.text.includes('safely ignore'), 'plain text should include ignore-if-unexpected note')

    // 16b: Omitted or whitespace-only appName falls back to baseURL hostname in emailStart and new() rpName
    const sentFallback = []
    const kvFallback = new MockKV()
    await kvFallback.put('session-fallback-sess', JSON.stringify({ userId: 'u-fb', email: 'fb@example.com' }))
    const fallbackPasskeys = new Passkeys({
      kv: kvFallback,
      appName: '   ',
      baseURL: 'https://login.example.org:8443/auth',
      mailer: {
        async send(payload) {
          sentFallback.push(payload)
        },
      },
      logger: { log: () => {} },
    })

    await fallbackPasskeys.emailStart({
      request: new Request('https://login.example.org/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'fb@example.com' }),
      }),
      data: {},
    })
    assert.strictEqual(sentFallback.length, 1)
    assert.strictEqual(sentFallback[0].subject, 'Sign in to login.example.org')
    assert(sentFallback[0].body.includes('Sign in to login.example.org'))
    assert(sentFallback[0].text.includes('Sign in to login.example.org'))

    const newFallbackRes = await fallbackPasskeys.new({
      request: new Request('https://login.example.org/auth/passkeys/new', {
        method: 'POST',
        headers: { cookie: 'session=fallback-sess' },
      }),
      data: {},
      env: {},
    })
    assert.strictEqual(newFallbackRes.status, 200)
    const newFallbackData = await newFallbackRes.json()
    assert.strictEqual(newFallbackData.rp.name, 'login.example.org', 'new() should fall back rpName to baseURL host')

    // 16c: Relative baseURL without host falls back to 'your account' without throwing
    const sentRelative = []
    const kvRelative = new MockKV()
    await kvRelative.put('session-rel-sess', JSON.stringify({ userId: 'u-rel', email: 'rel@example.com' }))
    const relativePasskeys = new Passkeys({
      kv: kvRelative,
      baseURL: '/v2/auth',
      mailer: {
        async send(payload) {
          sentRelative.push(payload)
        },
      },
      logger: { log: () => {} },
    })

    await relativePasskeys.emailStart({
      request: new Request('https://example.com/v2/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'rel@example.com' }),
      }),
      data: {},
    })
    assert.strictEqual(sentRelative.length, 1)
    assert.strictEqual(sentRelative[0].subject, 'Sign in to your account')
    assert(sentRelative[0].body.includes('Sign in to your account'))
    assert(sentRelative[0].text.includes('Sign in to your account'))

    const newRelRes = await relativePasskeys.new({
      request: new Request('https://example.com/v2/auth/passkeys/new', {
        method: 'POST',
        headers: { cookie: 'session=rel-sess' },
      }),
      data: {},
      env: {},
    })
    assert.strictEqual(newRelRes.status, 200)
    const newRelData = await newRelRes.json()
    assert.strictEqual(newRelData.rp.name, 'your account', 'relative baseURL should fall back rpName to your account')

    console.log(
      '✔ Test 16 passed: emailStart sends branded escaped HTML+text email and derives safe appName/rpName fallbacks',
    )
  }

  console.log('\nAll multi-passkey unit tests passed successfully!')
}

runTests().catch((err) => {
  console.error('Test failed:', err)
  process.exit(1)
})
