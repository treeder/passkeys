import { html, css, LitElement } from 'lit'
import 'material/buttons/button.js'
import 'material/text/text-field.js'
import { api } from 'api'
import { startRegistration } from '../js/auth.js'
import { styles as sharedStyles } from '../css/styles.js'

export class PasskeyManager extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        margin-top: 24px;
        margin-bottom: 32px;
      }

      .grid {
        display: grid;
        grid-template-columns: 1fr;
        gap: 24px;
        align-items: start;
      }

      .grid.two-col {
        grid-template-columns: 1fr;
      }

      @media (min-width: 800px) {
        .grid.two-col {
          grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
        }
      }

      .card {
        border: 1px solid #d1d5db;
        border-radius: 8px;
        padding: 20px;
        background: #ffffff;
        box-sizing: border-box;
      }

      .card-title {
        margin: 0;
        font-size: 16px;
        font-weight: 700;
        color: #111827;
      }

      .card-subtitle {
        margin: 6px 0 16px 0;
        font-size: 14px;
        color: #4b5563;
      }

      .list {
        border-top: 1px solid #e5e7eb;
        border-bottom: 1px solid #e5e7eb;
      }

      .row {
        padding: 14px 0;
        border-bottom: 1px solid #e5e7eb;
      }

      .row:last-child {
        border-bottom: none;
      }

      .row-main {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }

      .passkey-name {
        margin: 0;
        font-size: 14px;
        font-weight: 700;
        color: #111827;
        word-break: break-word;
      }

      .passkey-meta {
        margin: 4px 0 0 0;
        font-size: 12px;
        color: #4b5563;
      }

      .confirm-box {
        margin-top: 12px;
        padding: 12px;
        border-radius: 6px;
        background: #f9fafb;
        border: 1px solid #e5e7eb;
      }

      .confirm-text {
        margin: 0 0 10px 0;
        font-size: 13px;
        color: #1f2937;
        line-height: 1.4;
      }

      .confirm-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      .empty-state {
        padding: 16px 0;
        border-top: 1px solid #e5e7eb;
        border-bottom: 1px solid #e5e7eb;
        font-size: 14px;
        color: #4b5563;
        line-height: 1.5;
      }

      .helper-note {
        margin: 16px 0 0 0;
        font-size: 12px;
        color: #6b7280;
      }

      .form-fields {
        display: flex;
        flex-direction: column;
        gap: 16px;
        margin-top: 16px;
      }

      .field-wrap {
        width: 100%;
      }

      .field-wrap md-text-field {
        width: 100%;
      }

      .actions {
        display: flex;
        align-items: center;
        gap: 12px;
      }

      .banner {
        padding: 10px 12px;
        border-radius: 6px;
        font-size: 13px;
        margin-bottom: 16px;
      }

      .banner.error {
        background: #fef2f2;
        border: 1px solid #fecaca;
        color: #991b1b;
      }

      .banner.success {
        background: #f0fdf4;
        border: 1px solid #bbf7d0;
        color: #166534;
      }

      .shrink-0 {
        flex-shrink: 0;
      }
    `,
  ]

  static properties = {
    baseURL: { type: String },

    passkeys: { type: Array, state: true },
    loading: { type: Boolean, state: true },
    creating: { type: Boolean, state: true },
    deletingId: { type: String, state: true },
    confirmingDeleteId: { type: String, state: true },
    capable: { type: Boolean, state: true },
    error: { type: Object, state: true },
    success: { type: String, state: true },
  }

  constructor() {
    super()
    this.baseURL = ''
    this.passkeys = []
    this.loading = true
    this.creating = false
    this.deletingId = null
    this.confirmingDeleteId = null
    this.capable = false
    this.error = null
    this.success = null
  }

  connectedCallback() {
    super.connectedCallback()
    this.capable = typeof window !== 'undefined' && Boolean(window.PublicKeyCredential)
    this.loadPasskeys()
  }

  async loadPasskeys() {
    this.loading = true
    try {
      const res = await api(`${this.baseURL}/passkeys/list`)
      this.passkeys = Array.isArray(res?.passkeys) ? res.passkeys : []
    } catch (e) {
      console.error(e)
      this.error = e
    } finally {
      this.loading = false
    }
  }

  formatStatus(pk) {
    if (pk.backedUp) {
      return 'Synced passkey'
    }
    if (pk.deviceType === 'multiDevice') {
      return 'Passkey'
    }
    return 'Security Key'
  }

  formatDate(value) {
    if (!value) return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(date)
  }

  formatMeta(pk) {
    const status = this.formatStatus(pk)
    const formattedDate = this.formatDate(pk.createdAt)
    return formattedDate ? `${status} · Added ${formattedDate}` : status
  }

  requestDelete(id) {
    this.error = null
    this.success = null
    this.confirmingDeleteId = id
  }

  cancelDelete() {
    this.confirmingDeleteId = null
  }

  async confirmDelete(pk) {
    this.error = null
    this.success = null
    this.deletingId = pk.id
    try {
      await api(`${this.baseURL}/passkeys/delete`, {
        method: 'POST',
        body: { id: pk.id },
      })
      this.passkeys = this.passkeys.filter((item) => item.id !== pk.id)
      this.confirmingDeleteId = null
      this.success = `Removed "${pk.name}".`
      await this.loadPasskeys()
    } catch (e) {
      console.error(e)
      this.error = e
    } finally {
      this.deletingId = null
    }
  }

  keyUpHandler(e) {
    if (e.key === 'Enter') {
      this.createPasskey()
    }
  }

  async createPasskey() {
    if (this.creating || !this.capable) return
    this.error = null
    this.success = null
    this.creating = true

    const nameField = this.renderRoot.getElementById('passkey-name')
    const customName = nameField?.value ? nameField.value.trim() : ''

    try {
      const regOptions = await api(`${this.baseURL}/passkeys/new`, {
        method: 'POST',
        body: {},
      })
      const userId = regOptions.user.id

      const attResp = await startRegistration({
        optionsJSON: regOptions,
      })

      const body = {
        credential: attResp,
        userId,
      }
      if (customName) {
        body.name = customName
      }

      const res = await api(`${this.baseURL}/passkeys/create`, {
        method: 'POST',
        body,
      })
      if (!res?.verified) {
        this.error = { message: 'Passkey verification failed.' }
        return
      }
      if (nameField) {
        nameField.value = ''
      }
      this.success = customName ? `Added passkey "${customName}".` : 'Passkey added.'
      await this.loadPasskeys()
    } catch (e) {
      console.error(e)
      this.error = e
    } finally {
      this.creating = false
    }
  }

  renderList() {
    if (this.loading && this.passkeys.length === 0) {
      return html`<div class="empty-state">Loading passkeys...</div>`
    }

    if (this.passkeys.length === 0) {
      return html`
        <div class="empty-state">
          You don't have any passkeys yet.
          ${
            this.capable
              ? ' Add one using the form to sign in faster without an email link.'
              : ' Passkey creation is not supported in this browser, so you can continue signing in with email.'
          }
        </div>
      `
    }

    const isLastPasskey = this.passkeys.length === 1

    return html`
      <div class="list">
        ${this.passkeys.map((pk) => {
          const isConfirming = this.confirmingDeleteId === pk.id
          const isDeleting = this.deletingId === pk.id
          return html`
            <div class="row">
              <div class="row-main">
                <div>
                  <p class="passkey-name">${pk.name}</p>
                  <p class="passkey-meta">${this.formatMeta(pk)}</p>
                </div>
                <div class="shrink-0">
                  <md-button
                    color="outlined"
                    ?disabled=${isDeleting || isConfirming}
                    @click=${() => this.requestDelete(pk.id)}>
                    Remove
                  </md-button>
                </div>
              </div>
              ${
                isConfirming
                  ? html`
                      <div class="confirm-box" role="alert">
                        <p class="confirm-text">
                          ${
                            isLastPasskey
                              ? `Remove "${pk.name}"? This is your last passkey—email magic-link sign-in remains active as a recovery path.`
                              : `Remove "${pk.name}"? You will no longer be able to sign in with this passkey.`
                          }
                        </p>
                        <div class="confirm-actions">
                          <md-button color="filled" ?disabled=${isDeleting} @click=${() => this.confirmDelete(pk)}>
                            ${isDeleting ? 'Removing...' : 'Confirm remove'}
                          </md-button>
                          <md-button color="outlined" ?disabled=${isDeleting} @click=${this.cancelDelete}>
                            Cancel
                          </md-button>
                        </div>
                      </div>
                    `
                  : ''
              }
            </div>
          `
        })}
      </div>
    `
  }

  render() {
    return html`
      ${this.error ? html`<div class="banner error">${this.error.message || 'Something went wrong.'}</div>` : ''}
      ${this.success ? html`<div class="banner success">${this.success}</div>` : ''}

      <div class="grid ${this.capable ? 'two-col' : ''}">
        <section class="card" aria-labelledby="passkeys-list-heading">
          <h2 id="passkeys-list-heading" class="card-title">Your passkeys</h2>
          <p class="card-subtitle">Use a passkey to sign in without an email link.</p>
          ${this.renderList()}
          <p class="helper-note">Removing all passkeys keeps email sign-in active.</p>
        </section>

        ${
          this.capable
            ? html`
                <section class="card" aria-labelledby="add-passkey-heading">
                  <h2 id="add-passkey-heading" class="card-title">Add a passkey</h2>
                  <div class="form-fields">
                    <div class="field-wrap">
                      <md-text-field
                        color="filled"
                        id="passkey-name"
                        label="Passkey name"
                        placeholder="Work laptop"
                        @keyup=${this.keyUpHandler}></md-text-field>
                    </div>
                    <div class="actions">
                      <md-button color="filled" ?disabled=${this.creating} @click=${this.createPasskey}>
                        ${this.creating ? 'Adding...' : 'Add passkey'}
                      </md-button>
                    </div>
                  </div>
                </section>
              `
            : ''
        }
      </div>
    `
  }
}

customElements.define('passkey-manager', PasskeyManager)
