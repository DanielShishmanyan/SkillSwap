import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '../components/ui/Button'
import { authErrorMessage } from '../features/auth/auth-errors'
import { authService } from '../features/auth/auth.service'
import { isFirebaseConfigured } from '../firebase/firebase.config'

function EmailActionCard({ title, children }: { title: string; children: ReactNode }) {
  return <main className="auth-page items-center justify-center px-4 py-8">
    <section className="auth-card" aria-labelledby="email-action-title">
      <h1 id="email-action-title" className="text-3xl font-bold text-ink">{title}</h1>
      {children}
      <Link to="/login" className="mt-6 inline-block text-sm font-bold text-brand-700 hover:text-brand-600">Back to sign in</Link>
    </section>
  </main>
}

export function ForgotPasswordPage() {
  const [sending, setSending] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sending) return
    const email = String(new FormData(event.currentTarget).get('email') ?? '')
    setSending(true)
    setError('')
    try {
      await authService.requestPasswordReset(email)
      setSubmitted(true)
    } catch (error) {
      setError(authErrorMessage(error))
    } finally {
      setSending(false)
    }
  }

  return <EmailActionCard title="Reset your password">
    {submitted ? <p className="mt-4 text-sm text-muted" role="status">If an eligible account exists for this address, you’ll receive a password reset email. Check your spam folder if it doesn’t arrive.</p> :
      <form className="mt-5" onSubmit={submit}>
        <label className="block"><span className="label">Email address</span><input className="field" name="email" type="email" autoComplete="email" maxLength={254} required /></label>
        {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
        <Button className="auth-submit mt-5 w-full" type="submit" loading={sending} disabled={sending || !isFirebaseConfigured}>Send reset link</Button>
        {!isFirebaseConfigured && <p className="mt-3 text-sm text-muted" role="status">Password reset is temporarily unavailable.</p>}
      </form>}
  </EmailActionCard>
}

export function VerifyEmailPage() {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState('')
  const params = new URLSearchParams(hash.slice(1))
  const challenge = params.get('challenge') ?? ''
  const token = params.get('token') ?? ''
  const linkPart = /^[A-Za-z0-9_-]{43}$/
  const valid = isFirebaseConfigured && linkPart.test(challenge) && linkPart.test(token)

  const verify = async () => {
    if (!valid || verifying) return
    setVerifying(true)
    setError('')
    try {
      await authService.verifyLink(challenge, token)
      navigate('/', { replace: true })
    } catch (error) {
      setError(authErrorMessage(error))
      setVerifying(false)
    }
  }

  return <EmailActionCard title="Confirm your email">
    <p className="mt-4 text-sm text-muted">{valid ? 'Confirm your email address and sign in to SkillSwap.' : 'This link is incomplete or unavailable. Sign in to request a new verification email.'}</p>
    {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
    {valid && <Button className="auth-submit mt-5 w-full" type="button" onClick={() => void verify()} loading={verifying} disabled={verifying}>Confirm and sign in</Button>}
  </EmailActionCard>
}
