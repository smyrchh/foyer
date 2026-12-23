import { useRef } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { TransferManager } from './manager'
import { terminal } from './state'
import type { Task } from './task'

export function size(bytes: number) {
  const scale = bytes
    ? Math.max(0, Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))))
    : 0
  return (
    (bytes / 1024 ** scale).toFixed(scale ? 1 : 0) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB'][scale]
  )
}
function estimate(seconds?: number) {
  if (!seconds || !Number.isFinite(seconds))
    return 'Download time unavailable until we measure a transfer from this sender.'
  const duration =
    seconds < 60
      ? 'under a minute'
      : seconds < 3600
        ? 'about ' + Math.ceil(seconds / 60) + ' min'
        : 'about ' + Math.ceil(seconds / 3600) + ' h'
  return (
    'Estimated download time ' +
    duration +
    ', based on a recent download from this sender. Network conditions can change.'
  )
}
function eta(t: Task) {
  if (t.status !== 'transferring' || t.warning || !t.rate.speed) return ''
  const seconds = Math.ceil((t.m.file.size - t.bytes) / t.rate.speed)
  return (
    ' · ' +
    size(t.rate.speed) +
    '/s' +
    (t.rate.settled && seconds > 2 && seconds < 86400
      ? ' · ' +
        (seconds > 90 ? Math.ceil(seconds / 60) + ' min' : seconds + ' s') +
        ' left'
      : '')
  )
}

function guidance(t: Task) {
  switch (t.status) {
    case 'offered':
      return (
        'Allow at least ' +
        size(t.m.file.size) +
        ' of browser storage. Space is checked when you accept.'
      )
    case 'hashing':
      return 'Checking the original before sharing.'
    case 'awaiting acceptance':
      return 'Waiting for a reply. No file data sent yet.'
    case 'connecting':
      return 'Setting up a private connection between tabs.'
    case 'transferring':
      if (t.warning === 'disk')
        return t.sending
          ? 'Reading the original is taking longer than usual. Keep the file accessible.'
          : 'Saving a block is taking longer than usual. Check browser storage before retrying.'
      if (t.warning === 'receiving')
        return 'Still receiving data. Progress updates after the next block is saved.'
      if (t.warning === 'stalled')
        return 'No new blocks verified for at least 20 seconds. Check both networks and the receiving device’s storage. Retry keeps verified blocks.'

      if (t.waitingForCheckpoint) {
        if (t.sending)
          return 'Waiting for the receiver to confirm saved blocks.'
        return t.flow && 'awaitingIdentity' in t.flow && t.flow.awaitingIdentity
          ? 'Waiting for the sender to start.'
          : 'Checking local storage and saved blocks.'
      }
      if (!t.bytes)
        return t.sending
          ? 'Waiting for the receiver to verify the first block.'
          : 'Receiving the first block. Progress updates after verification.'
      return
    case 'waiting for source file':
      return 'Select the same original. We’ll check it before continuing.'
    case 'waiting for sender':
      return 'Keep this tab open while the sender returns.'
    case 'verifying':
      return t.sending
        ? 'Waiting for the final check on the other device.'
        : 'Checking the complete file on disk.'
    case 'reconnecting':
      return 'Trying again automatically. Verified blocks are kept.'
    case 'paused':
      return 'Resume here when both people are online.'
    case 'completed':
      return t.sending
        ? 'The recipient verified the file.'
        : 'Verified in this browser. Save to keep a permanent copy.'
    case 'cancelled':
      return 'Remove this record to clear any remaining local data.'
    case 'rejected':
      return 'Offer declined.'
  }
}

export default function TransferRow({ m, t }: { m: TransferManager; t: Task }) {
  const { file, peer } = t.m
  const label = t.status[0].toUpperCase() + t.status.slice(1)
  const source = useRef<HTMLInputElement>(null)
  const done = terminal(t.status)
  const percent = Math.floor((100 * t.bytes) / file.size)
  const selection = file.media && m.catalog.assets.get(file.media.key)
  const help = guidance(t)
  const checking = t.status === 'hashing' || t.status === 'verifying'
  return (
    <li className="transfer-row" data-phase={t.status} aria-label={file.name}>
      <div className="transfer-meta">
        {t.sending ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
        {t.sending ? 'To ' : 'From '}
        <bdi>{m.name(peer)}</bdi>
        {(t.active || t.status === 'completed') && (
          <span>{t.route === 'unknown' ? 'Route unknown' : t.route}</span>
        )}
      </div>
      <strong dir="auto">{file.name}</strong>
      <div role="status">{label}</div>
      <progress
        aria-label={(checking ? 'Checking ' : 'Verified ') + file.name}
        max={file.size}
        value={
          checking
            ? t.sending && t.status === 'verifying'
              ? undefined
              : t.checked
            : t.bytes
        }
      />
      <div className="transfer-meta">
        {checking && t.checked > 0 && (
          <b>{Math.floor((100 * t.checked) / file.size)}% checked · </b>
        )}
        {size(t.bytes)} / {size(file.size)} verified · {percent}%{eta(t)}
      </div>
      {t.status === 'offered' && <p>{estimate(m.estimatedSeconds(t))}</p>}
      {t.active && t.route === 'relayed' && (
        <p aria-live="polite">
          Using a TURN relay. This may be slower and uses relay bandwidth.
        </p>
      )}
      {t.error ? (
        <p role="alert">{t.error}</p>
      ) : (
        help && <p aria-live="polite">{help}</p>
      )}
      <div className="transfer-buttons">
        {selection?.watch &&
          !t.sending &&
          !done &&
          !t.fatal &&
          (t.status === 'offered' || t.m.phase === 'accepted') && (
            <button
              disabled={t.busy}
              onClick={async () => {
                if (t.status === 'offered') await m.accept(t)
                if (t.m.phase !== 'accepted') return
                m.close()
                selection.watch?.(t)
              }}
            >
              Watch while downloading
            </button>
          )}
        {t.status === 'offered' ? (
          <>
            <button
              className="primary"
              disabled={t.busy}
              aria-label="Accept"
              aria-description={selection?.watch ? 'Download only' : undefined}
              onClick={() => void m.accept(t)}
            >
              {selection?.watch ? 'Download only' : 'Accept'}
            </button>
            <button onClick={() => m.cancel(t, true)}>Decline</button>
          </>
        ) : (
          <>
            {t.warning === 'stalled' && (
              <button onClick={() => m.retryStalled(t)}>Retry</button>
            )}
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
