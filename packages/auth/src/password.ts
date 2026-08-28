import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const PASSWORD_FORMAT = 'scrypt-v1'
const SALT_BYTES = 16
const KEY_BYTES = 64
const SCRYPT_MAX_MEMORY_BYTES = 64 * 1024 * 1024
async function derivePasswordKey(
  password: string,
  salt: Uint8Array,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      KEY_BYTES,
      { maxmem: SCRYPT_MAX_MEMORY_BYTES },
      (error, derivedKey) => {
        if (error) {
          reject(error)
          return
        }

        resolve(derivedKey)
      },
    )
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  const key = await derivePasswordKey(password, salt)

  return `${PASSWORD_FORMAT}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function verifyPassword(
  password: string,
  encodedPassword: string,
): Promise<boolean> {
  const [format, encodedSalt, encodedKey] = encodedPassword.split('$')
  let validFormat = format === PASSWORD_FORMAT
  let salt = Buffer.alloc(SALT_BYTES)
  let expectedKey = Buffer.alloc(KEY_BYTES)

  if (validFormat && encodedSalt && encodedKey) {
    try {
      const parsedSalt = Buffer.from(encodedSalt, 'base64url')
      const parsedKey = Buffer.from(encodedKey, 'base64url')

      if (parsedSalt.length === SALT_BYTES && parsedKey.length === KEY_BYTES) {
        salt = parsedSalt
        expectedKey = parsedKey
      } else {
        validFormat = false
      }
    } catch {
      validFormat = false
    }
  } else {
    validFormat = false
  }

  const actualKey = await derivePasswordKey(password, salt)

  return validFormat && timingSafeEqual(actualKey, expectedKey)
}
