import { createDecipheriv } from 'node:crypto'

// Temporary server-side integration key, explicitly supplied by the caller.
// Never import this module from browser code or return the key in an API response.
const GDT_SECRET_KEY_BASE64 = 'MEQyQjE1N0E5RTE1Njk0Ng=='
const GDT_SM4_KEY = Buffer.from(GDT_SECRET_KEY_BASE64, 'base64')
const SM4_BLOCK_BYTES = 16
export const MAX_GDT_TOKEN_LENGTH = 4096

export class GdtTokenDecryptionError extends Error {
  constructor() {
    super('GDT token 格式无效或无法解密。')
    this.name = 'GdtTokenDecryptionError'
  }
}

/**
 * Decode standard Base64 (optionally URL-escaped once), then decrypt SM4-CBC
 * with PKCS#7 padding and IV equal to the decoded key. These parameters match
 * the supplied integration sample; they are not universal SM4 defaults.
 * Returns the entire UTF-8 plaintext. No identity/time validation or login.
 * CBC alone does not authenticate a token or prevent replay/tampering.
 */
export function decryptGdtToken(token: string): string {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_GDT_TOKEN_LENGTH) {
    throw new GdtTokenDecryptionError()
  }

  try {
    // Do not use form/query decoding: '+' is a valid Base64 character, not a space.
    const encoded = decodeURIComponent(token)
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
      throw new GdtTokenDecryptionError()
    }
    const ciphertext = Buffer.from(encoded, 'base64')
    if (
      ciphertext.length === 0 || ciphertext.length % SM4_BLOCK_BYTES !== 0 ||
      ciphertext.toString('base64') !== encoded
    ) {
      throw new GdtTokenDecryptionError()
    }

    const decipher = createDecipheriv('sm4-cbc', GDT_SM4_KEY, GDT_SM4_KEY)
    decipher.setAutoPadding(true)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
  } catch {
    // Do not leak OpenSSL details, the supplied ciphertext or plaintext in errors.
    throw new GdtTokenDecryptionError()
  }
}

/** Read the confirmed identity prefix only; the suffix has no expiry semantics yet. */
export function decryptGdtUserId(token: string): string {
  const plaintext = decryptGdtToken(token)
  const separator = plaintext.indexOf(',')
  const userId = separator > 0 ? plaintext.slice(0, separator) : ''
  // Match host-login's textual, case-preserving identifier rules. Never trim,
  // coerce to Number, or accept the entire plaintext if its separator is missing.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(userId)) {
    throw new GdtTokenDecryptionError()
  }
  return userId
}
