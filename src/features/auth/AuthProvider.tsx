/* eslint-disable react-refresh/only-export-components */
import { onIdTokenChanged, signOut } from 'firebase/auth'
import { doc, getDocFromServer, onSnapshot, type Unsubscribe } from 'firebase/firestore'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { auth, db, isDemoAuthEnabled } from '../../firebase/firebase.config'
import { authService, type AuthChallenge, type RegistrationAnswer } from './auth.service'

interface AuthIdentity { id: string; name: string; email: string }
interface AuthContextValue {
  user: AuthIdentity | null
  loading: boolean
  loginWithGoogle: () => Promise<AuthChallenge & { email: string }>
  login: (email: string, password: string) => Promise<AuthChallenge | null>
  register: (name: string, email: string, password: string, math: RegistrationAnswer) => Promise<AuthChallenge>
  verifyCode: (challengeId: string, code: string) => Promise<void>
  resendCode: (challengeId: string) => Promise<AuthChallenge>
  logout: () => Promise<void>
}
const DEMO_SESSION_KEY = 'skillswap.demo-session'
const demoIdentity = { id: 'me', name: 'Mila Petrova', email: 'mila@skillswap.dev' }
const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthIdentity | null>(() => {
    if (!isDemoAuthEnabled) return null
    try { return sessionStorage.getItem(DEMO_SESSION_KEY) === 'active' ? demoIdentity : null } catch { return null }
  })
  const [loading, setLoading] = useState(Boolean(auth))
  useEffect(() => {
    // Remove credentials from the retired browser-only account implementation.
    localStorage.removeItem('skillswap.accounts')
    localStorage.removeItem('skillswap.session')
    if (!auth || !db) return
    const firebaseAuth = auth
    const firestore = db
    let generation = 0
    let expiryTimer: ReturnType<typeof setTimeout> | undefined
    let stopWatchingSession: Unsubscribe | undefined
    const unsubscribe = onIdTokenChanged(firebaseAuth, async firebaseUser => {
      const current = ++generation
      clearTimeout(expiryTimer)
      stopWatchingSession?.()
      if (!firebaseUser) { setUser(null); setLoading(false); return }
      try {
        const token = await firebaseUser.getIdTokenResult()
        if (current !== generation) return
        const verifiedAt = token.claims.otp_verified_at
        const sessionId = token.claims.session_id
        const hasVerifiedSession = token.signInProvider === 'custom' && token.claims.email_otp === true
        const now = Date.now()
        const expiresIn = typeof verifiedAt === 'number' && Number.isInteger(verifiedAt) && verifiedAt * 1000 <= now
          ? (verifiedAt + 12 * 60 * 60) * 1000 - now
          : 0
        if (!hasVerifiedSession || token.claims.email_verified !== true || expiresIn <= 0
          || typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(sessionId)) {
          setUser(null); setLoading(false)
          await signOut(firebaseAuth).catch(() => undefined)
          return
        }
        const sessionDocument = doc(firestore, 'authSessions', sessionId)
        const session = await getDocFromServer(sessionDocument)
        if (current !== generation) return
        if (session.data()?.uid !== firebaseUser.uid) {
          setUser(null); setLoading(false)
          await signOut(firebaseAuth).catch(() => undefined)
          return
        }
        setUser({ id: firebaseUser.uid, name: firebaseUser.displayName ?? 'SkillSwap member', email: firebaseUser.email ?? '' })
        setLoading(false)
        expiryTimer = setTimeout(() => { setUser(null); void signOut(firebaseAuth).catch(() => undefined) }, Math.max(0, expiresIn - (Date.now() - now)))
        const handleRevocation = () => {
          if (current !== generation) return
          setUser(null)
          void signOut(firebaseAuth).catch(() => undefined)
        }
        stopWatchingSession = onSnapshot(sessionDocument, { includeMetadataChanges: true }, snapshot => {
          if (!snapshot.metadata.fromCache && snapshot.data()?.uid !== firebaseUser.uid) handleRevocation()
        }, error => {
          if (error.code === 'permission-denied' || error.code === 'unauthenticated') handleRevocation()
        })
      } catch {
        if (current === generation) { setUser(null); setLoading(false); await signOut(firebaseAuth).catch(() => undefined) }
      }
    })
    return () => { generation++; unsubscribe(); stopWatchingSession?.(); clearTimeout(expiryTimer) }
  }, [])

  const login = async (email: string, password: string) => {
    if (isDemoAuthEnabled) {
      if (email.trim().toLowerCase() !== demoIdentity.email || password !== 'skillswap') throw new Error('Incorrect email or password.')
      sessionStorage.setItem(DEMO_SESSION_KEY, 'active')
      setUser(demoIdentity)
      return null
    }
    return authService.login(email.trim().toLowerCase(), password)
  }
  const register = async (name: string, email: string, password: string, math: RegistrationAnswer) => {
    if (isDemoAuthEnabled) throw new Error('Email registration requires the configured authentication server. Local demo mode supports only the sample account.')
    return authService.register(name.trim(), email.trim().toLowerCase(), password, math)
  }
  const verifyCode = async (challengeId: string, code: string) => { await authService.verify(challengeId, code) }
  const logout = async () => {
    if (auth) await authService.logout()
    sessionStorage.removeItem(DEMO_SESSION_KEY)
    setUser(null)
  }
  return <AuthContext.Provider value={{ user, loading, login, loginWithGoogle: authService.loginWithGoogle, register, verifyCode, resendCode: authService.resend, logout }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used within AuthProvider')
  return value
}
