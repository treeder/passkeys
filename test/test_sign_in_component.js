import assert from 'node:assert'
import fs from 'node:fs/promises'
import {
  RESEND_COOLDOWN_SECONDS,
  parseBooleanAttr,
  parseExtraPayload,
  extractErrorMessage,
  formatPasskeyError,
  shouldIgnoreConditionalError,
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
    console.log('✔ Sign-In Test 4 passed: shouldIgnoreConditionalError absorbs background probe errors')
  }

  // 5. normalizeCooldownSeconds validates cooldown inputs
  {
    assert.strictEqual(RESEND_COOLDOWN_SECONDS, 30)
    assert.strictEqual(normalizeCooldownSeconds(15), 15)
    assert.strictEqual(normalizeCooldownSeconds(0), 0)
    assert.strictEqual(normalizeCooldownSeconds(12.9), 12)
    assert.strictEqual(normalizeCooldownSeconds(-5), 30)
    assert.strictEqual(normalizeCooldownSeconds(Number.NaN), 30)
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
    assert(signInSource.includes('shouldIgnoreConditionalError'), 'conditional autofill swallows background errors')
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
    for (const eventName of ["'email-start'", "'email-sent'", "'passkey-verified'", "'auth-error'"]) {
      assert(signInSource.includes(eventName), `sign-in.js dispatches ${eventName} event`)
    }

    console.log(
      '✔ Sign-In Test 7 passed: sign-in.js and styles.js match UX, accessibility, and extensibility contracts',
    )
  }

  console.log('\nAll sign-in component unit tests passed successfully!')
}

runSignInComponentTests().catch((err) => {
  console.error('Test failed:', err)
  process.exit(1)
})
