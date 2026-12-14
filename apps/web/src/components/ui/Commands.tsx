import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Command, X } from 'lucide-react'

export type Action = {
  group: string
  label: string
  key?: string
  run: () => void
}

export function Panel({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('input')?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="room-panel"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="panel-content">
        <header>
          <strong>{title}</strong>
          <button aria-label="Close" onClick={close}>
            <X size={17} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

const keyName = (key: string) =>
  ({ ' ': 'Space', ArrowRight: '→', ArrowLeft: '←' })[key] ?? key.toUpperCase()

export default function Commands({ actions }: { actions: Action[] }) {
  const [view, setView] = useState<'Commands' | 'Keyboard shortcuts' | null>(
    null,
  )
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const latest = useRef(actions)
  useLayoutEffect(() => {
    latest.current = actions
  })
  function open() {
    setIndex(0)
    setQuery('')
    setView('Commands')
  }
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        document.querySelector('.room-panel[open]')
      )
        return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        target?.isContentEditable ||
        target?.closest('input,textarea,select,[role="textbox"]')
      )
        return
      const key = event.key.toLowerCase()
      if (event.metaKey || event.ctrlKey) {
        if (key === 'k' && !event.shiftKey && event.metaKey !== event.ctrlKey) {
          event.preventDefault()
          open()
        }
        return
      }
      if (key === '?') {
        event.preventDefault()
        setView('Keyboard shortcuts')
        return
      }
      if (
        event.shiftKey ||
        (key === ' ' && target?.closest('button,a,summary'))
      )
        return
      const action = latest.current.find(
        (item) => item.key?.toLowerCase() === key,
      )
      if (!action) return
      event.preventDefault()
      if (!event.repeat || key.startsWith('arrow')) action.run()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])
  const items = [
    ...actions,
    {
      group: 'Help',
      label: 'Keyboard shortcuts',
      key: '?',
      run: () => setView('Keyboard shortcuts'),
    },
  ]
  const results = items.filter((a) =>
    (a.group + ' ' + a.label)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const selected = Math.min(index, results.length - 1)
  useLayoutEffect(() => {
    if (view === 'Commands')
      document
        .getElementById('command-' + selected)
        ?.scrollIntoView({ block: 'nearest' })
  }, [selected, query, view])
  const execute = (action: Action) => {
    setView(null)
    action.run()
  }
  return (
    <>
      <button
        className="commands-trigger"
        aria-label="Commands"
        title="Commands (⌘/Ctrl K)"
        onClick={open}
      >
        <Command size={17} />
      </button>
      {view && (
        <Panel title={view} close={() => setView(null)}>
          {view === 'Commands' ? (
            <>
              <input
                type="search"
                role="combobox"
                aria-label="Search commands"
                placeholder="Search actions…"
                aria-controls="commands"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-activedescendant={
                  selected >= 0 ? 'command-' + selected : undefined
                }
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setIndex(0)
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setView(null)
                  }
                  if (!results.length) return
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    setIndex(
                      (selected +
                        (e.key === 'ArrowDown' ? 1 : -1) +
                        results.length) %
                        results.length,
                    )
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    execute(results[selected])
                  }
                }}
              />
              <div id="commands" role="listbox" aria-label="Available actions">
                {results.map((action, i) => (
                  <div key={action.label}>
                    {action.group !== results[i - 1]?.group && (
                      <small>{action.group}</small>
                    )}
                    <div
                      role="option"
                      aria-selected={selected === i}
                      id={'command-' + i}
                      onClick={() => execute(action)}
                    >
                      {action.label}
                      {action.key && <kbd>{keyName(action.key)}</kbd>}
                    </div>
                  </div>
                ))}
              </div>
              {!results.length && <p role="status">No matching actions</p>}
            </>
          ) : (
            <dl>
              <div>
                <dt>Commands</dt>
                <dd>
                  <kbd>⌘ / Ctrl K</kbd>
                </dd>
              </div>
              {items
                .filter((a) => a.key)
                .map((a) => (
                  <div key={a.label}>
                    <dt>{a.label}</dt>
                    <dd>
                      <kbd>{keyName(a.key!)}</kbd>
                    </dd>
                  </div>
                ))}
              <div>
                <dt>Close panel or exit focus</dt>
                <dd>
                  <kbd>Esc</kbd>
                </dd>
              </div>
            </dl>
          )}
        </Panel>
      )}
    </>
  )
}
