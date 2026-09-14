const USER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

export function isValidUserId(value: string): boolean {
  const normalizedValue = value.trim()
  return (
    normalizedValue.length <= 36 &&
    USER_ID_PATTERN.test(normalizedValue)
  )
}
