import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, test } from 'node:test'
import { createAuthHttpHandler } from '../../server/auth-http.js'
import { createAuthHandlers } from '../src/auth-handlers.js'

// Emulator-only fixtures. Outbound delivery is intercepted; no real email is sent.
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error('Run this test through Firebase emulators:exec.')
process.env.OTP_HMAC_KEY = 'emulator-only-hmac-secret-at-least-32-characters'
process.env.RESEND_API_KEY = 'emulator-only-placeholder'
process.env.FIREBASE_WEB_API_KEY = 'emulator-only-placeholder'
process.env.AUTH_EMAIL_FROM = 'SkillSwap <test@example.com>'
process.env.APP_URL = 'http://localhost:4178'
const originalFetch = globalThis.fetch
const emails = []
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input))
  if (url.hostname === 'api.resend.com') {
    emails.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ id: 'test-email' }), { status: 200 })
  }
  if (url.hostname === 'identitytoolkit.googleapis.com') {
    return originalFetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com${url.pathname}${url.search}`, init)
  }
  return originalFetch(input, init)
}
const { getRegistrationChallenge, startEmailAuth, resendEmailAuthCode, verifyEmailAuthCode, requestPasswordReset } = await import('../src/index.js')
const { getFirestore } = await import('firebase-admin/firestore')
const { getAuth } = await import('firebase-admin/auth')
const { getApps, deleteApp } = await import('firebase-admin/app')
const requireVercelDependency = createRequire(new URL('../../package.json', import.meta.url))
const vercelAdmin = requireVercelDependency('firebase-admin/app')
const vercelApp = vercelAdmin.initializeApp({ projectId: 'demo-skillswap-auth' }, 'vercel-auth-test')
const vercelDb = requireVercelDependency('firebase-admin/firestore').getFirestore(vercelApp)
const vercelAuth = requireVercelDependency('firebase-admin/auth').getAuth(vercelApp)
const request = data => ({ data, app: { appId: 'fixture-app' }, rawRequest: { ip: '127.0.0.2', socket: { remoteAddress: '127.0.0.2' } } })
const latestCode = () => emails.at(-1).text.match(/code is: (\d{6})/)[1]
const latestLink = () => new URL(emails.at(-1).text.match(/Confirm your email: (\S+)/)[1])
const passwordForRegistration = 'Safe-test-passphrase1!'
const answerFor = ({ id, left, right }) => ({ id, answer: String(left + right) })

test('Google credentials request a code for the verified account and only the code issues an app session', async () => {
  const { initializeApp, deleteApp } = await import('firebase/app')
  const { getAuth: clientAuth, connectAuthEmulator, GoogleAuthProvider, signInWithCredential } = await import('firebase/auth')
  const app = initializeApp({ apiKey: 'emulator-only', projectId: 'demo-skillswap-auth' }, 'google-code-test')
  try {
    const auth = clientAuth(app)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true })
    const email = `google-${Date.now()}@example.com`
    const now = Math.floor(Date.now() / 1000)
    const payload = { sub: `google-user-${Date.now()}`, email, email_verified: true,
      name: 'Google Member', iss: 'https://accounts.google.com', aud: 'emulator-only', iat: now, exp: now + 3600 }
    const googleToken = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.`
    const result = await signInWithCredential(auth, GoogleAuthProvider.credential(googleToken))
    const idToken = await result.user.getIdToken()
    assert.equal((await result.user.getIdTokenResult()).claims.email_otp, undefined)
    const handlers = createAuthHandlers({
      db: getFirestore(), adminAuth: getAuth(), otpSecret: process.env.OTP_HMAC_KEY,
      resendKey: process.env.RESEND_API_KEY, firebaseWebKey: process.env.FIREBASE_WEB_API_KEY,
      emailFrom: process.env.AUTH_EMAIL_FROM,
    })
    await assert.rejects(handlers.startGoogleEmailAuth(request({ idToken: 'invalid-token' })))
    await assert.rejects(handlers.startGoogleEmailAuth({ ...request({ idToken }), app: undefined }), { code: 'permission-denied' })
    const challenge = await handlers.startGoogleEmailAuth(request({ idToken, email: 'other-person@example.com' }))
    assert.equal(challenge.email, email)
    assert.equal(challenge.customToken, undefined)
    assert.deepEqual(emails.at(-1).to, [email])
    await assert.rejects(handlers.verifyEmailAuthCode(request({ challengeId: challenge.challengeId, code: latestCode() === '999999' ? '999998' : '999999' })))
    const verified = await handlers.verifyEmailAuthCode(request({ challengeId: challenge.challengeId, code: latestCode() }))
    assert.ok(verified.customToken)
    await assert.rejects(handlers.verifyEmailAuthCode(request({ challengeId: challenge.challengeId, code: latestCode() })))
    const { signInWithCustomToken } = await import('firebase/auth')
    const session = await signInWithCustomToken(auth, verified.customToken)
    const claims = await session.user.getIdTokenResult()
    assert.equal(claims.signInProvider, 'custom')
    assert.equal(claims.claims.email_otp, true)
    const deliveryCount = emails.length
    await assert.rejects(handlers.startGoogleEmailAuth(request({ idToken: await session.user.getIdToken() })))
    assert.equal(emails.length, deliveryCount)
  } finally { await deleteApp(app) }
})

test('Vercel HTTP routes send and verify codes using the shared Firebase backend', async () => {
  const api = createAuthHttpHandler(() => ({ handlers: createAuthHandlers({
    db: vercelDb, adminAuth: vercelAuth, otpSecret: process.env.OTP_HMAC_KEY,
    resendKey: process.env.RESEND_API_KEY, firebaseWebKey: process.env.FIREBASE_WEB_API_KEY,
    emailFrom: process.env.AUTH_EMAIL_FROM,
    verifyRegistrationApp: async token => token === 'emulator-attestation',
  }) }))
  async function post(action, body, headers) {
    const response = {
      setHeader() {},
      status(code) { this.statusCode = code; return this },
      json(data) { this.body = data; return this },
    }
    await api({
      method: 'POST', query: { action }, body, socket: { remoteAddress: '127.0.0.3' },
      headers: { host: 'skillswap.example', origin: 'https://skillswap.example', 'content-type': 'application/json', ...headers },
    }, response)
    return response
  }
  const email = `vercel-${Date.now()}@example.com`
  const registration = { purpose: 'register', email, name: 'Vercel Member', password: passwordForRegistration, role: 'admin' }
  const appCheck = { 'x-firebase-appcheck': 'emulator-attestation' }
  assert.equal((await post('startEmailAuth', registration)).statusCode, 403)
  await assert.rejects(getAuth().getUserByEmail(email), { code: 'auth/user-not-found' })
  assert.equal((await post('getRegistrationChallenge', {})).statusCode, 403)
  const getQuestion = async () => {
    const result = await post('getRegistrationChallenge', {}, appCheck)
    assert.equal(result.statusCode, 200)
    return result.body.data
  }
  const wrong = await getQuestion()
  assert.equal((await post('startEmailAuth', { ...registration, math: { id: wrong.id, answer: '0' } }, appCheck)).statusCode, 409)
  assert.equal((await post('startEmailAuth', { ...registration, math: answerFor(wrong) }, appCheck)).statusCode, 409)
  const question = await getQuestion()
  const math = answerFor(question)
  assert.equal((await post('startEmailAuth', { ...registration, math, password: 'safe-test-passphrase' }, appCheck)).statusCode, 400)
  const start = await post('startEmailAuth', { ...registration, math }, appCheck)
  assert.equal(start.statusCode, 200)
  assert.equal(start.body.data.customToken, undefined)
  const otherEmail = `replay-${email}`
  assert.equal((await post('startEmailAuth', { ...registration, email: otherEmail, math }, appCheck)).statusCode, 409)
  await assert.rejects(getAuth().getUserByEmail(otherEmail), { code: 'auth/user-not-found' })
  const expired = await getQuestion()
  await getFirestore().collection('authChallenges').doc(`signup-${expired.id}`).update({ expiresAt: Date.now() - 1 })
  assert.equal((await post('startEmailAuth', { ...registration, email: otherEmail, math: answerFor(expired) }, appCheck)).statusCode, 409)
  const challengeId = start.body.data.challengeId
  const originalProof = new URLSearchParams(latestLink().hash.slice(1))
  assert.equal(originalProof.get('challenge'), challengeId)
  const challenge = getFirestore().collection('authChallenges').doc(challengeId)
  await challenge.update({ resendAfter: Date.now() - 1 })
  assert.equal((await post('resendEmailAuthCode', { challengeId })).statusCode, 200)
  const proof = { challengeId, linkToken: new URLSearchParams(latestLink().hash.slice(1)).get('token') }
  assert.equal((await post('verifyEmailAuthCode', { challengeId, linkToken: originalProof.get('token') })).statusCode, 400)
  const { expiresAt } = (await challenge.get()).data()
  await challenge.update({ expiresAt: Date.now() - 1 })
  assert.equal((await post('verifyEmailAuthCode', proof)).statusCode, 400)
  await challenge.update({ expiresAt })
  const verified = await post('verifyEmailAuthCode', proof)
  assert.equal(verified.statusCode, 200)
  assert.ok(verified.body.data.customToken)
  const replay = await post('verifyEmailAuthCode', { challengeId: start.body.data.challengeId, code: latestCode() })
  assert.equal(replay.statusCode, 400)
  assert.equal((await post('verifyEmailAuthCode', proof)).statusCode, 400)
  const { initializeApp, deleteApp } = await import('firebase/app')
  const { getAuth: clientAuth, connectAuthEmulator, signInWithCustomToken } = await import('firebase/auth')
  const app = initializeApp({ apiKey: 'emulator-only' }, 'logout-test')
  try {
    const auth = clientAuth(app)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true })
    const { user } = await signInWithCustomToken(auth, verified.body.data.customToken)
    assert.equal(user.emailVerified, true)
    const profile = (await getFirestore().collection('users').doc(user.uid).get()).data()
    assert.equal(profile.role, 'member')
    assert.equal(profile.email, email)
    const { claims, token } = await user.getIdTokenResult()
    const session = getFirestore().collection('authSessions').doc(claims.session_id)
    assert.equal((await session.get()).data().uid, user.uid)
    const { createBookingHttp } = await import('../../server/booking-http.js')
    const bookings = createBookingHttp(() => ({ db: getFirestore(), adminAuth: getAuth(), bookings: { list: () => [] } }), 'sessions')
    const authorization = `Bearer ${token}`
    async function list(headers) {
      const response = { setHeader() {}, status(code) { this.statusCode = code; return this }, json() { return this } }
      await bookings({ method: 'POST', query: { action: 'list' }, body: {},
        headers: { host: 'skillswap.example', origin: 'https://skillswap.example', 'content-type': 'application/json', ...headers } }, response)
      return response.statusCode
    }
    assert.equal(await list({}), 401)
    assert.equal(await list({ authorization }), 200)
    const anotherApp = initializeApp({ apiKey: 'emulator-only' }, 'other-session-test')
    try {
      const anotherAuth = clientAuth(anotherApp)
      connectAuthEmulator(anotherAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true })
      const sessionId = 'other-session'.padEnd(43, '_')
      const expiresAt = new Date(Date.now() + 60_000)
      const sessions = getFirestore().collection('authSessions')
      await sessions.doc(sessionId).create({ uid: user.uid, expiresAt })
      const unrelated = sessions.doc('different-account-session')
      await unrelated.create({ uid: 'different-account', expiresAt })
      const anotherToken = await getAuth().createCustomToken(user.uid, { email_otp: true, otp_verified_at: claims.otp_verified_at, session_id: sessionId })
      const another = await signInWithCustomToken(anotherAuth, anotherToken)
      const otherHeaders = { authorization: `Bearer ${await another.user.getIdToken()}` }
      assert.equal(await list(otherHeaders), 200)
      assert.equal((await post('endOtherSessions', {})).statusCode, 401)
      const ended = await post('endOtherSessions', { uid: 'different-account' }, { authorization })
      assert.equal(ended.statusCode, 200)
      assert.deepEqual(ended.body.data, { revoked: 1 })
      assert.equal(await list(otherHeaders), 401)
      assert.equal((await post('endOtherSessions', {}, otherHeaders)).statusCode, 401)
      assert.equal(await list({ authorization }), 200)
      assert.equal((await unrelated.get()).exists, true)
      await unrelated.delete()
    } finally { await deleteApp(anotherApp) }
    assert.equal((await post('endSession', {}, { authorization })).statusCode, 200)
    assert.equal((await session.get()).exists, false)
    assert.equal(await list({ authorization }), 401)
  } finally { await deleteApp(app) }
})

test('password reset returns the same result and Firebase accepts its action code just once', async () => {
  const email = `reset-${Date.now()}@example.com`
  await getAuth().createUser({ email, password: 'old-test-passphrase' })
  const known = await requestPasswordReset.run(request({ email }))
  const unknown = await requestPasswordReset.run(request({ email: `unknown-${email}` }))
  assert.deepEqual(known, { accepted: true })
  assert.deepEqual(unknown, known)

  const emulator = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
  const response = await fetch(`${emulator}/emulator/v1/projects/demo-skillswap-auth/oobCodes`)
  const { oobCodes } = await response.json()
  const code = oobCodes.find(item => item.email === email && item.requestType === 'PASSWORD_RESET').oobCode
  const { initializeApp, deleteApp } = await import('firebase/app')
  const { getAuth: clientAuth, connectAuthEmulator, confirmPasswordReset, signInWithEmailAndPassword, verifyPasswordResetCode } = await import('firebase/auth')
  const app = initializeApp({ apiKey: 'emulator-only' }, 'password-reset')
  try {
    const auth = clientAuth(app)
    connectAuthEmulator(auth, emulator, { disableWarnings: true })
    assert.equal(await verifyPasswordResetCode(auth, code), email)
    await confirmPasswordReset(auth, code, 'new-test-passphrase')
    await assert.rejects(confirmPasswordReset(auth, code, 'another-test-passphrase'))
    await assert.rejects(signInWithEmailAndPassword(auth, email, 'old-test-passphrase'))
    assert.equal((await signInWithEmailAndPassword(auth, email, 'new-test-passphrase')).user.email, email)
  } finally { await deleteApp(app) }
  await requestPasswordReset.run(request({ email }))
  await requestPasswordReset.run(request({ email }))
  await assert.rejects(requestPasswordReset.run(request({ email })), { code: 'resource-exhausted' })
})

test('registration and password sign-in enforce server-side attempt limits', async () => {
  const adminAuth = getAuth()
  const handlers = createAuthHandlers({
    db: getFirestore(), adminAuth, otpSecret: process.env.OTP_HMAC_KEY, resendKey: process.env.RESEND_API_KEY,
    firebaseWebKey: process.env.FIREBASE_WEB_API_KEY, emailFrom: process.env.AUTH_EMAIL_FROM,
  })
  const email = `limit-${Date.now()}@example.com`
  const password = passwordForRegistration
  const registration = { data: { purpose: 'register', email, password, name: 'Test Member' }, rawRequest: { ip: '127.0.0.10' } }
  for (let attempt = 0; attempt < 20; attempt++) {
    await assert.rejects(handlers.startEmailAuth(registration), { code: 'permission-denied' })
  }
  await assert.rejects(handlers.startEmailAuth(registration), { code: 'resource-exhausted' })
  await adminAuth.createUser({ email, password })
  const login = { data: { purpose: 'login', email, password: 'wrong-password' }, rawRequest: { ip: '127.0.0.11' } }
  for (let attempt = 0; attempt < 6; attempt++) {
    await assert.rejects(handlers.startEmailAuth(login), { code: 'unauthenticated' })
  }
  await assert.rejects(handlers.startEmailAuth({ ...login, data: { ...login.data, password } }), { code: 'resource-exhausted' })
})

after(async () => {
  globalThis.fetch = originalFetch
  await vercelAdmin.deleteApp(vercelApp)
  await Promise.all(getApps().map(deleteApp))
})

test('registration, resend and concurrent verification enforce the full server flow', async () => {
  const email = `flow-${Date.now()}@example.com`
  const math = answerFor(await getRegistrationChallenge.run(request({})))
  const challenge = await startEmailAuth.run(request({ purpose: 'register', email, name: 'Test Member', password: passwordForRegistration, math }))
  assert.equal(challenge.customToken, undefined)
  assert.equal(emails.at(-1).to[0], email)
  assert.equal((await getAuth().getUserByEmail(email)).emailVerified, false)
  const ref = getFirestore().collection('authChallenges').doc(challenge.challengeId)
  const firstCode = latestCode()
  const stored = (await ref.get()).data()
  assert.equal(stored.code, undefined)
  assert.notEqual(stored.codeHash, firstCode)
  await assert.rejects(resendEmailAuthCode.run(request({ challengeId: challenge.challengeId })))
  await assert.rejects(verifyEmailAuthCode.run(request({ challengeId: challenge.challengeId, code: firstCode === '999999' ? '999998' : '999999' })))
  assert.equal((await ref.get()).data().attempts, 1)
  await ref.update({ resendAfter: Date.now() - 1 })
  await resendEmailAuthCode.run(request({ challengeId: challenge.challengeId }))
  const code = latestCode()
  assert.notEqual(code, firstCode)
  assert.equal((await ref.get()).data().attempts, 1)
  await assert.rejects(verifyEmailAuthCode.run(request({ challengeId: challenge.challengeId, code: firstCode })))
  const results = await Promise.allSettled([
    verifyEmailAuthCode.run(request({ challengeId: challenge.challengeId, code })),
    verifyEmailAuthCode.run(request({ challengeId: challenge.challengeId, code })),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.ok(results.find(result => result.status === 'fulfilled').value.customToken)
  assert.equal((await ref.get()).data().consumed, true)
  const account = await getAuth().getUserByEmail(email)
  assert.equal(account.emailVerified, true)
  assert.equal((await getFirestore().collection('users').doc(account.uid).get()).data().name, 'Test Member')

  await getFirestore().collection('authChallengeOwners').doc(account.uid).update({ resendAfter: 0 })
  await assert.rejects(startEmailAuth.run(request({ purpose: 'login', email, password: 'incorrect-password' })))
  const next = await startEmailAuth.run(request({ purpose: 'login', email, password: passwordForRegistration }))
  assert.notEqual(next.challengeId, challenge.challengeId)
  assert.equal(next.customToken, undefined)
  assert.ok((await verifyEmailAuthCode.run(request({ challengeId: next.challengeId, code: latestCode() }))).customToken)
})

test('delivery failure cannot create a usable verification challenge', async () => {
  const intercept = globalThis.fetch
  globalThis.fetch = async (input, init) => String(input).startsWith('https://api.resend.com') ? new Response('{}', { status: 503 }) : intercept(input, init)
  try {
    const email = `failed-${Date.now()}@example.com`
    const math = answerFor(await getRegistrationChallenge.run(request({})))
    await assert.rejects(startEmailAuth.run(request({ purpose: 'register', email, name: 'Test Member', password: passwordForRegistration, math })))
    const account = await getAuth().getUserByEmail(email)
    const pointer = (await getFirestore().collection('authChallengeOwners').doc(account.uid).get()).data()
    assert.equal((await getFirestore().collection('authChallenges').doc(pointer.challengeId).get()).data().emailSent, false)
  } finally { globalThis.fetch = intercept }
})
