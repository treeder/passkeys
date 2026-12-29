export const RESEND_COOLDOWN_SECONDS = 30

export function parseBooleanAttr(value, defaultValue = true) {
  if (value === null || value === undefined) return defaultValue
  if (typeof value === 'boolean') return value
  const normalized = String(value).trim().toLowerCase()
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false
  if (normalized === '' || normalized === 'true' || normalized === '1' || normalized === 'yes') return true
  return defaultValue
}

export function parseExtraPayload(value) {
  if (!value) return {}
  let parsed = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch (e) {
      return {}
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {}
  }
  return { ...parsed }
}

export function extractErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (!err) return fallback
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (typeof err.data?.error?.message === 'string' && err.data.error.message.trim()) {
    return err.data.error.message.trim()
  }
  if (typeof err.error?.message === 'string' && err.error.message.trim()) {
    return err.error.message.trim()
  }
  if (typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim()
  }
  return fallback
}

export function formatPasskeyError(
  err,
  fallback = 'Unable to sign in with a passkey. Please try again or sign in with email instead.',
  cancelMessage = 'Passkey sign-in was canceled or timed out. Try again or sign in with email instead.',
) {
  if (err?.name === 'AbortError' || err?.name === 'NotAllowedError') {
    return cancelMessage
  }
  return extractErrorMessage(err, fallback)
}

export function shouldIgnoreConditionalError(err) {
  // Background conditional UI probes must never surface error banners or noisy console errors.
  return Boolean(err)
}

export async function runConditionalPasskeyProbe({ getChallenge, authenticate, shouldAbort = () => false }) {
  try {
    const challenge = await getChallenge()
    if (shouldAbort()) {
      return { status: 'aborted', credential: null }
    }
    const credential = await authenticate(challenge)
    if (!credential || shouldAbort()) {
      return { status: 'aborted', credential: null }
    }
    return { status: 'credential', credential }
  } catch (error) {
    return {
      status: shouldIgnoreConditionalError(error) ? 'ignored' : 'error',
      credential: null,
      error,
    }
  }
}

export function normalizeCooldownSeconds(seconds, fallback = RESEND_COOLDOWN_SECONDS) {
  if (
    seconds === null ||
    seconds === undefined ||
    typeof seconds === 'boolean' ||
    (typeof seconds === 'string' && seconds.trim() === '')
  ) {
    return fallback
  }
  const num = Number(seconds)
  if (!Number.isFinite(num) || num < 0) return fallback
  return Math.floor(num)
}

export async function detectPasskeyCapabilities(
  pkc = typeof window !== 'undefined' ? window.PublicKeyCredential : undefined,
) {
  let capable = false
  let conditionalMediationAvailable = false

  if (!pkc) {
    return { capable, conditionalMediationAvailable }
  }

  let checkedCapable = false
  let checkedConditional = false
  if (typeof pkc.getClientCapabilities === 'function') {
    try {
      const caps = await pkc.getClientCapabilities()
      if (caps && typeof caps === 'object') {
        if ('userVerifyingPlatformAuthenticator' in caps) {
          capable = Boolean(caps.userVerifyingPlatformAuthenticator)
          checkedCapable = true
        }
        if ('conditionalGet' in caps) {
          conditionalMediationAvailable = Boolean(caps.conditionalGet)
          checkedConditional = true
        }
      }
    } catch (e) {
      // Fall back to legacy feature detection methods below.
    }
  }

  if (!checkedCapable && typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
    try {
      capable = Boolean(await pkc.isUserVerifyingPlatformAuthenticatorAvailable())
    } catch (e) {
      capable = false
    }
  }

  if (!checkedConditional && typeof pkc.isConditionalMediationAvailable === 'function') {
    try {
      conditionalMediationAvailable = Boolean(await pkc.isConditionalMediationAvailable())
    } catch (e) {
      conditionalMediationAvailable = false
    }
  }

  return { capable, conditionalMediationAvailable }
}
