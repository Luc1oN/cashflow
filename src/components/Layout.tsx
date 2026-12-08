import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import {
  LayoutGrid, MessageSquareText, Receipt, Wallet, FileText, CalendarClock, Banknote,
  PiggyBank, Landmark, History, Settings, Sun, Moon, LogOut, Menu, X, type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'

type NavItem = { to: string; label: string; Icon: LucideIcon; exact?: boolean }

// Spec destinations (+ our Advisor). Order mirrors the README sidebar.
const nav: NavItem[] = [
  { to: '/', label: 'Home', Icon: LayoutGrid, exact: true },
  { to: '/advisor', label: 'Advisor', Icon: MessageSquareText },
  { to: '/spending', label: 'Spending', Icon: Receipt },
  { to: '/accounts', label: 'Cards', Icon: Wallet },
  { to: '/bills', label: 'Bills', Icon: FileText },
  { to: '/planned', label: 'Planned', Icon: CalendarClock },
  { to: '/income', label: 'Income', Icon: Banknote },
  { to: '/savings', label: 'Goals', Icon: PiggyBank },
  { to: '/loans', label: 'Loans', Icon: Landmark },
  { to: '/history', label: 'Activity', Icon: History },
  { to: '/settings', label: 'Settings', Icon: Settings },
]

// The four pinned to the mobile bottom tab bar (the rest live in the menu).
// Spending is here because it is the one thing you open on a phone mid-errand;
// Goals is a monthly check-in, so it lives in the menu instead.
const primaryPaths = ['/', '/spending', '/planned', '/accounts']
const primary = primaryPaths
  .map((p) => nav.find((n) => n.to === p))
  .filter((n): n is NavItem => Boolean(n))

export default function Layout() {
  const { user, signOut } = useAuth()
  const { theme, toggle } = useTheme()
  const location = useLocation()
  const [drawerOpen, setDrawerOpen] = useState(false)

  // Close the drawer on navigation.
  useEffect(() => { setDrawerOpen(false) }, [location.pathname])

  // Lock scroll + Escape-to-close while the drawer is open.
  useEffect(() => {
    if (!drawerOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey) }
  }, [drawerOpen])

  // The real logo (public/cashflow-icon.svg) + the name in the interface face.
  const BrandMark = <img src={`${import.meta.env.BASE_URL}cashflow-icon.svg`} alt="" width={28} height={28} className="h-7 w-7 shrink-0" />
  const Wordmark = <span className="font-display text-base font-medium text-ink">CashFlow</span>

  // Active = one surface step up with a hairline; the icon carries the accent.
  const rowBase = 'flex h-9 items-center gap-3 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent'
  const railLink = ({ isActive }: { isActive: boolean }) =>
    `${rowBase} rail:justify-center full:justify-start ${
      isActive ? 'border-line bg-surface text-ink shadow-card [&>svg]:text-accent' : 'border-transparent text-muted hover:bg-surface2 hover:text-ink'
    }`
  const iconProps = { size: 18, strokeWidth: 1.5, 'aria-hidden': true, className: 'shrink-0' } as const

  return (
    <div className="min-h-screen bg-paper">
      <a href="#main" className="skip-link">Skip to content</a>

      {/* Mobile top bar with the menu (drawer) button */}
      <header className="pad-safe-top sticky top-0 z-40 flex items-center gap-3 border-b border-line bg-bg2 px-4 py-2 rail:hidden">
        <button onClick={() => setDrawerOpen(true)} aria-label="Open menu" aria-expanded={drawerOpen} className="-ml-2 grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink transition-colors duration-150 hover:bg-surface2">
          <Menu {...iconProps} size={20} />
        </button>
        <NavLink to="/" className="flex items-center gap-2">{BrandMark}{Wordmark}</NavLink>
        <button onClick={toggle} aria-label={theme === 'midnight' ? 'Switch to Daylight' : 'Switch to Midnight'} className="-mr-2 ml-auto grid h-11 w-11 shrink-0 place-items-center rounded-lg text-muted transition-colors duration-150 hover:bg-surface2 hover:text-ink">
          {theme === 'midnight' ? <Sun {...iconProps} /> : <Moon {...iconProps} />}
        </button>
      </header>

      <div className="rail:flex">
        {/* Desktop sidebar: 248px (≥1140) → 84px icon rail (860–1140) → hidden (<860) */}
        <aside className="sticky top-0 hidden h-screen w-20 shrink-0 flex-col border-r border-line bg-bg2 px-3 py-4 rail:flex full:w-[248px]">
          <div className="mb-6 flex h-9 items-center justify-center px-1 full:justify-start full:px-3">
            <NavLink to="/" className="flex items-center gap-2.5 rounded-lg">{BrandMark}<span className="hidden full:inline">{Wordmark}</span></NavLink>
          </div>

          <nav className="flex-1 space-y-0.5 overflow-y-auto" aria-label="Main">
            {nav.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.exact} title={item.label} className={railLink}>
                <item.Icon {...iconProps} />
                <span className="hidden full:inline">{item.label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="space-y-0.5 border-t border-line pt-3">
            <button onClick={toggle} aria-label={theme === 'midnight' ? 'Switch to Daylight' : 'Switch to Midnight'} title={theme === 'midnight' ? 'Daylight' : 'Midnight'}
              className={`${rowBase} w-full justify-center border-transparent text-muted hover:bg-surface2 hover:text-ink full:justify-start`}>
              {theme === 'midnight' ? <Sun {...iconProps} /> : <Moon {...iconProps} />}
              <span className="hidden full:inline">{theme === 'midnight' ? 'Daylight' : 'Midnight'}</span>
            </button>
            <button onClick={signOut} aria-label="Sign out" title="Sign out"
              className={`${rowBase} w-full justify-center border-transparent text-muted hover:bg-surface2 hover:text-ink full:justify-start`}>
              <LogOut {...iconProps} />
              <span className="hidden full:inline">Sign out</span>
            </button>
            {user?.email && <div className="hidden truncate px-3 pt-2 font-num text-xs text-muted full:block" title={user.email}>{user.email}</div>}
          </div>
        </aside>

        {/* Main content */}
        <div className="min-w-0 flex-1">
          <main id="main" tabIndex={-1} className="pad-content-bottom mx-auto w-full max-w-[1280px] px-4 pt-6 rail:px-10 rail:!pb-12 rail:pt-8">
            <Outlet />
          </main>
        </div>
      </div>

      {/* Mobile slide-out menu (full navigation) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 rail:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawerOpen(false)} />
          <div className="pad-safe-top pad-safe-bottom absolute inset-y-0 left-0 flex w-72 max-w-[85%] flex-col border-r border-line bg-bg2">
            <div className="flex h-14 items-center justify-between border-b border-line px-4">
              <NavLink to="/" className="flex items-center gap-2">{BrandMark}{Wordmark}</NavLink>
              <button onClick={() => setDrawerOpen(false)} aria-label="Close menu" className="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink transition-colors duration-150 hover:bg-surface2">
                <X {...iconProps} size={20} />
              </button>
            </div>
            <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="All pages">
              {nav.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.exact} className={({ isActive }) => `${rowBase} h-11 ${isActive ? 'border-line bg-surface text-ink shadow-card [&>svg]:text-accent' : 'border-transparent text-text2 hover:bg-surface2'}`}>
                  <item.Icon {...iconProps} />
                  {item.label}
                </NavLink>
              ))}
            </nav>
            <div className="border-t border-line p-3">
              {user?.email && <div className="truncate px-3 pb-2 font-num text-xs text-muted" title={user.email}>{user.email}</div>}
              <button onClick={signOut} className={`${rowBase} h-11 w-full border-transparent text-text2 hover:bg-surface2`}>
                <LogOut {...iconProps} /> Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile bottom tab bar — 4 primary destinations */}
      <nav className="pad-safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg2 rail:hidden" aria-label="Quick navigation">
        <div className="grid grid-cols-4">
          {primary.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.exact}
              className={({ isActive }) => `flex h-14 flex-col items-center justify-center gap-1 text-xs font-medium transition-colors duration-150 ${isActive ? 'text-accent-strong' : 'text-muted'}`}>
              <item.Icon {...iconProps} size={20} />
              {item.label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  )
}
