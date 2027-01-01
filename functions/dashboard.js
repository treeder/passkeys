import { html } from 'rend'

export async function onRequest(c) {
  return c.data.rend.html({
    main: render,
    user: c.data.user,
    name: c.data.user?.email || c.data.user?.id || 'nobody',
  })
}

function render(d) {
  if (!d.user) {
    return html`
      <h2>Sign in required</h2>
      <p>Please <a href="/signin">sign in</a> to view your dashboard and manage your passkeys.</p>
    `
  }

  return html`
    <script type="module">
      import '/components/passkey-manager.js'
    </script>

    <h2>Hello ${d.name}!</h2>

    <div>This means you are signed in.</div>

    <passkey-manager baseURL="/v2/auth"></passkey-manager>
  `
}
