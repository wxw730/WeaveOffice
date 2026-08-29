import { createHash, randomBytes } from 'node:crypto'

const SHARE_TOKEN_BYTES = 32
export const MAX_DOCUMENT_SHARE_TOKEN_LENGTH = 128

export function createDocumentShareToken(): string {
  return randomBytes(SHARE_TOKEN_BYTES).toString('base64url')
}

export function hashDocumentShareToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function isValidDocumentShareToken(token: string): boolean {
  return token.length >= 32 && token.length <= MAX_DOCUMENT_SHARE_TOKEN_LENGTH
}

export function createDocumentShareTokenHint(token: string): string {
  return token.slice(-8)
}
