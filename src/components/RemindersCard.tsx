import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'
import { DEFAULT_PREFS, type ReminderPrefs } from '../lib/reminders'
import { deviceTimeZone, disablePush, enablePush, isIos, pushState, resyncPush, sendTestPush, type PushState } from '../lib/push'
import { Button, Card, Field, Select, Toggle } from './ui'

interface SettingsRow extends ReminderPrefs { time_zone: string }

// Half-hour steps through the waking day.
const TIMES = Array.from({ length: 35 }, (_, i) => {
  const minutes = 6 * 60 + i * 30
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
})

export default function RemindersCard() {
  const { user } = useAuth()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [device, setDevice] = useState<PushState>('loading')
  const [busy, setBusy] = useState<'enable' | 'disable' | 'test' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    pushState().then((s) => {
      if (!live) return
      setDevice(s)
      // Keep the server's copy of this device current (it drops dead ones).
      if (s === 'on') resyncPush().catch(() => {})
    })
    return () => { live = false }
  }, [])

  const settingsQuery = useQuery({
    queryKey: ['reminder_settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('reminder_settings').select('*').eq('user_id', user!.id).maybeSingle()
      if (error) throw new Error(error.message)
      return data as SettingsRow | null
    },
    enabled: !!user,
  })
  const prefs: ReminderPrefs = settingsQuery.data ?? DEFAULT_PREFS
  const timeZone = settingsQuery.data?.time_zone ?? deviceTimeZone()

  const savePrefs = async (values: Partial<ReminderPrefs>, quiet = false) => {
    const next: SettingsRow = {
      payday: prefs.payday, bills: prefs.bills, planned: prefs.planned, settle: prefs.settle,
      heads_up_time: prefs.heads_up_time, settle_time: prefs.settle_time,
      ...values,
      time_zone: deviceTimeZone(),
    }
    // Show the change at once, so a second quick toggle builds on the first.
    queryClient.setQueryData(['reminder_settings'], next)
    const { error } = await supabase.from('reminder_settings').upsert({ user_id: user!.id, ...next, updated_at: new Date().toISOString() })
    if (error) { toast(error.message, 'bad'); return }
    if (!quiet) toast('Settings saved')
    queryClient.invalidateQueries({ queryKey: ['reminder_settings'] })
  }

  const turnOn = async () => {
    setError(null)
    setBusy('enable')
    try {
      const state = await enablePush()
      setDevice(state)
      if (state === 'on') {
        await savePrefs({}, true) // records this device's time zone
        toast('Reminders on for this device')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t turn reminders on')
    }
    setBusy(null)
  }

  const turnOff = async () => {
    setError(null)
    setBusy('disable')
    try {
      await disablePush()
      setDevice('off')
      toast('Reminders off for this device')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t turn reminders off')
    }
    setBusy(null)
  }

  const test = async () => {
    setError(null)
    setBusy('test')
    try {
      await sendTestPush()
      toast('Test sent. It should arrive in a few seconds')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The test couldn’t be sent')
    }
    setBusy(null)
  }

  const hm = (t: string) => t.slice(0, 5)

  return (
    <Card className="space-y-4 p-5">
      <h2 className="font-display text-lg font-medium text-ink">Reminders</h2>

      <div>
        {device === 'on' ? (
          <>
            <p className="mb-1 flex items-center gap-2 text-sm font-medium text-ink">
              <Check size={16} strokeWidth={1.5} aria-hidden className="text-accent" /> On for this device
            </p>
            <p className="mb-3 text-xs text-slate2">Turn reminders on separately on each phone or computer you want them on.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={test} disabled={busy !== null}>{busy === 'test' ? 'Sending…' : 'Send a test'}</Button>
              <Button variant="ghost" onClick={turnOff} disabled={busy !== null}>{busy === 'disable' ? 'Turning off…' : 'Turn off'}</Button>
            </div>
          </>
        ) : device === 'off' ? (
          <>
            <p className="mb-3 text-xs text-slate2">
              Get a notification on this device the evening before pay day, bills and planned payments, and a nudge if
              the day isn&rsquo;t settled.
            </p>
            <Button onClick={turnOn} disabled={busy !== null}>{busy === 'enable' ? 'Turning on…' : 'Turn on for this device'}</Button>
          </>
        ) : device === 'needs-home-screen' ? (
          <p className="text-sm text-slate2">
            On iPhone, reminders work from the Home Screen app. In Safari, tap <span className="font-medium text-ink">Share</span>,
            then <span className="font-medium text-ink">Add to Home Screen</span>, then open CashFlow from that icon and come back here.
          </p>
        ) : device === 'denied' ? (
          <p className="text-sm text-slate2">
            Notifications are blocked for CashFlow on this device.{' '}
            {isIos()
              ? <>Allow them in your iPhone&rsquo;s <span className="font-medium text-ink">Settings → Notifications → CashFlow</span>, then come back here.</>
              : <>Allow them in your browser&rsquo;s site settings for this page, then reload.</>}
          </p>
        ) : device === 'unsupported' ? (
          <p className="text-sm text-slate2">This browser can&rsquo;t show notifications. Use CashFlow from your iPhone&rsquo;s Home Screen, or in Chrome, Edge, Firefox or Safari.</p>
        ) : (
          <p className="text-sm text-slate2">Checking this device…</p>
        )}
        {error && <p className="mt-3 text-sm text-neg" role="alert">{error}</p>}
      </div>

      <div className="space-y-4 border-t border-line pt-4">
        <div>
          <p className="mb-3 text-sm font-medium text-ink">Remind me about</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Toggle checked={prefs.payday} onChange={(v) => savePrefs({ payday: v })} label="Pay day" />
            <Toggle checked={prefs.bills} onChange={(v) => savePrefs({ bills: v })} label="Bills due" />
            <Toggle checked={prefs.planned} onChange={(v) => savePrefs({ planned: v })} label="Planned payments" />
            <Toggle checked={prefs.settle} onChange={(v) => savePrefs({ settle: v })} label="Settling the day" />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Evening-before reminders">
            <Select value={hm(prefs.heads_up_time)} onChange={(e) => savePrefs({ heads_up_time: e.target.value })}>
              {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Settle reminder">
            <Select value={hm(prefs.settle_time)} onChange={(e) => savePrefs({ settle_time: e.target.value })}>
              {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
        </div>
        <p className="text-xs text-slate2">
          Times are {timeZone.replace(/_/g, ' ')} time. The settle reminder only comes if the day isn&rsquo;t settled by then.
        </p>
      </div>
    </Card>
  )
}
