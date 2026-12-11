import { slot } from 'rend'

export async function layout(d) {
  const head = await slot('head', d)
  return `
    ${header(d, head)}

    <div class="container">
        <div class="flex g12">
            <div>${await slot('rail', d)}</div>
            <div class="w100">${await slot('main', d)}</div>
        </div>
    </div>

    ${footer(d)}
    `
}

export function header(d, head = '') {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <title>Pass Keys Demo</title>

    <script type="importmap">
    {
      "imports": {
        "lit": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit/": "https://cdn.jsdelivr.net/npm/lit@3/",
        "lit/directives/class-map.js": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit/directives/live.js": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit/directives/style-map.js": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit/static-html.js": "https://cdn.jsdelivr.net/npm/lit-html@3/static.js",
        "@lit/localize": "https://cdn.jsdelivr.net/npm/@lit/localize/lit-localize.js",
        "@lit/reactive-element": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "@lit/reactive-element/": "https://cdn.jsdelivr.net/npm/@lit/reactive-element@1/",
        "lit-element/lit-element.js": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit-html": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "lit-html/": "https://cdn.jsdelivr.net/npm/lit-html@3/",
        "https://cdn.jsdelivr.net/npm/lit-html@3/lit-html.js": "https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js",
        "@simplewebauthn/browser": "https://cdn.jsdelivr.net/npm/@simplewebauthn/browser@13/+esm",
        "material/": "https://cdn.jsdelivr.net/gh/treeder/material@2.11/",
        "api": "https://cdn.jsdelivr.net/gh/treeder/api@1/api.js",
        "state": "https://cdn.jsdelivr.net/gh/treeder/state@3/state.js"
      }
    }
    </script>

    <link rel="modulepreload" href="/components/sign-in-button.js">
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/gh/lit/dist@3/all/lit-all.min.js">
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/gh/treeder/material@2.11/buttons/button.js">
    <link rel="modulepreload" href="https://cdn.jsdelivr.net/gh/treeder/state@3/state.js">
    <link rel="modulepreload" href="/js/signout.js">
    <link rel="modulepreload" href="/js/cookies.js">
    <script type="module" src="/components/sign-in-button.js"></script>
    ${head}
    <link rel="stylesheet" href="/css/styles.css">

  </head>
<body>
  ${nav(d)}
    `
}

function nav(d) {
  return `
  <div style="background-color: #eee; margin-bottom: 20px; padding-top: 10px; padding-bottom: 10px;">
      <div class="flex jcsb g12 pl12 pr12 aic">
          <div class="flex g12 aic">
              <div style="font-weight: bold; font-size: larger;">
                  <a href="https://github.com/treeder/passkeys">Passkeys Rock</a>
              </div>
          </div>
          <div>
              <!-- Right stuff -->
              <div>
                ${
                  d.user?.id || d.user?.email
                    ? `<sign-in-button user="${JSON.stringify(d.user).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}"></sign-in-button>`
                    : `<sign-in-button></sign-in-button>`
                }
              </div>
              
          </div>
      </div>
  </div>
  `
}

export function footer(d) {
  return `
  <div class="container" style="border-top: 1px solid silver; margin-top: 20px; padding-top: 20px;>
      <div class="flex" style="flex-direction: column; gap: 12px;">
      <a href="https://github.com/treeder/passkeys">Passkeys</a>
      <div>No more passwords!</div>
  </div>
</body>
</html>
    `
}
