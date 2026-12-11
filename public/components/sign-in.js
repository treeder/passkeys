import { html, css, LitElement } from 'lit'
import 'material/buttons/button.js'
import 'material/text/text-field.js'
import { api } from 'api'
import state from 'state'
import { startRegistration, startAuthentication } from '../js/auth.js'
import { styles as sharedStyles } from '../css/styles.js'
import { signOut } from '../js/signout.js'

export class SignIn extends LitElement {
  static styles = [
    sharedStyles,
    css`
      p {
        color: blue;
      }
      .recovery-banner {
        background-color: #fffbeb;
        border: 1px solid #fde68a;
        border-radius: 6px;
        padding: 10px 12px;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 12px;
        line-height: 1.375;
        color: #1f2937;
      }
      .recovery-banner-icon {
        width: 16px;
        height: 16px;
        color: #d97706;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .recovery-banner-text {
        margin: 0;
        flex: 1;
        color: #1f2937;
      }
      .recovery-banner-dismiss {
        background: transparent;
        border: 0;
        color: #6b7280;
        cursor: pointer;
        font-size: 14px;
        font-weight: 500;
        line-height: 1;
        padding: 0 4px;
        margin: -2px -4px 0 0;
      }
      .recovery-banner-dismiss:hover {
        color: #1f2937;
      }
    `,
  ]

  static properties = {
    baseURL: { type: String },
    afterLoginHref: { type: String },
    user: { type: Object },

    capable: { type: Boolean },
    conditionalMediationAvailable: { type: Boolean },
    hasPasskey: { type: Boolean },
    error: { type: Object },
    recoveryNotice: { type: String },
    success: { type: String },
  }

  constructor() {
    super()

    this.baseURL = ''
    this.afterLoginHref = '/dashboard'
    this.user = null

    this.capable = false
    this.conditionalMediationAvailable = false
    this.hasPasskey = false
    this.error = null
    this.recoveryNotice = null
    this.success = null
    this._focusEmail = false
  }

  connectedCallback() {
    super.connectedCallback()
    if (this.user) {
      let u = this.user
      if (typeof u === 'string') {
        try {
          u = JSON.parse(u)
        } catch (e) {
          u = null
        }
      }
      if (u && (u.id || u.email)) {
        state.set('user', u, { skipStorage: true })
      }
    }

    if (typeof window !== 'undefined' && window.location) {
      const params = new URLSearchParams(window.location.search)
      const afterLoginHref = params.get('afterLoginHref')
      if (afterLoginHref && afterLoginHref.startsWith('/') && !afterLoginHref.startsWith('//')) {
        this.afterLoginHref = afterLoginHref
      }
      if (params.get('error') === 'expired_link') {
        this.recoveryNotice = 'This sign-in link has expired or was already used. Enter your email to get a new link.'
        this._focusEmail = true
        if (window.history && typeof window.history.replaceState === 'function') {
          const url = new URL(window.location.href)
          url.searchParams.delete('error')
          const cleanSearch = url.searchParams.toString()
          const nextUrl = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`
          window.history.replaceState({}, '', nextUrl)
        }
      }
    }

    this.checkCapabilities()
  }

  firstUpdated() {
    if (this._focusEmail) {
      this._focusEmail = false
      const emailEl = this.renderRoot.getElementById('email')
      if (emailEl) {
        emailEl.focus()
        const innerInput = emailEl.shadowRoot?.querySelector('input')
        if (innerInput && typeof innerInput.focus === 'function') {
          innerInput.focus()
        }
      }
    }
  }

  dismissRecoveryNotice() {
    this.recoveryNotice = null
  }

  async checkCapabilities() {
    if (window.PublicKeyCredential) {
      if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
        try {
          this.capable = Boolean(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
        } catch (e) {
          this.capable = false
        }
      }
      if (typeof PublicKeyCredential.isConditionalMediationAvailable === 'function') {
        try {
          this.conditionalMediationAvailable = Boolean(await PublicKeyCredential.isConditionalMediationAvailable())
        } catch (e) {
          this.conditionalMediationAvailable = false
        }
      }
    }

    if (!this.isLoggedIn()) {
      if (this.conditionalMediationAvailable) {
        this.signin2(true) // to start conditional UI
      }
      return
    }

    if (!this.capable) return

    // see if we have a passkey
    try {
      let r = await api(`${this.baseURL}/passkeys/check`, {
        method: 'POST',
        body: {},
      })
      if (r.numPasskeys > 0) {
        // this.success = { message: "You already have a pass key!" }
        this.hasPasskey = true
      }
    } catch (e) {
      console.error(e)
      // this.error = e
    }
  }

  render() {
    let err = ''
    if (this.error) {
      err = html`<div class="error">${this.error.message}</div>`
    }
    if (this.success) {
      return html`<div class="success" style="margin-top: 40px;">
        ${this.success.message}
        ${this.success.link ? html`<br /><br /><a href="${this.success.link}">Click to verify</a>` : ''}
      </div>`
    }

    let s = ''
    if (this.isLoggedIn()) {
      if (!this.capable) {
        return html`
          <div
            class="flex col g24 aic"
            style="width: 100%; max-width: 400px; box-sizing: border-box; padding-top: 40px;">
            ${err}
            <div>
              You are signed in.<br /><br />
              <a href="${this.afterLoginHref}">Continue to dashboard</a>.
            </div>
          </div>
        `
      }

      s = html` <div
        class="flex col g24 aic"
        style="width: 100%; max-width: 400px; box-sizing: border-box; padding-top: 40px;">
        ${err}
        ${
          this.hasPasskey
            ? html`
                <div>
                  You already have a passkey. <br /><br />
                  <a href="${this.afterLoginHref}">Continue to dashboard</a>.
                </div>
              `
            : html`
                <div>
                  <a href="${this.afterLoginHref}">Skip this and create passkey later</a>
                </div>
              `
        }
        <div>
          <md-button color="filled" @click=${this.createPasskey}>Create Passkey</md-button>
        </div>

        <!--
            <div>
              <md-button color="filled" @click=${this.signOut}>Sign out</md-button>
            </div>
            -->
      </div>`
      return s // comment this out to test creating and signing in with pass keys
    }

    let notice = ''
    if (this.recoveryNotice) {
      notice = html`
        <div class="recovery-banner" role="alert">
          <svg
            aria-hidden="true"
            class="recovery-banner-icon"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            viewBox="0 0 24 24">
            <path
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              stroke-linecap="round"
              stroke-linejoin="round"></path>
          </svg>
          <p class="recovery-banner-text">${this.recoveryNotice}</p>
          <button
            type="button"
            class="recovery-banner-dismiss"
            aria-label="Dismiss"
            @click=${this.dismissRecoveryNotice}>
            ×
          </button>
        </div>
      `
    }

    return html`
      ${s}
      <div
        style="display: flex; flex-direction: column; gap: 24px; width: 100%; max-width: 400px; box-sizing: border-box; padding-top: 40px;">
        ${notice} ${err}
        <!-- <input type="text" id="email" autocomplete="webauthn"> -->
        <md-text-field
          color="filled"
          label="Email"
          type="email"
          id="email"
          @keyup=${this.keyUpHandler}
          required
          autocomplete="${this.conditionalMediationAvailable ? 'email webauthn' : 'email'}"></md-text-field>
        <md-button color="filled" @click=${this.emailStart}>Continue</md-button>
        ${
          this.capable
            ? html`
                <div>
                  <hr />
                </div>
                <md-button color="filled" @click=${this.signin}>Sign in with Passkey</md-button>
              `
            : ''
        }
      </div>
    `
  }

  isLoggedIn() {
    let u = this.user
    if (typeof u === 'string') {
      try {
        u = JSON.parse(u)
      } catch (e) {
        u = null
      }
    }
    let user = u && (u.id || u.email) ? u : state.get('user')
    if (typeof user === 'string') {
      try {
        user = JSON.parse(user)
      } catch (e) {
        user = null
      }
    }
    return !!(user && (user.id || user.email))
  }

  signOut() {
    state.delete('user')
    signOut()
    window.location.href = '/'
  }

  keyUpHandler(e) {
    if (e.key === 'Enter') {
      this.emailStart()
    }
  }

  async emailStart() {
    this.error = null
    this.recoveryNotice = null
    let emailF = this.renderRoot.getElementById('email')
    if (!emailF.reportValidity()) {
      return
    }
    let email = emailF.value.trim().toLowerCase()
    try {
      let body = { email: email }
      if (
        this.hasAttribute('afterLoginHref') ||
        this.hasAttribute('afterloginhref') ||
        (this.afterLoginHref && this.afterLoginHref !== '/dashboard')
      ) {
        body.afterLoginHref = this.afterLoginHref
      }
      let r = await api(`${this.baseURL}/email/start`, {
        method: 'POST',
        body,
      })
      this.success = r
    } catch (e) {
      console.error(e)
      this.error = e
      return
    }
  }

  formatWebAuthnError(error, action = 'signin') {
    const name = error?.name || ''
    const code = error?.code || ''
    const message = error?.message || ''
    if (
      name === 'NotAllowedError' ||
      name === 'AbortError' ||
      code === 'ERROR_CEREMONY_ABORTED' ||
      message.includes('https://www.w3.org/TR/webauthn')
    ) {
      if (action === 'create') {
        return 'Passkey setup was canceled or timed out. You can try again now or skip and set it up later.'
      }
      return 'Passkey sign-in was canceled or timed out. You can try again or sign in with your email instead.'
    }
    if (name === 'InvalidStateError' && action === 'create') {
      return 'A passkey is already registered on this device.'
    }
    return message || 'Something went wrong. Please try again.'
  }

  // for onclick
  async signin() {
    this.signin2(false)
  }

  async signin2(conditionalUI = false) {
    this.error = null
    let challenge
    try {
      challenge = await api(`${this.baseURL}/passkeys/start`, {
        method: 'POST',
        body: {},
      })

      // Pass the options to the authenticator and wait for a response
      const cred = await startAuthentication({
        optionsJSON: challenge,
        useBrowserAutofill: conditionalUI,
        verifyBrowserAutofillInput: false,
      })

      let r = await api(`${this.baseURL}/passkeys/verify`, {
        method: 'POST',
        body: {
          credential: cred,
        },
      })
      if (!r.verified) {
        this.error = { message: 'Not verified' }
        return
      }
      this.success = { message: 'You signed in with a passkey!' }
      window.location.href = this.afterLoginHref || '/'
    } catch (e) {
      if (conditionalUI && e?.name === 'AbortError') {
        return
      }
      console.error(e)
      this.error = { message: this.formatWebAuthnError(e, 'signin') }
      return
    }
  }

  async createPasskey() {
    this.error = null
    let regOptions
    try {
      regOptions = await api(`${this.baseURL}/passkeys/new`, {
        method: 'POST',
        body: {},
      })
    } catch (e) {
      console.error(e)
      this.error = e
      return
    }
    let userId = regOptions.user.id

    let attResp = null
    try {
      // Pass the options to the authenticator and wait for a response
      attResp = await startRegistration({
        optionsJSON: regOptions,
        // useAutoRegister: true, // this errors with NotAllowedError sometimes...
      })
    } catch (error) {
      console.error(error)
      this.error = { message: this.formatWebAuthnError(error, 'create') }
      return
    }

    try {
      let r = await api(`${this.baseURL}/passkeys/create`, {
        method: 'POST',
        body: {
          credential: attResp,
          userId: userId,
        },
      })
      if (!r.verified) {
        this.error = { message: 'Not verified' }
      } else {
        this.success = {
          message: html`Passkey created! Next time you can sign in with it. <br /><br /><a href="${this.afterLoginHref}"
              >Continue to dashboard</a
            >`,
        }
      }
    } catch (e) {
      console.error(e)
      this.error = e
      return
    }
  }

  bufferToBase64URL(buffer) {
    const bytes = new Uint8Array(buffer)
    let string = ''
    bytes.forEach((b) => (string += String.fromCharCode(b)))

    const base64 = btoa(string)
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
  }

  base64URLToBuffer(base64URL) {
    const base64 = base64URL.replace(/-/g, '+').replace(/_/g, '/')
    const padLen = (4 - (base64.length % 4)) % 4
    return Uint8Array.from(atob(base64.padEnd(base64.length + padLen, '=')), (c) => c.charCodeAt(0))
  }
}
customElements.define('sign-in', SignIn)
