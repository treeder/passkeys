# Easy to use Passkeys library

Passwordless email and passkey based authentication.

The objective of this is to make it as easy as possible to add passkeys to your app. It's quite complicated
to get right so hopefully this will help you.

This package includes backend code, frontend code and ready to go frontend web components.

## Demo

Check out this demo to see it in action.

[Demo](https://passkeys-3nt.pages.dev/)

## Flow

- New user will enter email address and get sent a magic sign in link.
- They click the link to sign in (common flow).
- After they are signed in, they can then create a passkey (or not, this is optional, users can continue using email sign in if they prefer).
- After a passkey is created, they can use it the next time they try to login instead of using the email way.

## Usage

NOTE: <b>Please create an issue if you notice anything not working in the docs</b>.

### Backend:

```sh
npm install treeder/passkeys
```

Then create a `Passkeys` object to handle everything for you:

```js
let passkeys = new Passkeys({
  appName: 'Passkeys demo', // the name of your app
  baseURL: `${hostURL(c)}/auth`, // base URL of your app including path up to the endpoints below
  afterEmailVerifyURL: `${hostURL(c)}/signin`, // URL to redirect to after email verification
  kv: c.env.KV, // a key value store with `put(key, value)`, `get(key)`, and `delete(key)`
  mailer: globals.mailer, // a mailer with a send function: `send({to: "email", subject: "subject", body: "body"})`
  logger: c.data.logger, // (optional) a logger with a log function: `log(message)`
  domainLevels: 2, // (optional) number of domain levels to use for cookies and rpID, default is full domain. Use 2 for root domain, eg: passkeys.com, Use 3 for a subdomain, eg: auth.passkeys.com, and so on. Use the same level for your cookies too (all cookie functions in this library will use this).
})

// Then based on the path after the `baseURL` above:
if (p[0] == 'email') {
  if (p[1] == 'start') {
    return await passkeys.emailStart(c)
  }
  if (p[1] == 'verify') {
    return await passkeys.emailVerify(c)
  }
} else if (p[0] == 'passkeys') {
  if (p[1] == 'new') {
    return await passkeys.new(c)
  }
  if (p[1] == 'start') {
    return await passkeys.start(c)
  }
  if (p[1] == 'create') {
    return await passkeys.create(c)
  }
  if (p[1] == 'verify') {
    return await passkeys.verify(c)
  }
  if (p[1] == 'check') {
    return await passkeys.check(c)
  }
} else if (p[0] == 'signout') {
  return await passkeys.signout(c)
}
```

Callbacks you can use to update your database:

- emailStart({email}): Called when user first enters email, either to sign up or sign in. Good chance to create the
  user and get/set a user ID. If you return an object with a `userId` field, that userId will be stored in the session and passed to emailVerified below. If you don't do this, a new unique ID will be assigned.
- emailSend({ userId, email, token, url }): Lets you send your own verification email. Send it to `email` and include the `url` in the email for the user to click to verify.
- emailVerified({email, userId}): Called after user clicks the verification link in their email and email is verified.
- passkeyVerified({email, userId}): Called after user logs in with a passkey.

You'll need 7 endpoints:

- `POST /email/start`
- `GET /email/verify`
- `POST /passkeys/new`
- `POST /passkeys/create`
- `POST /passkeys/start`
- `POST /passkeys/verify`
- `POST /signout`

See an example of adding these endpoints [here](functions/v2/auth/[[catchall]].js)

#### Session Cookies & Sign-Out

Session cookies (`session`) are set with `HttpOnly`, `Secure`, and `SameSite=Lax` so they cannot be read or cleared from client-side JavaScript (`document.cookie`).

To sign a user out, call `POST <baseURL>/signout` (handled by `passkeys.signout(c)`), which revokes the `session-<id>` entry in KV and emits `HttpOnly` clearing `Set-Cookie` headers with `Cache-Control: private, no-store`.

> **Breaking change:** Because the `session` cookie is `HttpOnly`, consumers that previously signed users out solely via client-side `document.cookie` mutation or read the `session` cookie from JavaScript must mount `POST <baseURL>/signout` and rely on browser-managed cookies (with `credentials: 'include'` for cross-subdomain requests).

### Frontend

There is a [pre-built component](/public/components/sign-in.js) you can just drop in and use or copy it to customize how you want.

#### Using the pre-built component

You can use this to get started quick, then if you need to you can copy it and make changes.

On your sign in page, add:

```html
<script type="module">
  import 'passkeys/public/components/sign-in.js'
</script>

<sign-in baseURL="/auth"></sign-in>
```

Attributes / properties:

- `baseURL`: Base URL for the auth endpoints (e.g. `/auth`).
- `afterLoginHref`: Redirect destination after sign-in (defaults to `/dashboard`).
- `user`: Optional logged-in user object (or JSON string).
- `email`: Optional prefilled email address.
- `submit-label` / `sending-label`: Labels for the email submit button (defaults to `Continue` / `Sending...`).
- `passkey-label` / `passkey-busy-label`: Labels for the explicit passkey button (defaults to `Sign in with Passkey` / `Signing in...`).
- `helper-text`: Optional helper text displayed below the form.
- `enable-passkeys`: Set to `"false"` (or `.enablePasskeys = false`) to disable passkey probing and UI for email-only flows (defaults to `true`).
- `resend-cooldown`: Cooldown in seconds before the **Resend link** button is re-enabled (property: `.resendCooldownSeconds`, defaults to `30`).
- `extra-email-payload`: Optional JSON string attribute or object property merged into the `POST /email/start` request body (e.g. `{"plan":"pro"}`).

Slots:

- `header`: Content rendered above banners and the sign-in form.
- `footer`: Content rendered below the form or confirmation controls.

Events (all bubble and cross shadow DOM boundaries):

- `email-start`: `{ email, isResend }`
- `email-sent`: `{ email, isResend, response }`
- `passkey-verified`: `{ response, conditionalUI }` (cancelable via `event.preventDefault()` to handle navigation yourself)
- `passkey-created`: `{ response, userId }`
- `auth-error`: `{ action, error, message, conditionalUI? }`

#### Sign-in / Sign-out Button & Helper

For a sign-in / sign-out button in your navigation bar:

```html
<script type="module">
  import 'passkeys/public/components/sign-in-button.js'
</script>

<sign-in-button baseURL="/auth"></sign-in-button>
```

`<sign-in-button>` accepts `baseURL` (defaults to `"/auth"`), `signoutURL` (optional explicit override for the `POST` sign-out endpoint), `domainLevels` (optional, for legacy cookie cleanup), and `user`.

You can also call the `signOut` helper directly:

```js
import { signOut } from 'passkeys/public/js/signout.js'

await signOut({ baseURL: '/auth' })
```

Using a CDN:

If you'd like to use a CDN rather than your bundler, the above part stays the same, but add this importmap between the `<head>` tags of your site:

```html
<script type="importmap">
  {
    "imports": {
      "lit": "https://cdn.jsdelivr.net/npm/lit@3/index.js",
      "lit/": "https://cdn.jsdelivr.net/npm/lit@3/",
      "@lit/localize": "https://cdn.jsdelivr.net/npm/@lit/localize/lit-localize.js",
      "@lit/reactive-element": "https://cdn.jsdelivr.net/npm/@lit/reactive-element@1/reactive-element.js",
      "@lit/reactive-element/": "https://cdn.jsdelivr.net/npm/@lit/reactive-element@1/",
      "lit-element/lit-element.js": "https://cdn.jsdelivr.net/npm/lit-element@4/lit-element.js",
      "lit-html": "https://cdn.jsdelivr.net/npm/lit-html@3/lit-html.js",
      "lit-html/": "https://cdn.jsdelivr.net/npm/lit-html@3/",
      "material/": "https://cdn.jsdelivr.net/gh/treeder/material@2.11/",
      "api": "https://cdn.jsdelivr.net/gh/treeder/api@1/api.js",
      "state": "https://cdn.jsdelivr.net/gh/treeder/state@3/state.js",
      "passkeys/": "https://cdn.jsdelivr.net/gh/treeder/passkeys@6/"
    }
  }
</script>
```
