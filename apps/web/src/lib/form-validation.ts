const EMAIL_ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export function isValidEmailAddress(value: string): boolean {
  const normalizedValue = value.trim()
  return (
    normalizedValue.length <= 320 &&
    EMAIL_ADDRESS_PATTERN.test(normalizedValue)
  )
}
