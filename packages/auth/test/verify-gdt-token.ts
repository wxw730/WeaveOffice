import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv } from 'node:crypto'

import { decryptGdtToken, decryptGdtUserId, GdtTokenDecryptionError, MAX_GDT_TOKEN_LENGTH } from '../src/gdt-token.js'

const sample = 'ylohFARcnYPRqDUeOKAS44OvskR2KE0msCuurmzX3KU%3D'
const expected = 'w14645,20261029133928'
const key = Buffer.from('MEQyQjE1N0E5RTE1Njk0Ng==', 'base64')
let checks = 0

function encrypt(value: string | Uint8Array, padding = true): string {
  const cipher = createCipheriv('sm4-cbc', key, key)
  cipher.setAutoPadding(padding)
  return Buffer.concat([cipher.update(value), cipher.final()]).toString('base64')
}

function expectInvalid(token: string): void {
  assert.throws(() => decryptGdtToken(token), error => {
    assert.ok(error instanceof GdtTokenDecryptionError)
    assert.equal(error.message, 'GDT token 格式无效或无法解密。')
    assert.equal(error.cause, undefined, 'Never attach secrets or OpenSSL error details')
    return true
  })
  checks++
}

assert.equal(decryptGdtToken(sample), expected, 'Decrypt the user-supplied screenshot token, not a generated substitute')
checks++
assert.equal(decryptGdtToken(decodeURIComponent(sample)), expected)
checks++
assert.equal(encrypt(expected), decodeURIComponent(sample), 'The exact plaintext re-encrypts to the supplied ciphertext')
checks++

// The usual ECB candidate does not match this sample. Production must not try
// multiple algorithms and silently accept whichever happens to have padding.
assert.throws(() => {
  const decipher = createDecipheriv('sm4-ecb', key, null)
  Buffer.concat([decipher.update(Buffer.from(decodeURIComponent(sample), 'base64')), decipher.final()])
})
checks++

for (const plaintext of [
  '', 'A10001', 'w14645,20261029133928', '用户甲,20261029133928',
  '{"userId":"A10001","time":"20261029133928"}',
  'a'.repeat(16), 'a'.repeat(17), 'a'.repeat(255),
]) {
  const encoded = encrypt(plaintext)
  assert.equal(decryptGdtToken(encoded), plaintext)
  assert.equal(decryptGdtToken(encodeURIComponent(encoded)), plaintext)
  checks += 2
}

// Construct a valid ciphertext with '+' and '/' to check URL/form decoding rules.
let specialBase64 = ''
for (let index = 0; index < 100; index++) {
  const candidate = encrypt(`integration_${index},20261029133928`)
  if (candidate.includes('+') && candidate.includes('/')) { specialBase64 = candidate; break }
}
assert.ok(specialBase64.includes('+') && specialBase64.includes('/'))
assert.equal(decryptGdtToken(specialBase64), decryptGdtToken(encodeURIComponent(specialBase64)))
checks++

for (const token of [
  '', ' ', '\n', 'not-base64', '%', '%ZZ', 'AAAA===', 'AAAA\n',
  'AA==', 'AAAA', '====', 'AAAA====', '*'.repeat(44),
  encodeURIComponent(sample), // Double encoding must not silently decode twice.
  `${decodeURIComponent(sample)}\n`, ` ${decodeURIComponent(sample)}`,
  'A'.repeat(MAX_GDT_TOKEN_LENGTH + 1),
  Buffer.alloc(15).toString('base64'), Buffer.alloc(17).toString('base64'),
  encrypt(Buffer.alloc(16), false), // Decrypted last byte 0 is invalid PKCS#7 padding.
  encrypt(new Uint8Array([0xff, 0xfe])), // Padding is valid, UTF-8 is not.
]) expectInvalid(token)

assert.equal(decryptGdtUserId(sample), 'w14645')
checks++
for (const userId of ['A10001', '00123', 'a.B_-9', 'A'.repeat(36)]) {
  assert.equal(decryptGdtUserId(encrypt(`${userId},20261029133928`)), userId)
  checks++
}
for (const plaintext of ['A10001,', 'A10001,not-a-date', 'A10001,more,fields']) {
  assert.equal(decryptGdtUserId(encrypt(plaintext)), 'A10001', 'Only the prefix is interpreted')
  checks++
}
for (const plaintext of [
  '', 'A10001', ',20261029133928', ' A10001,tail', 'A10001 ,tail',
  'A10001\n,tail', '用户甲,tail', '_A10001,tail', 'A@10001,tail',
  `${'A'.repeat(37)},tail`, '{"userId":"A10001","time":"20261029133928"}',
]) {
  assert.throws(() => decryptGdtUserId(encrypt(plaintext)), GdtTokenDecryptionError)
  checks++
}

console.log(`GDT token decryption passed: ${checks} checks; supplied sample, exact re-encryption, UTF-8 strings, URL/Base64 encoding, size limits, padding and invalid inputs. No database or login calls.`)
