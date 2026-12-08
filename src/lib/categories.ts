import { titleCase } from './format'

// Shared category palette — earthy, mid-tone hues that read on both the
// paper and the dark theme. Kept consistent across Spending,
// Bills and Planned. Explicit hexes for the named categories; anything else
// falls back deterministically to the base palette.
const BASE = ['#4f7a9a', '#8a6aa8', '#3f8f6b', '#c48a2c', '#c2564f', '#8a8178']

const EXPLICIT: Record<string, string> = {
  subscriptions: '#4f7a9a',
  utilities: '#8a6aa8',
  transport: '#3f8f6b',
  health: '#c48a2c',
  insurance: '#c2564f',
  other: '#8a8178',
  holiday: '#8a6aa8',
  gift: '#3f8f6b',
  car: '#c48a2c',
  housing: '#4f7a9a',
  food: '#3f8f6b',
  food_drink: '#3f8f6b',
  education: '#8a6aa8',
  shopping: '#4f7a9a',
  entertainment: '#8a6aa8',
  travel: '#4f7a9a',
  bills: '#4f7a9a',
  home: '#c48a2c',
  event: '#c2564f',
}

export function categoryColor(category: string): string {
  const key = category.toLowerCase()
  if (EXPLICIT[key]) return EXPLICIT[key]
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return BASE[h % BASE.length]
}

export interface CategorySlice {
  key: string
  label: string
  amount: number
  count: number
  pct: number
  color: string
}

/** Aggregate a list into category slices, sorted by amount descending. */
export function aggregateByCategory<T>(
  items: T[],
  getCategory: (item: T) => string,
  getAmount: (item: T) => number,
): CategorySlice[] {
  const map = new Map<string, { amount: number; count: number }>()
  for (const it of items) {
    const key = getCategory(it)
    const cur = map.get(key) ?? { amount: 0, count: 0 }
    cur.amount += getAmount(it)
    cur.count += 1
    map.set(key, cur)
  }
  const total = [...map.values()].reduce((s, v) => s + v.amount, 0) || 1
  return [...map.entries()]
    .map(([key, v]) => ({
      key,
      label: titleCase(key),
      amount: v.amount,
      count: v.count,
      pct: (v.amount / total) * 100,
      color: categoryColor(key),
    }))
    .sort((a, b) => b.amount - a.amount)
}
