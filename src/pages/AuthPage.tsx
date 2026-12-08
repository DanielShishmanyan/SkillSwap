import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ArrowRightLeft, Eye, EyeOff, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { z } from 'zod'
import { isRegistrationPassword, passwordRequirements } from '../../functions/src/password-policy.js'
import { Button } from '../components/ui/Button'
import { EmailCodeForm } from '../components/auth/EmailCodeForm'
import { GoogleSignInButton } from '../components/auth/GoogleSignInButton'
import { useAuth } from '../features/auth/AuthProvider'
import { isAppCheckConfigured, isDemoAuthEnabled, isFirebaseConfigured } from '../firebase/firebase.config'
import { authErrorMessage } from '../features/auth/auth-errors'
import { authService, type AuthChallenge } from '../features/auth/auth.service'

const loginSchema = z.object({
  name: z.string(),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Enter your password.').max(128, 'Password is too long.'),
  confirmPassword: z.string(),
  mathAnswer: z.string(),
})
const registrationSchema = loginSchema.extend({
  name: z.string().trim().min(2, 'Enter your full name.').max(80),
  password: z.string().refine(isRegistrationPassword, 'Meet all the password requirements below.'),
  confirmPassword: z.string().min(1, 'Please repeat your password.').max(128),
  mathAnswer: z.string().trim().regex(/^\d{1,2}$/, 'Enter the answer as a number.'),
}).refine((values) => values.password === values.confirmPassword, {
  message: 'Passwords do not match.',
  path: ['confirmPassword'],
})
type FormValues = z.infer<typeof loginSchema>

export function AuthPage({ register = false }: { register?: boolean }) {
  const { user, loading, login, loginWithGoogle, register: createAccount } = useAuth()
  const location = useLocation()
  const [showPassword, setShowPassword] = useState(false)
  const [serverError, setServerError] = useState('')
  const [googleError, setGoogleError] = useState('')
  const [googleLoading, setGoogleLoading] = useState(false)
  const [challenge, setChallenge] = useState<AuthChallenge | null>(null)
  const [challengeEmail, setChallengeEmail] = useState('')
  const canSubmitEmail = register ? isAppCheckConfigured : isFirebaseConfigured || isDemoAuthEnabled
  const schema = register ? registrationSchema : loginSchema
  const { control, register: field, handleSubmit, resetField, formState: { errors, isSubmitting } } = useForm<FormValues>({ resolver: zodResolver(schema), mode: 'onChange', reValidateMode: 'onChange', defaultValues: { name: '', email: '', password: '', confirmPassword: '', mathAnswer: '' } })
  const password = useWatch({ control, name: 'password' })
  const question = useQuery({
    queryKey: ['registration-question'],
    queryFn: authService.getRegistrationChallenge,
    enabled: register && canSubmitEmail && !user && !challenge,
    staleTime: Infinity,
    retry: false,
  })
  const from = (location.state as { from?: unknown } | null)?.from
  const destination = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.includes('\\') && !['/login', '/register'].includes(from) ? from : '/'
  if (user) return <Navigate to={destination} replace />

  const refreshQuestion = () => {
    resetField('mathAnswer')
    void question.refetch()
  }

  const submit = async (values: FormValues) => {
    if (loading || googleLoading || !canSubmitEmail) return
    const math = question.data
    if (register && (!math || question.isFetching || question.isError)) return
    setGoogleError('')
    setServerError('')
    try {
      const next = register && math
        ? await createAccount(values.name, values.email, values.password, { id: math.id, answer: values.mathAnswer })
        : await login(values.email, values.password)
      setChallengeEmail(values.email.trim().toLowerCase())
      setChallenge(next)
      resetField('password'); resetField('confirmPassword'); setShowPassword(false)
    } catch (error) {
      setServerError(authErrorMessage(error))
      if (register) refreshQuestion()
    }
  }

  const continueWithGoogle = async () => {
    if (loading || isSubmitting || googleLoading) return
    setServerError('')
    setGoogleError('')
    setGoogleLoading(true)
    try {
      const next = await loginWithGoogle()
      setChallengeEmail(next.email)
      setChallenge(next)
    } catch (error) {
      setGoogleError(authErrorMessage(error))
    } finally {
      setGoogleLoading(false)
    }
  }

  return <main className="auth-page">
    <div className="auth-atmosphere" aria-hidden="true">
      <div className="auth-glow auth-glow-sage" />
      <div className="auth-glow auth-glow-lilac" />
      <div className="auth-orbit auth-orbit-one" />
      <div className="auth-orbit auth-orbit-two" />
      <span className="auth-spark auth-spark-one" />
      <span className="auth-spark auth-spark-two" />
      <span className="auth-spark auth-spark-three" />
    </div>
    <header className="auth-header">
      <Link to="/login" className="flex w-fit items-center gap-2.5 text-xl font-extrabold text-ink"><span className="auth-logo grid size-10 place-items-center text-white"><ArrowRightLeft size={21}/></span><span>Skill<span className="text-brand-700">Swap</span></span></Link>
      <span className="hidden text-sm text-muted sm:block">A little knowledge. A new connection.</span>
    </header>
    <div className="auth-layout">
      <section className="auth-intro">
        <span className="auth-kicker"><Sparkles size={14}/> GOOD THINGS GROW TOGETHER</span>
        <h2>Share what you know.<br/><span>Learn something new.</span></h2>
        <p>Share a little of your world. Discover a little of someone else’s. Your next skill starts with a connection.</p>
        <div className="auth-exchange" aria-hidden="true">
          <span className="auth-skill">Design</span>
          <span className="auth-exchange-line"><ArrowRightLeft size={18}/></span>
          <span className="auth-skill auth-skill-lilac">Photography</span>
        </div>
        <div className="auth-note"><span className="auth-note-dot"/>Learn together. Grow at your own pace.</div>
      </section>
      <section className="auth-card" aria-labelledby="auth-title">
        <p className="auth-card-eyebrow">{register ? 'Make yourself at home' : 'Welcome back'}</p>
        <h1 id="auth-title" className="mt-2 text-3xl font-bold tracking-tight text-ink">{register ? 'Create your account' : 'Your next chapter awaits.'}</h1>
        <p className="mt-3 text-sm leading-6 text-muted">{register ? 'A place to share what you know and discover something new.' : 'Sign in to pick up where you left off.'}</p>
        {isAppCheckConfigured && <div className="auth-google-section"><GoogleSignInButton loading={googleLoading} disabled={loading || isSubmitting || googleLoading} onClick={() => void continueWithGoogle()} /><p className="auth-google-note">A quick Google sign-in, then a code to your inbox.</p><div className="auth-method-divider"><span>or use your email</span></div></div>}
        {googleError && <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700" role="alert">{googleError}</div>}
        <form className={isAppCheckConfigured ? 'mt-6' : 'mt-8'} onSubmit={handleSubmit(submit)} noValidate>
          {register && <Field label="Full name" error={errors.name?.message}><input className="field" autoComplete="name" placeholder="Your full name" {...field('name')} /></Field>}
          <Field label="Email address" error={errors.email?.message} className={register ? 'mt-5' : ''}><input className="field" type="email" autoComplete="email" placeholder="you@example.com" {...field('email')} /></Field>
          <div className="mt-5">
            <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <label className="label !mb-0" htmlFor="auth-password">Password</label>
              {!register && <Link className="text-sm font-bold text-brand-700 underline underline-offset-2 hover:text-brand-600" to="/forgot-password">Forgot your password?</Link>}
            </div>
            <div className="relative">
              <input id="auth-password" className="field pr-11" type={showPassword ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'At least 12 characters' : 'Your password'} maxLength={128} aria-invalid={Boolean(errors.password)} aria-describedby={[register ? 'auth-password-rules' : '', errors.password ? 'auth-password-error' : ''].filter(Boolean).join(' ') || undefined} {...field('password')} />
              <button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-1 top-1 grid size-9 place-items-center rounded-md text-muted hover:bg-slate-100" aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={18}/> : <Eye size={18}/>}</button>
            </div>
            {errors.password && <p id="auth-password-error" className="mt-1.5 text-xs font-semibold text-red-600">{errors.password.message}</p>}
            {register && <ul id="auth-password-rules" className="mt-2 grid gap-1 text-xs text-muted sm:grid-cols-2" aria-label="Password requirements">
              {passwordRequirements.map(({ label, met }) => <li key={label} className={met(password) ? 'font-semibold text-brand-700' : undefined}>
                <span aria-hidden="true">{met(password) ? '✓ ' : '○ '}</span>{label}{met(password) && <span className="sr-only"> (met)</span>}
              </li>)}
            </ul>}
          </div>
          {register && <Field label="Confirm password" error={errors.confirmPassword?.message} className="mt-5"><input className="field" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="Repeat your password" {...field('confirmPassword', { deps: ['password'] })} /></Field>}
          {register && isAppCheckConfigured && <div className="mt-5 rounded-xl border border-brand-100 bg-brand-50/40 p-3">
            {question.isFetching ? <p className="text-sm text-muted" role="status">Loading security question…</p>
              : question.isError || !question.data ? <p className="text-sm text-red-700" role="alert">{authErrorMessage(question.error)}</p>
              : <Field label={`Security question: What is ${question.data.left} + ${question.data.right}?`} error={errors.mathAnswer?.message}>
                <input className="field" inputMode="numeric" autoComplete="off" maxLength={2} placeholder="Your answer" {...field('mathAnswer')} />
              </Field>}
            <button type="button" className="mt-2 text-sm font-bold text-brand-700 underline underline-offset-2" disabled={question.isFetching || isSubmitting} onClick={refreshQuestion}>Get another question</button>
          </div>}
          {serverError && <div className="mt-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700" role="alert">{serverError}</div>}
          <Button className="auth-submit mt-6 w-full" type="submit" loading={isSubmitting} disabled={loading || isSubmitting || googleLoading || !canSubmitEmail || (register && (!question.data || question.isFetching || question.isError))}>{isDemoAuthEnabled ? 'Sign in to demo' : 'Continue with email code'}<ArrowRight size={17}/></Button>
          {isFirebaseConfigured && <p className="mt-3 text-center text-xs leading-5 text-muted">{register ? 'We’ll email you a confirmation link and a code.' : 'We’ll email you a code to complete sign-in.'}</p>}
          {!canSubmitEmail && <p role="status" className="mt-4 text-sm leading-6 text-muted">{register ? 'Registration is temporarily unavailable.' : 'Email sign-in is temporarily unavailable.'}</p>}
        </form>
        {isDemoAuthEnabled && !register && <div className="auth-demo mt-5 rounded-xl p-4 text-sm"><p className="font-bold text-brand-700">Local demo · no email verification</p><p className="mt-1 text-muted"><span className="font-semibold">mila@skillswap.dev</span> · password: <span className="font-semibold">skillswap</span></p></div>}
        <p className="mt-7 text-center text-sm text-muted">{register ? 'Already have an account?' : 'New to SkillSwap?'} <Link className="font-bold text-brand-700 hover:text-brand-600" to={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link></p>
      </section>
      {challenge && <EmailCodeForm key={challenge.challengeId} challenge={challenge} email={challengeEmail} onChallenge={setChallenge} onCancel={() => { setChallenge(null); setServerError(''); setGoogleError(''); if (register) refreshQuestion() }} />}
    </div>
    <footer className="auth-footer flex flex-wrap items-center justify-center gap-x-4 gap-y-2"><span>© 2026 SkillSwap</span><a href="/about.html" className="underline underline-offset-4">About SkillSwap</a><a href="/privacy.html" className="underline underline-offset-4">Privacy Policy</a><a href="/terms.html" className="underline underline-offset-4">Terms of Service</a></footer>
  </main>
}

function Field({ label, error, className = '', children }: { label: string; error?: string; className?: string; children: React.ReactNode }) { return <label className={`block ${className}`}><span className="label">{label}</span>{children}{error && <span className="mt-1.5 block text-xs font-semibold text-red-600">{error}</span>}</label> }
