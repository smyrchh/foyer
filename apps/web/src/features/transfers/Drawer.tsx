import { can } from '@afterhours/contracts'
import { useEffect, useState, useRef, useLayoutEffect } from 'react'
import { ArrowRightLeft, FilePlus2, X } from 'lucide-react'
import { KeycapButton } from '../../components/ui/KeycapButton'
import { useTransfers } from './integration'
import type { TransferManager } from './manager'
import { terminal } from './state'
import TransferRow, { size } from './TransferRow'
import './transfers.css'

function Drawer({ m }: { m: TransferManager }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [peer, setPeer] = useState('')
  const peers = m.others
  // A departure while the native file picker is open must never redirect an offer.
  const solePeer = peers.length === 1 ? peers[0].userId : ''
  useEffect(() => {
    if (!peer && solePeer) setPeer(solePeer)
  }, [peer, solePeer])
  const recipients = peers.filter((p) => p.userId === peer || peer === 'all')
  const allowed = can(m.room, m.self, 'offer')
  const recipient =
    allowed && recipients.length > 0 && (peer !== 'all' || peers.length > 1)
  const asset = m.catalog.assets.get(m.selected)
  const copy = asset?.fingerprint && m.match(asset.fingerprint)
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
            {m.room.persistent && allowed && (
              <small>
                Members can see offered filenames, sizes and hashes in room
                history.
              </small>
            )}
            {m.draft && (
              <button
                className="button"
                disabled={!recipient}
                onClick={() => {
                  const file = m.draft!
                  recipients.forEach((r) => m.send(r.userId, file))
                  m.draft = undefined
                  m.changed()
                }}
              >
                Share {m.draft.name}
              </button>
            )}
            {asset?.file && (
              <div className="transfer-selection">
                <small>
                  Selected {asset.kind} · {size(asset.file.size)}
                </small>
                <strong dir="auto">{asset.title}</strong>
              </div>
            )}
            <div className="transfer-compose">
              {!allowed ? (
                <p>Room settings restrict file offers.</p>
              ) : peers.length ? (
                <select
                  aria-label="Recipient"
                  value={recipient ? peer : ''}
                  onChange={(e) => setPeer(e.target.value)}
                >
                  <option disabled value="">
                    {peer ? 'Choose another recipient' : 'Choose a recipient'}
                  </option>
                  {peers.length > 1 && (
                    <option value="all">Everyone here ({peers.length})</option>
                  )}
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
                  if (
                    file &&
                    recipient &&
                    recipients.every((r) =>
                      m.others.some((p) => p.userId === r.userId),
                    )
                  )
                    recipients.forEach((r) => m.send(r.userId, file))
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
            {asset && !asset.file && copy && !matched && (
              <button
                className="button"
                onClick={() => void m.reuse(copy, asset.key)}
              >
                Use device copy · {copy.file.name}
              </button>
            )}
            {asset && (asset.file || !matched) && (
              <div className="transfer-buttons">
                {asset.file ? (
                  <button
                    className="primary"
                    disabled={!recipient}
                    onClick={() => {
                      if (asset.file && recipient)
                        recipients.forEach((r) =>
                          m.send(r.userId, asset.file!, asset),
                        )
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
              Unpinned copies default to 7 days without use. Keep or export
              downloads from Device library. Your browser may clear storage
              sooner.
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
  const active = m.tasks.filter(
    (t) => t.active || t.status === 'paused' || t.status === 'reconnecting',
  )
  const total = active.reduce((sum, t) => sum + t.m.file.size, 0)
  const verified = active.reduce((sum, t) => sum + t.bytes, 0)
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
        {total > 0 && (
          <progress
            aria-label="Verified transfer bytes"
            value={verified}
            max={total}
          />
        )}
      </KeycapButton>
      <span className="visually-hidden" role="status">
        {activity ? activity + ' pending file transfers' : ''}
      </span>
      {m.opened && <Drawer m={m} />}
    </>
  )
}
