import { html } from 'rend'

export async function onRequest(c) {
  let hasPasskey = null
  const userId = c.data.user?.id
  if (userId && c.env?.KV) {
    try {
      const rawUser = await c.env.KV.get(`users-${userId}`)
      if (rawUser) {
        const parsed = JSON.parse(rawUser)
        hasPasskey = Array.isArray(parsed?.passkeys) && parsed.passkeys.length > 0
      } else {
        hasPasskey = false
      }
    } catch (e) {
      hasPasskey = null
    }
  }
  return c.data.rend.html({
    head: renderHead,
    main: render,
    user: c.data.user,
    hasPasskey,
    name: 'World',
  })
}

function renderHead(d) {
  const isSignedIn = Boolean(d.user?.id || d.user?.email)
  const startChallengeScript = isSignedIn
    ? ''
    : `
            if (startup.conditionalMediationAvailable) {
              startup.challengePromise = fetch('/v2/auth/passkeys/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
              }).then(async (res) => {
                if (!res.ok) throw new Error('Failed to start passkey authentication')
                return res.json()
              })
              startup.challengePromise.catch(() => {})
            }`

  return html`
    <link rel="modulepreload" href="/components/sign-in.js" />
    <link rel="modulepreload" href="/components/sign-in-helpers.js" />
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/npm/@simplewebauthn/browser@13/+esm" />
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/gh/treeder/material@2.11/text/text-field.js" />
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/gh/treeder/api@1/api.js" />
    <link rel="modulepreload" href="/css/styles.js" />
    <script type="module" src="/components/sign-in.js"></script>
    <script>
      ;(() => {
        const startup = {
          baseURL: '/v2/auth',
          capable: null,
          capablePromise: null,
          conditionalMediationAvailable: null,
          conditionalMediationPromise: null,
          challengePromise: null,
        }
        if (
          window.PublicKeyCredential &&
          typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
        ) {
          startup.capablePromise = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
            .then((ok) => {
              startup.capable = Boolean(ok)
              return startup.capable
            })
            .catch(() => {
              startup.capable = false
              return false
            })
        } else {
          startup.capable = false
          startup.capablePromise = Promise.resolve(false)
        }
        if (window.PublicKeyCredential && typeof PublicKeyCredential.isConditionalMediationAvailable === 'function') {
          startup.conditionalMediationPromise = PublicKeyCredential.isConditionalMediationAvailable()
            .then((ok) => {
              startup.conditionalMediationAvailable = Boolean(ok)
              ${startChallengeScript}
              return startup.conditionalMediationAvailable
            })
            .catch(() => {
              startup.conditionalMediationAvailable = false
              return false
            })
        } else {
          startup.conditionalMediationAvailable = false
          startup.conditionalMediationPromise = Promise.resolve(false)
        }
        window.__passkeysStartup = startup
      })()
    </script>
  `
}

function render(d) {
  const hasPasskeyAttr = d.hasPasskey === null ? '' : html`data-has-passkey="${d.hasPasskey ? 'true' : 'false'}"`
  return html`
    <h2>Hello ${d.name}!</h2>

    <div class="flex jcc w100">
      ${
        d.user?.id || d.user?.email
          ? html`<sign-in
              baseURL="/v2/auth"
              ${hasPasskeyAttr}
              user="${JSON.stringify(d.user).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}"></sign-in>`
          : html`<sign-in baseURL="/v2/auth"></sign-in>`
      }
    </div>
  `
}
