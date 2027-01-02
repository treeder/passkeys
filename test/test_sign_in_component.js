import assert from 'node:assert'
import fs from 'node:fs/promises'
import {
  RESEND_COOLDOWN_SECONDS,
  parseBooleanAttr,
  parseExtraPayload,
  extractErrorMessage,
  formatPasskeyError,
  shouldIgnoreConditionalError,
  runConditionalPasskeyProbe,
  normalizeCooldownSeconds,
  detectPasskeyCapabilities,
} from '../public/components/sign-in-helpers.js'

async function runSignInComponentTests() {
  console.log('Running sign-in component unit tests...')

  // 1. parseBooleanAttr defaults to true and parses string/boolean flags safely
  {
    assert.strictEqual(parseBooleanAttr(null, true), true)
    assert.strictEqual(parseBooleanAttr(undefined, true), true)
    assert.strictEqual(parseBooleanAttr('', true), true)
    assert.strictEqual(parseBooleanAttr('true', false), true)
    assert.strictEqual(parseBooleanAttr('1', false), true)
    assert.strictEqual(parseBooleanAttr('false', true), false)
    assert.strictEqual(parseBooleanAttr('FALSE', true), false)
    assert.strictEqual(parseBooleanAttr('0', true), false)
    assert.strictEqual(parseBooleanAttr('no', true), false)
    assert.strictEqual(parseBooleanAttr(false, true), false)
    assert.strictEqual(parseBooleanAttr(true, false), true)
    assert.strictEqual(parseBooleanAttr('unexpected', true), true)
    console.log('✔ Sign-In Test 1 passed: parseBooleanAttr handles defaults and string/boolean values')
  }

  // 2. parseExtraPayload accepts plain objects and JSON strings, rejects arrays/primitives/invalid JSON
  {
    assert.deepStrictEqual(parseExtraPayload(null), {})
    assert.deepStrictEqual(parseExtraPayload(undefined), {})
    assert.deepStrictEqual(parseExtraPayload(''), {})
    assert.deepStrictEqual(parseExtraPayload('not-json'), {})
    assert.deepStrictEqual(parseExtraPayload('[1,2,3]'), {})
    assert.deepStrictEqual(parseExtraPayload('"string"'), {})
    assert.deepStrictEqual(parseExtraPayload([1, 2]), {})
    assert.deepStrictEqual(parseExtraPayload('{"plan":"pro","redir":"/billing"}'), {
      plan: 'pro',
      redir: '/billing',
    })
    const original = { plan: 'starter' }
    const copy = parseExtraPayload(original)
    assert.deepStrictEqual(copy, { plan: 'starter' })
    copy.plan = 'mutated'
    assert.strictEqual(original.plan, 'starter', 'parseExtraPayload should return a shallow copy')
    console.log('✔ Sign-In Test 2 passed: parseExtraPayload validates and clones payloads')
  }

  // 3. extractErrorMessage and formatPasskeyError handle nested API errors and user cancellations
  {
    assert.strictEqual(extractErrorMessage('Plain failure'), 'Plain failure')
    assert.strictEqual(extractErrorMessage({ data: { error: { message: 'Rate limited' } } }), 'Rate limited')
    assert.strictEqual(extractErrorMessage({ error: { message: 'Invalid email' } }), 'Invalid email')
    assert.strictEqual(extractErrorMessage({ message: 'Network down' }), 'Network down')
    assert.strictEqual(extractErrorMessage({}, 'Fallback'), 'Fallback')
    assert.strictEqual(extractErrorMessage(null, 'Fallback'), 'Fallback')

    const abortMsg = formatPasskeyError({ name: 'AbortError', message: 'raw browser abort' })
    assert(abortMsg.toLowerCase().includes('canceled or timed out'), 'AbortError should map to friendly copy')
    const notAllowedMsg = formatPasskeyError({ name: 'NotAllowedError', message: 'raw DOMException' })
    assert(notAllowedMsg.toLowerCase().includes('canceled or timed out'), 'NotAllowedError should map to friendly copy')
    assert.strictEqual(formatPasskeyError({ data: { error: { message: 'Passkey not found' } } }), 'Passkey not found')
    console.log('✔ Sign-In Test 3 passed: error extraction and friendly passkey cancel messages')
  }

  // 4. shouldIgnoreConditionalError silently absorbs all background conditional errors
  {
    assert.strictEqual(shouldIgnoreConditionalError({ name: 'AbortError' }), true)
    assert.strictEqual(shouldIgnoreConditionalError({ name: 'NotSupportedError' }), true)
    assert.strictEqual(shouldIgnoreConditionalError({ name: 'NotAllowedError' }), true)
    assert.strictEqual(shouldIgnoreConditionalError(new Error('network error')), true)
    assert.strictEqual(shouldIgnoreConditionalError(null), false)

    // runConditionalPasskeyProbe absorbs probe-phase errors cleanly
    const ignoredStart = await runConditionalPasskeyProbe({
      getChallenge: async () => {
        throw new Error('offline')
      },
      authenticate: async () => {
        throw new Error('should not be called')
      },
    })
    assert.strictEqual(ignoredStart.status, 'ignored')
    assert.strictEqual(ignoredStart.credential, null)

    const ignoredAuth = await runConditionalPasskeyProbe({
      getChallenge: async () => ({ challenge: 'abc' }),
      authenticate: async () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        throw err
      },
    })
    assert.strictEqual(ignoredAuth.status, 'ignored')
    assert.strictEqual(ignoredAuth.credential, null)

    // runConditionalPasskeyProbe aborts when stale before or after authentication
    let authCalledWhenStale = false
    const abortedBeforeAuth = await runConditionalPasskeyProbe({
      getChallenge: async () => ({ challenge: 'abc' }),
      authenticate: async () => {
        authCalledWhenStale = true
        return { id: 'cred-1' }
      },
      shouldAbort: () => true,
    })
    assert.strictEqual(abortedBeforeAuth.status, 'aborted')
    assert.strictEqual(authCalledWhenStale, false)

    let abortStep = 0
    const abortedAfterAuth = await runConditionalPasskeyProbe({
      getChallenge: async () => ({ challenge: 'abc' }),
      authenticate: async () => ({ id: 'cred-1' }),
      shouldAbort: () => ++abortStep > 1,
    })
    assert.strictEqual(abortedAfterAuth.status, 'aborted')
    assert.strictEqual(abortedAfterAuth.credential, null)

    // runConditionalPasskeyProbe returns credential for post-assertion verification
    const credResult = await runConditionalPasskeyProbe({
      getChallenge: async () => ({ challenge: 'abc' }),
      authenticate: async (challenge) => ({ id: 'cred-1', challenge: challenge.challenge }),
    })
    assert.deepStrictEqual(credResult, {
      status: 'credential',
      credential: { id: 'cred-1', challenge: 'abc' },
    })

    console.log('✔ Sign-In Test 4 passed: conditional probe absorbs background errors and hands off credentials')
  }

  // 5. normalizeCooldownSeconds validates cooldown inputs
  {
    assert.strictEqual(RESEND_COOLDOWN_SECONDS, 30)
    assert.strictEqual(normalizeCooldownSeconds(15), 15)
    assert.strictEqual(normalizeCooldownSeconds(0), 0)
    assert.strictEqual(normalizeCooldownSeconds(12.9), 12)
    assert.strictEqual(normalizeCooldownSeconds(-5), 30)
    assert.strictEqual(normalizeCooldownSeconds(Number.NaN), 30)
    assert.strictEqual(normalizeCooldownSeconds(null), 30)
    assert.strictEqual(normalizeCooldownSeconds(undefined), 30)
    assert.strictEqual(normalizeCooldownSeconds(''), 30)
    assert.strictEqual(normalizeCooldownSeconds('   '), 30)
    assert.strictEqual(normalizeCooldownSeconds(false), 30)
    assert.strictEqual(normalizeCooldownSeconds(true), 30)
    assert.strictEqual(normalizeCooldownSeconds('invalid', 20), 20)
    console.log('✔ Sign-In Test 5 passed: normalizeCooldownSeconds handles edge cases')
  }

  // 6. detectPasskeyCapabilities supports getClientCapabilities and legacy methods with safe error handling
  {
    assert.deepStrictEqual(await detectPasskeyCapabilities(undefined), {
      capable: false,
      conditionalMediationAvailable: false,
    })

    // Prefers getClientCapabilities when available and does not override explicit false
    let legacyCalled = false
    const modernCaps = await detectPasskeyCapabilities({
      getClientCapabilities: async () => ({
        userVerifyingPlatformAuthenticator: true,
        conditionalGet: false,
      }),
      isUserVerifyingPlatformAuthenticatorAvailable: async () => {
        legacyCalled = true
        return false
      },
      isConditionalMediationAvailable: async () => {
        legacyCalled = true
        return true
      },
    })
    assert.deepStrictEqual(modernCaps, { capable: true, conditionalMediationAvailable: false })
    assert.strictEqual(legacyCalled, false, 'legacy checks should not run when getClientCapabilities answered both')

    // Falls back cleanly when getClientCapabilities throws
    const fallbackCaps = await detectPasskeyCapabilities({
      getClientCapabilities: async () => {
        throw new Error('unsupported')
      },
      isUserVerifyingPlatformAuthenticatorAvailable: async () => false,
      isConditionalMediationAvailable: async () => true,
    })
    assert.deepStrictEqual(fallbackCaps, { capable: false, conditionalMediationAvailable: true })

    // Handles legacy methods throwing without rejecting
    const throwingCaps = await detectPasskeyCapabilities({
      isUserVerifyingPlatformAuthenticatorAvailable: async () => {
        throw new Error('blocked')
      },
      isConditionalMediationAvailable: async () => {
        throw new Error('blocked')
      },
    })
    assert.deepStrictEqual(throwingCaps, { capable: false, conditionalMediationAvailable: false })

    console.log('✔ Sign-In Test 6 passed: detectPasskeyCapabilities handles modern, legacy, and failing APIs')
  }

  // 7. Static contract checks on public/components/sign-in.js and public/css/styles.js
  {
    const signInSource = await fs.readFile(new URL('../public/components/sign-in.js', import.meta.url), 'utf8')
    const stylesSource = await fs.readFile(new URL('../public/css/styles.js', import.meta.url), 'utf8')

    // Section 1: form semantics, busy states, confirmation recovery, ARIA, cleanup
    assert(signInSource.includes('<form class="sign-in-form" @submit=${this.emailStart}>'), 'uses native <form>')
    assert(signInSource.includes('role="alert"'), 'error banner has role="alert"')
    assert(signInSource.includes('role="status" aria-live="polite"'), 'status banner uses polite live region')
    assert(signInSource.includes('aria-busy='), 'buttons expose aria-busy during in-flight requests')
    assert(signInSource.includes('this._handleResend'), 'confirmation view supports resend')
    assert(signInSource.includes('Use a different email'), 'confirmation view supports changing email')
    assert(signInSource.includes('this._clearCooldownTimer()'), 'clears cooldown timer on disconnect/change')
    assert(signInSource.includes('this._cancelConditionalProbe()'), 'cancels conditional probe on disconnect/disable')
    assert(signInSource.includes('runConditionalPasskeyProbe'), 'isolates conditional probe from post-assertion verify')
    assert(signInSource.includes('this._verifyPasskeyCredential('), 'verifies credentials with user-facing errors')
    assert(signInSource.includes('this._rearmConditionalIfEligible()'), 're-arms conditional UI after failed verify')
    assert(signInSource.includes('shouldIgnoreConditionalError'), 'conditional autofill swallows background errors')
    assert(signInSource.includes('inputmode="email"'), 'sets inputmode="email" on md-text-field')
    assert(signInSource.includes('@change=${'), 'syncs autofilled email values on change events')
    assert(!signInSource.includes('color: blue'), 'removed leftover demo p { color: blue } style')
    assert(!signInSource.includes('bufferToBase64URL'), 'removed dead bufferToBase64URL helper')
    assert(!signInSource.includes('base64URLToBuffer'), 'removed dead base64URLToBuffer helper')

    // Section 1: accessible MD3 container tokens in styles.js
    assert(stylesSource.includes('--md-sys-color-error-container'), 'styles.js uses MD3 error container token')
    assert(stylesSource.includes('--md-sys-color-on-error-container'), 'styles.js uses MD3 on-error container token')
    assert(!stylesSource.includes('color: red;'), 'styles.js replaced hardcoded color: red')

    // Section 2: extensibility props, slots, and events
    for (const attr of [
      "attribute: 'submit-label'",
      "attribute: 'sending-label'",
      "attribute: 'passkey-label'",
      "attribute: 'passkey-busy-label'",
      "attribute: 'helper-text'",
      "attribute: 'enable-passkeys'",
      "attribute: 'resend-cooldown'",
      "attribute: 'extra-email-payload'",
    ]) {
      assert(signInSource.includes(attr), `sign-in.js exposes ${attr}`)
    }
    assert(signInSource.includes('<slot name="header"></slot>'), 'sign-in.js exposes header slot')
    assert(signInSource.includes('<slot name="footer"></slot>'), 'sign-in.js exposes footer slot')
    for (const eventName of [
      "'email-start'",
      "'email-sent'",
      "'passkey-verified'",
      "'passkey-created'",
      "'auth-error'",
    ]) {
      assert(signInSource.includes(eventName), `sign-in.js dispatches ${eventName} event`)
    }

    const signInButtonSource = await fs.readFile(
      new URL('../public/components/sign-in-button.js', import.meta.url),
      'utf8',
    )
    assert(signInSource.includes('async signOut()'), 'sign-in.js signOut() should be async')
    assert(
      signInSource.includes('await signOut({ baseURL: this.baseURL })'),
      'sign-in.js should pass this.baseURL to await signOut()',
    )
    assert(signInButtonSource.includes("this.baseURL = '/auth'"), 'sign-in-button.js should default baseURL to /auth')
    assert(
      signInButtonSource.includes('signoutURL: { type: String }'),
      'sign-in-button.js should expose signoutURL property',
    )
    assert(
      signInButtonSource.includes('await signOut({'),
      'sign-in-button.js should await signOut() with configured options',
    )

    console.log(
      '✔ Sign-In Test 7 passed: sign-in.js and styles.js match UX, accessibility, and extensibility contracts',
    )
  }

  // 8. Client signOut helper resolves URLs, POSTs to signout endpoint, and performs legacy cookie cleanup
  {
    const { signOut, resolveSignoutURL } = await import('../public/js/signout.js')

    assert.strictEqual(resolveSignoutURL(), '/auth/signout')
    assert.strictEqual(resolveSignoutURL({}), '/auth/signout')
    assert.strictEqual(resolveSignoutURL({ baseURL: '/v2/auth' }), '/v2/auth/signout')
    assert.strictEqual(resolveSignoutURL({ baseURL: '/v2/auth/' }), '/v2/auth/signout')
    assert.strictEqual(resolveSignoutURL({ baseURL: '' }), '/signout')
    assert.strictEqual(resolveSignoutURL({ url: '/custom/logout', baseURL: '/auth' }), '/custom/logout')
    assert.strictEqual(resolveSignoutURL({ signoutURL: '/alt/logout', baseURL: '/auth' }), '/alt/logout')
    assert.strictEqual(resolveSignoutURL({ url: '   ', signoutURL: '/alt/logout', baseURL: '/auth' }), '/alt/logout')

    const calls = []
    const mockFetch = async (url, init) => {
      calls.push({ url, init })
      return Response.json({ ok: true })
    }

    const origWindow = globalThis.window
    const origDocument = globalThis.document
    const writtenCookies = []
    globalThis.window = { location: { hostname: 'app.example.com' } }
    globalThis.document = {
      set cookie(val) {
        writtenCookies.push(val)
      },
      get cookie() {
        return writtenCookies.join('; ')
      },
    }

    try {
      // Options signature with baseURL and domainLevels
      const res1 = await signOut({ baseURL: '/v2/auth', domainLevels: 2, fetch: mockFetch })
      assert.strictEqual(res1.status, 200)
      assert.strictEqual(calls.length, 1)
      assert.strictEqual(calls[0].url, '/v2/auth/signout')
      assert.strictEqual(calls[0].init.method, 'POST')
      assert.strictEqual(calls[0].init.credentials, 'include')
      assert(
        writtenCookies[0].includes('session=;') &&
          writtenCookies[0].includes('Domain=example.com') &&
          writtenCookies[0].includes('SameSite=Lax'),
        'signOut should perform best-effort legacy document.cookie cleanup with domainLevels',
      )

      // Default call uses /auth/signout and full hostname
      await signOut({ fetch: mockFetch })
      assert.strictEqual(calls[1].url, '/auth/signout')
      assert(writtenCookies[1].includes('Domain=app.example.com'))

      // Backwards-compatible positional domainLevels + options object
      await signOut(2, { url: '/custom/signout', fetch: mockFetch })
      assert.strictEqual(calls[2].url, '/custom/signout')
      assert.strictEqual(calls[2].init.method, 'POST')
      assert(writtenCookies[2].includes('Domain=example.com'))

      // Network failure still performs best-effort legacy cookie cleanup without throwing
      const failedRes = await signOut({
        baseURL: '/v2/auth',
        domainLevels: 2,
        fetch: async () => {
          throw new Error('network down')
        },
      })
      assert.strictEqual(failedRes, null)
      assert(writtenCookies[3].includes('Domain=example.com'))
    } finally {
      if (origWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = origWindow
      }
      if (origDocument === undefined) {
        delete globalThis.document
      } else {
        globalThis.document = origDocument
      }
    }

    console.log('✔ Sign-In Test 8 passed: client signOut POSTs to server endpoint and cleans up legacy cookies')
  }

  console.log('\nAll sign-in component unit tests passed successfully!')
}

runSignInComponentTests().catch((err) => {
  console.error('Test failed:', err)
  process.exit(1)
})
