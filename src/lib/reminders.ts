// Reminder rules, shared by the dashboard and the `reminders` Edge Function.
//
// Deliberately self-contained (no imports, plain yyyy-MM-dd strings, UTC date
// maths) so it runs unchanged in the browser and in Deno.
// supabase/functions/reminders/rules.ts is a byte-for-byte copy of this file;
// reminders.test.ts fails if the two drift apart.

export interface ReminderIncome { name: string; amount: number | string; frequency: string; income_type: string; next_date: string; is_active: boolean }
export interface ReminderBill { name: string; amount: number | string; frequency: string; next_due_date: string; is_active: boolean }
export interface ReminderPlanned { name: string; amount: number | string; date: string; is_completed: boolean }

export interface ReminderData {
  income: ReminderIncome[]
  bills: ReminderBill[]
  planned: ReminderPlanned[]
}

export interface ReminderPrefs {
  payday: boolean
  bills: boolean
  planned: boolean
  settle: boolean
  /** 'HH:MM' (a trailing ':SS' from Postgres is ignored) */
  heads_up_time: string
  settle_time: string
}

export type ReminderKind = 'payday' | 'bills' | 'planned' | 'settle'

export interface Notice {
  kind: ReminderKind
  title: string
  body: string
}

export interface DueItem { name: string; amount: number }

export interface DayDue {
  income: DueItem[]
  /** True when at least one income item is a salary, so tomorrow is pay day. */
  payday: boolean
  bills: DueItem[]
  planned: DueItem[]
}

export const DEFAULT_PREFS: ReminderPrefs = {
  payday: true, bills: true, planned: true, settle: true, heads_up_time: '20:00', settle_time: '22:00',
}

// ---------------------------------------------------------------------------
// Dates. Mirrors forecast.ts `occurrences` (date-fns addDays/addMonths/addYears,
// each step taken from the previous occurrence) so reminders always agree with
// the forecast and with Settle the day.
// ---------------------------------------------------------------------------

function toUtc(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function toIso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export function addDaysIso(iso: string, days: number): string {
  const d = toUtc(iso)
  d.setUTCDate(d.getUTCDate() + days)
  return toIso(d)
}

/** date-fns addMonths: same day of month, clamped to the month's last day. */
export function addMonthsIso(iso: string, months: number): string {
  const d = toUtc(iso)
  const day = d.getUTCDate()
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(day, lastDay))
  return toIso(target)
}

function nextIso(iso: string, frequency: string): string | null {
  switch (frequency) {
    case 'weekly': return addDaysIso(iso, 7)
    case 'fortnightly': return addDaysIso(iso, 14)
    case 'monthly': return addMonthsIso(iso, 1)
    case 'quarterly': return addMonthsIso(iso, 3)
    case 'annual': return addMonthsIso(iso, 12)
    default: return null // one_off and anything unknown
  }
}

/** Occurrence dates of a recurring item within [from, to], both inclusive. */
export function occurrencesIso(first: string, frequency: string, from: string, to: string): string[] {
  const out: string[] = []
  let d: string | null = first.slice(0, 10)
  let guard = 0
  while (d && d < from && guard < 2000) { d = nextIso(d, frequency); guard++ }
  while (d && d <= to && guard < 4000) {
    out.push(d)
    d = nextIso(d, frequency)
    guard++
  }
  return out
}

// ---------------------------------------------------------------------------
// What falls due
// ---------------------------------------------------------------------------

/** Everything that falls due on one day. */
export function dueOn(day: string, data: ReminderData): DayDue {
  const income = data.income.filter((i) => i.is_active && occurrencesIso(i.next_date, i.frequency, day, day).length > 0)
  return {
    income: income.map((i) => ({ name: i.name, amount: Number(i.amount) })),
    payday: income.some((i) => i.income_type === 'salary'),
    bills: data.bills
      .filter((b) => b.is_active && occurrencesIso(b.next_due_date, b.frequency, day, day).length > 0)
      .map((b) => ({ name: b.name, amount: Number(b.amount) })),
    planned: data.planned
      .filter((p) => !p.is_completed && p.date.slice(0, 10) === day)
      .map((p) => ({ name: p.name, amount: Number(p.amount) })),
  }
}

/**
 * How many items Settle the day would apply today: everything due after the
 * last settle up to today (first-ever settle: today only). Matches settle.ts,
 * without the savings moves, which ride along with salary.
 */
export function waitingToSettle(lastSettled: string | null, today: string, data: ReminderData): DueItem[] {
  const from = lastSettled ? addDaysIso(lastSettled, 1) : today
  if (from > today) return []
  const items: DueItem[] = []
  for (const i of data.income.filter((x) => x.is_active)) {
    const n = occurrencesIso(i.next_date, i.frequency, from, today).length
    if (n > 0) items.push({ name: i.name, amount: Number(i.amount) * n })
  }
  for (const b of data.bills.filter((x) => x.is_active)) {
    const n = occurrencesIso(b.next_due_date, b.frequency, from, today).length
    if (n > 0) items.push({ name: b.name, amount: -Number(b.amount) * n })
  }
  for (const p of data.planned.filter((x) => !x.is_completed)) {
    const d = p.date.slice(0, 10)
    if (d >= from && d <= today) items.push({ name: p.name, amount: -Number(p.amount) })
  }
  return items
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

const MAX_LISTED = 4

function list(items: DueItem[], money: (n: number) => string): string {
  const shown = items.slice(0, MAX_LISTED).map((i) => `${i.name} ${money(i.amount)}`)
  const more = items.length - MAX_LISTED
  return more > 0 ? `${shown.join(' · ')} · and ${more} more` : shown.join(' · ')
}

function total(items: DueItem[]): number {
  return Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100
}

/** The evening-before notices for one day's items, in a fixed order. */
export function tomorrowNotices(due: DayDue, money: (n: number) => string): Notice[] {
  const out: Notice[] = []
  if (due.income.length > 0) {
    out.push({
      kind: 'payday',
      title: due.payday ? 'Pay day tomorrow' : 'Money in tomorrow',
      body: due.income.length === 1
        ? `${due.income[0].name}, ${money(due.income[0].amount)}`
        : `${list(due.income, money)}. ${money(total(due.income))} in total`,
    })
  }
  if (due.bills.length > 0) {
    out.push({
      kind: 'bills',
      title: due.bills.length === 1 ? 'Bill due tomorrow' : `${due.bills.length} bills due tomorrow`,
      body: due.bills.length === 1
        ? `${due.bills[0].name}, ${money(due.bills[0].amount)}`
        : `${list(due.bills, money)}. ${money(total(due.bills))} in total`,
    })
  }
  if (due.planned.length > 0) {
    out.push({
      kind: 'planned',
      title: due.planned.length === 1 ? 'Planned payment tomorrow' : `${due.planned.length} planned payments tomorrow`,
      body: due.planned.length === 1
        ? `${due.planned[0].name}, ${money(due.planned[0].amount)}`
        : `${list(due.planned, money)}. ${money(total(due.planned))} in total`,
    })
  }
  return out
}

export function settleNotice(waiting: DueItem[]): Notice {
  const names = waiting.slice(0, MAX_LISTED).map((i) => i.name).join(', ')
  const more = waiting.length > MAX_LISTED ? ` and ${waiting.length - MAX_LISTED} more` : ''
  return {
    kind: 'settle',
    title: 'Settle the day',
    body: waiting.length === 0
      ? 'You haven’t settled today. Nothing new came due, so it only takes a tap.'
      : `You haven’t settled today. ${waiting.length} ${waiting.length === 1 ? 'item is' : 'items are'} waiting: ${names}${more}.`,
  }
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

/** Wall-clock date ('yyyy-MM-dd') and time ('HH:MM') in a time zone. */
export function localNow(now: Date, timeZone: string): { date: string; time: string } {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now)
  } catch {
    return localNow(now, 'Europe/Dublin') // unknown zone name: fall back to the owner's
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

/**
 * Which notices are due for one person right now. A notice becomes due at its
 * time and stays due until midnight, so a late or missed run still sends it;
 * `alreadySent` (keys `${kind}:${date}`) stops it going twice.
 */
export function noticesDue(params: {
  now: Date
  timeZone: string
  prefs: ReminderPrefs
  lastSettled: string | null
  data: ReminderData
  money: (n: number) => string
  alreadySent: Set<string>
}): { date: string; notices: Notice[] } {
  const { now, timeZone, prefs, lastSettled, data, money, alreadySent } = params
  const local = localNow(now, timeZone)
  const notices: Notice[] = []

  if (local.time >= prefs.heads_up_time.slice(0, 5)) {
    const wanted = tomorrowNotices(dueOn(addDaysIso(local.date, 1), data), money)
      .filter((n) => prefs[n.kind])
    notices.push(...wanted)
  }

  const settled = lastSettled !== null && lastSettled.slice(0, 10) >= local.date
  if (prefs.settle && !settled && local.time >= prefs.settle_time.slice(0, 5)) {
    notices.push(settleNotice(waitingToSettle(lastSettled, local.date, data)))
  }

  return { date: local.date, notices: notices.filter((n) => !alreadySent.has(`${n.kind}:${local.date}`)) }
}
