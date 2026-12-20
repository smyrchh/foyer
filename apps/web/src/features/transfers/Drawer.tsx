import { useState, useRef, useLayoutEffect } from 'react'
import { ArrowDown, ArrowUp, ArrowRightLeft, FilePlus2, X } from 'lucide-react'
import { KeycapButton } from '../../components/ui/KeycapButton'
import { useTransfers } from './integration'
import type { TransferManager } from './manager'
import { terminal } from './state'
import type { Task } from './task'
import './transfers.css'

function size(bytes: number) {
  const scale = bytes
    ? Math.max(0, Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))))
    : 0
  return (
    (bytes / 1024 ** scale).toFixed(scale ? 1 : 0) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB'][scale]
  )
}
function eta(t: Task) {
  if (t.status !== 'transferring' || !t.rate.speed) return ''
  const seconds = Math.ceil((t.m.file.size - t.bytes) / t.rate.speed)
  return (
    ' · ' +
    size(t.rate.speed) +
    '/s' +
    (seconds > 2 && seconds < 86400
      ? ' · ' +
        (seconds > 90 ? Math.ceil(seconds / 60) + ' min' : seconds + ' s') +
        ' left'
      : '')
  )
}
function TransferRow({ m, t }: { m: TransferManager; t: Task }) {
  const { file, peer } = t.m
  const label = t.status[0].toUpperCase() + t.status.slice(1)
  const source = useRef<HTMLInputElement>(null)
  const done = terminal(t.status)
  const percent = Math.floor((100 * t.bytes) / file.size)
  const selection = file.media && m.catalog.assets.get(file.media.key)
  const checking = t.status === 'hashing' || t.status === 'verifying'
  return (
    <li className="transfer-row" aria-label={file.name}>
      <div className="transfer-meta">
        {t.sending ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
        {t.sending ? 'To ' : 'From '}
        {m.name(peer)} · {t.route}
      </div>
      <strong dir="auto">{file.name}</strong>
      <div role="status">
        {label}
        {checking && t.checked > 0
          ? ' · ' + Math.floor((100 * t.checked) / file.size) + '%'
          : ''}
      </div>
      <progress
        aria-label={'Verified ' + file.name}
        max={file.size}
        value={t.bytes}
      />
      <div className="transfer-meta">
        {size(t.bytes)} / {size(file.size)} verified · {percent}%{eta(t)}
      </div>
      {t.error && <p>{t.error}</p>}
      <div className="transfer-buttons">
        {t.status === 'offered' ? (
          <>
            <button
              className="primary"
              disabled={t.busy}
              onClick={() => void m.accept(t)}
            >
              Accept
            </button>
            <button onClick={() => m.cancel(t, true)}>Decline</button>
          </>
        ) : (
          <>
            {t.active && <button onClick={() => m.pause(t)}>Pause</button>}
            {(t.status === 'paused' ||
              t.status === 'failed' ||
              t.status === 'waiting for sender' ||
              t.status === 'reconnecting') &&
              !t.fatal &&
              (!t.sending || t.file) && (
                <button disabled={t.busy} onClick={() => m.resume(t)}>
                  {t.status === 'paused' ? 'Resume' : 'Retry'}
                </button>
              )}
            {t.sending &&
              !t.file &&
              !done &&
              !t.fatal &&
              t.status !== 'hashing' && (
                <>
                  <input
                    hidden
                    ref={source}
                    aria-label="Original source file"
                    type="file"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) void m.reselect(t, file)
                      e.target.value = ''
                    }}
                  />
                  <button
                    className="primary"
                    onClick={() => source.current?.click()}
                  >
                    Select original
                  </button>
                </>
              )}
            {!done && (
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      'Cancel this transfer? Remove it separately to delete local data.',
                    )
                  )
                    m.cancel(t)
                }}
              >
                Cancel
              </button>
            )}
          </>
        )}
        {t.status === 'completed' && !t.sending && (
          <>
            {selection && (
              <button
                disabled={t.busy}
                className="primary"
                onClick={() => void m.use(t, false)}
              >
                {selection.kind === 'audio'
                  ? 'Match track'
                  : selection.kind === 'subtitle'
                    ? 'Load subtitles'
                    : 'Prepare video'}
              </button>
            )}
            <button disabled={t.busy} onClick={() => void m.use(t, true)}>
              Save to device
            </button>
            {t.busy && !t.file && (
              <button
                onClick={() => {
                  t.stop()
                  m.changed()
                }}
              >
                Stop checking copy · {Math.floor((100 * t.checked) / file.size)}
                %
              </button>
            )}
          </>
        )}
        {(done || t.status === 'failed') && (
          <button
            onClick={() => {
              if (
                window.confirm(
                  t.sending
                    ? 'Remove this transfer record? Your original stays on your device.'
                    : 'Delete this browser copy and its transfer record?',
                )
              )
                void m.remove(t)
            }}
          >
            Remove
          </button>
        )}
      </div>
    </li>
  )
}
function Drawer({ m }: { m: TransferManager }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [peer, setPeer] = useState('')
  const peers = m.others
  const recipient = peers.find((p) => p.userId === peer) ?? peers[0]
  const asset = m.catalog.assets.get(m.selected)
  const matched =
    asset &&
    m.tasks.some(
      (t) =>
        !t.sending &&
        t.m.file.media?.key === asset.key &&
        (!terminal(t.status) || t.status === 'completed'),
    )
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('button')?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label="File transfers"
      className="room-panel transfer-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) m.close()
      }}
      onCancel={(e) => {
        e.preventDefault()
        m.close()
      }}
    >
      <div className="panel-content">
        <header>
          <strong>File transfers</strong>
          <button onClick={m.close} aria-label="Close transfers">
            <X size={17} />
          </button>
        </header>
        {m.issue ? (
          <p role="alert">{m.issue}</p>
        ) : (
          <>
            <p>
              Keep both tabs open. Only accept files from people you trust. A
              peer connection can reveal your network address.
            </p>
            <div className="transfer-compose">
              {recipient ? (
                <select
                  aria-label="Recipient"
                  value={recipient.userId}
                  onChange={(e) => setPeer(e.target.value)}
                >
                  {peers.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      To {p.username}
                    </option>
                  ))}
                </select>
              ) : (
                <p>Waiting for another participant with transfers enabled.</p>
              )}
              <input
                ref={input}
                type="file"
                hidden
                aria-label="File to send"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file && recipient) m.send(recipient.userId, file)
                  e.target.value = ''
                }}
              />
              <button
                disabled={!recipient}
                onClick={() => input.current?.click()}
              >
                <FilePlus2 size={15} />
                Send file
              </button>
            </div>
            {asset && (asset.file || !matched) && (
              <div className="transfer-buttons">
                {asset.file ? (
                  <button
                    className="primary"
                    disabled={!recipient}
                    onClick={() => {
                      if (asset.file && recipient)
                        m.send(recipient.userId, asset.file, asset)
                    }}
                  >
                    Send {asset.kind} · {asset.title}
                  </button>
                ) : (
                  m.catalog.owners(asset.key).map((id) => (
                    <button
                      key={id}
                      onClick={() => void m.request(asset.key, id)}
                    >
                      Request from {m.name(id)}
                    </button>
                  ))
                )}
              </div>
            )}
            {!!m.note && <p role="status">{m.note}</p>}
            {m.catalog.requests.map((r) => {
              const a = m.catalog.assets.get(r.media.key)
              return a?.file ? (
                <section key={r.media.key + r.peer} className="transfer-row">
                  <strong>
                    {m.name(r.peer)} requested {a.title}
                  </strong>
                  <div className="transfer-buttons">
                    <button
                      onClick={() => {
                        m.send(r.peer, a.file!, a)
                        m.catalog.dismiss(r)
                      }}
                    >
                      Share with {m.name(r.peer)}
                    </button>
                    <button onClick={() => m.catalog.dismiss(r)}>
                      Dismiss
                    </button>
                  </div>
                </section>
              ) : null
            })}
            <ul>
              {m.tasks.map((t) => (
                <TransferRow key={t.m.key} m={m} t={t} />
              ))}
            </ul>
            {!m.tasks.length && !m.catalog.requests.length && (
              <p>No transfers yet. Share a file here or from Watch or Music.</p>
            )}
            <p>
              Received files stay in this browser for up to 7 days after last
              use. Save a copy before leaving the room. Browser storage can be
              cleared sooner.
            </p>
          </>
        )}
      </div>
    </dialog>
  )
}

export default function Transfers() {
  const m = useTransfers()
  if (!m) return null
  const activity =
    m.catalog.requests.length +
    m.tasks.filter((t) => !terminal(t.status)).length
  return (
    <>
      <KeycapButton
        aria-label="File transfers"
        aria-haspopup="dialog"
        aria-expanded={m.opened}
        className="transfer-toggle"
        onClick={() => m.open()}
      >
        <ArrowRightLeft size={17} />
        {activity > 0 && <i />}
      </KeycapButton>
      <span className="visually-hidden" role="status">
        {activity ? activity + ' pending file transfers' : ''}
      </span>
      {m.opened && <Drawer m={m} />}
    </>
  )
}
