import { temporaryStorage } from './temporary'
import { useEffect, useState, useRef } from 'react'
import { LibraryBig } from 'lucide-react'
import { Panel } from '../../components/ui/Commands'
import {
  library,
  touchCopy,
  committed,
  storageLock,
  holdFile,
  storedFile,
  checkpoint,
  removeManifest,
  type Manifest,
} from './manifest'
import { Disk, directory } from './disk'
import { useTransfers } from './integration'
import { download } from './task'
import { size } from './TransferRow'
import './transfers.css'

function kind(m: Manifest) {
  const name = m.file.name
  return (
    m.file.media?.kind ??
    (/\.(mp4|mkv|webm)$/i.test(name)
      ? 'video'
      : /\.(srt|vtt)$/i.test(name)
        ? 'subtitle'
        : /\.(wav|mp3|flac|ogg|aac|m4a|opus)$/i.test(name)
          ? 'audio'
          : 'other')
  )
}
async function scan(self: string) {
  const root = await navigator.storage.getDirectory()
  const folder = await root.getDirectoryHandle(directory, { create: true })
  const rows = []
  let complete = 0,
    partial = 0,
    recoverable = 0
  for (const m of await library(self)) {
    let bytes = 0
    try {
      bytes = (await (await folder.getFileHandle(m.key)).getFile()).size
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e
    }
    const done = m.phase === 'completed'
    if (!done) {
      const entries = await committed(m)
      bytes = Math.min(
        bytes,
        entries.reduce(
          (sum, b) =>
            sum +
            Math.min(
              m.file.blockSize,
              m.file.size - b.index * m.file.blockSize,
            ),
          0,
        ),
      )
    }
    if (done) complete += bytes
    else partial += bytes
    if (!m.pinned) recoverable += bytes
    rows.push({ m, done, available: done && bytes === m.file.size, bytes })
  }
  const temp = await temporaryStorage(root)
  return {
    rows,
    complete,
    partial,
    temp,
    recoverable,
    estimate: await navigator.storage.estimate(),
    persisted: await navigator.storage.persisted?.(),
  }
}
export default function Library({
  self,
  start,
}: {
  self?: string
  start?: () => void
}) {
  const [open, set] = useState(false)
  return (
    <>
      <button
        type="button"
        className="keycap transfer-toggle"
        title="Device library"
        aria-label="Device library"
        onClick={() => {
          start?.()
          set(true)
        }}
      >
        <LibraryBig size={17} />
      </button>
      {open && (
        <Panel title="Device library" close={() => set(false)}>
          {self ? (
            <Contents self={self} close={() => set(false)} />
          ) : (
            <p>Waiting for your browser session…</p>
          )}
        </Panel>
      )}
    </>
  )
}
function Contents({ self, close }: { self: string; close: () => void }) {
  const manager = useTransfers()
  const session = useRef<AbortController>()
  useEffect(() => {
    const controller = new AbortController()
    session.current = controller
    return () => controller.abort()
  }, [])
  const [data, set] = useState<Awaited<ReturnType<typeof scan>>>()
  const [filter, change] = useState('all')
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [preview, show] = useState<{
    url: string
    kind: string
    stop: AbortController
  }>()
  useEffect(
    () => () => {
      if (preview) {
        preview.stop.abort()
        URL.revokeObjectURL(preview.url)
      }
    },
    [preview],
  )
  useEffect(() => {
    void scan(self).then(set, () =>
      warn(
        'Storage is unavailable. Use a secure browser with local file storage.',
      ),
    )
  }, [self])
  async function run(job: () => Promise<void>) {
    wait(true)
    warn('')
    try {
      await job()
      set(await scan(self))
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Storage unavailable. Try again.')
    } finally {
      wait(false)
    }
  }
  async function modify(
    m: Manifest,
    remove = false,
    retention?: Manifest['retainDays'],
  ) {
    const task = manager?.tasks.find((t) => t.m.key === m.key)
    async function update() {
      if (task?.busy || task?.active) throw new Error('File is busy.')
      if (remove) {
        if (task) {
          await manager!.remove(task)
          if (manager!.tasks.includes(task))
            throw new Error('File in use. Leave the room before removing it.')
        } else await removeManifest(m)
      } else {
        const active = task?.m ?? m
        const next = retention
          ? { ...active, retainDays: retention }
          : { ...active, pinned: !active.pinned }
        await checkpoint(next)
        Object.assign(active, next)
      }
    }
    if (task) return update()
    await navigator.locks.request(
      storageLock(self, m.room),
      { ifAvailable: true },
      async (lock) => {
        if (!lock) throw new Error('Open the transfer in its active tab.')
        const fresh = (await library(self)).find((f) => f.key === m.key)
        if (!fresh || fresh.touched !== m.touched)
          throw new Error('Library changed. Reopen it to refresh.')
        await update()
      },
    )
  }
  async function use(
    m: Manifest,
    action: 'open' | 'export' | 'room' | 'share',
  ) {
    const controller = new AbortController()
    const lifetime = session.current!
    const disk = new Disk()
    let playing = false
    const cancel = () => {
      disk.stop()
      controller.abort()
    }
    lifetime.signal.addEventListener('abort', cancel, { once: true })
    try {
      await holdFile(m.key, controller.signal)
      const file = await storedFile(m)
      if (
        (await disk.run<string>({ op: 'hash', source: file })) !== m.file.hash
      )
        throw new Error('The stored copy changed. Request a new transfer.')
      const task = manager?.tasks.find((t) => t.m.key === m.key)
      if (task) await checkpoint(task.m)
      else await touchCopy(m)
      lifetime.signal.throwIfAborted()
      if (action === 'export') download(file)
      else if (action === 'open') {
        playing = true
        show({
          url: URL.createObjectURL(file),
          kind: kind(m),
          stop: controller,
        })
        return
      } else if (manager) {
        await holdFile(m.key, manager.usage.signal)
        if (action === 'share') {
          manager.draft = file
          manager.open()
        } else {
          const target = manager.catalog.local.get(
            kind(m) as 'video' | 'audio' | 'subtitle',
          )
          if (!target)
            throw new Error('Open the matching Watch or Music view first.')
          const match = Array.from(manager.catalog.assets.values()).find(
            (a) =>
              a.fingerprint &&
              a.fingerprint === m.fingerprint &&
              a.kind === kind(m),
          )
          if (match) await match.open(file)
          else await target(file)
        }
        close()
      }
    } finally {
      lifetime.signal.removeEventListener('abort', cancel)
      disk.stop()
      if (!playing) controller.abort()
    }
  }
  const rows = data?.rows.filter(
    (r) =>
      filter === 'all' ||
      (filter === 'partial' ? !r.done : kind(r.m) === filter),
  )
  return (
    <div className="device-library">
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Checking browser storage…</p>}
      {data && (
        <>
          <details>
            <summary>
              Storage · {size(data.estimate.usage ?? 0)} of{' '}
              {size(data.estimate.quota ?? 0)}
            </summary>
            <p>Browser estimate for this site. Device capacity may differ.</p>
            <p>
              Complete {size(data.complete)} · Partial {size(data.partial)} ·
              Temporary {size(data.temp)} · Unpinned {size(data.recoverable)}
            </p>
            <p>
              Unpinned downloads default to 7 days without use. Paused transfers
              expire after 2 days. Clearing browser data also removes kept
              copies.
            </p>
            {data.persisted ? (
              'Persistent storage granted'
            ) : (
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (!(await navigator.storage.persist()))
                      warn(
                        'Your browser may evict files. Export important copies.',
                      )
                  })
                }
              >
                Request persistent storage
              </button>
            )}
          </details>
          <select
            aria-label="Filter library"
            value={filter}
            onChange={(e) => change(e.target.value)}
          >
            <option value="all">All files</option>
            <option value="video">Videos</option>
            <option value="audio">Music</option>
            <option value="subtitle">Subtitles</option>
            <option value="partial">Incomplete downloads</option>
          </select>
          {preview && (
            <>
              <video controls src={preview.url} style={{ maxWidth: '100%' }} />
              <button onClick={() => show(undefined)}>Close preview</button>
            </>
          )}
          {busy && <p role="status">Checking local storage…</p>}
          {!rows?.length && (
            <p>No downloads in this category on this device.</p>
          )}
          {rows?.map(({ m, available, done, bytes }) => {
            const task = manager?.tasks.find((t) => t.m.key === m.key)
            const here = manager?.room.roomId === m.room
            return (
              <section className="transfer-row" key={m.key}>
                <strong>{m.file.name}</strong>
                <small>
                  {size(m.file.size)} ·{' '}
                  {available
                    ? 'Verified'
                    : done
                      ? 'Copy unavailable'
                      : m.phase + ' · ' + size(bytes) + ' on disk'}{' '}
                  {m.duration && ' · ' + Math.round(m.duration) + ' s'}
                </small>
                <small>
                  {here ? manager.room.name : m.room.slice(0, 8)} ·{' '}
                  {m.received ? 'Received' : 'Started'}{' '}
                  {new Date(m.received ?? m.created).toLocaleDateString()} ·
                  Last used {new Date(m.touched).toLocaleString()}
                </small>
                <fieldset disabled={busy} className="transfer-buttons">
                  {available && (
                    <>
                      {['audio', 'video'].includes(kind(m)) && (
                        <button onClick={() => run(() => use(m, 'open'))}>
                          Open
                        </button>
                      )}
                      {manager && (
                        <>
                          <button onClick={() => run(() => use(m, 'room'))}>
                            Use in room
                          </button>
                          <button onClick={() => run(() => use(m, 'share'))}>
                            Share again
                          </button>
                        </>
                      )}
                      <button onClick={() => run(() => use(m, 'export'))}>
                        Export
                      </button>
                      {!m.pinned && (
                        <label>
                          Expire after
                          <select
                            aria-label={
                              'Expire after last use · ' + m.file.name
                            }
                            value={m.retainDays ?? 7}
                            onChange={(e) => {
                              const days = Number(e.target.value)
                              if (days === 2 || days === 7 || days === 30)
                                void run(() => modify(m, false, days))
                            }}
                          >
                            {[2, 7, 30].map((n) => (
                              <option key={n} value={n}>
                                {n} days without use
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <button onClick={() => run(() => modify(m))}>
                        {m.pinned ? 'Unpin' : 'Keep on this device'}
                      </button>
                    </>
                  )}
                  {!done &&
                    ['accepted', 'paused', 'failed'].includes(m.phase) &&
                    (task ? (
                      <button
                        onClick={() => {
                          close()
                          manager!.open()
                          if (!task.active) manager!.resume(task)
                        }}
                      >
                        Resume download
                      </button>
                    ) : (
                      <a href={'/room/' + m.room}>Rejoin to resume</a>
                    ))}
                  <button
                    disabled={task?.active || task?.busy}
                    onClick={() => {
                      if (
                        confirm(
                          'Delete this browser copy and its transfer record?',
                        )
                      )
                        void run(() => modify(m, true))
                    }}
                  >
                    Remove local copy
                  </button>
                </fieldset>
              </section>
            )
          })}
        </>
      )}
    </div>
  )
}
