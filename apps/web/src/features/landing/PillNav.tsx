import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import './PillNav.css'

type Item = { label: string; href: string; icon?: ReactNode }

// React Bits © David Haz (see components/ui/PixelBlast.LICENSE.md).
// PillNav, adapted to section links. Use its fill/roll variant
// and the same links in the collapsed panel so tab order stays consistent.
export default function PillNav({
  items,
  logo,
  logoAlt,
  action,
}: {
  items: Item[]
  logo: ReactNode
  logoAlt: string
  action: ReactNode
}) {
  const panelId = useId()
  const root = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState('')

  useEffect(() => {
    if (!window.IntersectionObserver) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const href = '#' + entry.target.id
          setActive((previous) =>
            entry.isIntersecting ? href : previous === href ? '' : previous,
          )
        }
      },
      { threshold: 0.12 },
    )
    for (const { href } of items) {
      const section =
        href.startsWith('#') && document.getElementById(href.slice(1))
      if (section) observer.observe(section)
    }
    return () => observer.disconnect()
  }, [items])

  useEffect(() => {
    if (!open) return
    function dismiss(e: PointerEvent | FocusEvent) {
      if (e.target instanceof Node && !root.current?.contains(e.target))
        setOpen(false)
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      setOpen(false)
      toggle.current?.focus()
    }
    const wide = window.matchMedia('(min-width: 901px)')
    const close = () => setOpen(false)
    wide.addEventListener('change', close)
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      wide.removeEventListener('change', close)
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <nav
      className="pill-nav"
      ref={root}
      aria-label="Main"
      data-open={open || undefined}
    >
      <a
        href="#home"
        className="pill-nav__logo-link"
        aria-label={logoAlt}
        onClick={() => setOpen(false)}
      >
        {logo}
      </a>
      <button
        ref={toggle}
        type="button"
        className="pill-nav__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? 'Close menu' : 'Open menu'}
        onClick={() => setOpen(!open)}
      >
        <span className="pill-nav__burger">
          <i />
          <i />
        </span>
      </button>
      <div id={panelId} className="pill-nav__bar">
        <ul className="pill-nav__list">
          {items.map(({ href, label, icon }) => (
            <li key={href} className="pill-nav__slot">
              <a
                className="pill-nav__item"
                href={href}
                aria-current={active === href ? 'location' : undefined}
                onClick={() => setOpen(false)}
              >
                <span className="pill-nav__fill" aria-hidden="true" />
                <span className="pill-nav__face">
                  {label}
                  {icon}
                </span>
                <span className="pill-nav__face-alt" aria-hidden="true">
                  {label}
                  {icon}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
      <div className="pill-nav__action" onClick={() => setOpen(false)}>
        {action}
      </div>
    </nav>
  )
}
