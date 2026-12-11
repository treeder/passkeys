import assert from 'node:assert'
import { auth } from '../src/auth.js'
import { deleteCookies } from '../src/utils.js'
import { Passkeys } from '../src/passkeys.js'
import { onRequest as globalMiddleware } from '../functions/_middleware.js'
import { onRequest as v2Middleware } from '../functions/v2/_middleware.js'

class MockKV {
  constructor() {
    this.store = new Map()
  }
  async get(key) {
    return this.store.get(key) || null
  }
  async put(key, value) {
    this.store.set(key, value)
  }
  async delete(key) {
    this.store.delete(key)
  }
}

async function runRecoveryTests() {
  console.log('Running auth recovery unit tests...')

  // 1. Stale browser session cookie is treated as anonymous and flagged for clearing
  {
    const kv = new MockKV()
    const c = {
      request: new Request('http://localhost:8788/signin', {
        headers: { cookie: 'session=stale-cookie-id' },
      }),
      data: { kv },
    }
    await auth(c)
    assert.strictEqual(c.data.user, undefined, 'stale session cookie should leave user anonymous')
    assert.strictEqual(c.data.staleSessionCookie, true, 'stale session cookie should set staleSessionCookie flag')
    console.log('✔ Recovery Test 1 passed: stale session cookie treated as anonymous')
  }

  // 2. Explicit Authorization: Cookie header still throws 401 when session is missing
  {
    const kv = new MockKV()
    const c = {
      request: new Request('http://localhost:8788/v2/auth/passkeys/check', {
        headers: { Authorization: 'Cookie missing-session-id' },
      }),
      data: { kv },
    }
    let err = null
    try {
      await auth(c)
    } catch (e) {
      err = e
    }
    assert(err && err.status === 401, 'explicit Authorization: Cookie with missing session must throw 401')
    console.log('✔ Recovery Test 2 passed: explicit Authorization: Cookie still throws 401')
  }

  // 3. deleteCookies matches request protocol and domainLevels for HTTP and HTTPS subdomains
  {
    const httpCookies = deleteCookies(
      {
        request: new Request('http://localhost:8788/signin'),
      },
      { domainLevels: 2 },
    )
    const httpSessionCookies = httpCookies.filter((c) => c.startsWith('session='))
    assert(httpSessionCookies.length >= 2, 'should emit host-only and domain-scoped session cookies')
    for (const cookie of httpCookies) {
      assert(cookie.includes('Max-Age=0'), `deleteCookies should set Max-Age=0: ${cookie}`)
    }
    for (const cookie of httpSessionCookies) {
      assert(!cookie.includes('Secure'), `HTTP session deleteCookies should not include Secure: ${cookie}`)
    }
    assert(
      httpCookies.some((c) => c.startsWith('passkey_challenge=;') && c.includes('Max-Age=0')),
      'should also clear passkey_challenge cookie',
    )
    assert(
      httpCookies.some((c) => !c.includes('Domain=')),
      'should include host-only cookie clear',
    )
    assert(
      httpCookies.some((c) => c.includes('Domain=localhost')),
      'should include Domain=localhost cookie clear',
    )

    const httpsSubdomainCookies = deleteCookies(
      {
        request: new Request('https://app.example.com/signin'),
      },
      { domainLevels: 2 },
    )
    for (const cookie of httpsSubdomainCookies) {
      assert(cookie.includes('Secure'), `HTTPS deleteCookies should include Secure: ${cookie}`)
    }
    assert(
      httpsSubdomainCookies.some((c) => !c.includes('Domain=')),
      'should clear host-only cookie',
    )
    assert(
      httpsSubdomainCookies.some((c) => c.includes('Domain=example.com')),
      'should clear parent domain cookie',
    )
    assert(
      httpsSubdomainCookies.some((c) => c.includes('Domain=app.example.com')),
      'should clear subdomain cookie',
    )

    const proxiedHttpsCookies = deleteCookies(
      {
        request: new Request('http://app.example.com/signin', {
          headers: { 'x-forwarded-proto': 'https' },
        }),
      },
      { domainLevels: 2 },
    )
    assert(
      proxiedHttpsCookies.every((c) => c.includes('Secure')),
      'x-forwarded-proto: https should include Secure',
    )
    console.log('✔ Recovery Test 3 passed: deleteCookies matches protocol and domainLevels')
  }

  // 4. Global middleware clears stale session cookie on 200 responses, skips clearing when downstream sets Set-Cookie, and preserves 401 for explicit Authorization
  {
    const kv = new MockKV()

    // 4a. Stale cookie on /signin returns 200 and clears cookie
    const resPage = await globalMiddleware({
      request: new Request('http://localhost:8788/signin', {
        headers: { cookie: 'session=stale-123' },
      }),
      env: { KV: kv, D1: {} },
      data: {},
      next: async () => new Response('<html>Sign in</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    })
    assert.strictEqual(resPage.status, 200, 'stale cookie on /signin should return 200')
    const pageCookies = resPage.headers.getSetCookie()
    const pageSessionCookies = pageCookies.filter((c) => c.startsWith('session='))
    assert(pageSessionCookies.length > 0, 'stale cookie response should include clearing session Set-Cookie headers')
    assert(pageCookies.every((c) => c.includes('Max-Age=0')))
    assert(pageSessionCookies.every((c) => !c.includes('Secure')))

    // 4b. Stale cookie on valid email verify skips clearing when downstream sets fresh Set-Cookie
    const resFresh = await globalMiddleware({
      request: new Request('http://localhost:8788/v2/auth/email/verify?token=valid', {
        headers: { cookie: 'session=stale-123' },
      }),
      env: { KV: kv, D1: {} },
      data: {},
      next: async () =>
        new Response('Email Verified', {
          status: 302,
          headers: {
            Location: '/dashboard',
            'Set-Cookie': 'session=fresh-session-id; Path=/; Max-Age=31536000; SameSite=Lax',
          },
        }),
    })
    assert.strictEqual(resFresh.status, 302)
    const freshCookies = resFresh.headers.getSetCookie()
    assert.strictEqual(
      freshCookies.length,
      1,
      'middleware should not append delete cookies when downstream sets Set-Cookie',
    )
    assert(freshCookies[0].includes('session=fresh-session-id'))

    // 4c. Explicit Authorization: Cookie still returns 401
    const resExplicit = await globalMiddleware({
      request: new Request('http://localhost:8788/v2/auth/passkeys/check', {
        headers: { Authorization: 'Cookie invalid-token' },
      }),
      env: { KV: kv, D1: {} },
      data: {},
      next: async () => new Response('should not run', { status: 200 }),
    })
    assert.strictEqual(resExplicit.status, 401, 'explicit Authorization header with missing session should return 401')
    console.log('✔ Recovery Test 4 passed: global middleware handles stale cookies, fresh Set-Cookie, and explicit 401')
  }

  // 5. emailVerify redirects HTML requests with expired/reused tokens to /signin?error=expired_link and preserves JSON 401 for non-HTML callers
  {
    const kv = new MockKV()
    const passkeys = new Passkeys({
      kv,
      appName: 'TestApp',
      baseURL: 'http://localhost:8788/v2/auth',
    })

    // Start email flow with afterLoginHref
    const startRes = await passkeys.emailStart({
      request: new Request('http://localhost:8788/v2/auth/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com', afterLoginHref: '/custom-target' }),
      }),
      data: {},
    })
    const { link } = await startRes.json()
    assert(link.includes('afterLoginHref=%2Fcustom-target'), 'emailStart link should preserve afterLoginHref')

    // First use succeeds
    const firstUseRes = await passkeys.emailVerify({
      request: new Request(link, {
        headers: { Accept: 'text/html,application/xhtml+xml' },
      }),
      data: {},
    })
    assert.strictEqual(firstUseRes.status, 302)
    assert.strictEqual(firstUseRes.headers.get('Location'), '/custom-target')

    // Second (reused) use by browser redirects to /signin?error=expired_link&afterLoginHref=/custom-target
    const reusedHtmlRes = await passkeys.emailVerify({
      request: new Request(link, {
        headers: { Accept: 'text/html,application/xhtml+xml' },
      }),
      data: {},
    })
    assert.strictEqual(reusedHtmlRes.status, 302)
    assert.strictEqual(reusedHtmlRes.headers.get('Cache-Control'), 'private, no-store')
    const redirectLocation = new URL(reusedHtmlRes.headers.get('Location'))
    assert.strictEqual(redirectLocation.pathname, '/signin')
    assert.strictEqual(redirectLocation.searchParams.get('error'), 'expired_link')
    assert.strictEqual(redirectLocation.searchParams.get('afterLoginHref'), '/custom-target')

    // Non-HTML fetch caller still gets 401 application/json via v2 middleware
    const jsonRes = await v2Middleware({
      next: async () =>
        await passkeys.emailVerify({
          request: new Request('http://localhost:8788/v2/auth/email/verify?token=invalid', {
            headers: { Accept: 'application/json' },
          }),
          data: {},
        }),
    })
    assert.strictEqual(jsonRes.status, 401)
    assert(jsonRes.headers.get('content-type').includes('application/json'))
    const jsonBody = await jsonRes.json()
    assert(jsonBody.error && jsonBody.error.message)
    console.log('✔ Recovery Test 5 passed: emailVerify redirects HTML expired links and keeps JSON 401 for API callers')
  }

  // 6. sign-in.js handles error=expired_link and friendly WebAuthn errors without re-throwing in createPasskey
  {
    const fs = await import('node:fs/promises')
    const signInSource = await fs.readFile(new URL('../public/components/sign-in.js', import.meta.url), 'utf8')
    assert(signInSource.includes("params.get('error') === 'expired_link'"), 'sign-in.js should read error=expired_link')
    assert(
      signInSource.includes('window.history.replaceState'),
      'sign-in.js should clean query params via replaceState',
    )
    assert(signInSource.includes("name === 'NotAllowedError'"), 'sign-in.js should map NotAllowedError')
    assert(signInSource.includes("name === 'AbortError'"), 'sign-in.js should map AbortError')
    assert(!signInSource.includes('throw error'), 'createPasskey should not re-throw WebAuthn errors')
    console.log('✔ Recovery Test 6 passed: sign-in.js implements expired-link banner and friendly WebAuthn errors')
  }

  console.log('\nAll auth recovery unit tests passed successfully!')
}

runRecoveryTests().catch((err) => {
  console.error('Auth recovery test failed:', err)
  process.exit(1)
})
