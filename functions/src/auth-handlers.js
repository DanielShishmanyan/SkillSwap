import { randomInt } from 'node:crypto'
import { canResend, CODE_LIFETIME_MS, createChallengeId, createCode, digest, nextRateLimit, normalizeEmail, RESEND_DELAY_MS, SESSION_LIFETIME_SECONDS, validateStart, verifyChallenge } from './otp.js'
import { isActiveSession, isVerifiedSession, sessionRef } from './session.js'

export class AuthError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export function createAuthHandlers({ db, adminAuth, otpSecret, resendKey, firebaseWebKey, emailFrom,
  appUrl = 'https://www.skillswap.vip', verifyRegistrationApp }) {
  const appOrigin = new URL(appUrl).origin
  const loginUrl = new URL('/login', appOrigin).href
  const invalidCode = () => new AuthError('invalid-argument', 'The verification code or link is invalid, expired, or already used. Sign in to request a new email.')
  const challengeRef = id => db.collection('authChallenges').doc(id)

  function getChallengeId(data) {
    if (typeof data?.challengeId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.challengeId)) throw invalidCode()
    return data.challengeId
  }

  async function rateLimit(request, action, extra = []) {
    const secret = otpSecret
    const ip = request.rawRequest.ip || request.rawRequest.socket.remoteAddress || 'unknown'
    const buckets = [[`ip:${action}:${ip}`, action === 'verify' ? 60 : 20], ...extra]
    await db.runTransaction(async transaction => {
      const refs = buckets.map(([key]) => db.collection('authRateLimits').doc(digest(secret, key)))
      const snapshots = await transaction.getAll(...refs)
      const now = Date.now()
      const updates = snapshots.map((snapshot, index) => nextRateLimit(snapshot.data(), buckets[index][1], now))
      if (updates.some(update => !update)) throw new AuthError('resource-exhausted', 'Too many attempts. Please try again in 15 minutes.')
      updates.forEach((update, index) => transaction.set(refs[index], { ...update, deleteAfter: new Date(update.resetAt) }))
    })
  }

  function makeChallengeSecrets(id, includeLink) {
    const { code, codeHash } = createCode(otpSecret, id)
    if (!includeLink) return { code, codeHash }
    const linkToken = createChallengeId()
    const url = new URL('/verify-email', appOrigin)
    url.hash = new URLSearchParams({ challenge: id, token: linkToken }).toString()
    return { code, codeHash, link: url.href, linkHash: digest(otpSecret, `link:${id}:${linkToken}`) }
  }

  async function sendEmail(email, secrets, id, generation) {
    await db.runTransaction(async transaction => {
      const ref = db.collection('authRateLimits').doc(digest(otpSecret, 'email:daily-budget'))
      const record = (await transaction.get(ref)).data()
      const update = nextRateLimit(record, 100, Date.now(), 24 * 60 * 60 * 1000)
      if (!update) throw new AuthError('resource-exhausted', 'The daily email limit has been reached. Please try again tomorrow.')
      transaction.set(ref, { ...update, deleteAfter: new Date(update.resetAt) })
    })
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `auth-${id}-${generation}` },
      body: JSON.stringify({ from: emailFrom, to: [email], subject: 'Your SkillSwap email verification',
        text: [
          `Your SkillSwap code is: ${secrets.code}`,
          ...(secrets.link ? [`Confirm your email: ${secrets.link}`] : []),
          'Verification expires 10 minutes after your initial request and can be completed only once. Keep this email private.',
          'If you did not request this email, you can ignore it.',
        ].join('\n\n') }),
    })
    if (response.status === 403 && emailFrom.includes('@resend.dev')) {
      throw new AuthError('failed-precondition', 'The test sender can only email the address registered with Resend. Use that address or configure a verified sending domain.')
    }
    if (!response.ok) throw new AuthError('unavailable', 'We could not send the email. Please try again later.')
  }

  async function confirmDelivery(id, generation) {
    const ref = challengeRef(id)
    await db.runTransaction(async transaction => {
      const current = (await transaction.get(ref)).data()
      if (!current || current.consumed || current.resends !== generation) return
      transaction.update(ref, { emailSent: true })
    })
  }

  function publicChallenge(id, record) {
    return { challengeId: id, expiresAt: record.expiresAt, resendAfter: record.resendAfter }
  }

  async function requireRegistrationApp(request) {
    if (!request.app?.appId && !(await verifyRegistrationApp?.(request.appCheckToken))) {
      throw new AuthError('permission-denied', 'Security verification failed. Reload the page and try again.')
    }
  }

  const getRegistrationChallenge = async request => {
    await rateLimit(request, 'registration-question')
    await requireRegistrationApp(request)
    const id = createChallengeId()
    const left = randomInt(2, 10)
    const right = randomInt(2, 10)
    const expiresAt = Date.now() + CODE_LIFETIME_MS
    await challengeRef(`signup-${id}`).create({
      answerHash: digest(otpSecret, `signup:${id}:${left + right}`),
      expiresAt,
      deleteAfter: new Date(expiresAt),
    })
    return { id, left, right, expiresAt }
  }

  async function checkRegistrationAnswer(data) {
    const { id, answer } = data?.math ?? {}
    const invalidAnswer = () => new AuthError('failed-precondition', 'The answer is incorrect or the question has expired. Try the new question.')
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(id)
      || typeof answer !== 'string' || !/^\d{1,2}$/.test(answer)) throw invalidAnswer()
    const ref = challengeRef(`signup-${id}`)
    const accepted = await db.runTransaction(async transaction => {
      const question = (await transaction.get(ref)).data()
      if (!question) return false
      transaction.delete(ref)
      return question.expiresAt > Date.now()
        && question.answerHash === digest(otpSecret, `signup:${id}:${Number(answer)}`)
    })
    if (!accepted) throw invalidAnswer()
  }

  function identityRequest(action, data) {
    return fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(firebaseWebKey)}`, {
      method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  }

  async function passwordLogin(email, password) {
    const response = await identityRequest('signInWithPassword', { email, password, returnSecureToken: true })
    if (!response.ok) throw new AuthError('unauthenticated', 'Unable to sign in. Check your email and password.')
    const result = await response.json()
    if (!result.localId || result.mfaPendingCredential) throw new AuthError('unauthenticated', 'Unable to sign in with this method.')
    // Password-only credentials never reach the browser. Only the verified-code endpoint issues a session.
    return adminAuth.getUser(result.localId)
  }

  const startEmailAuth = async request => {
    const input = validateStart(request.data)
    if (!input) throw new AuthError('invalid-argument', request.data?.purpose === 'register'
      ? 'Use a name with 2–80 characters and a password with 12–128 characters, including uppercase, lowercase, a number, and a special character.'
      : 'Check your email and password.')
    let account
    if (input.purpose === 'register') {
      await rateLimit(request, 'register')
      await requireRegistrationApp(request)
      await checkRegistrationAnswer(request.data)
      await rateLimit(request, 'register-email', [[`email:register:${input.email}`, 4]])
      try {
        account = await adminAuth.createUser({ email: input.email, password: input.password, displayName: input.name, emailVerified: false })
      } catch (error) {
        if (error.code !== 'auth/email-already-exists') throw error
        throw new AuthError('failed-precondition', 'An account already uses this email. Sign in or reset your password.')
      }
    } else {
      await rateLimit(request, 'start', [[`email:start:${input.email}`, 6]])
      account = await passwordLogin(input.email, input.password)
    }
    if (account.disabled) throw new AuthError('unauthenticated', 'Unable to sign in.')

    return sendChallenge(account, input.purpose)
  }

  const startGoogleEmailAuth = async request => {
    await rateLimit(request, 'google-start')
    await requireRegistrationApp(request)
    const token = request.data?.idToken
    if (typeof token !== 'string' || token.length > 8192 || !token) {
      throw new AuthError('unauthenticated', 'Sign in with Google again to request a code.')
    }
    let identity
    try {
      identity = await adminAuth.verifyIdToken(token, true)
    } catch {
      throw new AuthError('unauthenticated', 'Sign in with Google again to request a code.')
    }
    const now = Math.floor(Date.now() / 1000)
    if (identity.firebase?.sign_in_provider !== 'google.com' || identity.email_verified !== true
        || typeof identity.auth_time !== 'number' || identity.auth_time > now
        || identity.auth_time < now - 600) {
      throw new AuthError('unauthenticated', 'Sign in with Google again to request a code.')
    }
    const account = await adminAuth.getUser(identity.uid)
    if (account.disabled || !account.emailVerified || !account.email || account.email !== identity.email) {
      throw new AuthError('unauthenticated', 'Unable to verify this Google account.')
    }
    await rateLimit(request, 'start', [[`email:start:${account.email.toLowerCase()}`, 6]])
    const challenge = await sendChallenge(account, 'login')
    return { ...challenge, email: account.email }
  }

  async function sendChallenge(account, purpose) {
    const id = createChallengeId()
    const secrets = makeChallengeSecrets(id, !account.emailVerified)
    const now = Date.now()
    const record = { uid: account.uid, email: account.email, codeHash: secrets.codeHash, linkHash: secrets.linkHash ?? null,
      attempts: 0, resends: 0, consumed: false, emailSent: false,
      credentialsValidAfter: account.tokensValidAfterTime ?? '', createdAt: now, expiresAt: now + CODE_LIFETIME_MS,
      resendAfter: now + RESEND_DELAY_MS, deleteAfter: new Date(now + CODE_LIFETIME_MS) }
    const pointer = db.collection('authChallengeOwners').doc(account.uid)
    await db.runTransaction(async transaction => {
      const old = (await transaction.get(pointer)).data()
      if (old?.resendAfter > now) throw new AuthError('resource-exhausted', 'Please wait one minute before requesting another code.')
      if (old?.challengeId) transaction.set(challengeRef(old.challengeId), { consumed: true }, { merge: true })
      transaction.create(challengeRef(id), record)
      transaction.set(pointer, { challengeId: id, resendAfter: record.resendAfter, deleteAfter: record.deleteAfter })
    })
    try { await sendEmail(record.email, secrets, id, 0) }
    catch (error) {
      if (error instanceof AuthError && error.code === 'resource-exhausted') throw error
      const deliveryMessage = error instanceof AuthError ? error.message : 'The email could not be sent.'
      throw new AuthError('failed-precondition', purpose === 'register'
        ? `Your account was created. ${deliveryMessage} Wait one minute, then sign in to request a new code.`
        : `${deliveryMessage} Wait one minute and try signing in again.`)
    }
    await confirmDelivery(id, 0)
    return publicChallenge(id, record)
  }

  const resendEmailAuthCode = async request => {
    const id = getChallengeId(request.data)
    await rateLimit(request, 'resend')
    const { record, secrets } = await db.runTransaction(async transaction => {
      const ref = challengeRef(id)
      const current = (await transaction.get(ref)).data()
      const now = Date.now()
      if (!canResend(current, now)) throw new AuthError('failed-precondition', 'Wait before resending, or restart sign-in if your code expired.')
      let secrets = makeChallengeSecrets(id, Boolean(current.linkHash))
      while (secrets.codeHash === current.codeHash) secrets = makeChallengeSecrets(id, Boolean(current.linkHash))
      const update = { codeHash: secrets.codeHash, linkHash: secrets.linkHash ?? null,
        resends: current.resends + 1, resendAfter: now + RESEND_DELAY_MS, emailSent: false }
      transaction.update(ref, update)
      return { record: { ...current, ...update }, secrets }
    })
    await sendEmail(record.email, secrets, id, record.resends)
    await confirmDelivery(id, record.resends)
    return publicChallenge(id, record)
  }

  const verifyEmailAuthCode = async request => {
    const id = getChallengeId(request.data)
    const viaLink = typeof request.data.linkToken === 'string'
    const proof = viaLink ? request.data.linkToken : request.data.code
    const format = viaLink ? /^[A-Za-z0-9_-]{43}$/ : /^\d{6}$/
    if (typeof proof !== 'string' || !format.test(proof)) throw invalidCode()
    await rateLimit(request, 'verify')
    const ref = challengeRef(id)
    const initial = (await ref.get()).data()
    if (!initial) throw invalidCode()
    await rateLimit(request, 'verify-account', [[`uid:verify:${initial.uid}`, 10]])
    const record = await db.runTransaction(async transaction => {
      const current = (await transaction.get(ref)).data()
      const decision = verifyChallenge(current, id, proof, otpSecret, Date.now(), viaLink)
      // Commit failed attempts too; throwing inside the transaction would roll them back.
      if (decision.updates) transaction.update(ref, decision.updates)
      return decision.accepted ? current : null
    })
    if (!record) throw invalidCode()
    const account = await adminAuth.getUser(record.uid)
    if (account.disabled || account.email !== record.email || (account.tokensValidAfterTime ?? '') !== record.credentialsValidAfter) throw invalidCode()
    if (!account.emailVerified) await adminAuth.updateUser(account.uid, { emailVerified: true })
    const profile = db.collection('users').doc(account.uid)
    await db.runTransaction(async transaction => {
      const current = await transaction.get(profile)
      if (current.exists) {
        if (current.get('role') !== 'member') transaction.update(profile, { role: 'member' })
        return
      }
      const createdAt = new Date()
      transaction.create(profile, { id: account.uid, name: account.displayName ?? 'SkillSwap member', email: account.email, role: 'member', avatar: '', bio: '', location: '',
        availability: { days: [], time: '', timezone: 'Europe/Sofia' }, ratingAverage: 0, ratingCount: 0, completedSwaps: 0,
        completedLessons: 0, xp: 0, level: 1, teaches: [], learns: [], achievements: [], createdAt, updatedAt: createdAt })
    })
    // These claims belong to this custom-token session, never to all password sign-ins for the user.
    const sessionId = createChallengeId()
    const issuedAt = Math.floor(Date.now() / 1000)
    const customToken = await adminAuth.createCustomToken(account.uid, { email_otp: true, otp_verified_at: issuedAt, session_id: sessionId })
    await sessionRef(db, sessionId).create({ uid: account.uid, expiresAt: new Date((issuedAt + SESSION_LIFETIME_SECONDS) * 1000) })
    return { customToken }
  }

  const requestPasswordReset = async request => {
    const email = normalizeEmail(request.data?.email)
    if (!email) throw new AuthError('invalid-argument', 'Enter a valid email address.')
    await rateLimit(request, 'reset', [[`email:reset:${email}`, 3]])
    // Firebase performs delivery and validates the expiring, single-use action code.
    // Return the same result for unknown addresses, disabled users and delivery errors.
    try {
      const response = await identityRequest('sendOobCode', { requestType: 'PASSWORD_RESET', email, continueUrl: loginUrl })
      if (!response.ok) {
        const result = await response.json()
        if (!['EMAIL_NOT_FOUND', 'USER_DISABLED'].includes(result.error?.message)) console.error('Firebase password reset request failed', { status: response.status })
      }
    } catch {
      console.error('Firebase password reset request failed')
    }
    return { accepted: true }
  }

  async function requestIdentity(request, checkRevoked = false) {
    const token = request.authorization
    if (request.auth?.token) return request.auth.token
    if (typeof token !== 'string' || !token.startsWith('Bearer ') || token.length > 10000) return null
    try { return await adminAuth.verifyIdToken(token.slice(7), checkRevoked) }
    catch (error) {
      if (!['auth/argument-error', 'auth/id-token-expired', 'auth/invalid-id-token', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found'].includes(error.code)) throw error
      return null
    }
  }

  const endSession = async request => {
    const identity = await requestIdentity(request)
    if (isVerifiedSession(identity)) await sessionRef(db, identity.session_id).delete()
    return { signedOut: true }
  }

  const endOtherSessions = async request => {
    const identity = await requestIdentity(request, true)
    if (!isVerifiedSession(identity)) throw new AuthError('unauthenticated', 'Sign in and verify your email to continue.')
    await rateLimit(request, 'end-other-sessions', [[`uid:end-other-sessions:${identity.uid}`, 5]])
    const currentSession = sessionRef(db, identity.session_id)
    const sessionsForAccount = db.collection('authSessions').where('uid', '==', identity.uid)
    const revoked = await db.runTransaction(async transaction => {
      const current = await transaction.get(currentSession)
      const now = Date.now()
      if (!isActiveSession(current.data(), identity.uid, now)) throw new AuthError('unauthenticated', 'Sign in again to continue.')
      const sessions = await transaction.get(sessionsForAccount)
      const others = sessions.docs.filter(session => session.id !== current.id && isActiveSession(session.data(), identity.uid, now))
      for (const session of others) transaction.delete(session.ref)
      return others.length
    })
    return { revoked }
  }

  return { getRegistrationChallenge, startEmailAuth, startGoogleEmailAuth, resendEmailAuthCode, verifyEmailAuthCode, requestPasswordReset, endSession, endOtherSessions }
}
