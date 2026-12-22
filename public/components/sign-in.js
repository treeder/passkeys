import { html, css, LitElement, nothing } from 'lit'
import 'material/buttons/button.js'
import 'material/text/text-field.js'
import { api } from 'api'
import state from 'state'
import { startRegistration, startAuthentication, WebAuthnAbortService } from '../js/auth.js'
import { styles as sharedStyles } from '../css/styles.js'
import { signOut } from '../js/signout.js'
import {
  RESEND_COOLDOWN_SECONDS,
  parseBooleanAttr,
  parseExtraPayload,
  extractErrorMessage,
  shouldIgnoreConditionalError,
  runConditionalPasskeyProbe,
  normalizeCooldownSeconds,
  detectPasskeyCapabilities,
} from './sign-in-helpers.js'

export class SignIn extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        width: 100%;
        max-width: 400px;
        box-sizing: border-box;
      }

      .sign-in-container {
        display: flex;
        flex-direction: column;
        gap: 20px;
        width: 100%;
        box-sizing: border-box;
        padding-top: 24px;
      }

      .sign-in-form {
        display: flex;
        flex-direction: column;
        gap: 16px;
        width: 100%;
      }

      .helper-text {
        margin: 0;
        font-size: 0.85rem;
        line-height: 1.5;
        color: var(--md-sys-color-on-surface-variant, #42474e);
        text-align: center;
      }

      .divider {
        display: flex;
        align-items: center;
        gap: 12px;
        color: var(--md-sys-color-on-surface-variant, #42474e);
        font-size: 0.85rem;
      }

      .divider::before,
      .divider::after {
        content: '';
        flex: 1;
        border-bottom: 1px solid var(--md-sys-color-outline-variant, #c2c7ce);
      }

      .confirmation-actions {
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 100%;
      }

      .verify-link {
        display: inline-block;
        margin-top: 12px;
        color: inherit;
        font-weight: 600;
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
    email: { type: String },
    submitLabel: { type: String, attribute: 'submit-label' },
    sendingLabel: { type: String, attribute: 'sending-label' },
    passkeyLabel: { type: String, attribute: 'passkey-label' },
    passkeyBusyLabel: { type: String, attribute: 'passkey-busy-label' },
    helperText: { type: String, attribute: 'helper-text' },
    enablePasskeys: {
      attribute: 'enable-passkeys',
      converter: {
        fromAttribute: (value) => parseBooleanAttr(value, true),
      },
    },
    resendCooldownSeconds: {
      attribute: 'resend-cooldown',
      converter: {
        fromAttribute: (value) => normalizeCooldownSeconds(value, RESEND_COOLDOWN_SECONDS),
      },
    },
    extraEmailPayload: {
      attribute: 'extra-email-payload',
      converter: {
        fromAttribute: (value) => parseExtraPayload(value),
      },
    },

    capable: { type: Boolean },
    conditionalMediationAvailable: { type: Boolean },
    hasPasskey: { type: Boolean },
    error: { type: Object },
    recoveryNotice: { type: String },
    success: { type: Object },

    _emailValue: { type: String, state: true },
    _submittedEmail: { type: String, state: true },
    _submitting: { type: Boolean, state: true },
    _resending: { type: Boolean, state: true },
    _passkeyBusy: { type: Boolean, state: true },
    _statusMessage: { type: String, state: true },
    _cooldownRemaining: { type: Number, state: true },
  }

  constructor() {
    super()

    this.baseURL = ''
    this.afterLoginHref = '/dashboard'
    this.user = null
    this.email = ''
    this.submitLabel = 'Continue'
    this.sendingLabel = 'Sending...'
    this.passkeyLabel = 'Sign in with Passkey'
    this.passkeyBusyLabel = 'Signing in...'
    this.helperText = ''
    this.enablePasskeys = true
    this.resendCooldownSeconds = RESEND_COOLDOWN_SECONDS
    this.extraEmailPayload = null

    this.capable = false
    this.conditionalMediationAvailable = false
    this.hasPasskey = false
    this.error = null
    this.recoveryNotice = null
    this.success = null
    this._focusEmail = false

    this._emailValue = ''
    this._submittedEmail = ''
    this._submitting = false
    this._resending = false
    this._passkeyBusy = false
    this._statusMessage = ''
    this._cooldownRemaining = 0

    this._cooldownTimer = null
    this._conditionalProbeStarted = false
    this._conditionalProbeActive = false
    this._conditionalProbeId = 0
    this._connected = false
  }

  connectedCallback() {
    super.connectedCallback()
    this._connected = true
    if (this.email && !this._emailValue) {
      this._emailValue = this.email
    }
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

  disconnectedCallback() {
    super.disconnectedCallback()
    this._connected = false
    this._clearCooldownTimer()
    this._cooldownRemaining = 0
    this._cancelConditionalProbe()
  }

  willUpdate(changed) {
    if (changed.has('email') && this.email && !this._emailValue && !this.success) {
      this._emailValue = this.email
    }
    if (changed.has('enablePasskeys') && !this.enablePasskeys) {
      this.capable = false
      this.conditionalMediationAvailable = false
      this._cancelConditionalProbe()
    }
  }

  updated(changed) {
    if (changed.has('enablePasskeys') && this.enablePasskeys && changed.get('enablePasskeys') === false) {
      this.checkCapabilities()
    }
  }

  _cancelConditionalProbe() {
    this._conditionalProbeId += 1
    this._conditionalProbeStarted = false
    if (this._conditionalProbeActive) {
      this._conditionalProbeActive = false
      if (typeof WebAuthnAbortService?.cancelCeremony === 'function') {
        WebAuthnAbortService.cancelCeremony()
      }
    }
  }

  dismissRecoveryNotice() {
    this.recoveryNotice = null
  }

  _rearmConditionalIfEligible() {
    if (
      this._connected &&
      this.enablePasskeys &&
      this.conditionalMediationAvailable &&
      !this.success &&
      !this.isLoggedIn()
    ) {
      this._conditionalProbeStarted = true
      this._signinConditional()
    }
  }

  async checkCapabilities() {
    if (!this.enablePasskeys) {
      this.capable = false
      this.conditionalMediationAvailable = false
      return
    }

    if (typeof window !== 'undefined' && window.PublicKeyCredential) {
      const capabilities = await detectPasskeyCapabilities(window.PublicKeyCredential)
      if (!this._connected || !this.enablePasskeys) return
      this.capable = capabilities.capable
      this.conditionalMediationAvailable = capabilities.conditionalMediationAvailable
    } else {
      this.capable = false
      this.conditionalMediationAvailable = false
    }

    if (!this.isLoggedIn()) {
      if (this.conditionalMediationAvailable && !this._conditionalProbeStarted) {
        this._conditionalProbeStarted = true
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
      if (this._connected && r.numPasskeys > 0) {
        this.hasPasskey = true
      }
    } catch (e) {
      console.error(e)
    }
  }

  _emit(name, detail = {}, { cancelable = false } = {}) {
    const event = new CustomEvent(name, {
      detail,
      bubbles: true,
      composed: true,
      cancelable,
    })
    this.dispatchEvent(event)
    return event
  }

  _startCooldown() {
    this._clearCooldownTimer()
    const seconds = normalizeCooldownSeconds(this.resendCooldownSeconds, RESEND_COOLDOWN_SECONDS)
    if (seconds <= 0) {
      this._cooldownRemaining = 0
      return
    }
    this._cooldownRemaining = seconds
    this._cooldownTimer = window.setInterval(() => {
      if (this._cooldownRemaining <= 1) {
        this._cooldownRemaining = 0
        this._clearCooldownTimer()
      } else {
        this._cooldownRemaining -= 1
      }
    }, 1000)
  }

  _clearCooldownTimer() {
    if (this._cooldownTimer !== null) {
      window.clearInterval(this._cooldownTimer)
      this._cooldownTimer = null
    }
  }

  _buildEmailBody(email) {
    const body = {
      ...parseExtraPayload(this.extraEmailPayload),
      email,
    }
    if (
      this.hasAttribute('afterLoginHref') ||
      this.hasAttribute('afterloginhref') ||
      (this.afterLoginHref && this.afterLoginHref !== '/dashboard')
    ) {
      body.afterLoginHref = this.afterLoginHref
    }
    return body
  }

  render() {
    const err = this.error ? html`<div class="error" role="alert">${extractErrorMessage(this.error)}</div>` : nothing

    if (this.success) {
      const successMessage = typeof this.success === 'string' ? this.success : this.success.message
      const successLink = typeof this.success === 'object' ? this.success.link : ''
      const isEmailConfirmation = Boolean(this._submittedEmail)
      const resendDisabled = this._resending || this._cooldownRemaining > 0
      const resendLabel = this._resending
        ? 'Resending...'
        : this._cooldownRemaining > 0
          ? `Resend link (${this._cooldownRemaining}s)`
          : 'Resend link'

      return html`
        <div class="sign-in-container">
          <slot name="header"></slot>
          ${err}
          <div class="success" role="status" aria-live="polite">
            <div>${successMessage}</div>
            ${
              isEmailConfirmation
                ? html`<div style="margin-top: 8px;">
                    ${
                      this._statusMessage
                        ? this._statusMessage
                        : html`Sent to <strong>${this._submittedEmail}</strong>.`
                    }
                  </div>`
                : nothing
            }
            ${successLink ? html`<div><a class="verify-link" href="${successLink}">Click to verify</a></div>` : nothing}
          </div>
          ${
            isEmailConfirmation
              ? html`
                  <div class="confirmation-actions">
                    <md-button
                      color="outlined"
                      type="button"
                      ?disabled=${resendDisabled}
                      aria-busy="${this._resending ? 'true' : 'false'}"
                      @click=${this._handleResend}
                      >${resendLabel}</md-button
                    >
                    <md-button color="text" type="button" ?disabled=${this._resending} @click=${this._handleChangeEmail}
                      >Use a different email</md-button
                    >
                  </div>
                `
              : nothing
          }
          <slot name="footer"></slot>
        </div>
      `
    }

    if (this.isLoggedIn()) {
      if (!this.enablePasskeys || !this.capable) {
        return html`
          <div class="sign-in-container aic">
            <slot name="header"></slot>
            ${err}
            <div>
              You are signed in.<br /><br />
              <a href="${this.afterLoginHref}">Continue to dashboard</a>.
            </div>
            <slot name="footer"></slot>
          </div>
        `
      }

      return html`
        <div class="sign-in-container aic">
          <slot name="header"></slot>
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
            <md-button
              color="filled"
              type="button"
              ?disabled=${this._passkeyBusy}
              aria-busy="${this._passkeyBusy ? 'true' : 'false'}"
              @click=${this.createPasskey}
              >${this._passkeyBusy ? 'Creating Passkey...' : 'Create Passkey'}</md-button
            >
          </div>
          <slot name="footer"></slot>
        </div>
      `
    }

    const notice = this.recoveryNotice
      ? html`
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
      : nothing

    const busy = this._submitting || this._passkeyBusy

    return html`
      <div class="sign-in-container">
        <slot name="header"></slot>
        ${notice} ${err}
        <form class="sign-in-form" @submit=${this.emailStart}>
          <md-text-field
            color="filled"
            label="Email"
            type="email"
            inputmode="email"
            id="email"
            name="email"
            spellcheck="false"
            enterkeyhint="go"
            .value=${this._emailValue}
            ?disabled=${busy}
            @input=${(e) => {
              this._emailValue = e.target.value
            }}
            @change=${(e) => {
              this._emailValue = e.target.value
            }}
            @keydown=${this._handleInputKeyDown}
            required
            autocomplete="${this.conditionalMediationAvailable ? 'email webauthn' : 'email'}"></md-text-field>
          <md-button
            color="filled"
            type="submit"
            ?disabled=${busy}
            aria-busy="${this._submitting ? 'true' : 'false'}"
            @click=${this.emailStart}
            >${this._submitting ? this.sendingLabel : this.submitLabel}</md-button
          >
        </form>
        ${
          this.enablePasskeys && this.capable
            ? html`
                <div class="divider" role="separator"><span>or</span></div>
                <md-button
                  color="outlined"
                  type="button"
                  ?disabled=${busy}
                  aria-busy="${this._passkeyBusy ? 'true' : 'false'}"
                  @click=${this.signin}
                  >${this._passkeyBusy ? this.passkeyBusyLabel : this.passkeyLabel}</md-button
                >
              `
            : nothing
        }
        ${this.helperText ? html`<p class="helper-text">${this.helperText}</p>` : nothing}
        <slot name="footer"></slot>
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

  _handleInputKeyDown(e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      this.emailStart(e)
    }
  }

  keyUpHandler(e) {
    if (e.key === 'Enter') {
      this.emailStart(e)
    }
  }

  async emailStart(e) {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault()
    }
    if (this._submitting || this._passkeyBusy) {
      return
    }
    let emailF = this.renderRoot?.getElementById('email')
    if (emailF && typeof emailF.reportValidity === 'function' && !emailF.reportValidity()) {
      return
    }
    let email = String(emailF?.value ?? this._emailValue ?? '')
      .trim()
      .toLowerCase()
    if (!email) {
      return
    }

    this.error = null
    this.recoveryNotice = null
    this._statusMessage = ''
    this._submitting = true
    try {
      this._emit('email-start', { email, isResend: false })
      let body = this._buildEmailBody(email)
      let r = await api(`${this.baseURL}/email/start`, {
        method: 'POST',
        body,
      })
      if (!this._connected) return
      this._cancelConditionalProbe()
      this._submittedEmail = email
      this._emailValue = email
      this.success = r
      this._startCooldown()
      this._emit('email-sent', { email, isResend: false, response: r })
    } catch (err) {
      if (!this._connected) return
      const message = extractErrorMessage(err, 'Failed to send sign-in link. Please try again.')
      console.error(err)
      this.error = { message, cause: err }
      this._emit('auth-error', { action: 'email', error: err, message })
    } finally {
      this._submitting = false
    }
  }

  async _handleResend() {
    if (this._resending || this._cooldownRemaining > 0 || !this._submittedEmail) {
      return
    }
    const email = this._submittedEmail
    this.error = null
    this._statusMessage = ''
    this._resending = true
    try {
      this._emit('email-start', { email, isResend: true })
      const body = this._buildEmailBody(email)
      const r = await api(`${this.baseURL}/email/start`, {
        method: 'POST',
        body,
      })
      if (!this._connected || this._submittedEmail !== email) return
      this.success = r
      this._statusMessage = `We sent a new sign-in link to ${email}.`
      this._startCooldown()
      this._emit('email-sent', { email, isResend: true, response: r })
    } catch (err) {
      if (!this._connected || this._submittedEmail !== email) return
      const message = extractErrorMessage(err, 'Unable to resend the sign-in link. Please try again.')
      console.error(err)
      this.error = { message, cause: err }
      this._emit('auth-error', { action: 'email', error: err, message })
    } finally {
      this._resending = false
    }
  }

  async _handleChangeEmail() {
    if (this._resending) {
      return
    }
    this._clearCooldownTimer()
    this._cooldownRemaining = 0
    this.error = null
    this._statusMessage = ''
    this.success = null
    this._emailValue = this._submittedEmail || this._emailValue
    this._submittedEmail = ''
    await this.updateComplete
    const emailF = this.renderRoot?.getElementById('email')
    if (emailF) {
      if (typeof emailF.focus === 'function') {
        emailF.focus()
      }
      if (typeof emailF.select === 'function') {
        emailF.select()
      }
    }
    this._rearmConditionalIfEligible()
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
    const fallback =
      action === 'create'
        ? 'Failed to create passkey. Please try again.'
        : 'Unable to sign in with a passkey. Please try again or sign in with email instead.'
    return extractErrorMessage(error, fallback)
  }

  // for onclick
  async signin() {
    return this.signin2(false)
  }

  async _verifyPasskeyCredential(cred, { conditionalUI = false } = {}) {
    const r = await api(`${this.baseURL}/passkeys/verify`, {
      method: 'POST',
      body: {
        credential: cred,
      },
    })
    if (!this._connected) return false
    if (!r?.verified) {
      const message = 'Passkey verification failed. Please try again or sign in with email instead.'
      this.error = { message }
      this._emit('auth-error', { action: 'passkey', error: r, message, conditionalUI })
      return false
    }
    this._submittedEmail = ''
    this.success = { message: 'You signed in with a passkey!' }
    const ev = this._emit('passkey-verified', { response: r, conditionalUI }, { cancelable: true })
    if (!ev.defaultPrevented) {
      window.location.href = this.afterLoginHref || '/'
    }
    return true
  }

  async signin2(conditionalUI = false) {
    if (conditionalUI) {
      return this._signinConditional()
    }
    if (this._passkeyBusy || this._submitting) {
      return
    }
    this._cancelConditionalProbe()
    this.error = null
    this._statusMessage = ''
    this._passkeyBusy = true
    let verified = false
    try {
      const challenge = await api(`${this.baseURL}/passkeys/start`, {
        method: 'POST',
        body: {},
      })
      if (!this._connected) return

      const cred = await startAuthentication({
        optionsJSON: challenge,
        useBrowserAutofill: false,
        verifyBrowserAutofillInput: false,
      })
      if (!this._connected) return

      verified = await this._verifyPasskeyCredential(cred, { conditionalUI: false })
    } catch (e) {
      if (!this._connected) return
      const message = this.formatWebAuthnError(e, 'signin')
      console.error(e)
      this.error = { message, cause: e }
      this._emit('auth-error', { action: 'passkey', error: e, message, conditionalUI: false })
    } finally {
      this._passkeyBusy = false
    }
    if (!verified) {
      this._rearmConditionalIfEligible()
    }
  }

  async _signinConditional() {
    if (
      !this._connected ||
      !this.enablePasskeys ||
      !this.conditionalMediationAvailable ||
      this.success ||
      this.isLoggedIn()
    ) {
      return
    }
    const probeId = ++this._conditionalProbeId
    const isStale = () =>
      !this._connected ||
      !this.enablePasskeys ||
      this.success ||
      this.isLoggedIn() ||
      probeId !== this._conditionalProbeId

    this._conditionalProbeActive = true
    let probeResult
    try {
      probeResult = await runConditionalPasskeyProbe({
        getChallenge: () =>
          api(`${this.baseURL}/passkeys/start`, {
            method: 'POST',
            body: {},
          }),
        authenticate: (challenge) =>
          startAuthentication({
            optionsJSON: challenge,
            useBrowserAutofill: true,
            verifyBrowserAutofillInput: false,
          }),
        shouldAbort: isStale,
      })
    } finally {
      if (probeId === this._conditionalProbeId) {
        this._conditionalProbeActive = false
      }
    }

    if (probeResult.status !== 'credential' || !probeResult.credential || isStale()) {
      if (probeResult.status === 'error' && !shouldIgnoreConditionalError(probeResult.error)) {
        console.error(probeResult.error)
      }
      return
    }
    if (this._passkeyBusy || this._submitting) {
      return
    }

    this.error = null
    this._statusMessage = ''
    this._passkeyBusy = true
    let verified = false
    try {
      verified = await this._verifyPasskeyCredential(probeResult.credential, { conditionalUI: true })
    } catch (e) {
      if (!this._connected) return
      const message = this.formatWebAuthnError(e, 'signin')
      console.error(e)
      this.error = { message, cause: e }
      this._emit('auth-error', { action: 'passkey', error: e, message, conditionalUI: true })
    } finally {
      this._passkeyBusy = false
    }
    if (!verified) {
      this._rearmConditionalIfEligible()
    }
  }

  async createPasskey() {
    if (this._passkeyBusy) {
      return
    }
    this.error = null
    this._passkeyBusy = true
    try {
      const regOptions = await api(`${this.baseURL}/passkeys/new`, {
        method: 'POST',
        body: {},
      })
      if (!this._connected) return
      const userId = regOptions.user.id

      const attResp = await startRegistration({
        optionsJSON: regOptions,
      })
      if (!this._connected) return

      const r = await api(`${this.baseURL}/passkeys/create`, {
        method: 'POST',
        body: {
          credential: attResp,
          userId: userId,
        },
      })
      if (!this._connected) return
      if (!r?.verified) {
        const message = 'Passkey verification failed. Please try again.'
        this.error = { message }
        this._emit('auth-error', { action: 'create-passkey', error: r, message })
      } else {
        this._submittedEmail = ''
        this.success = {
          message: html`Passkey created! Next time you can sign in with it. <br /><br /><a href="${this.afterLoginHref}"
              >Continue to dashboard</a
            >`,
        }
        this._emit('passkey-created', { response: r, userId })
      }
    } catch (err) {
      if (!this._connected) return
      const message = this.formatWebAuthnError(err, 'create')
      console.error(err)
      this.error = { message, cause: err }
      this._emit('auth-error', { action: 'create-passkey', error: err, message })
    } finally {
      this._passkeyBusy = false
    }
  }
}

if (!customElements.get('sign-in')) {
  customElements.define('sign-in', SignIn)
}
