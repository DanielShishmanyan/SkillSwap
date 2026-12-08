import { getApps, initializeApp } from 'firebase/app'
import { getToken } from 'firebase/app-check'
import { browserSessionPersistence, getAuth, GoogleAuthProvider, inMemoryPersistence, setPersistence, signInWithCustomToken, signInWithPopup, signOut } from 'firebase/auth'
import { appCheck, auth, firebaseApp } from '../../firebase/firebase.config'

export interface AuthChallenge { challengeId: string; expiresAt: number; resendAfter: number }
export interface RegistrationQuestion { id: string; left: number; right: number; expiresAt: number }
export interface RegistrationAnswer { id: string; answer: string }
const requireAuth = () => {
  if (!auth || !firebaseApp) throw new Error('Secure sign-in is not configured yet.')
  return auth
}
const call = async <T>(name: string, data: unknown, headers?: Record<string, string>): Promise<T> => {
  requireAuth()
  const response = await fetch(`/api/auth/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    credentials: 'same-origin',
    body: JSON.stringify(data),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result || !('data' in result)) {
    const error = new Error(result?.error?.message || 'Email sign-in is temporarily unavailable.')
    Object.assign(error, { code: result?.error?.code || 'functions/unavailable' })
    throw error
  }
  return result.data as T
}

async function completeVerification(proof: { challengeId: string; code?: string; linkToken?: string }) {
  const { customToken } = await call<{ customToken: string }>('verifyEmailAuthCode', proof)
  const firebaseAuth = requireAuth()
  await setPersistence(firebaseAuth, browserSessionPersistence)
  return signInWithCustomToken(firebaseAuth, customToken)
}

async function registrationHeaders() {
  if (!appCheck) throw new Error('Registration security is temporarily unavailable.')
  const { token } = await getToken(appCheck).catch(() => { throw new Error('Security verification failed. Reload the page and try again.') })
  return { 'X-Firebase-AppCheck': token }
}

export const authService = {
  async loginWithGoogle() {
    requireAuth()
    if (!appCheck) throw new Error('Google sign-in security is temporarily unavailable.')
    // Keep the Google-only credential out of the app's authenticated session.
    const temporaryApp = getApps().find(app => app.name === 'google-verification')
      || initializeApp(firebaseApp!.options, 'google-verification')
    const temporaryAuth = getAuth(temporaryApp)
    await setPersistence(temporaryAuth, inMemoryPersistence)
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' })
    try {
      const result = await signInWithPopup(temporaryAuth, provider)
      const idToken = await result.user.getIdToken()
      return await call<AuthChallenge & { email: string }>('startGoogleEmailAuth', { idToken }, await registrationHeaders())
    } finally {
      await signOut(temporaryAuth)
    }
  },
  login(email: string, password: string) { return call<AuthChallenge>('startEmailAuth', { purpose: 'login', email, password }) },
  async getRegistrationChallenge() {
    return call<RegistrationQuestion>('getRegistrationChallenge', {}, await registrationHeaders())
  },
  async register(name: string, email: string, password: string, math: RegistrationAnswer) {
    return call<AuthChallenge>('startEmailAuth', { purpose: 'register', name, email, password, math }, await registrationHeaders())
  },
  resend(challengeId: string) { return call<AuthChallenge>('resendEmailAuthCode', { challengeId }) },
  verify(challengeId: string, code: string) { return completeVerification({ challengeId, code }) },
  verifyLink(challengeId: string, linkToken: string) { return completeVerification({ challengeId, linkToken }) },
  requestPasswordReset(email: string) { return call<{ accepted: boolean }>('requestPasswordReset', { email }) },
  async endOtherSessions() {
    const user = requireAuth().currentUser
    if (!user) throw new Error('Sign in again to manage your sessions.')
    const token = await user.getIdToken()
    return call<{ revoked: number }>('endOtherSessions', {}, { Authorization: `Bearer ${token}` })
  },
  async logout() {
    const firebaseAuth = requireAuth()
    if (firebaseAuth.currentUser) {
      const token = await firebaseAuth.currentUser.getIdToken()
      await call('endSession', {}, { Authorization: `Bearer ${token}` })
    }
    await signOut(firebaseAuth)
  },
}
