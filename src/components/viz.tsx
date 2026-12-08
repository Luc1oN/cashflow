import { useId, type ReactNode } from 'react'
import { money } from '../lib/format'
import type { CategorySlice } from '../lib/categories'

/** Stacked proportion bar + legend (counts / % / amount) for Bills & Planned. */
export function CategorySummary({ slices }: { slices: CategorySlice[] }) {
  if (slices.length === 0) return null
  return (
    <div>
      <div className="flex h-4 w-full gap-[2px] overflow-hidden rounded-full">
        {slices.map((s) => (
          <div key={s.key} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${Math.max(s.pct, 1)}%`, background: s.color }} />
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2.5">
        {slices.map((s) => (
          <div key={s.key} className="flex items-center gap-2 text-sm">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="font-medium text-ink">{s.label}</span>
            <span className="text-slate2">{s.count} · {Math.round(s.pct)}%</span>
            <span className="font-num text-ink">{money(s.amount)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** SVG donut. Center content passed as children. */
export function Donut({ slices, size = 220, thickness = 26, children }: {
  slices: { key: string; color: string; amount: number }[]
  size?: number
  thickness?: number
  children?: ReactNode
}) {
  const total = slices.reduce((s, x) => s + x.amount, 0) || 1
  const r = (size - thickness) / 2
  const C = 2 * Math.PI * r
  let offset = 0
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(var(--surface2))" strokeWidth={thickness} />
          {slices.map((s) => {
            const len = (s.amount / total) * C
            const el = (
              <circle
                key={s.key}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={thickness}
                strokeDasharray={`${len} ${C - len}`}
                strokeDashoffset={-offset}
                strokeLinecap="butt"
              />
            )
            offset += len
            return el
          })}
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  )
}

/** Lightweight area+line sparkline with an optional dashed target line. */
export function Sparkline({ values, target, color = 'rgb(var(--accent))', height = 56 }: {
  values: number[]
  target?: number | null
  color?: string
  height?: number
}) {
  // useId so two pots with the same starting balance can't share a gradient id
  // (duplicate ids make one card's fill disappear).
  const id = useId().replace(/:/g, '')
  if (values.length < 2) return <div style={{ height }} />
  // A pot can project out 500+ fortnights; ~80 points is plenty for a sparkline.
  const MAX_PTS = 80
  const step = Math.ceil(values.length / MAX_PTS)
  const pointsIn = step > 1
    ? values.filter((_, i) => i % step === 0 || i === values.length - 1)
    : values
  const max = Math.max(...pointsIn, target ?? -Infinity)
  const min = Math.min(...pointsIn, 0)
  const range = max - min || 1
  const W = 100, H = 100
  const pts = pointsIn.map((v, i) => [(i / (pointsIn.length - 1)) * W, H - ((v - min) / range) * H] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ')
  const area = `${line} L${W} ${H} L0 ${H} Z`
  const ty = target != null ? H - ((target - min) / range) * H : null
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {ty != null && <line x1="0" y1={ty} x2={W} y2={ty} stroke="rgb(var(--muted))" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

/** A realistic Visa credit-card visual (CSS/SVG mock). */
export function CreditCardVisual({ name, holder, last4 }: { name: string; holder: string; last4: string }) {
  return (
    <div
      className="relative aspect-[1.586] w-full overflow-hidden rounded-2xl border border-black/10 p-5 text-white shadow-card"
      style={{ background: 'linear-gradient(135deg, #13684f, #0b4636)' }}
    >
      <div className="flex items-start justify-between">
        <span className="text-sm font-medium">{name}</span>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeOpacity="0.8" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
          <path d="M8.5 8.5a5 5 0 0 1 0 7" /><path d="M11.5 6a8 8 0 0 1 0 12" /><path d="M14.5 3.5a11 11 0 0 1 0 17" />
        </svg>
      </div>
      <div className="mt-3 h-7 w-10 rounded-md" style={{ background: 'linear-gradient(135deg, #f6dd86, #c6a23a)' }} />
      <p className="mt-4 font-num text-lg tracking-[0.22em]">•••• •••• •••• {last4}</p>
      <div className="mt-3 flex items-end justify-between">
        <span className="text-xs uppercase tracking-wider text-white/80">{holder}</span>
        {/* Card-network logotype, not emphasis */}
        <span className="font-display text-xl font-semibold italic">VISA</span>
      </div>
    </div>
  )
}
