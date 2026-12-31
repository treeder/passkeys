import { html, css, LitElement } from 'lit'
import 'material/buttons/button.js'
import state from 'state'
import { signOut } from '../js/signout.js'

export class SignInButton extends LitElement {
  static styles = [
    // sharedStyles,
    // css`p { color: blue }`
  ]

  static properties = {
    user: { type: Object },
    baseURL: { type: String },
    signoutURL: { type: String },
    domainLevels: { type: Number },
  }

  constructor() {
    super()
    this.user = null
    this.baseURL = '/auth'
    this.signoutURL = ''
    this.domainLevels = undefined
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
  }
  render() {
    if (this.isLoggedIn()) {
      return html`<md-button color="outlined" @click=${this.signOut}>Sign out</md-button>`
    } else {
      return html`<md-button color="outlined" href="/signin">Sign in</md-button>`
    }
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
  async signOut() {
    if (this._signingOut) return
    this._signingOut = true
    try {
      state.delete('user')
      await signOut({
        baseURL: this.baseURL,
        url: this.signoutURL || undefined,
        domainLevels: this.domainLevels,
      })
      window.location.href = '/'
    } finally {
      this._signingOut = false
    }
  }
}
customElements.define('sign-in-button', SignInButton)
