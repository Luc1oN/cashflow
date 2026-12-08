import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type Theme = 'midnight' | 'daylight'
const THEMES: Theme[] = ['midnight', 'daylight']
const STORAGE_KEY = 'cashflow-theme'

interface ThemeState { theme: Theme; setTheme: (t: Theme) => void; toggle: () => void }
const ThemeContext = createContext<ThemeState>({ theme: 'midnight', setTheme: () => {}, toggle: () => {} })

function readStored(): Theme {
  const saved = localStorage.getItem(STORAGE_KEY)
  // Daylight only when explicitly chosen (incl. the old light-ish 'cosmic'/'light').
  if (saved === 'daylight' || saved === 'cosmic' || saved === 'light') return 'daylight'
  return 'midnight' // default
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    const t = readStored()
    document.documentElement.setAttribute('data-theme', t)
    return t
  })

  // Apply the attribute before React re-renders, so useChartColors (memoised on
  // theme, read during render) picks up the new theme's values, not the old one.
  const setTheme = (t: Theme) => {
    document.documentElement.setAttribute('data-theme', t)
    setThemeState(t)
  }

  useEffect(() => { localStorage.setItem(STORAGE_KEY, theme) }, [theme])

  const toggle = () => setTheme(theme === 'midnight' ? 'daylight' : 'midnight')

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggle }}>
      {children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => useContext(ThemeContext)
export const THEME_OPTIONS = THEMES

/** Resolved chart colors that follow the active theme (Recharts needs concrete values). */
export function useChartColors() {
  const { theme } = useTheme()
  // Memoised on theme: each read forces a style recalc, so doing this on every
  // render (11 reads) is a real source of jank on chart-heavy screens.
  return useMemo(() => {
    const styles = getComputedStyle(document.documentElement)
    const get = (name: string) => `rgb(${styles.getPropertyValue(name).trim().split(' ').join(',')})`
    return {
      moss: get('--pos'),
      mossdeep: get('--pos'),
      pos: get('--pos'),
      accent: get('--accent'),
      accent2: get('--vault'),
      vault: get('--vault'),
      amber: get('--warn'),
      claret: get('--neg'),
      violet: get('--vault'),
      grid: get('--grid'),
      line: get('--border'),
      slate: get('--muted'),
      ink: get('--text'),
      text2: get('--text2'),
      surface: get('--surface'),
    }
  }, [theme])
}
