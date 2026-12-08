import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { differenceInCalendarDays, format, parseISO, startOfMonth } from 'date-fns'
import {
  Area, AreaChart, CartesianGrid, Line, ReferenceDot, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { Check, CheckCircle2, Circle, Pencil, X } from 'lucide-react'
import { isCoarsePointer, useCountUp } from '../lib/anim'
import { aggregateByCategory } from '../lib/categories'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'
import { useChartColors } from '../contexts/ThemeContext'
import { useTable } from '../lib/useTable'
import { buildForecast, cashPosition, creditCard, netWorth, perMonth, type ForecastDay } from '../lib/forecast'
import { applySettlement, buildSettlementPlan, type SettlementPlan } from '../lib/settle'
import { money, moneyShort, titleCase } from '../lib/format'
import type { Account, Bill, BudgetAlert, Expense, Income, Loan, PlannedExpense, Profile, SavingsGoal } from '../lib/types'
import { Badge, Button, Card, Field, Modal, Money, PageHeader, Select, Skeleton, TextInput } from '../components/ui'

const HORIZONS = [30, 90, 180, 365]

interface ScenarioItem { id: number; name: string; amount: number; date: string; direction: 'out' | 'in' }

export default function Dashboard() {
  const { user } = useAuth()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const colors = useChartColors()

  const accounts = useTable<Account>('accounts')
  const bills = useTable<Bill>('bills')
  const income = useTable<Income>('income')
  const savings = useTable<SavingsGoal>('savings_goals')
  const planned = useTable<PlannedExpense>('planned_expenses')
  const loans = useTable<Loan>('loans')
  const budgets = useTable<BudgetAlert>('budget_alerts')
  const expenses = useTable<Expense>('expenses', 'date')

  const profileQuery = useQuery({
    queryKey: ['profile'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', user!.id).single()
      if (error) throw new Error(error.message)
      return data as Profile
    },
    enabled: !!user,
  })
  const profile = profileQuery.data ?? null

  const [horizon, setHorizon] = useState<number | null>(null)
  const activeHorizon = horizon ?? profile?.default_horizon ?? 90

  const [editBalanceOpen, setEditBalanceOpen] = useState(false)
  const [balanceInput, setBalanceInput] = useState('')
  const [savingBalance, setSavingBalance] = useState(false)
  const [balanceError, setBalanceError] = useState<string | null>(null)

  const [settlePlan, setSettlePlan] = useState<SettlementPlan | null>(null)
  const [settling, setSettling] = useState(false)
  const [settleError, setSettleError] = useState<string | null>(null)

  const [scenario, setScenario] = useState<ScenarioItem[]>([])
  const [scenarioOpen, setScenarioOpen] = useState(false)
  const [scenarioForm, setScenarioForm] = useState({ name: '', amount: '', date: format(new Date(), 'yyyy-MM-dd'), direction: 'out' as 'out' | 'in' })
  const nextScenarioId = useRef(0)

  const forecast = useMemo(
    () => buildForecast({
      accounts: accounts.rows, bills: bills.rows, income: income.rows,
      savingsGoals: savings.rows, plannedExpenses: planned.rows, horizonDays: activeHorizon,
    }),
    [accounts.rows, bills.rows, income.rows, savings.rows, planned.rows, activeHorizon],
  )

  const scenarioForecast = useMemo(() => {
    if (scenario.length === 0) return null
    const extras: PlannedExpense[] = scenario.map((s, i) => ({
      id: `scenario-${i}`, user_id: '', created_at: '', updated_at: '',
      name: s.name, amount: s.direction === 'out' ? s.amount : -s.amount,
      date: s.date, category: 'other', is_completed: false, notes: null,
    }))
    return buildForecast({
      accounts: accounts.rows, bills: bills.rows, income: income.rows,
      savingsGoals: savings.rows, plannedExpenses: [...planned.rows, ...extras], horizonDays: activeHorizon,
    })
  }, [scenario, accounts.rows, bills.rows, income.rows, savings.rows, planned.rows, activeHorizon])

  const chartData = useMemo(() => {
    if (!scenarioForecast) return forecast.days
    return forecast.days.map((d, i) => ({ ...d, scenarioAvailable: scenarioForecast.days[i]?.available }))
  }, [forecast, scenarioForecast])

  const monthStart = format(startOfMonth(new Date()), 'yyyy-MM-dd')
  const monthSpend = expenses.rows.filter((e) => e.date >= monthStart)
  const monthTotal = monthSpend.reduce((s, e) => s + Number(e.amount), 0)

  const card = creditCard(accounts.rows)
  const nw = netWorth(accounts.rows, savings.rows, loans.rows)
  const monthlyIncome = income.rows.filter((i) => i.is_active).reduce((s, i) => s + perMonth(Number(i.amount), i.frequency), 0)
  const monthlyBills = bills.rows.filter((b) => b.is_active).reduce((s, b) => s + perMonth(Number(b.amount), b.frequency), 0)
  const pctUsed = card && Number(card.credit_limit) > 0 ? (Number(card.balance) / Number(card.credit_limit)) * 100 : 0

  const heroValue = card ? forecast.startAvailable : cashPosition(accounts.rows)
  const availRef = useCountUp<HTMLParagraphElement>(heroValue, money)
  const netRef = useCountUp<HTMLParagraphElement>(nw.net, money)
  const spendRef = useCountUp<HTMLParagraphElement>(monthTotal, money)
  const spendingByCat = useMemo(
    () => aggregateByCategory(monthSpend, (e) => e.category, (e) => Number(e.amount)).slice(0, 4),
    [monthSpend],
  )

  const openEditBalance = () => {
    if (!card) return
    setBalanceError(null)
    setBalanceInput(String(Number(card.balance)))
    setEditBalanceOpen(true)
  }

  const saveBalance = async () => {
    if (!card) return
    const v = Number(balanceInput)
    if (!Number.isFinite(v) || v < 0) {
      setBalanceError('Enter a valid amount (0 or more).')
      return
    }
    setSavingBalance(true)
    setBalanceError(null)
    try {
      await accounts.update(card.id, { balance: v })
      setEditBalanceOpen(false)
    } catch (err) {
      setBalanceError(err instanceof Error ? err.message : 'Could not save balance.')
    }
    setSavingBalance(false)
  }

  const openSettle = () => {
    setSettleError(null)
    setSettlePlan(buildSettlementPlan({
      lastSettledDate: profile?.last_settled_date ?? null,
      accounts: accounts.rows, bills: bills.rows, income: income.rows,
      savingsGoals: savings.rows, plannedExpenses: planned.rows,
    }))
  }

  const confirmSettle = async () => {
    if (!settlePlan || !user) return
    setSettling(true)
    setSettleError(null)
    try {
      await applySettlement(settlePlan)
      setSettlePlan(null)
      toast(settlePlan.items.length > 0 ? `Settled — ${settlePlan.items.length} item${settlePlan.items.length === 1 ? '' : 's'} applied` : 'Settled')
      await queryClient.invalidateQueries()
    } catch (err) {
      setSettleError(err instanceof Error ? err.message : 'Settlement failed')
    }
    setSettling(false)
  }

  const addScenarioItem = () => {
    if (!scenarioForm.name || !scenarioForm.amount) return
    setScenario((s) => [...s, { id: nextScenarioId.current++, name: scenarioForm.name, amount: Number(scenarioForm.amount), date: scenarioForm.date, direction: scenarioForm.direction }])
    setScenarioForm({ name: '', amount: '', date: format(new Date(), 'yyyy-MM-dd'), direction: 'out' })
  }

  const saveScenarioAsPlanned = async (item: ScenarioItem) => {
    if (item.direction === 'in') return
    await planned.insert({ name: item.name, amount: item.amount, date: item.date, category: 'other', notes: 'Saved from scenario' })
    setScenario((s) => s.filter((x) => x.id !== item.id))
  }

  const loading = accounts.loading || bills.loading || income.loading || loans.loading || profileQuery.isLoading
  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    )
  }

  const today = format(new Date(), 'yyyy-MM-dd')
  const settledToday = profile?.last_settled_date === today
  const daysSinceSettle = profile?.last_settled_date ? differenceInCalendarDays(new Date(), parseISO(profile.last_settled_date)) : null
  const hasData = !!card && income.rows.some((i) => i.is_active)
  const showOnboarding = !profile?.onboarding_dismissed && (accounts.rows.length === 0 || income.rows.length === 0 || bills.rows.length === 0)

  const low = forecast.lowestAvailable
  const lowTone = low.available < 0 ? 'text-neg' : low.available < 200 ? 'text-warn' : 'text-ink'

  const lastDay = forecast.days[forecast.days.length - 1]?.date

  return (
    <div className="animate-rise">
      <PageHeader
        title={format(new Date(), 'EEEE d MMMM')}
        subtitle={
          profile?.last_settled_date
            ? `Last settled ${format(parseISO(profile.last_settled_date), 'd MMM')}${daysSinceSettle && daysSinceSettle > 3 ? ` · ${daysSinceSettle} days ago` : ''}`
            : 'Not settled yet'
        }
        action={
          <Button variant={settledToday ? 'ghost' : 'primary'} onClick={openSettle} disabled={settledToday}>
            {settledToday ? <><Check size={16} strokeWidth={1.5} aria-hidden /> Settled today</> : 'Settle the day'}
          </Button>
        }
      />

      {showOnboarding && (
        <OnboardingChecklist
          accounts={accounts.rows.length}
          income={income.rows.length}
          bills={bills.rows.length}
          onDismiss={async () => {
            await supabase.from('profiles').update({ onboarding_dismissed: true }).eq('id', user!.id)
            queryClient.invalidateQueries({ queryKey: ['profile'] })
          }}
        />
      )}

      {/* Position: the figure, the limit bar, and a ruled list of the month */}
      <Card className="mb-6 p-6">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">
            {card ? (
              <>
                <p className="text-sm text-slate2">Available credit on {card.name}</p>
                <p ref={availRef} className={`mt-2 font-display text-5xl font-medium leading-none tabular-nums ${heroValue < 0 ? 'text-neg' : 'text-ink'}`}>{money(heroValue)}</p>
                <p className="mt-3 flex flex-wrap items-center gap-x-1 text-sm text-slate2">
                  <span>of <span className="font-num tabular-nums text-ink">{money(forecast.limit)}</span> limit · <span className="font-num tabular-nums text-ink">{money(Number(card.balance))}</span> owed</span>
                  <button onClick={openEditBalance} aria-label="Edit card balance" title="Edit balance" className="grid h-7 w-7 place-items-center rounded-md text-muted transition-colors duration-150 hover:bg-surface2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    <Pencil size={14} strokeWidth={1.5} aria-hidden />
                  </button>
                </p>
                <div className="mt-5 h-2 w-full max-w-md overflow-hidden rounded-full bg-mist" role="img" aria-label={`${Math.round(pctUsed)}% of limit used`}>
                  <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(100 - Math.min(pctUsed, 100), 0)}%` }} />
                </div>
                <p className="mt-2 text-xs text-slate2">{Math.round(pctUsed)}% of your limit used</p>
                <Link to="/accounts" className="mt-6 inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-ink transition-colors duration-150 hover:bg-surface2">Move money</Link>
              </>
            ) : (
              <>
                <p className="text-sm text-slate2">Cash position</p>
                <p ref={availRef} className="mt-2 font-display text-5xl font-medium leading-none tabular-nums text-ink">{money(heroValue)}</p>
                <p className="mt-3 max-w-sm text-sm text-slate2">Add a credit card on the <Link to="/accounts" className="font-medium text-accent-strong underline underline-offset-2">Accounts page</Link> to track it as your hub</p>
              </>
            )}
          </div>

          <dl className="divide-y divide-line self-start border-t border-line text-sm lg:border-l lg:border-t-0 lg:pl-8">
            <LedgerRow label="Monthly income" value={`+${money(monthlyIncome)}`} />
            <LedgerRow label="Monthly bills" value={money(monthlyBills)} />
            <LedgerRow
              label={<><LowPointMark />{activeHorizon}-day low point</>}
              value={money(low.available)}
              valueClass={lowTone}
              sub={`${format(parseISO(low.date), 'EEE d MMM')}${low.available < 0 ? ' · over limit' : ''}`}
            />
          </dl>
        </div>
      </Card>

      {/* Forecast — the showpiece */}
      <Card className="mb-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-medium text-ink">Available credit forecast</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={() => setScenarioOpen(true)}>
              {scenario.length > 0 ? <>Scenario <span className="font-num text-slate2">{scenario.length}</span></> : 'Test a scenario'}
            </Button>
            <div role="group" aria-label="Forecast horizon" className="inline-flex h-9 items-center rounded-lg border border-line bg-surface2 p-0.5">
              {HORIZONS.map((h) => (
                <button
                  key={h}
                  onClick={() => setHorizon(h)}
                  aria-pressed={activeHorizon === h}
                  className={`h-full rounded-md border px-3 font-num text-xs transition-colors duration-150 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${activeHorizon === h ? 'border-line bg-surface text-ink shadow-card' : 'border-transparent text-slate2 hover:text-ink'}`}
                >
                  {h}d
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-slate2">
          {!hasData
            ? 'Add your card, salary and bills to see the forecast'
            : forecast.firstOverLimit
              ? <>You'd go <span className="font-medium text-neg">over your {money(forecast.limit)} limit on {format(parseISO(forecast.firstOverLimit), 'EEEE d MMM')}</span>. Move a planned expense or trim a bill.</>
              : <>You stay within your limit through {lastDay ? format(parseISO(lastDay), 'd MMM') : '—'}. Tightest day is <span className="whitespace-nowrap text-ink"><LowPointMark className="mx-1 align-[-1px]" />{format(parseISO(low.date), 'd MMM')}</span> with <span className="font-num tabular-nums text-ink">{money(low.available)}</span> free.</>}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate2">
          <LegendSwatch color={colors.accent}>Available credit</LegendSwatch>
          <LegendSwatch color={colors.vault}>Vault (surplus)</LegendSwatch>
          {forecast.limit > 0 && <LegendSwatch color={colors.slate} dashed>Limit {money(forecast.limit)}</LegendSwatch>}
          {scenarioForecast && <LegendSwatch color={colors.ink} dashed>Scenario</LegendSwatch>}
          <span className="flex items-center gap-2"><LowPointMark />Low point</span>
        </div>
        <div className="mt-3 h-80">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 20, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="availFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={colors.accent} stopOpacity={0.14} />
                  <stop offset="100%" stopColor={colors.accent} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="vaultFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={colors.vault} stopOpacity={0.1} />
                  <stop offset="100%" stopColor={colors.vault} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={colors.grid} vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d: string) => format(parseISO(d), 'd MMM')} tick={{ fontSize: 12, fill: colors.slate }} tickLine={false} axisLine={{ stroke: colors.line }} minTickGap={48} dy={4} />
              <YAxis tickFormatter={(v: number) => moneyShort(v)} tick={{ fontSize: 12, fill: colors.slate, fontFamily: 'Geist Mono' }} tickLine={false} axisLine={false} width={80} />
              <Tooltip cursor={{ stroke: colors.line }} content={<ForecastTooltip lowDate={low.date} />} />
              <ReferenceLine y={0} stroke={colors.claret} strokeDasharray="4 4" label={{ value: 'Over limit', position: 'insideBottomRight', fontSize: 11, fill: colors.claret }} />
              {forecast.limit > 0 && (
                <ReferenceLine y={forecast.limit} stroke={colors.slate} strokeDasharray="4 4" />
              )}
              <Area type="monotone" dataKey="vault" name="Vault" stroke={colors.vault} strokeWidth={1.5} fill="url(#vaultFill)" dot={false} activeDot={{ r: 3, strokeWidth: 0 }} />
              <Area type="monotone" dataKey="available" name="Available credit" stroke={colors.accent} strokeWidth={2} fill="url(#availFill)" activeDot={{ r: 4, strokeWidth: 2, stroke: colors.surface }} />
              {scenarioForecast && (
                <Line type="monotone" dataKey="scenarioAvailable" name="Scenario" stroke={colors.ink} strokeWidth={1.5} strokeDasharray="6 4" dot={false} />
              )}
              <ReferenceDot
                x={low.date} y={low.available} r={5} fill={colors.surface} stroke={colors.amber} strokeWidth={2}
                label={{ value: format(parseISO(low.date), 'd MMM'), position: 'bottom', offset: 10, fontSize: 11, fill: colors.amber, fontFamily: 'Geist Mono' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        {scenarioForecast && (
          <p className="mt-4 text-sm text-slate2">
            With the scenario, the lowest point becomes{' '}
            <span className={`font-num tabular-nums ${scenarioForecast.lowestAvailable.available < 0 ? 'text-neg' : 'text-ink'}`}>{money(scenarioForecast.lowestAvailable.available)}</span>
            {scenarioForecast.firstOverLimit && <> and you'd go over limit on {format(parseISO(scenarioForecast.firstOverLimit), 'd MMM')}</>}.
          </p>
        )}
      </Card>

      {/* Net worth + Spending this month */}
      <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr]">
        <Card className="p-6">
          <h2 className="font-display text-lg font-medium text-ink">Net worth</h2>
          <p ref={netRef} className={`mt-2 font-display text-3xl font-medium tabular-nums ${nw.net < 0 ? 'text-neg' : 'text-ink'}`}>{money(nw.net)}</p>
          <p className="mt-1 text-sm text-slate2">Everything you own minus everything you owe</p>
          <div className="mt-6 grid gap-6 text-sm sm:grid-cols-2">
            <dl>
              <div className="flex items-center justify-between gap-4 border-b border-line pb-2">
                <dt className="flex items-center gap-2 font-medium text-ink"><span className="h-2 w-2 rounded-full bg-pos" aria-hidden />Assets</dt>
                <dd className="font-num tabular-nums text-ink">{money(nw.assets)}</dd>
              </div>
              <div className="flex justify-between gap-4 pt-2"><dt className="text-slate2">Cash</dt><dd className="font-num tabular-nums text-ink">{money(nw.cashAssets)}</dd></div>
              <div className="flex justify-between gap-4 pt-1"><dt className="text-slate2">Savings</dt><dd className="font-num tabular-nums text-ink">{money(nw.savingsAssets)}</dd></div>
            </dl>
            <dl>
              <div className="flex items-center justify-between gap-4 border-b border-line pb-2">
                <dt className="flex items-center gap-2 font-medium text-ink"><span className="h-2 w-2 rounded-full bg-neg" aria-hidden />Debts</dt>
                <dd className="font-num tabular-nums text-ink">{money(nw.debts)}</dd>
              </div>
              <div className="flex justify-between gap-4 pt-2"><dt className="text-slate2">Credit card</dt><dd className="font-num tabular-nums text-ink">{money(nw.cardDebt)}</dd></div>
              <div className="flex justify-between gap-4 pt-1"><dt className="text-slate2">Loans</dt><dd className="font-num tabular-nums text-ink">{money(nw.loanDebt)}</dd></div>
            </dl>
          </div>
          <div className="mt-6 flex h-2 gap-0.5 overflow-hidden rounded-full bg-mist" role="img" aria-label="Assets against debts">
            {nw.assets + nw.debts > 0 && (
              <>
                <div className="h-full bg-pos" style={{ width: `${(nw.assets / (nw.assets + nw.debts)) * 100}%` }} />
                <div className="h-full flex-1 bg-neg" />
              </>
            )}
          </div>
          <p className="mt-2 text-xs text-slate2">Assets cover <span className="font-num tabular-nums">{nw.debts > 0 ? ((nw.assets / nw.debts) * 100).toFixed(1) : '100'}%</span> of what you owe</p>
        </Card>

        <Card className="p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-medium text-ink">Spending this month</h2>
            <Link to="/spending" className="text-sm font-medium text-accent-strong hover:underline">View all</Link>
          </div>
          <p ref={spendRef} className="mt-2 font-display text-3xl font-medium tabular-nums text-ink">{money(monthTotal)}</p>
          {spendingByCat.length === 0 ? (
            <p className="mt-4 text-sm text-slate2">Nothing logged yet this month</p>
          ) : (
            <ul className="mt-6 space-y-4">
              {spendingByCat.map((c) => (
                <li key={c.key} className="text-sm">
                  <div className="mb-2 flex items-center justify-between gap-4">
                    <span className="flex items-center gap-2 text-text2"><span className="h-2 w-2 rounded-full" style={{ background: c.color }} aria-hidden />{c.label}</span>
                    <span className="font-num tabular-nums text-ink">{money(c.amount)}</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-mist">
                    <div className="h-full rounded-full" style={{ width: `${Math.max((c.amount / (spendingByCat[0]?.amount || 1)) * 100, 4)}%`, background: c.color }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Scenario modal */}
      <Modal title="Test a scenario" open={scenarioOpen} onClose={() => setScenarioOpen(false)}>
        <div className="space-y-4 text-sm">
          <p className="text-slate2">Add hypothetical money events and watch the dashed line on the forecast. Nothing is saved unless you choose to.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="What"><TextInput value={scenarioForm.name} onChange={(e) => setScenarioForm({ ...scenarioForm, name: e.target.value })} placeholder="New sofa" /></Field>
            <Field label="Amount"><TextInput type="number" step="0.01" min="0" value={scenarioForm.amount} onChange={(e) => setScenarioForm({ ...scenarioForm, amount: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date"><TextInput type="date" value={scenarioForm.date} onChange={(e) => setScenarioForm({ ...scenarioForm, date: e.target.value })} /></Field>
            <Field label="Direction">
              <Select value={scenarioForm.direction} onChange={(e) => setScenarioForm({ ...scenarioForm, direction: e.target.value as 'out' | 'in' })}>
                <option value="out">Charge to card</option>
                <option value="in">Pay card down</option>
              </Select>
            </Field>
          </div>
          <Button variant="ghost" onClick={addScenarioItem} className="w-full">Add to scenario</Button>
          {scenario.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {scenario.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-ink">{item.name} · {format(parseISO(item.date), 'd MMM')}</span>
                  <span className="flex items-center gap-3">
                    <Money value={item.direction === 'out' ? -item.amount : item.amount} signed />
                    {item.direction === 'out' && (
                      <button onClick={() => saveScenarioAsPlanned(item)} className="text-xs font-medium text-accent-strong hover:underline">Save as planned</button>
                    )}
                    <button onClick={() => setScenario((s) => s.filter((x) => x.id !== item.id))} aria-label={`Remove ${item.name}`} className="grid h-7 w-7 place-items-center rounded-md text-slate2 transition-colors duration-150 hover:bg-mist hover:text-neg">
                      <X size={14} strokeWidth={1.5} aria-hidden />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-between pt-1">
            <Button variant="ghost" onClick={() => setScenario([])} disabled={scenario.length === 0}>Clear scenario</Button>
            <Button onClick={() => setScenarioOpen(false)}>Done</Button>
          </div>
        </div>
      </Modal>

      {/* Edit card balance modal */}
      <Modal title="Update card balance" open={editBalanceOpen} onClose={() => setEditBalanceOpen(false)}>
        <div className="space-y-4 text-sm">
          <p className="text-slate2">Set the current balance owed on {card?.name ?? 'your card'}. This updates the forecast straight away.</p>
          <Field label="Balance owed" error={balanceError ?? undefined}>
            <TextInput
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              autoFocus={!isCoarsePointer()}
              value={balanceInput}
              onChange={(e) => setBalanceInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') saveBalance() }}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setEditBalanceOpen(false)}>Cancel</Button>
            <Button onClick={saveBalance} disabled={savingBalance}>{savingBalance ? 'Saving…' : 'Save balance'}</Button>
          </div>
        </div>
      </Modal>

      {/* Settle modal */}
      <Modal title="Settle the day" open={settlePlan !== null} onClose={() => setSettlePlan(null)}>
        {settlePlan && (
          <div className="space-y-4 text-sm">
            {settlePlan.items.length === 0 ? (
              <p className="text-slate2">
                Nothing fell due {settlePlan.from === settlePlan.to ? 'today' : `between ${format(parseISO(settlePlan.from), 'd MMM')} and ${format(parseISO(settlePlan.to), 'd MMM')}`}. Settling just stamps today as your last settled date.
              </p>
            ) : (
              <>
                <p className="text-slate2">
                  Applying everything due {settlePlan.from === settlePlan.to ? 'today' : `from ${format(parseISO(settlePlan.from), 'd MMM')} to ${format(parseISO(settlePlan.to), 'd MMM')}`}
                  {settlePlan.account ? <> to <span className="font-medium text-ink">{settlePlan.account.name}</span></> : null}:
                </p>
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {settlePlan.items.map((item, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0 truncate text-ink">
                        {item.label}{item.count > 1 ? ` ×${item.count}` : ''} <Badge>{titleCase(item.kind)}</Badge>
                      </span>
                      <Money value={item.amount} signed />
                    </li>
                  ))}
                </ul>
                <div className="flex items-center justify-between rounded-lg bg-mist px-3 py-2 font-medium">
                  <span className="text-ink">Net change</span>
                  <Money value={settlePlan.net} signed />
                </div>
                {!settlePlan.account && (
                  <p className="text-amber2">No account to apply this to. Add a current account, or mark one as primary, first. Recurring dates will still roll forward.</p>
                )}
                <p className="text-xs text-slate2">Everything is recorded in your transaction history and applies in a single, all-or-nothing step.</p>
              </>
            )}
            {settleError && <p className="text-claret" role="alert">{settleError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setSettlePlan(null)}>Cancel</Button>
              <Button onClick={confirmSettle} disabled={settling}>{settling ? 'Settling…' : 'Confirm settle'}</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

// Custom forecast tooltip: shows the running available credit plus a breakdown
// of exactly what happens on the hovered day (salary in, bills/planned out, …),
// so peaks and troughs are self-explanatory.
function ForecastTooltip({ active, payload, lowDate }: {
  lowDate?: string
  active?: boolean
  payload?: Array<{ payload: ForecastDay & { scenarioAvailable?: number } }>
}) {
  if (!active || !payload || payload.length === 0) return null
  const day = payload[0].payload
  const events = day.events ?? []
  const net = events.reduce((s, e) => s + e.amount, 0)
  const vault = day.vault ?? 0
  return (
    <div className="w-64 rounded-xl border border-line bg-surface p-3 text-xs shadow-card">
      <p className="mb-2 flex items-center gap-2 font-medium text-ink">
        {day.date === lowDate && <LowPointMark />}
        {format(parseISO(day.date), 'EEEE d MMM yyyy')}
      </p>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate2">Available credit</span>
        <span className="font-num font-medium tabular-nums text-ink">{money(day.available)}</span>
      </div>
      {vault > 0 && (
        <>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate2">Vault (surplus)</span>
            <span className="font-num font-medium tabular-nums text-vault">{money(vault)}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-line pt-1">
            <span className="text-slate2">Net position</span>
            <span className="font-num font-medium tabular-nums text-ink">{money(day.available + vault)}</span>
          </div>
        </>
      )}
      {typeof day.scenarioAvailable === 'number' && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate2">With scenario</span>
          <span className="font-num tabular-nums text-ink">{money(day.scenarioAvailable)}</span>
        </div>
      )}
      {events.length > 0 ? (
        <div className="mt-2 space-y-1 border-t border-line pt-2">
          {events.map((e, i) => (
            <div key={i} className="flex items-center justify-between gap-4">
              <span className="min-w-0 truncate text-ink" title={`${e.label} · ${titleCase(e.kind)}`}>{e.label}</span>
              <Money value={e.amount} signed />
            </div>
          ))}
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-line pt-1 font-medium">
            <span className="text-slate2">Net change</span>
            <Money value={net} signed />
          </div>
        </div>
      ) : (
        <p className="mt-2 border-t border-line pt-2 text-slate2">No money events this day</p>
      )}
    </div>
  )
}

/** Signature: the tightest day is always marked with this amber ring. */
function LowPointMark({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full border-2 border-warn ${className}`} />
}

function LedgerRow({ label, value, sub, valueClass = 'text-ink' }: { label: ReactNode; value: string; sub?: string; valueClass?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="flex items-center gap-2 text-slate2">{label}</dt>
      <dd className="text-right">
        <span className={`font-num tabular-nums ${valueClass}`}>{value}</span>
        {sub && <span className="mt-0.5 block text-xs text-slate2">{sub}</span>}
      </dd>
    </div>
  )
}

function LegendSwatch({ color, dashed = false, children }: { color: string; dashed?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="inline-block w-4 border-t-2" style={{ borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }} />
      {children}
    </span>
  )
}

function OnboardingChecklist({ accounts, income, bills, onDismiss }: { accounts: number; income: number; bills: number; onDismiss: () => void }) {
  const steps = [
    { done: accounts > 0, label: 'Add your credit card', to: '/accounts', hint: 'Your card balance anchors everything' },
    { done: income > 0, label: 'Add your salary', to: '/income', hint: 'Paydays pay the card down' },
    { done: bills > 0, label: 'Add your biggest bills', to: '/bills', hint: 'Rent, utilities, subscriptions' },
  ]
  const doneCount = steps.filter((s) => s.done).length
  return (
    <Card className="mb-6 p-6">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="font-display text-lg font-medium text-ink">Get set up <span className="font-num text-sm text-slate2">{doneCount} of {steps.length} done</span></h2>
        <button onClick={onDismiss} className="text-sm text-slate2 hover:text-ink">Dismiss</button>
      </div>
      <ol className="grid gap-3 sm:grid-cols-3">
        {steps.map((s) => (
          <li key={s.to}>
            <Link to={s.to} className={`block rounded-xl border p-4 transition-colors duration-150 ${s.done ? 'border-line bg-surface2' : 'border-line hover:border-border2 hover:bg-surface2'}`}>
              <p className="flex items-center gap-2 text-sm font-medium text-ink">
                {s.done
                  ? <CheckCircle2 size={16} strokeWidth={1.5} className="shrink-0 text-accent" aria-label="Done" />
                  : <Circle size={16} strokeWidth={1.5} className="shrink-0 text-muted" aria-label="To do" />}
                {s.label}
              </p>
              <p className="mt-1 pl-6 text-xs text-slate2">{s.hint}</p>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  )
}
