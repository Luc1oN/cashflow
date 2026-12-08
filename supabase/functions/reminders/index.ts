// Reminders — Supabase Edge Function.
//
// Every 15 minutes the pg_cron job `cashflow-reminders` POSTs here (see
// migrations/00000000000009_reminders.sql). For each person with a device
// subscribed it works out, in their own time zone, which reminders are due —
// pay day, bills and planned payments the evening before, and a nudge if the
// day isn't settled — and sends each one once as a Web Push notification.
//
// A signed-in person may also POST {"action":"test"} for a test notification
// on their own devices (Settings → Reminders → Send a test).
//
// Deployed with verify_jwt OFF, because the cron job has no user token. Every
// caller proves itself here instead: the cron job with the shared secret from
// Vault, people with their own session token.
//
// rules.ts and webpush.ts are byte-for-byte copies of src/lib/reminders.ts and
// src/lib/webpush.ts (the app's tests check this). Edit those, then copy.
//
// Deploy: through the Supabase integration, with verify_jwt false.

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { DEFAULT_PREFS, noticesDue, type Notice, type ReminderData, type ReminderPrefs } from './rules.ts'
import { b64urlEncode, sendPush, type PushResult, type PushTarget, type VapidKeys } from './webpush.ts'

const VAPID_SUBJECT = 'https://luc1on.github.io/cashflow/'
const ALLOWED_ORIGINS = ['https://luc1on.github.io', 'http://localhost:5173', 'http://localhost:5181', 'http://localhost:5191']
const LOCALES: Record<string, string> = { GBP: 'en-GB', EUR: 'en-IE', USD: 'en-US' }
// How long a push service keeps trying an offline phone. Past this the
// reminder is stale (tomorrow has become today), so it is dropped instead.
const TTL_SECONDS: Record<string, number> = { payday: 6 * 3600, bills: 6 * 3600, planned: 6 * 3600, settle: 2 * 3600, test: 600 }

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

/** Constant-time compare, so a wrong secret can't be recovered a byte at a time. */
function secretMatches(provided: string, expected: string): boolean {
  const a = new TextEncoder().encode(provided)
  const b = new TextEncoder().encode(expected)
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function moneyFormatter(currency: string): (n: number) => string {
  const code = LOCALES[currency] ? currency : 'EUR'
  const fmt = new Intl.NumberFormat(LOCALES[code], { style: 'currency', currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (n) => fmt.format(n)
}

/** The stored push key pair, creating it on the very first run. */
async function vapidKeys(admin: SupabaseClient, stored: string | null): Promise<VapidKeys> {
  if (stored) return JSON.parse(stored)
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const fresh: VapidKeys = {
    publicKey: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
  }
  const { data, error } = await admin.rpc('reminders_save_vapid', { p_keys: JSON.stringify(fresh) })
  if (error || !data) throw new Error(`Could not store push keys: ${error?.message ?? 'no data'}`)
  return JSON.parse(data as string) // whichever pair won, if two runs raced
}

interface SubRow extends PushTarget { user_id: string }

/** Send one notice to every device a person has; tidy away dead devices. */
async function deliver(admin: SupabaseClient, subs: SubRow[], notice: Notice | { kind: 'test'; title: string; body: string }, vapid: VapidKeys): Promise<PushResult[]> {
  const message = { title: notice.title, body: notice.body, tag: notice.kind, url: '#/' }
  const results = await Promise.all(subs.map((s) => sendPush(s, message, vapid, VAPID_SUBJECT, TTL_SECONDS[notice.kind] ?? 3600)
    .catch((e): PushResult => ({ endpoint: s.endpoint, status: 0, ok: false, gone: false, detail: String(e).slice(0, 200) }))))
  const gone = results.filter((r) => r.gone).map((r) => r.endpoint)
  if (gone.length > 0) await admin.from('push_subscriptions').delete().in('endpoint', gone)
  return results
}

async function runSchedule(admin: SupabaseClient, vapid: VapidKeys) {
  const now = new Date()
  const { data: subs, error: subsError } = await admin.from('push_subscriptions').select('user_id, endpoint, p256dh, auth')
  if (subsError) throw new Error(subsError.message)
  if (!subs || subs.length === 0) return { people: 0, sent: 0, failed: 0 }

  const userIds = [...new Set(subs.map((s) => s.user_id as string))]
  const since = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10)
  const [settings, profiles, income, bills, planned, log] = await Promise.all([
    admin.from('reminder_settings').select('*').in('user_id', userIds),
    admin.from('profiles').select('id, currency, last_settled_date').in('id', userIds),
    admin.from('income').select('user_id, name, amount, frequency, income_type, next_date, is_active').in('user_id', userIds).eq('is_active', true),
    admin.from('bills').select('user_id, name, amount, frequency, next_due_date, is_active').in('user_id', userIds).eq('is_active', true),
    admin.from('planned_expenses').select('user_id, name, amount, date, is_completed').in('user_id', userIds).eq('is_completed', false),
    admin.from('reminder_log').select('user_id, kind, for_date').in('user_id', userIds).gte('for_date', since),
  ])
  for (const r of [settings, profiles, income, bills, planned, log]) if (r.error) throw new Error(r.error.message)

  let sent = 0
  let failed = 0
  for (const userId of userIds) {
    const row = settings.data!.find((s) => s.user_id === userId)
    const prefs: ReminderPrefs = row
      ? { payday: row.payday, bills: row.bills, planned: row.planned, settle: row.settle, heads_up_time: row.heads_up_time, settle_time: row.settle_time }
      : DEFAULT_PREFS
    const profile = profiles.data!.find((p) => p.id === userId)
    const mine = <T extends { user_id: string }>(rows: T[]) => rows.filter((r) => r.user_id === userId)
    const data: ReminderData = { income: mine(income.data!), bills: mine(bills.data!), planned: mine(planned.data!) }
    const alreadySent = new Set(mine(log.data!).map((l) => `${l.kind}:${l.for_date}`))

    const { date, notices } = noticesDue({
      now,
      timeZone: row?.time_zone ?? 'Europe/Dublin',
      prefs,
      lastSettled: profile?.last_settled_date ?? null,
      data,
      money: moneyFormatter(profile?.currency ?? 'EUR'),
      alreadySent,
    })

    for (const notice of notices) {
      // Claim first: if another run already claimed it, the insert fails and we skip.
      const { error: claimError } = await admin.from('reminder_log').insert({ user_id: userId, kind: notice.kind, for_date: date })
      if (claimError) continue
      const results = await deliver(admin, subs.filter((s) => s.user_id === userId) as SubRow[], notice, vapid)
      if (results.some((r) => r.ok)) {
        sent++
      } else {
        failed++
        // Nothing reached a device: release the claim so the next run retries.
        await admin.from('reminder_log').delete().match({ user_id: userId, kind: notice.kind, for_date: date })
        console.error('reminder not delivered', notice.kind, results.map((r) => `${r.status} ${r.detail ?? ''}`).join('; '))
      }
    }
  }

  await admin.from('reminder_log').delete().lt('for_date', new Date(now.getTime() - 14 * 86_400_000).toISOString().slice(0, 10))
  return { people: userIds.length, sent, failed }
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req.headers.get('Origin'))
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: config, error: configError } = await admin.rpc('reminders_server_config')
    if (configError || !config?.cron_secret) {
      console.error('reminders_server_config failed', configError?.message)
      return json({ error: 'Reminders are not set up on the server yet' }, 503)
    }
    const body = await req.json().catch(() => ({})) as { action?: string; endpoint?: string }

    // The scheduler.
    const cronSecret = req.headers.get('x-cron-secret')
    if (cronSecret !== null) {
      if (!secretMatches(cronSecret, config.cron_secret)) return json({ error: 'Forbidden' }, 403)
      const vapid = await vapidKeys(admin, config.vapid)
      return json(await runSchedule(admin, vapid))
    }

    // A signed-in person asking for a test on their own device(s).
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    let userId: string | null = null
    if (token) {
      const { data } = await admin.auth.getUser(token)
      userId = data.user?.id ?? null
    }
    if (!userId) return json({ error: 'Not signed in' }, 401)
    if (body.action !== 'test') return json({ error: 'Unknown action' }, 400)

    const vapid = await vapidKeys(admin, config.vapid)
    let query = admin.from('push_subscriptions').select('user_id, endpoint, p256dh, auth').eq('user_id', userId)
    if (body.endpoint) query = query.eq('endpoint', body.endpoint)
    const { data: subs, error } = await query
    if (error) throw new Error(error.message)
    if (!subs || subs.length === 0) return json({ error: 'This device isn’t set up for reminders' }, 404)

    const results = await deliver(admin, subs as SubRow[], {
      kind: 'test', title: 'Reminders are on', body: 'This is how CashFlow reminders will look on this device.',
    }, vapid)
    const ok = results.filter((r) => r.ok).length
    return json({ sent: ok, failed: results.length - ok, statuses: results.map((r) => ({ status: r.status, detail: r.detail })) })
  } catch (e) {
    console.error('reminders failed', e)
    return json({ error: 'Something went wrong sending reminders' }, 500)
  }
})
