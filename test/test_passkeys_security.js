import { Passkeys } from '../src/passkeys.js'
import { isoBase64URL, isoCBOR, isoUint8Array } from '@simplewebauthn/server/helpers'
import assert from 'node:assert'

class MockKV {
  constructor() {
    this.store = new Map()
    this.ttls = new Map()
    this.gets = 0
    this.puts = 0
    this.deletes = 0
  }
  async get(key) {
    this.gets++
    return this.store.get(key) || null
  }
  async put(key, value, options = {}) {
    this.puts++
    this.store.set(key, value)
    if (options && options.expirationTtl !== undefined) {
      this.ttls.set(key, options.expirationTtl)
    }
  }
  async delete(key) {
    this.deletes++
    this.store.delete(key)
    this.ttls.delete(key)
  }
}

function encodeDerInteger(bytes) {
  let start = 0
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start++
  }
  let slice = bytes.slice(start)
  if (slice[0] & 0x80) {
    const padded = new Uint8Array(slice.length + 1)
    padded[0] = 0
    padded.set(slice, 1)
    slice = padded
  }
  const out = new Uint8Array(2 + slice.length)
  out[0] = 0x02
  out[1] = slice.length
  out.set(slice, 2)
  return out
}

function p1363ToDer(sig) {
  const raw = new Uint8Array(sig)
  const half = raw.length / 2
  const rDer = encodeDerInteger(raw.slice(0, half))
  const sDer = encodeDerInteger(raw.slice(half))
  const bodyLen = rDer.length + sDer.length
  const der = new Uint8Array(2 + bodyLen)
  der[0] = 0x30
  der[1] = bodyLen
  der.set(rDer, 2)
  der.set(sDer, 2 + rDer.length)
  return der
}

async function createVirtualAuthenticator(overrideCredentialIdBytes = null) {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey)
  const x = isoBase64URL.toBuffer(jwk.x)
  const y = isoBase64URL.toBuffer(jwk.y)
  const credentialIdBytes = overrideCredentialIdBytes || crypto.getRandomValues(new Uint8Array(16))
  const credentialId = isoBase64URL.fromBuffer(credentialIdBytes)
  const cosePublicKey = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, x],
      [-3, y],
    ]),
  )

  return {
    credentialId,
    credentialIdBytes,
    cosePublicKey,
    async buildRegistrationCredential(challenge, rpId = 'localhost', origin = 'http://localhost:8788', counter = 1) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', isoUint8Array.fromUTF8String(rpId)))
      const flags = new Uint8Array([0x45])
      const signCount = new Uint8Array([
        (counter >>> 24) & 0xff,
        (counter >>> 16) & 0xff,
        (counter >>> 8) & 0xff,
        counter & 0xff,
      ])
      const aaguid = new Uint8Array(16)
      const credIdLen = new Uint8Array([(credentialIdBytes.length >>> 8) & 0xff, credentialIdBytes.length & 0xff])
      const authData = isoUint8Array.concat([
        rpIdHash,
        flags,
        signCount,
        aaguid,
        credIdLen,
        credentialIdBytes,
        cosePublicKey,
      ])
      const attestationObject = isoCBOR.encode(
        new Map([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      )
      const clientDataBytes = isoUint8Array.fromUTF8String(
        JSON.stringify({
          type: 'webauthn.create',
          challenge,
          origin,
          crossOrigin: false,
        }),
      )
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ['internal'],
        },
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
      }
    },
    async buildAuthenticationCredential(
      challenge,
      userHandleUtf8,
      counter = 2,
      rpId = 'localhost',
      origin = 'http://localhost:8788',
    ) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', isoUint8Array.fromUTF8String(rpId)))
      const flags = new Uint8Array([0x05])
      const signCount = new Uint8Array([
        (counter >>> 24) & 0xff,
        (counter >>> 16) & 0xff,
        (counter >>> 8) & 0xff,
        counter & 0xff,
      ])
      const authData = isoUint8Array.concat([rpIdHash, flags, signCount])
      const clientDataBytes = isoUint8Array.fromUTF8String(
        JSON.stringify({
          type: 'webauthn.get',
          challenge,
          origin,
          crossOrigin: false,
        }),
      )
      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes))
      const signatureBase = isoUint8Array.concat([authData, clientDataHash])
      const p1363Sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signatureBase)
      const derSig = p1363ToDer(p1363Sig)
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(derSig),
          userHandle: isoBase64URL.fromUTF8String(userHandleUtf8),
        },
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
      }
    },
  }
}

function makeReq(path, { method = 'POST', cookie = '', body = undefined, rawBody = undefined } = {}) {
  const headers = new Headers()
  if (cookie) headers.set('cookie', cookie)
  if (body !== undefined || rawBody !== undefined) headers.set('content-type', 'application/json')
  return {
    request: new Request(`http://localhost:8788${path}`, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    }),
    data: {},
    env: {},
  }
}

async function runSecurityTests() {
  console.log('Running passkey security tests...')
  const kv = new MockKV()
  const passkeys = new Passkeys({
    baseURL: 'http://localhost:8788/auth',
    appName: 'Test App',
    kv,
  })

  // 1. Unauthenticated new() and create() fail with 401
  {
    const unauthNew = await passkeys.new(makeReq('/auth/passkeys/new', { body: {} }))
    assert.strictEqual(unauthNew.status, 401)

    const unauthCreate = await passkeys.create(makeReq('/auth/passkeys/create', { body: { userId: 'victim' } }))
    assert.strictEqual(unauthCreate.status, 401)

    // Challenge cookie from start() must not issue a session cookie and must fail on new() and create()
    const startRes = await passkeys.start(makeReq('/auth/passkeys/start', { body: {} }))
    assert.strictEqual(startRes.status, 200)
    assert.strictEqual(
      startRes.headers.get('Cache-Control'),
      'private, no-store',
      'start() should set Cache-Control: private, no-store',
    )
    const startSetCookies = startRes.headers.getSetCookie()
    assert.strictEqual(startSetCookies.length, 1)
    const startSetCookie = startSetCookies[0]
    assert(startSetCookie.startsWith('passkey_challenge='), 'start() should set passkey_challenge cookie')
    assert(!startSetCookie.includes('session='), 'start() should not set a session cookie')
    assert(startSetCookie.includes('HttpOnly'), 'passkey_challenge cookie should set HttpOnly')
    assert(startSetCookie.includes('Secure'), 'passkey_challenge cookie should set Secure')
    assert(startSetCookie.includes('SameSite=Lax'), 'passkey_challenge cookie should set SameSite=Lax')
    assert(startSetCookie.includes('Max-Age=300'), 'passkey_challenge cookie should set Max-Age=300')
    const challengeId = startSetCookie.match(/passkey_challenge=([^;]+)/)[1]
    assert(await kv.get(`auth-challenge-${challengeId}`), 'auth-challenge record should exist in KV')
    assert.strictEqual(kv.ttls.get(`auth-challenge-${challengeId}`), 300, 'auth-challenge TTL should be 300s')

    const chalNew = await passkeys.new(
      makeReq('/auth/passkeys/new', { cookie: `passkey_challenge=${challengeId}`, body: {} }),
    )
    assert.strictEqual(chalNew.status, 401)

    const chalCreate = await passkeys.create(
      makeReq('/auth/passkeys/create', { cookie: `passkey_challenge=${challengeId}`, body: { userId: 'victim' } }),
    )
    assert.strictEqual(chalCreate.status, 401)

    console.log('✔ Security Test 1 passed: unauthenticated and challenge-only requests rejected with 401')
  }

  // Seed authenticated sessions for Alice and Bob
  await kv.put('session-alice-sess', JSON.stringify({ id: 'alice-sess', userId: 'user-alice', email: 'alice@test.io' }))
  await kv.put('session-bob-sess', JSON.stringify({ id: 'bob-sess', userId: 'user-bob', email: 'bob@test.io' }))

  const aliceAuth = await createVirtualAuthenticator()

  // 2. Cross-user userId tampering on create() fails with 403, omitted/valid userId binds to authenticated user
  {
    const newRes = await passkeys.new(makeReq('/auth/passkeys/new', { cookie: 'session=alice-sess', body: {} }))
    assert.strictEqual(newRes.status, 200)
    const regOpts = await newRes.json()
    assert.strictEqual(isoBase64URL.toUTF8String(regOpts.user.id), 'user-alice')

    // Malformed JSON returns 400
    const badJson = await passkeys.create(
      makeReq('/auth/passkeys/create', { cookie: 'session=alice-sess', rawBody: '{invalid' }),
    )
    assert.strictEqual(badJson.status, 400)

    // Cross-user base64url userId returns 403
    const crossB64 = await passkeys.create(
      makeReq('/auth/passkeys/create', {
        cookie: 'session=alice-sess',
        body: {
          userId: isoBase64URL.fromUTF8String('user-bob'),
          credential: await aliceAuth.buildRegistrationCredential(regOpts.challenge, regOpts.rp.id),
        },
      }),
    )
    assert.strictEqual(crossB64.status, 403)

    // Cross-user plain userId returns 403
    const crossPlain = await passkeys.create(
      makeReq('/auth/passkeys/create', {
        cookie: 'session=alice-sess',
        body: {
          userId: 'user-bob',
          credential: await aliceAuth.buildRegistrationCredential(regOpts.challenge, regOpts.rp.id),
        },
      }),
    )
    assert.strictEqual(crossPlain.status, 403)
    assert.strictEqual(await kv.get('users-user-bob'), null)

    // Omitted userId binds cleanly to authenticated user-alice
    const validCreate = await passkeys.create(
      makeReq('/auth/passkeys/create', {
        cookie: 'session=alice-sess',
        body: {
          credential: await aliceAuth.buildRegistrationCredential(regOpts.challenge, regOpts.rp.id),
        },
      }),
    )
    assert.strictEqual(validCreate.status, 200)
    assert.deepStrictEqual(await validCreate.json(), { verified: true })

    const storedPasskey = JSON.parse(await kv.get(`passkeys-${aliceAuth.credentialId}`))
    assert.strictEqual(storedPasskey.webAuthnUserID, 'user-alice')

    // Replaying the consumed challenge fails with 400
    const aliceAuthReplay = await createVirtualAuthenticator()
    let replayErr = null
    try {
      await passkeys.create(
        makeReq('/auth/passkeys/create', {
          cookie: 'session=alice-sess',
          body: {
            userId: regOpts.user.id,
            credential: await aliceAuthReplay.buildRegistrationCredential(regOpts.challenge, regOpts.rp.id),
          },
        }),
      )
    } catch (e) {
      replayErr = e
    }
    assert(replayErr && replayErr.status === 400, 'replaying consumed registration challenge should fail with 400')

    // Passing create() with base64url-encoded userId (matches sign-in.js production flow)
    const newResB64 = await passkeys.new(makeReq('/auth/passkeys/new', { cookie: 'session=alice-sess', body: {} }))
    assert.strictEqual(newResB64.status, 200)
    const regOptsB64 = await newResB64.json()
    const aliceAuthB64 = await createVirtualAuthenticator()
    const validB64Create = await passkeys.create(
      makeReq('/auth/passkeys/create', {
        cookie: 'session=alice-sess',
        body: {
          userId: regOptsB64.user.id,
          credential: await aliceAuthB64.buildRegistrationCredential(regOptsB64.challenge, regOptsB64.rp.id),
        },
      }),
    )
    assert.strictEqual(validB64Create.status, 200)
    assert.deepStrictEqual(await validB64Create.json(), { verified: true })

    // Challenge record missing userId must fail closed with 400
    await kv.put('challenge-alice@test.io', JSON.stringify({ challenge: regOptsB64.challenge }))
    let missingChallengeUserErr = null
    try {
      await passkeys.create(
        makeReq('/auth/passkeys/create', {
          cookie: 'session=alice-sess',
          body: {
            userId: regOptsB64.user.id,
            credential: await (
              await createVirtualAuthenticator()
            ).buildRegistrationCredential(regOptsB64.challenge, regOptsB64.rp.id),
          },
        }),
      )
    } catch (e) {
      missingChallengeUserErr = e
    }
    assert(
      missingChallengeUserErr && missingChallengeUserErr.status === 400,
      'challenge record lacking userId must fail closed with 400',
    )

    console.log('✔ Security Test 2 passed: create() enforces userId binding and consumes registration challenge')
  }

  // 3. Existing credential ID cannot be overwritten by another user (409)
  {
    const bobNewRes = await passkeys.new(makeReq('/auth/passkeys/new', { cookie: 'session=bob-sess', body: {} }))
    assert.strictEqual(bobNewRes.status, 200)
    const bobRegOpts = await bobNewRes.json()

    const forgedCollisionAuth = await createVirtualAuthenticator(aliceAuth.credentialIdBytes)
    const collisionRes = await passkeys.create(
      makeReq('/auth/passkeys/create', {
        cookie: 'session=bob-sess',
        body: {
          userId: bobRegOpts.user.id,
          credential: await forgedCollisionAuth.buildRegistrationCredential(bobRegOpts.challenge, bobRegOpts.rp.id),
        },
      }),
    )
    assert.strictEqual(collisionRes.status, 409)

    const storedAlice = JSON.parse(await kv.get(`passkeys-${aliceAuth.credentialId}`))
    assert.strictEqual(storedAlice.webAuthnUserID, 'user-alice')
    assert.strictEqual(await kv.get('users-user-bob'), null)

    console.log('✔ Security Test 3 passed: create() rejects duplicate credential ID with 409')
  }

  // 4. Spoofed userHandle on verify() fails with 401; legitimate verify() consumes challenge, clears cookie, and rotates session
  {
    const startRes = await passkeys.start(makeReq('/auth/passkeys/start', { body: {} }))
    const startSetCookie = startRes.headers.get('Set-Cookie')
    assert(startSetCookie.startsWith('passkey_challenge='))
    assert(!startSetCookie.includes('session='))
    const challengeId = startSetCookie.match(/passkey_challenge=([^;]+)/)[1]
    const startOpts = await startRes.json()

    // Malformed JSON returns 400
    const badJsonVerify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', { cookie: `passkey_challenge=${challengeId}`, rawBody: '{bad' }),
    )
    assert.strictEqual(badJsonVerify.status, 400)

    // Spoofed userHandle (Alice's credential claiming user-bob) fails with 401
    const spoofRes = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `passkey_challenge=${challengeId}`,
        body: {
          credential: await aliceAuth.buildAuthenticationCredential(startOpts.challenge, 'user-bob', 3, startOpts.rpId),
        },
      }),
    )
    assert.strictEqual(spoofRes.status, 401)
    assert.strictEqual(spoofRes.headers.get('Set-Cookie'), null, 'failed verify() must not set cookies')

    // Negative verify() cases: missing challenge, expired challenge, omitted/invalid userHandle, unknown credential.id
    const noChallengeVerify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        body: {
          credential: await aliceAuth.buildAuthenticationCredential(
            startOpts.challenge,
            'user-alice',
            3,
            startOpts.rpId,
          ),
        },
      }),
    )
    assert.strictEqual(noChallengeVerify.status, 401)
    assert.strictEqual((await noChallengeVerify.json()).error.message, 'Authentication challenge expired or missing')

    const expiredChallengeVerify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: 'passkey_challenge=expired-or-unknown-id',
        body: {
          credential: await aliceAuth.buildAuthenticationCredential(
            startOpts.challenge,
            'user-alice',
            3,
            startOpts.rpId,
          ),
        },
      }),
    )
    assert.strictEqual(expiredChallengeVerify.status, 401)
    assert.strictEqual(
      (await expiredChallengeVerify.json()).error.message,
      'Authentication challenge expired or missing',
    )

    const noUserHandleVerify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `passkey_challenge=${challengeId}`,
        body: { credential: { id: aliceAuth.credentialId, response: {} } },
      }),
    )
    assert.strictEqual(noUserHandleVerify.status, 401)

    const badB64Verify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `passkey_challenge=${challengeId}`,
        body: { credential: { id: aliceAuth.credentialId, response: { userHandle: 'not valid base64url!!!' } } },
      }),
    )
    assert.strictEqual(badB64Verify.status, 401)

    const unknownCredVerify = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `passkey_challenge=${challengeId}`,
        body: {
          credential: {
            id: 'unknown-cred-id',
            response: { userHandle: isoBase64URL.fromUTF8String('user-alice') },
          },
        },
      }),
    )
    assert.strictEqual(unknownCredVerify.status, 401)

    // Legitimate verify() for user-alice succeeds, deletes challenge, clears passkey_challenge, and rotates existing session
    const priorSessionId = 'prior-sess-before-passkey'
    await kv.put(`session-${priorSessionId}`, JSON.stringify({ id: priorSessionId, userId: 'old-user' }))
    const legitCredential = await aliceAuth.buildAuthenticationCredential(
      startOpts.challenge,
      'user-alice',
      4,
      startOpts.rpId,
    )
    const legitRes = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `session=${priorSessionId}; passkey_challenge=${challengeId}`,
        body: { credential: legitCredential },
      }),
    )
    assert.strictEqual(legitRes.status, 200)
    assert.deepStrictEqual(await legitRes.json(), { verified: true })
    const setCookies = legitRes.headers.getSetCookie()
    const sessionCookie = setCookies.find((c) => c.startsWith('session='))
    const clearedChallengeCookie = setCookies.find((c) => c.startsWith('passkey_challenge='))
    assert(
      sessionCookie &&
        sessionCookie.includes('HttpOnly') &&
        sessionCookie.includes('Secure') &&
        sessionCookie.includes('SameSite=Lax'),
      'verify() should set rotated HttpOnly, Secure, SameSite=Lax session cookie',
    )
    assert(
      clearedChallengeCookie &&
        clearedChallengeCookie.includes('Max-Age=0') &&
        clearedChallengeCookie.includes('HttpOnly'),
      'verify() should clear passkey_challenge cookie with Max-Age=0',
    )
    const newSid = sessionCookie.match(/session=([^;]+)/)[1]
    assert.notStrictEqual(newSid, priorSessionId)
    assert.strictEqual(await kv.get(`session-${priorSessionId}`), null, 'prior session should be deleted on rotation')
    assert.strictEqual(
      await kv.get(`auth-challenge-${challengeId}`),
      null,
      'auth challenge should be deleted after use',
    )
    const signedInSession = JSON.parse(await kv.get(`session-${newSid}`))
    assert.strictEqual(signedInSession.userId, 'user-alice')
    assert.strictEqual(signedInSession.email, 'alice@test.io')

    // Replaying the same verified assertion after challenge deletion must fail with 401
    const replayOldCookie = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `passkey_challenge=${challengeId}`,
        body: { credential: legitCredential },
      }),
    )
    assert.strictEqual(replayOldCookie.status, 401)
    const replayNewCookie = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `session=${newSid}`,
        body: { credential: legitCredential },
      }),
    )
    assert.strictEqual(replayNewCookie.status, 401)

    console.log(
      '✔ Security Test 4 passed: verify() enforces credential ownership, consumes challenge, and rotates session',
    )
  }

  // 5. Middleware-populated c.data.user without session cookie works for new() and create()
  {
    const cNew = makeReq('/auth/passkeys/new', { body: {} })
    cNew.data.user = { id: 'user-mw', email: 'mw@test.io' }
    const mwNewRes = await passkeys.new(cNew)
    assert.strictEqual(mwNewRes.status, 200)
    const mwOpts = await mwNewRes.json()
    assert.strictEqual(isoBase64URL.toUTF8String(mwOpts.user.id), 'user-mw')

    const mwAuth = await createVirtualAuthenticator()
    const cCreate = makeReq('/auth/passkeys/create', {
      body: {
        userId: 'user-mw',
        credential: await mwAuth.buildRegistrationCredential(mwOpts.challenge, mwOpts.rp.id),
      },
    })
    cCreate.data.user = { id: 'user-mw', email: 'mw@test.io' }
    const mwCreateRes = await passkeys.create(cCreate)
    assert.strictEqual(mwCreateRes.status, 200)
    assert.deepStrictEqual(await mwCreateRes.json(), { verified: true })

    // Numeric userId (e.g. integer DB primary key) works for new() and create() without crossing partial session email
    await kv.put('session-stale-email-only', JSON.stringify({ id: 'stale-email-only', email: 'wrong@stale.io' }))
    const cNumNew = makeReq('/auth/passkeys/new', { cookie: 'session=stale-email-only', body: {} })
    cNumNew.data.user = { id: 42, email: 'num42@test.io' }
    const numNewRes = await passkeys.new(cNumNew)
    assert.strictEqual(numNewRes.status, 200)
    const numOpts = await numNewRes.json()
    assert.strictEqual(isoBase64URL.toUTF8String(numOpts.user.id), '42')
    assert.strictEqual(numOpts.user.name, 'num42@test.io')

    const numAuth = await createVirtualAuthenticator()
    const cNumCreate = makeReq('/auth/passkeys/create', {
      cookie: 'session=stale-email-only',
      body: {
        userId: 42,
        credential: await numAuth.buildRegistrationCredential(numOpts.challenge, numOpts.rp.id),
      },
    })
    cNumCreate.data.user = { id: 42, email: 'num42@test.io' }
    const numCreateRes = await passkeys.create(cNumCreate)
    assert.strictEqual(numCreateRes.status, 200)
    assert.deepStrictEqual(await numCreateRes.json(), { verified: true })
    const storedNumUser = JSON.parse(await kv.get('users-42'))
    assert.strictEqual(storedNumUser.email, 'num42@test.io')

    // verify() preserves fallback email from existing session with numeric userId when users-42 lacks email
    delete storedNumUser.email
    await kv.put('users-42', JSON.stringify(storedNumUser))
    await kv.put('session-num-fallback', JSON.stringify({ id: 'num-fallback', userId: 42, email: 'num42@test.io' }))
    const numStartRes = await passkeys.start(makeReq('/auth/passkeys/start', { body: {} }))
    const numStartOpts = await numStartRes.json()
    const numChalId = numStartRes.headers.get('Set-Cookie').match(/passkey_challenge=([^;]+)/)[1]
    const numVerifyRes = await passkeys.verify(
      makeReq('/auth/passkeys/verify', {
        cookie: `session=num-fallback; passkey_challenge=${numChalId}`,
        body: {
          credential: await numAuth.buildAuthenticationCredential(numStartOpts.challenge, '42', 2, numStartOpts.rpId),
        },
      }),
    )
    assert.strictEqual(numVerifyRes.status, 200)
    const numSessionCookie = numVerifyRes.headers.getSetCookie().find((c) => c.startsWith('session='))
    const numNewSid = numSessionCookie.match(/session=([^;]+)/)[1]
    const numNewSession = JSON.parse(await kv.get(`session-${numNewSid}`))
    assert.strictEqual(numNewSession.userId, '42')
    assert.strictEqual(
      numNewSession.email,
      'num42@test.io',
      'verify() should preserve email from numeric existingSession.userId fallback',
    )

    console.log('✔ Security Test 5 passed: new(), create(), and verify() work with c.data.user and numeric userId')
  }

  // 6. All Passkeys handlers enforce allowed HTTP methods with 405 + Allow header and zero KV mutations
  {
    const methodKv = new MockKV()
    await methodKv.put(
      'session-method-sess',
      JSON.stringify({ id: 'method-sess', userId: 'user-method', email: 'method@test.io' }),
    )
    await methodKv.put(
      'email-token-valid-tok',
      JSON.stringify({ token: 'valid-tok', email: 'method@test.io', userId: 'user-method' }),
    )
    await methodKv.put('passkeys-pk-del-1', JSON.stringify({ id: 'pk-del-1', webAuthnUserID: 'user-method' }))
    await methodKv.put('passkeys-pk-del-2', JSON.stringify({ id: 'pk-del-2', webAuthnUserID: 'user-method' }))
    await methodKv.put(
      'users-user-method',
      JSON.stringify({
        id: 'user-method',
        email: 'method@test.io',
        passkeys: [{ id: 'pk-del-1' }, { id: 'pk-del-2' }],
      }),
    )

    const methodPasskeys = new Passkeys({
      baseURL: 'http://localhost:8788/auth',
      appName: 'Test App',
      kv: methodKv,
    })

    const handlerCases = [
      {
        name: 'emailStart',
        path: '/auth/email/start',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH'],
      },
      {
        name: 'emailVerify',
        path: '/auth/email/verify?token=valid-tok',
        allow: 'GET',
        disallowed: ['POST', 'HEAD', 'PUT', 'DELETE', 'PATCH'],
      },
      {
        name: 'new',
        path: '/auth/passkeys/new',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE'],
      },
      {
        name: 'create',
        path: '/auth/passkeys/create',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE'],
      },
      {
        name: 'start',
        path: '/auth/passkeys/start',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE'],
      },
      {
        name: 'verify',
        path: '/auth/passkeys/verify',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE'],
      },
      {
        name: 'check',
        path: '/auth/passkeys/check',
        allow: 'GET, POST',
        disallowed: ['HEAD', 'PUT', 'DELETE', 'PATCH'],
      },
      {
        name: 'list',
        path: '/auth/passkeys/list',
        allow: 'GET',
        disallowed: ['POST', 'HEAD', 'PUT', 'DELETE'],
      },
      {
        name: 'delete',
        path: '/auth/passkeys/delete?id=pk-del-1',
        allow: 'POST, DELETE',
        disallowed: ['GET', 'HEAD', 'PUT', 'PATCH'],
      },
      {
        name: 'remove',
        path: '/auth/passkeys/remove?id=pk-del-1',
        allow: 'POST, DELETE',
        disallowed: ['GET', 'HEAD', 'PUT', 'PATCH'],
      },
      {
        name: 'signout',
        path: '/auth/signout',
        allow: 'POST',
        disallowed: ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH'],
      },
    ]

    for (const { name, path, allow, disallowed } of handlerCases) {
      for (const method of disallowed) {
        const getsBefore = methodKv.gets
        const putsBefore = methodKv.puts
        const deletesBefore = methodKv.deletes
        const res = await methodPasskeys[name](makeReq(path, { method, cookie: 'session=method-sess' }))
        assert.strictEqual(res.status, 405, `${name}() should reject ${method} with 405`)
        assert.strictEqual(res.headers.get('Allow'), allow, `${name}() 405 should set Allow: ${allow}`)
        assert.deepStrictEqual(await res.json(), { error: { message: 'Method not allowed' } })
        assert.strictEqual(methodKv.gets, getsBefore, `${name}() rejected ${method} must not read KV`)
        assert.strictEqual(methodKv.puts, putsBefore, `${name}() rejected ${method} must not write KV`)
        assert.strictEqual(methodKv.deletes, deletesBefore, `${name}() rejected ${method} must not delete KV`)
      }
    }

    // Valid token, passkeys, and session remain intact after all rejected method probes
    assert(await methodKv.get('email-token-valid-tok'), 'HEAD/POST on emailVerify must not consume email token')
    assert(await methodKv.get('passkeys-pk-del-1'), 'GET on delete/remove must not delete passkey')
    assert(await methodKv.get('session-method-sess'), 'GET on signout must not revoke session')

    // Allowed methods continue to work across multi-method and GET handlers
    const checkGet = await methodPasskeys.check(
      makeReq('/auth/passkeys/check', { method: 'GET', cookie: 'session=method-sess' }),
    )
    assert.strictEqual(checkGet.status, 200)
    assert.strictEqual((await checkGet.json()).numPasskeys, 2)

    const checkPost = await methodPasskeys.check(
      makeReq('/auth/passkeys/check', { method: 'POST', cookie: 'session=method-sess', body: {} }),
    )
    assert.strictEqual(checkPost.status, 200)
    assert.strictEqual((await checkPost.json()).numPasskeys, 2)

    const listGet = await methodPasskeys.list(
      makeReq('/auth/passkeys/list', { method: 'GET', cookie: 'session=method-sess' }),
    )
    assert.strictEqual(listGet.status, 200)
    assert.strictEqual((await listGet.json()).passkeys.length, 2)

    const delDelete = await methodPasskeys.delete(
      makeReq('/auth/passkeys/delete?id=pk-del-1', { method: 'DELETE', cookie: 'session=method-sess' }),
    )
    assert.strictEqual(delDelete.status, 200)
    assert.strictEqual(await methodKv.get('passkeys-pk-del-1'), null)

    const removePost = await methodPasskeys.remove(
      makeReq('/auth/passkeys/remove', { method: 'POST', cookie: 'session=method-sess', body: { id: 'pk-del-2' } }),
    )
    assert.strictEqual(removePost.status, 200)
    assert.strictEqual(await methodKv.get('passkeys-pk-del-2'), null)

    // Backwards compatibility: synthetic mock request omitting .method is allowed
    const syntheticCheck = await methodPasskeys.check({
      request: {
        url: 'http://localhost:8788/auth/passkeys/check',
        headers: new Headers({ cookie: 'session=method-sess' }),
      },
      data: {},
      env: {},
    })
    assert.strictEqual(syntheticCheck.status, 200)

    console.log(
      '✔ Security Test 6 passed: all handlers enforce HTTP methods with 405, Allow header, and zero KV writes',
    )
  }

  // 7. emailStart() rejects invalid JSON, non-object/array bodies, and missing/non-string email with 400 and zero KV writes
  {
    const emailKv = new MockKV()
    const emailPasskeys = new Passkeys({
      baseURL: 'http://localhost:8788/auth',
      appName: 'Test App',
      kv: emailKv,
    })

    const badJsonPayloads = [
      { label: 'malformed JSON', opts: { rawBody: '{invalid' } },
      { label: 'empty body', opts: { rawBody: '' } },
      { label: 'null JSON', opts: { rawBody: 'null' } },
      { label: 'array JSON', opts: { rawBody: '["a@test.io"]' } },
      { label: 'string JSON', opts: { rawBody: '"a@test.io"' } },
      { label: 'number JSON', opts: { rawBody: '42' } },
      { label: 'boolean JSON', opts: { rawBody: 'true' } },
    ]

    for (const { label, opts } of badJsonPayloads) {
      const putsBefore = emailKv.puts
      const res = await emailPasskeys.emailStart(makeReq('/auth/email/start', { method: 'POST', ...opts }))
      assert.strictEqual(res.status, 400, `emailStart(${label}) should return 400`)
      assert.deepStrictEqual(await res.json(), { error: { message: 'Invalid JSON body' } })
      assert.strictEqual(emailKv.puts, putsBefore, `emailStart(${label}) must not write KV`)
    }

    const badEmailPayloads = [
      { label: 'missing email', body: {} },
      { label: 'empty email', body: { email: '' } },
      { label: 'whitespace email', body: { email: '   ' } },
      { label: 'numeric email', body: { email: 12345 } },
      { label: 'null email', body: { email: null } },
      { label: 'array email', body: { email: ['a@test.io'] } },
      { label: 'object email', body: { email: { address: 'a@test.io' } } },
    ]

    for (const { label, body } of badEmailPayloads) {
      const putsBefore = emailKv.puts
      const res = await emailPasskeys.emailStart(makeReq('/auth/email/start', { method: 'POST', body }))
      assert.strictEqual(res.status, 400, `emailStart(${label}) should return 400`)
      assert.deepStrictEqual(await res.json(), { error: { message: 'Email is required' } })
      assert.strictEqual(emailKv.puts, putsBefore, `emailStart(${label}) must not write KV`)
    }

    // Valid email still succeeds and normalizes casing/whitespace
    const okRes = await emailPasskeys.emailStart(
      makeReq('/auth/email/start', { method: 'POST', body: { email: '  Valid.User@Example.COM  ' } }),
    )
    assert.strictEqual(okRes.status, 200)
    const okBody = await okRes.json()
    const token = new URL(okBody.link).searchParams.get('token')
    const stored = JSON.parse(await emailKv.get(`email-token-${token}`))
    assert.strictEqual(stored.email, 'valid.user@example.com')

    console.log('✔ Security Test 7 passed: emailStart() rejects invalid JSON and missing/invalid email with 400')
  }

  // 8. emailVerify() rejects missing/blank ?token= with 400 before querying KV
  {
    const verifyKv = new MockKV()
    const verifyPasskeys = new Passkeys({
      baseURL: 'http://localhost:8788/auth',
      appName: 'Test App',
      kv: verifyKv,
    })

    for (const path of ['/auth/email/verify', '/auth/email/verify?token=', '/auth/email/verify?token=%20%20']) {
      const getsBefore = verifyKv.gets
      const putsBefore = verifyKv.puts
      const deletesBefore = verifyKv.deletes
      const res = await verifyPasskeys.emailVerify(makeReq(path, { method: 'GET' }))
      assert.strictEqual(res.status, 400, `emailVerify(${path}) should return 400`)
      assert.deepStrictEqual(await res.json(), { error: { message: 'Verification token is required' } })
      assert.strictEqual(verifyKv.gets, getsBefore, `emailVerify(${path}) must not query KV`)
      assert.strictEqual(verifyKv.puts, putsBefore, `emailVerify(${path}) must not write KV`)
      assert.strictEqual(verifyKv.deletes, deletesBefore, `emailVerify(${path}) must not delete KV`)
    }

    console.log('✔ Security Test 8 passed: emailVerify() rejects missing/blank token with 400 before querying KV')
  }

  // 9. signout() deletes KV session, sets Cache-Control: private, no-store, clears HttpOnly cookies, and is wired in demo route
  {
    const signoutKv = new MockKV()
    const logged = []
    await signoutKv.put(
      'session-active-sess',
      JSON.stringify({ id: 'active-sess', userId: 'user-signout', email: 'signout@test.io' }),
    )
    const signoutPasskeys = new Passkeys({
      baseURL: 'http://localhost:8788/auth',
      appName: 'Test App',
      kv: signoutKv,
      logger: { log: (...args) => logged.push(args) },
    })

    // POST /auth/signout revokes KV session and emits HttpOnly, Secure, SameSite=Lax clearing cookies
    const res = await signoutPasskeys.signout(
      makeReq('/auth/signout', { method: 'POST', cookie: 'session=active-sess; passkey_challenge=chal-1' }),
    )
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(await res.json(), { ok: true })
    assert.strictEqual(res.headers.get('Cache-Control'), 'private, no-store')
    assert.strictEqual(await signoutKv.get('session-active-sess'), null, 'signout() should delete session from KV')

    const setCookies = res.headers.getSetCookie()
    const clearedSession = setCookies.find((c) => c.startsWith('session=;'))
    const clearedChallenge = setCookies.find((c) => c.startsWith('passkey_challenge=;'))
    assert(
      clearedSession &&
        clearedSession.includes('Max-Age=0') &&
        clearedSession.includes('HttpOnly') &&
        clearedSession.includes('Secure') &&
        clearedSession.includes('SameSite=Lax'),
      'signout() should clear session cookie with Max-Age=0, HttpOnly, Secure, SameSite=Lax',
    )
    assert(
      clearedChallenge &&
        clearedChallenge.includes('Max-Age=0') &&
        clearedChallenge.includes('HttpOnly') &&
        clearedChallenge.includes('Secure') &&
        clearedChallenge.includes('SameSite=Lax'),
      'signout() should clear passkey_challenge cookie with Max-Age=0, HttpOnly, Secure, SameSite=Lax',
    )

    // POST /auth/signout without session cookie still succeeds idempotently without KV delete
    const deletesBefore = signoutKv.deletes
    const anonRes = await signoutPasskeys.signout(makeReq('/auth/signout', { method: 'POST' }))
    assert.strictEqual(anonRes.status, 200)
    assert.deepStrictEqual(await anonRes.json(), { ok: true })
    assert.strictEqual(signoutKv.deletes, deletesBefore, 'signout() without cookie should not call kv.delete')
    assert(
      anonRes.headers.getSetCookie().some((c) => c.startsWith('session=;') && c.includes('HttpOnly')),
      'anonymous signout() should still emit HttpOnly clearing session cookie',
    )

    // KV delete failure logs error and still clears cookies
    const failingKv = new MockKV()
    failingKv.delete = async () => {
      throw new Error('kv unavailable')
    }
    const failingPasskeys = new Passkeys({
      baseURL: 'http://localhost:8788/auth',
      appName: 'Test App',
      kv: failingKv,
      logger: { log: (...args) => logged.push(args) },
    })
    const failDelRes = await failingPasskeys.signout(
      makeReq('/auth/signout', { method: 'POST', cookie: 'session=err-sess' }),
    )
    assert.strictEqual(failDelRes.status, 200)
    assert(logged.some((args) => String(args[0]).includes('Failed to delete session')))

    // Demo catchall route functions/v2/auth/[[catchall]].js wires POST /v2/auth/signout and rejects GET
    const { onRequest: catchallOnRequest } = await import('../functions/v2/auth/[[catchall]].js')
    const routeKv = new MockKV()
    await routeKv.put('session-route-sess', JSON.stringify({ id: 'route-sess', userId: 'u-route' }))
    const routeGet = await catchallOnRequest({
      params: { catchall: ['signout'] },
      request: new Request('http://localhost:8788/v2/auth/signout', {
        method: 'GET',
        headers: { cookie: 'session=route-sess' },
      }),
      env: { KV: routeKv },
      data: {},
    })
    assert.strictEqual(routeGet.status, 405, 'demo route should reject GET /v2/auth/signout with 405')
    assert(await routeKv.get('session-route-sess'), 'GET /v2/auth/signout must not delete session')

    const routePost = await catchallOnRequest({
      params: { catchall: ['signout'] },
      request: new Request('http://localhost:8788/v2/auth/signout', {
        method: 'POST',
        headers: { cookie: 'session=route-sess' },
      }),
      env: { KV: routeKv },
      data: {},
    })
    assert.strictEqual(routePost.status, 200, 'demo route should handle POST /v2/auth/signout')
    assert.deepStrictEqual(await routePost.json(), { ok: true })
    assert.strictEqual(await routeKv.get('session-route-sess'), null, 'POST /v2/auth/signout should revoke KV session')
    assert(
      routePost.headers.getSetCookie().some((c) => c.startsWith('session=;') && c.includes('HttpOnly')),
      'POST /v2/auth/signout should emit HttpOnly clearing cookie',
    )

    console.log('✔ Security Test 9 passed: signout() revokes KV session, clears HttpOnly cookies, and is wired in demo')
  }

  console.log('\nAll passkey security tests passed successfully!')
}

runSecurityTests().catch((err) => {
  console.error('Security test failed:', err)
  process.exit(1)
})
