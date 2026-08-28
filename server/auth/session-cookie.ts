export const SESSION_COOKIE_NAME = 'weaveoffice_session'

export function readCookie(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null
  }

  for (const cookie of cookieHeader.split(';')) {
    const separatorIndex = cookie.indexOf('=')

    if (separatorIndex < 0) {
      continue
    }

    const name = cookie.slice(0, separatorIndex).trim()

    if (name !== cookieName) {
      continue
    }

    try {
      return decodeURIComponent(cookie.slice(separatorIndex + 1).trim())
    } catch {
      return null
    }
  }

  return null
}

export function readSessionToken(cookieHeader: string | undefined): string | null {
  return readCookie(cookieHeader, SESSION_COOKIE_NAME)
}

export function createSessionCookie(
  token: string,
  expiresAt: Date,
  secure: boolean,
): string {
  const attributes = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${expiresAt.toUTCString()}`,
  ]

  if (secure) {
    attributes.push('Secure')
  }

  return attributes.join('; ')
}

export function createExpiredSessionCookie(secure: boolean): string {
  const attributes = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
  ]

  if (secure) {
    attributes.push('Secure')
  }

  return attributes.join('; ')
}
