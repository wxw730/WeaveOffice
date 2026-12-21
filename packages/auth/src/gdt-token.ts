import { createDecipheriv } from 'node:crypto'

const SM4_BLOCK_BYTES = 16
export const MAX_GDT_TOKEN_LENGTH = 4096

// Capture the key once per API instance. Keep raw key material out of config dumps.
export function createGdtUserIdDecryptor(value: string | undefined): ((token: string) => string) | undefined {
  const encoded = value?.trim()
  if (!encoded) return undefined
  const key = encoded.length === 24 ? Buffer.from(encoded, 'base64') : undefined
  if (key?.length !== SM4_BLOCK_BYTES || key.toString('base64') !== encoded) {
    throw new TypeError('GDT_SECRET_KEY_BASE64 must be standard Base64 encoding exactly 16 bytes.')
  }
  return token => decryptGdtUserId(token, key)
}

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
export function decryptGdtToken(token: string, key: Buffer): string {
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

    const decipher = createDecipheriv('sm4-cbc', key, key)
    decipher.setAutoPadding(true)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
  } catch {
    // Do not leak OpenSSL details, the supplied ciphertext or plaintext in errors.
    throw new GdtTokenDecryptionError()
  }
}

/** Read the confirmed identity prefix only; the suffix has no expiry semantics yet. */
export function decryptGdtUserId(token: string, key: Buffer): string {
  const plaintext = decryptGdtToken(token, key)
  const separator = plaintext.indexOf(',')
  const userId = separator > 0 ? plaintext.slice(0, separator) : ''
  // Match host-login's textual, case-preserving identifier rules. Never trim,
  // coerce to Number, or accept the entire plaintext if its separator is missing.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(userId)) {
    throw new GdtTokenDecryptionError()
  }
  return userId
}
