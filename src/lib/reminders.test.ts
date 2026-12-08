import { readFileSync } from 'node:fs'
import { addDays, format, parseISO } from 'date-fns'
import { describe, expect, it } from 'vitest'
import { occurrences } from './forecast'
import {
  DEFAULT_PREFS, addMonthsIso, dueOn, localNow, noticesDue, occurrencesIso, settleNotice, tomorrowNotices,
  waitingToSettle, type ReminderData,
} from './reminders'

const euro = (n: number) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(n)

const data: ReminderData = {
  income: [
    { name: 'Salary', amount: 3100, frequency: 'monthly', income_type: 'salary', next_date: '2026-11-25', is_active: true },
    { name: 'Rent from Joe', amount: '450', frequency: 'monthly', income_type: 'other', next_date: '2026-12-09', is_active: true },
    { name: 'Old job', amount: 2000, frequency: 'monthly', income_type: 'salary', next_date: '2026-12-09', is_active: false },
  ],
  bills: [
    { name: 'Electricity', amount: 85, frequency: 'monthly', next_due_date: '2026-12-09', is_active: true },
    { name: 'Gym', amount: 40, frequency: 'weekly', next_due_date: '2026-12-02', is_active: true },
    { name: 'Car tax', amount: 280, frequency: 'annual', next_due_date: '2027-03-01', is_active: true },
    { name: 'Cancelled', amount: 10, frequency: 'monthly', next_due_date: '2026-12-09', is_active: false },
  ],
  planned: [
    { name: 'Flights', amount: 240, date: '2026-12-09', is_completed: false },
    { name: 'Already paid', amount: 99, date: '2026-12-09', is_completed: true },
  ],
}

describe('occurrencesIso', () => {
  it('matches the forecast engine for every frequency', () => {
    const freqs = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annual', 'one_off']
    const firsts = ['2024-01-31', '2024-02-29', '2025-08-30', '2026-03-31', '2026-12-08', '2027-01-15']
    for (const freq of freqs) {
      for (const first of firsts) {
        for (const [from, to] of [['2026-12-08', '2026-12-08'], ['2026-01-01', '2027-06-30'], ['2024-02-01', '2024-04-30']]) {
          const expected = occurrences(first, freq, parseISO(from), parseISO(to)).map((d) => format(d, 'yyyy-MM-dd'))
          expect(occurrencesIso(first, freq, from, to), `${freq} from ${first} in ${from}..${to}`).toEqual(expected)
        }
      }
    }
  })

  it('clamps month ends the way date-fns does', () => {
    expect(addMonthsIso('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonthsIso('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonthsIso('2026-12-15', 1)).toBe('2027-01-15')
  })
})

describe('dueOn', () => {
  it('collects active income, bills and unpaid planned payments for the day', () => {
    const due = dueOn('2026-12-09', data)
    expect(due.income).toEqual([{ name: 'Rent from Joe', amount: 450 }])
    expect(due.payday).toBe(false)
    expect(due.bills).toEqual([{ name: 'Electricity', amount: 85 }, { name: 'Gym', amount: 40 }])
    expect(due.planned).toEqual([{ name: 'Flights', amount: 240 }])
  })

  it('rolls a stale next date forward, so pay day still lands', () => {
    expect(dueOn('2026-12-25', data).payday).toBe(true)
    expect(dueOn('2026-12-24', data).payday).toBe(false)
  })
})

describe('wording', () => {
  it('names a single item, and totals several', () => {
    const notices = tomorrowNotices(dueOn('2026-12-09', data), euro)
    expect(notices).toEqual([
      { kind: 'payday', title: 'Money in tomorrow', body: 'Rent from Joe, €450.00' },
      { kind: 'bills', title: '2 bills due tomorrow', body: 'Electricity €85.00 · Gym €40.00. €125.00 in total' },
      { kind: 'planned', title: 'Planned payment tomorrow', body: 'Flights, €240.00' },
    ])
  })

  it('calls a salary day pay day', () => {
    expect(tomorrowNotices(dueOn('2026-12-25', data), euro)[0]).toEqual({ kind: 'payday', title: 'Pay day tomorrow', body: 'Salary, €3,100.00' })
  })

  it('caps long lists', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `Bill ${i + 1}`, amount: 10 }))
    const [n] = tomorrowNotices({ income: [], payday: false, bills: many, planned: [] }, euro)
    expect(n.body).toBe('Bill 1 €10.00 · Bill 2 €10.00 · Bill 3 €10.00 · Bill 4 €10.00 · and 2 more. €60.00 in total')
  })

  it('says nothing when nothing is due', () => {
    expect(tomorrowNotices(dueOn('2026-12-10', data), euro)).toEqual([])
  })

  it('lists what settling would apply', () => {
    expect(settleNotice([]).body).toBe('You haven’t settled today. Nothing new came due, so it only takes a tap.')
    expect(settleNotice([{ name: 'Gym', amount: -40 }]).body).toBe('You haven’t settled today. 1 item is waiting: Gym.')
  })
})

describe('waitingToSettle', () => {
  it('counts everything since the last settle, up to today', () => {
    const items = waitingToSettle('2026-12-07', '2026-12-09', data)
    expect(items.map((i) => i.name)).toEqual(['Rent from Joe', 'Electricity', 'Gym', 'Flights'])
  })
  it('is empty once settled today', () => {
    expect(waitingToSettle('2026-12-09', '2026-12-09', data)).toEqual([])
  })
})

describe('localNow', () => {
  it('reads the wall clock in the given zone, including summer time', () => {
    expect(localNow(new Date('2026-12-08T21:30:00Z'), 'Europe/Dublin')).toEqual({ date: '2026-12-08', time: '21:30' })
    expect(localNow(new Date('2026-07-08T21:30:00Z'), 'Europe/Dublin')).toEqual({ date: '2026-07-08', time: '22:30' })
    expect(localNow(new Date('2026-12-08T23:30:00Z'), 'Europe/Berlin')).toEqual({ date: '2026-12-09', time: '00:30' })
  })
  it('falls back to Dublin for an unknown zone', () => {
    expect(localNow(new Date('2026-12-08T21:30:00Z'), 'Not/AZone')).toEqual({ date: '2026-12-08', time: '21:30' })
  })
})

describe('noticesDue', () => {
  const base = { timeZone: 'Europe/Dublin', prefs: DEFAULT_PREFS, data, money: euro, alreadySent: new Set<string>() }
  // 8 Dec 2026, Dublin is on GMT, so UTC = local.
  const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00Z`)

  it('stays quiet before the evening-before time', () => {
    expect(noticesDue({ ...base, now: at('19:45'), lastSettled: '2026-12-08' }).notices).toEqual([])
  })

  it('sends tomorrow’s reminders from 8pm', () => {
    const { date, notices } = noticesDue({ ...base, now: at('20:00'), lastSettled: '2026-12-08' })
    expect(date).toBe('2026-12-08')
    expect(notices.map((n) => n.kind)).toEqual(['payday', 'bills', 'planned'])
  })

  it('adds the settle nudge at 10pm only when today is unsettled', () => {
    expect(noticesDue({ ...base, now: at('22:00'), lastSettled: '2026-12-08' }).notices.map((n) => n.kind))
      .toEqual(['payday', 'bills', 'planned'])
    expect(noticesDue({ ...base, now: at('22:00'), lastSettled: '2026-12-07' }).notices.map((n) => n.kind))
      .toEqual(['payday', 'bills', 'planned', 'settle'])
    expect(noticesDue({ ...base, now: at('22:00'), lastSettled: null }).notices.map((n) => n.kind)).toContain('settle')
  })

  it('respects switched-off kinds and custom times', () => {
    const prefs = { ...DEFAULT_PREFS, bills: false, planned: false, heads_up_time: '18:00:00', settle_time: '21:30:00' }
    expect(noticesDue({ ...base, prefs, now: at('21:30'), lastSettled: '2026-12-07' }).notices.map((n) => n.kind))
      .toEqual(['payday', 'settle'])
  })

  it('never sends the same kind twice on one day', () => {
    const alreadySent = new Set(['payday:2026-12-08', 'bills:2026-12-08'])
    expect(noticesDue({ ...base, alreadySent, now: at('22:15'), lastSettled: '2026-12-07' }).notices.map((n) => n.kind))
      .toEqual(['planned', 'settle'])
  })

  it('uses the local date after midnight', () => {
    // 00:30 on 9 Dec: before 8pm on the new day, so nothing yet.
    expect(noticesDue({ ...base, now: new Date('2026-12-09T00:30:00Z'), lastSettled: '2026-12-07' })).toEqual({ date: '2026-12-09', notices: [] })
  })
})

it('agrees with the forecast on a long run of days', () => {
  // A bill rolled forward one day at a time for two years stays on its dates.
  let day = parseISO('2026-01-01')
  for (let i = 0; i < 730; i++) {
    const iso = format(day, 'yyyy-MM-dd')
    const fromForecast = occurrences('2026-01-31', 'monthly', day, day).length > 0
    expect(dueOn(iso, { income: [], planned: [], bills: [{ name: 'X', amount: 1, frequency: 'monthly', next_due_date: '2026-01-31', is_active: true }] }).bills.length > 0).toBe(fromForecast)
    day = addDays(day, 1)
  }
})

it('the Edge Function copy matches src/lib/reminders.ts', () => {
  const src = readFileSync(new URL('./reminders.ts', import.meta.url), 'utf8')
  const copy = readFileSync(new URL('../../supabase/functions/reminders/rules.ts', import.meta.url), 'utf8')
  expect(copy).toBe(src)
})
