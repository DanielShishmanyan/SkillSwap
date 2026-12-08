// Match the password policy enforced by Firebase Authentication for new passwords.
export const passwordRequirements = [
  { label: '12 to 128 characters', met: value => value.length >= 12 && value.length <= 128 },
  { label: 'An uppercase letter (A–Z)', met: value => /[A-Z]/.test(value) },
  { label: 'A lowercase letter (a–z)', met: value => /[a-z]/.test(value) },
  { label: 'A number (0–9)', met: value => /[0-9]/.test(value) },
  { label: 'A special character, such as !, @ or #', met: value => /[\^$*.[\]{}()?"!@#%&/\\,><':;|_~\x60-]/.test(value) },
]

export function isRegistrationPassword(value) {
  return passwordRequirements.every(requirement => requirement.met(value))
}
