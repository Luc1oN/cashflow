// Web Push sender for the `reminders` Edge Function: message encryption
// (RFC 8291, aes128gcm) and VAPID sender identity (RFC 8292), built on
// WebCrypto alone so the same code runs in Deno and under the Node test runner.
//
// Server-only: the app never imports this. supabase/functions/reminders/webpush.ts
// is a byte-for-byte copy; webpush.test.ts fails if the two drift apart.

export interface PushTarget {
  endpoint: string
  /** The browser's public key, base64url (65-byte uncompressed P-256 point). */
  p256dh: string
  /** The browser's 16-byte auth secret, base64url. */
  auth: string
}

export interface VapidKeys {
  /** base64url raw public key, the same value the app subscribes with. */
  publicKey: string
  privateJwk: JsonWebKey
}

export interface PushResult {
  endpoint: string
  status: number
  ok: boolean
  /** The subscription no longer exists (unsubscribed, app removed): delete it. */
  gone: boolean
  detail?: string
}

const utf8 = new TextEncoder()
const RECORD_SIZE = 4096

export function b64urlEncode(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Return types are left to inference on purpose: TypeScript 5.7+ then sees a
// Uint8Array on its own ArrayBuffer, which is what WebCrypto's types ask for.
export function b64urlDecode(s: string) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

async function hkdf(salt: BufferSource, ikm: BufferSource, info: BufferSource, length: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

/**
 * Encrypts one push message for one browser (RFC 8291 section 3, single
 * aes128gcm record). `fixed` pins the salt and server key pair; only the RFC
 * test vector uses it, real sends always get fresh random ones.
 */
export async function encryptPayload(
  plaintext: Uint8Array,
  p256dh: string,
  auth: string,
  fixed?: { salt: Uint8Array; serverKeys: CryptoKeyPair },
) {
  const uaPublic = b64urlDecode(p256dh)
  const authSecret = b64urlDecode(auth)
  if (plaintext.length + 17 > RECORD_SIZE) throw new Error('Push message too long')

  const serverKeys = fixed?.serverKeys
    ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeys.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, serverKeys.privateKey, 256))

  const ikm = await hkdf(authSecret, ecdhSecret, concat(utf8.encode('WebPush: info\0'), uaPublic, asPublic), 32)
  const salt = fixed ? new Uint8Array(fixed.salt) : crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, utf8.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, utf8.encode('Content-Encoding: nonce\0'), 12)

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 0x02 marks the last (and only) record; no padding.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))))

  const header = new Uint8Array(21 + asPublic.length)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, RECORD_SIZE)
  header[20] = asPublic.length
  header.set(asPublic, 21)
  return concat(header, cipher)
}

/** The `Authorization: vapid …` header value for one push service. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, subject: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64urlEncode(utf8.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  // One hour: well inside every push service's 24-hour limit.
  const claims = b64urlEncode(utf8.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 3600, sub: subject })))
  const { kty, crv, x, y, d } = vapid.privateJwk
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  // WebCrypto's ECDSA signature is already the raw r||s form JWT expects.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(`${header}.${claims}`)))
  return `vapid t=${header}.${claims}.${b64urlEncode(signature)}, k=${vapid.publicKey}`
}

const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']

/**
 * Only ever POST to a real browser push service. Endpoints are supplied by
 * the browser but stored by the client, so without this a signed-in user
 * could point the server at any URL they liked.
 */
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'https:' || url.port !== '') return false
    return PUSH_HOSTS.includes(url.hostname) || url.hostname.endsWith('.notify.windows.com')
  } catch {
    return false
  }
}

export async function sendPush(
  target: PushTarget,
  message: unknown,
  vapid: VapidKeys,
  subject: string,
  ttlSeconds: number,
): Promise<PushResult> {
  if (!isPushEndpoint(target.endpoint)) {
    return { endpoint: target.endpoint, status: 0, ok: false, gone: true, detail: 'Not a push service' }
  }
  const body = await encryptPayload(utf8.encode(JSON.stringify(message)), target.p256dh, target.auth)
  const res = await fetch(target.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(target.endpoint, vapid, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttlSeconds),
      Urgency: 'normal',
    },
    body,
  })
  const detail = res.ok ? undefined : (await res.text().catch(() => '')).slice(0, 300)
  return { endpoint: target.endpoint, status: res.status, ok: res.ok, gone: res.status === 404 || res.status === 410, detail }
}
