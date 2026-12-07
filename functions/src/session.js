import { SESSION_LIFETIME_SECONDS } from './otp.js'

export function isVerifiedSession(identity, now = Date.now()) {
  const verifiedAt = identity?.otp_verified_at
  return identity?.firebase?.sign_in_provider === 'custom' && identity.email_otp === true
    && identity.email_verified === true && /^[A-Za-z0-9_-]{43}$/.test(identity.session_id ?? '')
    && Number.isInteger(verifiedAt) && verifiedAt * 1000 <= now
    && now < (verifiedAt + SESSION_LIFETIME_SECONDS) * 1000
}

export const sessionRef = (db, sessionId) => db.collection('authSessions').doc(sessionId)

export function isActiveSession(record, uid, now = Date.now()) {
  return Boolean(record && record.uid === uid && record.expiresAt.toMillis() > now)
}
