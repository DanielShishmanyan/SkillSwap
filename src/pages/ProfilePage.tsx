import { useMutation } from '@tanstack/react-query'
import { Edit3, Save, ShieldCheck, Sparkles, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../app/app-store.context'
import { ProfileAchievements, ProfileAvailability, ProfileHero, ProfileSkills } from '../components/users/ProfileSections'
import { useAuth } from '../features/auth/AuthProvider'
import { authErrorMessage } from '../features/auth/auth-errors'
import { authService } from '../features/auth/auth.service'
import { isDemoAuthEnabled } from '../firebase/firebase.config'
import { levelProgress } from '../features/gamification/gamification.service'

export function ProfilePage() {
  const { currentUser, profileLoading, profileUnavailable, reloadProfile, saveProfileText } = useAppStore()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [bio, setBio] = useState(currentUser.bio)
  const [location, setLocation] = useState(currentUser.location)
  const progress = levelProgress(currentUser.xp)
  const edit = () => { setBio(currentUser.bio); setLocation(currentUser.location); setEditing(true) }
  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      await saveProfileText({ bio: bio.trim(), location: location.trim() })
      setEditing(false)
      toast.success('Profile saved')
    } catch {
      toast.error('Could not save your profile. Please try again.')
    } finally {
      setSaving(false)
    }
  }
  return <main className="profile-page"><div className="profile-backdrop" aria-hidden="true" /><div className="page-shell profile-content">
    <ProfileHero user={currentUser} own actions={<button type="button" className="profile-secondary" onClick={edit} disabled={editing || profileLoading || profileUnavailable}><Edit3 size={15} />Edit profile</button>} />
    <div className="profile-layout">
      <div className="profile-main">
        <section className="profile-section profile-about"><div className="profile-section-heading"><div><p className="profile-eyebrow">A LITTLE ABOUT YOU</p><h2>Your story starts here.</h2></div></div>
          {profileLoading && <p role="status">Loading your saved profile…</p>}
          {profileUnavailable && <p role="alert">Could not load your saved profile. <button className="underline" type="button" onClick={reloadProfile}>Try again</button></p>}
          {editing ? <form className="profile-editor" onSubmit={event => { event.preventDefault(); void save() }}><label htmlFor="profile-location">Where you’re based</label><input id="profile-location" value={location} onChange={event => setLocation(event.target.value)} placeholder="City or online" maxLength={120} disabled={saving} autoFocus /><label htmlFor="profile-bio">A little introduction</label><textarea id="profile-bio" rows={5} value={bio} onChange={event => setBio(event.target.value)} placeholder="What do you enjoy sharing? What would you love to learn?" maxLength={2000} disabled={saving} /><div><button className="profile-primary" type="submit" disabled={saving}><Save size={15} />{saving ? 'Saving…' : 'Save changes'}</button><button className="profile-secondary" type="button" disabled={saving} onClick={() => setEditing(false)}><X size={15} />Cancel</button></div></form>
            : !profileLoading && !profileUnavailable && <p className="profile-bio">{currentUser.bio || 'Tell people a little about yourself, what you know, and what sparks your curiosity.'}</p>}
        </section>
        <ProfileSkills user={currentUser} own />
      </div>
      <aside className="profile-sidebar">
        <section className="profile-section profile-growth"><h2><Sparkles size={17} />A little growth, every day</h2><div><strong>Level {currentUser.level}</strong><span>{currentUser.xp} total XP</span></div><progress max={progress.required} value={progress.current} aria-label="Progress toward your next level" /><p>{progress.required - progress.current} XP to Level {currentUser.level + 1}</p></section>
        <ProfileAvailability user={currentUser} />
        {!isDemoAuthEnabled && <AccountSecurity />}
        <ProfileAchievements user={currentUser} own />
      </aside>
    </div>
  </div></main>
}

function AccountSecurity() {
  const { user } = useAuth()
  const sessions = useMutation({ mutationFn: authService.endOtherSessions })
  return <section className="profile-section" aria-labelledby="profile-security">
    <h2 id="profile-security"><ShieldCheck size={18} aria-hidden="true" />Account security</h2>
    <p className="mt-3 text-sm font-semibold text-ink">Email verified</p>
    <p className="mt-1 break-all text-sm text-muted">{user?.email}</p>
    <p className="mb-3 mt-4 text-sm text-muted" id="profile-session-description">Keep this session and sign out everywhere else.</p>
    <button className="profile-secondary" type="button" disabled={sessions.isPending} aria-describedby="profile-session-description" onClick={() => sessions.mutate()}>
      {sessions.isPending ? 'Signing out…' : 'Sign out other sessions'}
    </button>
    {sessions.isSuccess && <p className="mt-3 text-sm text-brand-700" role="status">{sessions.data.revoked > 0 ? 'Your other sessions were signed out.' : 'You have no other active sessions.'}</p>}
    {sessions.isError && <p className="mt-3 text-sm text-red-700" role="alert">{authErrorMessage(sessions.error)}</p>}
  </section>
}
