import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, onSnapshot, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { ref, uploadBytes } from 'firebase/storage'

let environment
const now = Math.floor(Date.now() / 1000)
const sessionId = uid => uid.padEnd(43, '_')
const verified = { email_verified: true, email_otp: true, otp_verified_at: now, session_id: sessionId('alice'), firebase: { sign_in_provider: 'custom' } }

before(async () => {
  environment = await initializeTestEnvironment({ projectId: 'demo-skillswap-auth',
    firestore: { rules: await readFile(new URL('../../firestore.rules', import.meta.url), 'utf8') },
    storage: { rules: await readFile(new URL('../../storage.rules', import.meta.url), 'utf8') },
  })
  await environment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'users/alice'), { id: 'alice', name: 'Alice', email: 'alice@example.com', role: 'member', ratingAverage: 0, xp: 0 })
    await setDoc(doc(context.firestore(), 'authChallenges/secret'), { codeHash: 'private' })
    await setDoc(doc(context.firestore(), 'sessionBookings/shared'), { participantIds: ['alice', 'bob'] })
    await setDoc(doc(context.firestore(), 'conversations/shared'), { participantIds: ['alice', 'bob'] })
    for (const uid of ['alice', 'bob', 'outsider', 'logout']) {
      await setDoc(doc(context.firestore(), 'authSessions', sessionId(uid)), { uid })
    }
  })
})
after(async () => { await environment?.cleanup() })

test('anonymous, password-only and unverified sessions cannot read application data', async () => {
  await assertFails(getDoc(doc(environment.unauthenticatedContext().firestore(), 'users/alice')))
  for (const claims of [{ email_verified: true }, { ...verified, email_verified: false }, { ...verified, email_otp: false }]) {
    await assertFails(getDoc(doc(environment.authenticatedContext('alice', claims).firestore(), 'users/alice')))
  }
})

test('fresh code-verified sessions can read profiles, expired and future sessions cannot', async () => {
  await assertSucceeds(getDoc(doc(environment.authenticatedContext('alice', verified).firestore(), 'users/alice')))
  for (const issued of [now - 43201, now + 3600, 'not-a-timestamp']) {
    await assertFails(getDoc(doc(environment.authenticatedContext('alice', { ...verified, otp_verified_at: issued }).firestore(), 'users/alice')))
  }
})

test('only the owner can save profile text and system fields stay server-controlled', async () => {
  const alice = doc(environment.authenticatedContext('alice', verified).firestore(), 'users/alice')
  const bob = doc(environment.authenticatedContext('bob', { ...verified, session_id: sessionId('bob') }).firestore(), 'users/alice')
  const text = { bio: 'I teach Spanish.', location: 'Sofia', profileTextSaved: true, updatedAt: serverTimestamp() }
  await assertSucceeds(updateDoc(alice, text))
  assert.equal((await getDoc(alice)).data().bio, text.bio)
  await assertFails(getDoc(bob))
  await assertFails(updateDoc(bob, text))
  for (const change of [{ role: 'admin' }, { email: 'other@example.com' }, { xp: 100 }, { location: 'a'.repeat(121) }]) {
    await assertFails(updateDoc(alice, { ...text, ...change }))
  }
})

test('clients cannot read or write challenges or rate limits even after verification', async () => {
  const db = environment.authenticatedContext('alice', verified).firestore()
  for (const collection of ['authChallenges', 'authRateLimits', 'authChallengeOwners', 'calendarConnections', 'calendarOAuthStates', 'sessionJobs', 'sessionEmails', 'sessionLimits']) {
    await assertFails(getDoc(doc(db, collection, 'secret')))
    await assertFails(setDoc(doc(db, collection, 'secret'), { consumed: false }))
  }
})

test('only verified participants can read a booking and all client writes are denied', async () => {
  for (const uid of ['alice', 'bob']) {
    const db = environment.authenticatedContext(uid, { ...verified, session_id: sessionId(uid) }).firestore()
    await assertSucceeds(getDoc(doc(db, 'sessionBookings/shared')))
    await assertFails(setDoc(doc(db, 'sessionBookings/shared'), { participantIds: [uid] }))
  }
  const outsider = environment.authenticatedContext('outsider', { ...verified, session_id: sessionId('outsider') }).firestore()
  await assertFails(getDoc(doc(outsider, 'users/alice')))
  await assertFails(getDoc(doc(outsider, 'sessionBookings/shared')))
  await assertFails(getDoc(doc(outsider, 'conversations/shared')))
  const alice = environment.authenticatedContext('alice', verified).firestore()
  await assertSucceeds(getDoc(doc(alice, 'conversations/shared')))
  await assertFails(updateDoc(doc(alice, 'conversations/shared'), { participantIds: ['alice', 'outsider'] }))
})

test('revoking a session notifies its client and blocks Firestore and Storage', { timeout: 15000 }, async () => {
  const id = sessionId('logout')
  const active = environment.authenticatedContext('logout', { ...verified, session_id: id })
  const booking = doc(active.firestore(), 'sessionBookings/logout')
  await environment.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'sessionBookings/logout'), { participantIds: ['logout'] }))
  const avatar = ref(active.storage(), 'avatars/logout/test.png')
  const upload = () => uploadBytes(avatar, new Uint8Array([137, 80, 78, 71]), { contentType: 'image/png' })
  await assertSucceeds(getDoc(booking))
  await assertSucceeds(upload())
  await assertFails(deleteDoc(doc(active.firestore(), 'authSessions', id)))
  const alice = environment.authenticatedContext('alice', verified).firestore()
  await assertFails(getDoc(doc(alice, 'authSessions', id)))
  const ready = Promise.withResolvers()
  const revoked = Promise.withResolvers()
  const unsubscribe = onSnapshot(doc(active.firestore(), 'authSessions', id), { includeMetadataChanges: true }, snapshot => {
    if (snapshot.metadata.fromCache) return
    if (snapshot.exists()) ready.resolve()
    else revoked.resolve()
  }, error => {
    ready.reject(error)
    revoked.resolve(error)
  })
  try {
    await ready.promise
    await environment.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'authSessions', id)))
    assert.equal(await revoked.promise, undefined)
    await assertFails(getDoc(booking))
    await assertFails(upload())
  } finally { unsubscribe() }
})

test('Google sign-ins cannot access Firebase resources until a code-verified session is issued', async () => {
  const google = { email_verified: true, auth_time: now, firebase: { sign_in_provider: 'google.com' } }
  const invalidSessions = [
    { ...google, email_verified: false },
    { ...google, auth_time: now - 43201 },
    { ...google, auth_time: now + 3600 },
    { ...google, firebase: { sign_in_provider: 'password', identities: { 'google.com': ['linked-account'] } } },
  ]
  const readProfile = claims => getDoc(doc(environment.authenticatedContext('alice', claims).firestore(), 'users/alice'))
  const uploadAvatar = claims => uploadBytes(
    ref(environment.authenticatedContext('alice', claims).storage(), 'avatars/alice/google.png'),
    new Uint8Array([137, 80, 78, 71]), { contentType: 'image/png' },
  )
  await assertFails(readProfile(google))
  await assertFails(uploadAvatar(google))
  await assertSucceeds(readProfile(verified))
  await assertSucceeds(uploadAvatar(verified))
  for (const claims of invalidSessions) {
    await assertFails(readProfile(claims))
    await assertFails(uploadAvatar(claims))
  }
})

test('avatar writes require a verified session belonging to the avatar owner', async () => {
  const image = new Uint8Array([137, 80, 78, 71])
  const metadata = { contentType: 'image/png' }
  const upload = (claims, owner = 'alice') => uploadBytes(ref(environment.authenticatedContext('alice', claims).storage(), `avatars/${owner}/test.png`), image, metadata)
  await assertFails(upload({ email_verified: true }))
  await assertFails(upload(verified, 'bob'))
  await assertFails(upload({ ...verified, otp_verified_at: now - 43201 }))
  await assertSucceeds(upload(verified))
})

test('custom-token verification claims survive refresh but do not leak to password-only sign-ins', async () => {
  const { initializeApp: initializeAdminApp, deleteApp: deleteAdminApp } = await import('firebase-admin/app')
  const { getAuth: adminAuth } = await import('firebase-admin/auth')
  const { initializeApp, deleteApp } = await import('firebase/app')
  const { getAuth, connectAuthEmulator, signInWithCustomToken, signOut, signInWithEmailAndPassword } = await import('firebase/auth')
  const admin = initializeAdminApp({ projectId: 'demo-skillswap-auth' }, 'auth-test')
  const app = initializeApp({ projectId: 'demo-skillswap-auth', apiKey: 'fake-api-key' }, 'auth-test')
  try {
    const auth = getAuth(app)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true })
    const email = `test-${Date.now()}@example.com`
    const account = await adminAuth(admin).createUser({ email, password: 'safe-test-passphrase', emailVerified: true })
    const id = sessionId(account.uid)
    await environment.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'authSessions', id), { uid: account.uid }))
    const token = await adminAuth(admin).createCustomToken(account.uid, { email_otp: true, otp_verified_at: now, session_id: id })
    const result = await signInWithCustomToken(auth, token)
    const refreshed = await result.user.getIdTokenResult(true)
    assert.equal(refreshed.claims.email_otp, true)
    assert.equal(refreshed.claims.session_id, id)
    await signOut(auth)
    const passwordOnly = await signInWithEmailAndPassword(auth, email, 'safe-test-passphrase')
    assert.equal((await passwordOnly.user.getIdTokenResult()).claims.email_otp, undefined)
  } finally { await deleteApp(app); await deleteAdminApp(admin) }
})
