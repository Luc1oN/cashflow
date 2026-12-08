import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * Phone reminders, browser side: the service worker (public/sw.js), the
 * device's push subscription, and the `reminders` Edge Function's test send.
 */

export type PushState = 'loading' | 'unsupported' | 'needs-home-screen' | 'denied' | 'off' | 'on'

const BASE = import.meta.env.BASE_URL

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

function supported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Dublin' } catch { return 'Europe/Dublin' }
}

/** Registered at startup so a notification tap can always open the app. */
export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return
  navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }).catch(() => { /* reminders just won't be offered */ })
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration(BASE)
  return (await reg?.pushManager.getSubscription()) ?? null
}

export async function pushState(): Promise<Exclude<PushState, 'loading'>> {
  // iPhone Safari only offers notifications to Home Screen apps.
  if (!supported()) return isIos() && !isStandalone() ? 'needs-home-screen' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return (await currentSubscription()) ? 'on' : 'off'
}

function b64urlToBytes(s: string) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false
  const x = new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}

async function save(sub: PushSubscription): Promise<void> {
  const json = sub.toJSON()
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_user_agent: navigator.userAgent,
  })
  if (error) throw new Error(error.message)
}

/**
 * Must be called straight from a tap: Safari only shows the permission prompt
 * in direct response to one, so the prompt comes before anything else.
 */
export async function enablePush(): Promise<Exclude<PushState, 'loading'>> {
  const permission = await Notification.requestPermission()
  if (permission === 'denied') return 'denied'
  if (permission !== 'granted') return 'off'

  const { data: key, error } = await supabase.rpc('reminders_public_key')
  if (error) throw new Error(error.message)
  if (!key) throw new Error('Reminders are still being set up on the server. Try again in a few minutes.')
  const serverKey = b64urlToBytes(key as string)

  const reg = await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE })
  await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  // A subscription made with a different server key can't receive our pushes.
  if (sub && !sameKey(sub.options.applicationServerKey, serverKey)) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey })
  await save(sub)
  return 'on'
}

/** Re-save this device's subscription, in case the server dropped it. */
export async function resyncPush(): Promise<void> {
  const sub = await currentSubscription()
  if (sub) await save(sub)
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription()
  if (!sub) return
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)
  await sub.unsubscribe()
}

export async function sendTestPush(): Promise<void> {
  const sub = await currentSubscription()
  const { data, error } = await supabase.functions.invoke('reminders', { body: { action: 'test', endpoint: sub?.endpoint } })
  if (error) {
    let message = 'The test couldn’t be sent'
    if (error instanceof FunctionsHttpError) {
      const body = await error.context.json().catch(() => null)
      if (body?.error) message = body.error
    }
    throw new Error(message)
  }
  if (!data || data.sent === 0) {
    const status = data?.statuses?.[0]?.status
    throw new Error(`The phone’s notification service refused the test${status ? ` (${status})` : ''}`)
  }
}
