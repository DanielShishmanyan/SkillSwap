export const passwordRequirements: ReadonlyArray<{
  label: string
  met: (value: string) => boolean
}>

export function isRegistrationPassword(value: string): boolean
