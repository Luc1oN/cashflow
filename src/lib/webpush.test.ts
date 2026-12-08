import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { b64urlDecode, b64urlEncode, encryptPayload, isPushEndpoint, vapidAuthorization } from './webpush'

const utf8 = new TextEncoder()

// RFC 8291 Appendix A: the published end-to-end example.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}

async function ecdhPair(publicB64: string, privateB64: string): Promise<CryptoKeyPair> {
  const pub = b64urlDecode(publicB64)
  const jwk = { kty: 'EC', crv: 'P-256', x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), d: privateB64, ext: true }
  return {
    publicKey: await crypto.subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
    privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
  }
}

async function hkdf(salt: BufferSource, ikm: BufferSource, info: string | BufferSource, length: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const infoBytes = typeof info === 'string' ? utf8.encode(info) : info
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: infoBytes }, key, length * 8))
}

/** What a browser does on receipt, written out independently of the sender. */
async function browserDecrypt(body: Uint8Array, ua: CryptoKeyPair, uaPublicB64: string, authB64: string): Promise<string> {
  const salt = body.slice(0, 16)
  const idlen = body[20]
  const asPublic = body.slice(21, 21 + idlen)
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256))
  const uaPublic = b64urlDecode(uaPublicB64)
  const info = new Uint8Array([...utf8.encode('WebPush: info\0'), ...uaPublic, ...asPublic])
  const ikm = await hkdf(b64urlDecode(authB64), shared, info, 32)
  const cek = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), 'AES-GCM', false, ['decrypt'])
  const nonce = await hkdf(salt, ikm, 'Content-Encoding: nonce\0', 12)
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, cek, body.slice(21 + idlen)))
  expect(plain[plain.length - 1]).toBe(2) // last-record delimiter
  return new TextDecoder().decode(plain.slice(0, -1))
}

describe('encryptPayload', () => {
  it('reproduces the RFC 8291 example byte for byte', async () => {
    const serverKeys = await ecdhPair(RFC.asPublic, RFC.asPrivate)
    const body = await encryptPayload(utf8.encode(RFC.plaintext), RFC.uaPublic, RFC.auth, { salt: b64urlDecode(RFC.salt), serverKeys })
    expect(b64urlEncode(body)).toBe(RFC.body)
  })

  it('round-trips with fresh random keys', async () => {
    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
    const uaPublic = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey)))
    const auth = b64urlEncode(crypto.getRandomValues(new Uint8Array(16)))
    const message = JSON.stringify({ title: 'Pay day tomorrow', body: 'Salary, €3,100.00' })
    const body = await encryptPayload(utf8.encode(message), uaPublic, auth)
    expect(await browserDecrypt(body, ua, uaPublic, auth)).toBe(message)
  })

  it('decrypts the RFC example with the browser side of the keys', async () => {
    const ua = await ecdhPair(RFC.uaPublic, RFC.uaPrivate)
    expect(await browserDecrypt(b64urlDecode(RFC.body), ua, RFC.uaPublic, RFC.auth)).toBe(RFC.plaintext)
  })
})

describe('vapidAuthorization', () => {
  it('signs a one-hour token for the push service origin', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const publicKey = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)

    const value = await vapidAuthorization('https://web.push.apple.com/QGabc123', { publicKey, privateJwk }, 'https://luc1on.github.io/cashflow/', 1_000_000)
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(value)
    expect(match).not.toBeNull()
    const [, h, c, sig, k] = match!
    expect(k).toBe(publicKey)
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(h)))).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(c)))).toEqual({
      aud: 'https://web.push.apple.com', exp: 1_003_600, sub: 'https://luc1on.github.io/cashflow/',
    })
    const verifyKey = await crypto.subtle.importKey('raw', b64urlDecode(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, b64urlDecode(sig), utf8.encode(`${h}.${c}`))).toBe(true)
  })
})

describe('isPushEndpoint', () => {
  it('accepts the browser push services', () => {
    expect(isPushEndpoint('https://web.push.apple.com/QGuD8')).toBe(true)
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc:def')).toBe(true)
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/gAAA')).toBe(true)
    expect(isPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true)
  })
  it('refuses anything else', () => {
    expect(isPushEndpoint('http://web.push.apple.com/x')).toBe(false)
    expect(isPushEndpoint('https://web.push.apple.com.evil.example/x')).toBe(false)
    expect(isPushEndpoint('https://169.254.169.254/latest')).toBe(false)
    expect(isPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false)
    expect(isPushEndpoint('not a url')).toBe(false)
  })
})

it('the Edge Function copy matches src/lib/webpush.ts', () => {
  const src = readFileSync(new URL('./webpush.ts', import.meta.url), 'utf8')
  const copy = readFileSync(new URL('../../supabase/functions/reminders/webpush.ts', import.meta.url), 'utf8')
  expect(copy).toBe(src)
})
