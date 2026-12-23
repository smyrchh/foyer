import { temporaryStorage } from './temporary'
import {
  can,
  transferVersion,
  type RoomSnapshot,
  type SignalBody,
  type MediaRef,
  type FileOffer,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { checkSupport, Disk } from './disk'
import {
  checkSpace,
  checkpoint,
  restore,
  removeManifest,
  storedFile,
  storageLock,
  holdFile,
  touchCopy,
  library,
  type Manifest,
} from './manifest'
import { Signaling } from './signaling'
import { Peer } from './peer'
import { Task, safeName, download } from './task'
import { Download, Upload } from './flow'
import { Scheduler } from './scheduler'
import { Catalog } from './catalog'
import { terminal } from './state'
import { limits, retryDelay } from './limits'
import { decode } from './protocol'

type Action =
  | 'accept'
  | 'pause'
  | 'resume'
  | 'reject'
  | 'cancel'
  | 'finished'
  | 'unavailable'
const uuid = () => crypto.randomUUID()
class TransferTabBusy extends Error {}

export class TransferManager {
  private hashing = new WeakMap<
    File,
    { result: Promise<string>; disk: Disk; watchers: Set<Task> }
  >()
  private hash(file: File, t: Task) {
    let batch = this.hashing.get(file)
    if (!batch) {
      const watchers = new Set<Task>()
      const disk = new Disk((bytes) => {
        for (const row of watchers) row.checked = bytes
        this.changed()
      })
      const result = disk
        .run<string>({ op: 'hash', source: file })
        .finally(() => {
          if (this.hashing.get(file)?.disk === disk) this.hashing.delete(file)
          disk.stop()
        })
      batch = { result, disk, watchers }
      this.hashing.set(file, batch)
    }
    const work = batch
    work.watchers.add(t)
    t.unhash = () => {
      work.watchers.delete(t)
      if (!work.watchers.size && this.hashing.get(file) === work) {
        this.hashing.delete(file)
        work.disk.stop()
      }
    }
    return work.result
  }
  readonly usage = new AbortController()
  private sessions = new Map<string, Peer>()
  private scheduler = new Scheduler()
  private signaling: Signaling
  private listeners = new Set<() => void>()
  private revision = 0
  private running = false
  private initialized = false
  private socket?: RoomSocket
  private timer?: number
  private render?: number
  private unlock?: () => void
  private tombstones = new Set<string>()
  readonly catalog: Catalog
  tasks: Task[] = []
  issue = ''
  opened = false
  private copies: Manifest[] = []
  private reading = false
  match(fingerprint: string) {
    return this.copies.find(
      (m) => m.fingerprint === fingerprint && m.phase === 'completed',
    )
  }
  async reuse(m: Manifest, key: string) {
    if (this.reading) return
    this.reading = true
    const disk = new Disk()
    const checking = new AbortController()
    const abort = () => {
      checking.abort()
      disk.stop()
    }
    this.usage.signal.addEventListener('abort', abort, { once: true })
    try {
      this.usage.signal.throwIfAborted()
      this.message('Verifying the device copy…')
      await holdFile(m.key, checking.signal)
      const file = await storedFile(m)
      if (
        (await disk.run<string>({ op: 'hash', source: file })) !== m.file.hash
      )
        throw new Error()
      const asset = this.catalog.assets.get(key)
      if (!asset || asset.fingerprint !== m.fingerprint) throw new Error()
      await holdFile(m.key, this.usage.signal)
      // A different room may now own the manifest. Only touch its latest
      // version under that room's lock, preserving pin and retention changes.
      const local = this.tasks.find((t) => t.m.key === m.key)
      if (local) await checkpoint(local.m)
      else await touchCopy(m)
      this.usage.signal.throwIfAborted()
      this.close()
      await asset.open(file)
    } catch {
      this.copies = this.copies.filter((item) => item !== m)
      this.message('Device copy unavailable. Request a new transfer.')
    } finally {
      this.usage.signal.removeEventListener('abort', abort)
      abort()
      this.reading = false
    }
  }
  draft?: File
  selected = ''
  note = ''
  constructor(
    public room: RoomSnapshot,
    readonly self: string,
  ) {
    this.signaling = new Signaling(room.roomId, self, {
      change: (id, on) => this.presence(id, on),
      rejoined: (id) => this.catalog.publish(id),
      expired: () => {
        for (const id of this.sessions.keys()) this.offline(id)
      },
      signal: (id, b) => this.receive(id, b),
    })
    this.catalog = new Catalog(this.signaling, this.changed)
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = () => this.revision
  changed = () => {
    if (this.render !== undefined || !this.running) return
    this.render = window.setTimeout(() => {
      this.render = undefined
      this.revision++
      this.listeners.forEach((fn) => fn())
    }, 100)
  }
  open = (key = '') => {
    this.opened = true
    this.selected = key
    this.note = ''
    this.changed()
  }
  close = () => {
    this.draft = undefined
    this.opened = false
    this.changed()
  }
  get others() {
    return this.room.participants.filter(
      (p) => p.userId !== this.self && p.online && this.signaling.has(p.userId),
    )
  }
  name(peer: string) {
    return (
      this.room.participants.find((p) => p.userId === peer)?.username ??
      'Offline participant'
    )
  }
  // Only use completed downloads from this sender in this room session.
  // A checkpoint from an earlier attempt is excluded by Task.progress.
  estimatedSeconds(t: Task) {
    const previous = this.tasks.find(
      (other) =>
        other.m.peer === t.m.peer &&
        other.completedSpeed > 0 &&
        other.m.received &&
        Date.now() - other.m.received < 60 * 60 * 1000,
    )
    if (previous) return Math.ceil(t.m.file.size / previous.completedSpeed)
  }
  retryStalled(t: Task) {
    if (t.warning !== 'stalled') return
    t.stop()
    t.move('reconnecting')
    this.prune(t.m.peer)
    this.resume(t)
  }
  private get live() {
    return this.tasks.filter((t) => !terminal(t.status))
  }
  private forPeer(id: string) {
    return this.live.filter((t) => t.m.peer === id)
  }
  private roomForAnother() {
    return (
      this.live.length < limits.concurrent && this.tasks.length < limits.history
    )
  }
  private message(text: string) {
    this.note = text
    this.changed()
  }
  start() {
    this.running = true
    void this.init()
  }
  private async init() {
    try {
      await checkSupport()
      void navigator.storage
        .getDirectory()
        .then(temporaryStorage)
        .catch(() => {
          if (this.running)
            this.message(
              'Temporary file cleanup was interrupted. Reopen Device library to retry.',
            )
        })
      if (!this.running) return
      await navigator.locks.request(
        storageLock(this.self, this.room.roomId),
        { ifAvailable: true },
        async (lock) => {
          if (!this.running) return
          if (!lock)
            throw new TransferTabBusy(
              'Use the other Foyer tab for transfers or close it and reload.',
            )
          const saved = await restore(this.self, this.room.roomId)
          if (!this.running) return
          for (const m of saved) {
            const task = new Task(
              m,
              m.phase === 'completed' ||
                m.phase === 'failed' ||
                m.phase === 'rejected' ||
                m.phase === 'cancelled'
                ? m.phase
                : m.direction === 'send'
                  ? 'waiting for source file'
                  : m.phase === 'paused'
                    ? 'paused'
                    : 'waiting for sender',
            )
            if (task.status === 'failed') {
              task.fatal = true
              task.error =
                'Verification or protocol failure. Remove this attempt and request a new transfer.'
            }
            if (task.status === 'completed') {
              const intact =
                task.sending ||
                (await storedFile(m).then(
                  () => true,
                  () => false,
                ))
              if (!this.running) return
              if (intact) task.bytes = m.file.size
              else {
                task.status = 'failed'
                task.fatal = true
                task.error =
                  'The local copy is missing or truncated. Remove it and request a new transfer.'
              }
            }
            if (!terminal(task.status) && m.file.size > limits.size) {
              task.move(
                'failed',
                'This file exceeds the configured size limit.',
              )
              task.fatal = true
            }
            this.tasks.push(task)
          }
          this.copies = (await library(this.self)).filter(
            (m) => m.phase === 'completed',
          )
          if (!this.running) return
          this.initialized = true
          this.signaling.bind(this.socket)
          this.timer = window.setInterval(() => this.tick(), 1000)
          this.changed()
          await new Promise<void>((resolve) => {
            this.unlock = resolve
          })
        },
      )
    } catch (e) {
      this.issue =
        e instanceof TransferTabBusy
          ? e.message
          : 'Transfers require HTTPS, WebRTC, workers, IndexedDB and writable private browser storage. Check site permissions or try a different browser.'
      this.changed()
    }
  }
  bind(socket: RoomSocket) {
    if (socket === this.socket) return
    this.socket = socket
    if (this.initialized) this.signaling.bind(socket)
  }
  update(room: RoomSnapshot) {
    this.room = room
    if (
      room.status !== 'open' ||
      !room.participants.some((p) => p.userId === this.self)
    )
      return this.stop()
    for (const id of this.catalog.available.keys())
      if (!room.participants.some((p) => p.userId === id))
        this.signaling.drop(id)
    this.changed()
  }
  stop() {
    this.usage.abort()
    this.running = false
    this.signaling.bind()
    this.catalog.stop()
    this.scheduler.close()
    window.clearInterval(this.timer)
    window.clearTimeout(this.render)
    this.sessions.forEach((p) => p.close())
    this.sessions.clear()
    for (const t of this.tasks) {
      t.stop()
      t.file = undefined
    }
    this.unlock?.()
  }
  private presence(id: string, on: boolean) {
    if (!on) {
      this.catalog.forget(id)
      this.offline(id)
    } else {
      this.catalog.publish(id)
      for (const t of this.forPeer(id)) {
        if (t.active || t.status === 'paused' || t.status === 'failed') continue
        if (t.sending && t.file) this.offer(t)
        else if (!t.sending && t.m.phase === 'accepted')
          this.notify(t, 'resume')
      }
    }
    this.changed()
  }
  private offline(id: string) {
    this.sessions.get(id)?.close()
    this.sessions.delete(id)
    for (const t of this.forPeer(id)) {
      if (!t.sending && t.status === 'verifying') continue
      if (
        !t.active &&
        t.status !== 'reconnecting' &&
        t.status !== 'awaiting acceptance'
      )
        continue
      t.stop()
      t.move(
        t.sending ? 'reconnecting' : 'waiting for sender',
        'Both participants must rejoin this room.',
      )
    }
    this.changed()
  }
  private tick() {
    this.scheduler.checkDrain()
    for (const t of this.live) {
      const now = Date.now()
      if (t.due && now >= t.due && this.signaling.has(t.m.peer)) {
        t.due = 0
        if (t.sending) this.offer(t)
        else {
          this.notify(t, 'resume')
          t.move(
            'waiting for sender',
            'Waiting for the original file. Retry if your peer is back.',
          )
        }
      }
      // Detect silence in either direction of the handshake. Never use the
      // startup deadline while restoring checkpoints or receiving a block.
      if (
        t.flow instanceof Download &&
        (t.flow.awaitingIdentity || t.flow.awaitingFirstBlock) &&
        now - t.activity > 10000
      ) {
        this.retry(t)
        this.prune(t.m.peer)
        continue
      }
      // A sender can be waiting on a full disk scan before the first ACK
      // or after the last one. Local disk jobs report progress as they run.
      const scanning =
        t.sending &&
        t.status !== 'connecting' &&
        (t.status === 'verifying' || t.waitingForCheckpoint)
      const timeout = t.flow?.diskBusy
        ? 120000
        : scanning
          ? Math.max(60000, (t.m.file.size / 1048576) * 250)
          : 45000
      if (t.active && now - t.activity > timeout) {
        if (t.flow?.diskBusy || (!t.sending && t.status === 'verifying'))
          this.fail(
            t,
            t.sending
              ? 'Reading the original stalled. Check the file and retry.'
              : 'Saving or checking the copy stalled. Check browser storage and retry.',
          )
        else this.lost(t.m.peer)
      }
      if (t.status === 'transferring') {
        t.rate.sample(t.bytes)
        this.changed()
      }
      if (t.status === 'awaiting acceptance' && now - t.activity > 180000)
        this.fail(t, 'No reply yet. Retry or cancel the offer.')
    }
  }
  private fail(t: Task, message: string, fatal = false) {
    if (terminal(t.status)) return
    t.stop()
    t.fatal = fatal
    t.move('failed', message)
    if (fatal) {
      // A rejected identity must never regain automatic consent on reload.
      t.m.phase = 'failed'
      void checkpoint(t.m).catch(() => {
        t.error += ' Storage unavailable. Remove this attempt before rejoining.'
        this.changed()
      })
    }
    this.notify(t, 'pause')
    this.prune(t.m.peer)
    this.changed()
  }
  private retry(t: Task) {
    t.stop()
    if (t.retries >= 5)
      return this.fail(t, 'Could not reconnect. Check both networks and retry.')
    t.move('reconnecting')
    t.due = Date.now() + retryDelay(t.retries++)
    this.changed()
  }
  private lost(id: string) {
    this.sessions.get(id)?.close()
    this.sessions.delete(id)
    for (const t of this.forPeer(id))
      if (t.active && (t.sending || t.status !== 'verifying')) this.retry(t)
  }
  private prune(id: string) {
    if (this.forPeer(id).some((t) => t.active)) return
    this.sessions.get(id)?.close()
    this.sessions.delete(id)
  }
  private notify(t: Task, type: Action) {
    return this.signaling.send(t.m.peer, { type, ...t.ref })
  }
  private offer(t: Task) {
    if (!t.file || terminal(t.status)) return
    t.stop()
    t.m.token = uuid()
    const token = t.m.token
    t.move(t.m.phase === 'accepted' ? 'connecting' : 'awaiting acceptance')
    void this.signaling
      .send(t.m.peer, { type: 'offer', ...t.ref, file: t.m.file })
      .then((ok) => {
        if (
          !ok &&
          this.running &&
          token === t.m.token &&
          (t.status === 'connecting' || t.status === 'awaiting acceptance')
        )
          this.retry(t)
      })
    this.changed()
  }
  private create(
    peer: string,
    id: string,
    token: string,
    file: FileOffer,
    sending: boolean,
  ) {
    const m: Manifest = {
      room: this.room.roomId,
      self: this.self,
      peer,
      id,
      token,
      file,
      version: transferVersion,
      key: uuid(),
      direction: sending ? 'send' : 'receive',
      created: Date.now(),
      touched: Date.now(),
      phase: 'pending',
    }
    const t = new Task(m, sending ? 'hashing' : 'offered')
    this.tasks.unshift(t)
    this.changed()
    return t
  }
  send(peer: string, file: File, media?: MediaRef) {
    if (!can(this.room, this.self, 'offer'))
      return this.message('Room settings restrict file offers.')
    if (!this.initialized || !this.signaling.has(peer))
      return this.message('Wait for the recipient to connect.')
    if (!this.roomForAnother())
      return this.message(
        'Finish an active transfer or remove older entries first.',
      )
    if (!file.size || file.size > limits.size)
      return this.message(
        'Choose a non-empty file up to ' + limits.size / 1048576 + ' MiB.',
      )
    const t = this.create(
      peer,
      uuid(),
      uuid(),
      {
        name: safeName(file.name),
        size: file.size,
        blockSize: limits.block,
        hash: '',
        media: media && { key: media.key, kind: media.kind },
      },
      true,
    )
    this.note = ''
    void this.reselect(t, file)
  }
  async reselect(t: Task, file: File) {
    if (!t.sending || terminal(t.status) || t.busy || t.fatal) return
    t.stop()
    t.move('hashing')
    const generation = t.generation
    t.busy = true
    this.changed()
    try {
      if (file.size !== t.m.file.size)
        throw new Error('Wrong original. File size differs.')
      const hash = await this.hash(file, t)
      t.unhash = undefined
      if (generation !== t.generation) return
      if (t.m.file.hash && hash !== t.m.file.hash)
        throw new Error('Wrong original. File contents differ.')
      t.m.file.hash = hash
      t.file = file
      t.m.phase = t.m.phase === 'pending' ? 'pending' : 'accepted'
      await checkpoint(t.m)
      if (generation !== t.generation) return
      this.offer(t)
    } catch (e) {
      if (t.generation !== generation) return
      t.stop()
      t.file = undefined
      t.move(
        'waiting for source file',
        e instanceof Error && e.message.startsWith('Wrong')
          ? e.message
          : 'Cannot read or remember this file. Check storage and select the original again.',
      )
      this.changed()
    }
  }
  private incoming(peer: string, body: Extract<SignalBody, { type: 'offer' }>) {
    const { file, transferId: id, token } = body
    let t = this.tasks.find((t) => t.m.id === id)
    const reject = () =>
      void this.signaling.send(peer, { type: 'reject', transferId: id, token })
    if (file.size > limits.size || this.tombstones.has(id)) return reject()
    if (!t) {
      if (!this.roomForAnother()) return reject()
      if (file.media?.key === this.selected) this.note = ''
      t = this.create(peer, id, token, file, false)
      return
    }
    if (
      t.sending ||
      t.m.peer !== peer ||
      t.m.file.hash !== file.hash ||
      t.m.file.size !== file.size ||
      t.m.file.blockSize !== file.blockSize
    )
      return reject()
    if (t.status === 'verifying') {
      // Keep the local scan running and reconcile its result to the newest
      // attempt if the sender rebuilt the connection while we were checking.
      t.m.token = token
      return
    }
    if (t.m.token === token && t.active) return
    t.m.token = token
    if (t.status === 'completed') return void this.notify(t, 'finished')
    if (terminal(t.status)) return reject()
    if (t.m.phase === 'paused' || t.status === 'failed')
      return void this.notify(t, 'pause')
    if (t.m.phase === 'accepted') {
      t.stop()
      void this.accept(t)
    }
  }
  private receive(id: string, b: SignalBody) {
    if (b.type === 'available') {
      this.catalog.available.set(id, new Set(b.items.map((item) => item.key)))
      this.changed()
      return
    }
    if (b.type === 'request') return this.catalog.request(id, b.media)
    if (b.type === 'offer') return this.incoming(id, b)
    if (!('transferId' in b)) {
      this.sessions.get(id)?.signal(b)
      return
    }
    const t = this.forPeer(id).find((t) => t.m.id === b.transferId)
    if (!t || t.m.token !== b.token || t.fatal) return
    switch (b.type) {
      case 'accept':
        if (
          t.sending &&
          t.file &&
          !t.flow &&
          ['awaiting acceptance', 'connecting'].includes(t.status)
        ) {
          t.m.phase = 'accepted'
          this.remember(t)
          this.connect(t)
        }
        break
      case 'reject':
        if (t.sending && !t.flow) this.end(t, 'rejected')
        break
      case 'cancel':
        this.end(t, 'cancelled')
        break
      case 'pause':
        if (t.active || t.status === 'reconnecting') this.pause(t, false)
        break
      case 'resume':
        if (t.status === 'verifying') return
        if (t.m.phase === 'paused' || t.status === 'failed')
          return void this.notify(t, 'pause')
        if (t.sending) {
          if (t.file && t.status !== 'hashing') this.offer(t)
          else this.notify(t, 'unavailable')
        } else if (t.m.phase !== 'pending') void this.accept(t)
        break
      case 'unavailable':
        if (!t.sending && !t.flow)
          t.move(
            'waiting for sender',
            'The sender must select the original file again.',
          )
        break
      case 'finished':
        if (
          t.sending &&
          t.m.phase === 'accepted' &&
          (t.status === 'verifying' ||
            t.status === 'connecting' ||
            t.status === 'reconnecting' ||
            t.status === 'waiting for source file')
        )
          this.end(t, 'completed')
        break
    }
    this.changed()
  }
  private remember(t: Task) {
    if (!t.m.file.hash) return
    void checkpoint(t.m).catch(() => {
      if (!terminal(t.status))
        this.fail(t, 'Cannot save progress. Free storage and retry.')
    })
  }
  async accept(t: Task) {
    if (t.sending || t.busy || t.fatal || terminal(t.status)) return
    if (
      !t.active &&
      this.live.filter((task) => task.active || task.busy).length >=
        limits.concurrent
    )
      return this.message('Finish an active transfer first.')
    t.stop()
    const generation = t.generation
    t.busy = true
    const previousPhase = t.m.phase
    this.changed()
    try {
      if (t.m.phase === 'pending') {
        const reserved = this.live.reduce(
          (n, other) =>
            n +
            (!other.sending &&
            other !== t &&
            (other.busy || other.m.phase === 'accepted')
              ? other.m.file.size - other.bytes
              : 0),
          0,
        )
        await checkSpace(t.m.file.size + reserved)
      }
      if (t.generation !== generation) return
      t.m.phase = 'accepted'
      const asset = this.catalog.assets.get(t.m.file.media?.key ?? '')
      const duration = asset?.duration
      if (asset?.fingerprint) t.m.fingerprint = asset.fingerprint
      if (duration) t.m.duration = duration
      await checkpoint(t.m)
    } catch (cause) {
      if (t.generation !== generation) return
      t.m.phase = previousPhase
      this.fail(
        t,
        cause instanceof DOMException && cause.name === 'QuotaExceededError'
          ? 'Not enough browser storage. Free disk space or remove unused downloads, then retry.'
          : 'Cannot access browser storage. Check site permissions and try again outside private browsing.',
      )
      return
    }
    if (t.generation !== generation) return
    t.busy = false
    t.move('connecting')
    const sent = this.notify(t, 'accept')
    try {
      this.connect(t)
    } catch {
      this.fail(
        t,
        'Cannot open a peer connection. Check browser permissions and retry.',
      )
      return
    }
    if (!(await sent) && t.generation === generation && t.active) this.retry(t)
  }
  pause(t: Task, local = true) {
    if (
      terminal(t.status) ||
      t.status === 'failed' ||
      t.status === 'hashing' ||
      t.status === 'paused'
    )
      return
    if (local) {
      t.flow?.control('pause')
      this.notify(t, 'pause')
    }
    t.stop()
    t.move('paused', local ? '' : 'Paused by your peer.')
    if (local) t.m.phase = 'paused'
    this.remember(t)
    this.prune(t.m.peer)
    this.changed()
  }
  resume(t: Task) {
    if (terminal(t.status) || t.fatal) return
    t.retries = 0
    if (t.sending) {
      if (!t.file) t.move('waiting for source file')
      else {
        if (t.m.phase !== 'pending') t.m.phase = 'accepted'
        this.offer(t)
      }
    } else if (t.m.phase === 'pending') void this.accept(t)
    else {
      t.m.phase = 'accepted'
      t.move('waiting for sender')
      this.remember(t)
      this.notify(t, 'resume')
    }
    this.changed()
  }
  cancel(t: Task, reject = false) {
    if (terminal(t.status)) return
    if (!reject) t.flow?.control('cancel')
    this.notify(t, reject ? 'reject' : 'cancel')
    this.end(t, reject ? 'rejected' : 'cancelled')
  }
  private end(t: Task, phase: 'rejected' | 'cancelled' | 'completed') {
    if (terminal(t.status)) return
    t.stop()
    t.file = undefined
    t.move(phase)
    t.m.phase = phase
    if (phase === 'completed') {
      t.bytes = t.m.file.size
      if (!t.sending) {
        this.copies.unshift(t.m)
        this.signaling.reportCompletion(t.m.id, t.m.token, t.route)
        this.notify(t, 'finished')
      }
    }
    this.remember(t)
    this.prune(t.m.peer)
    this.changed()
  }
  async remove(t: Task) {
    if (t.busy)
      return this.message('Stop checking this copy before removing it.')
    if (!terminal(t.status)) this.cancel(t)
    t.stop()
    try {
      await removeManifest(t.m)
      this.copies = this.copies.filter((m) => m.key !== t.m.key)
      this.tombstones.add(t.m.id)
      if (this.tombstones.size > 256)
        this.tombstones.delete(this.tombstones.values().next().value!)
      this.tasks = this.tasks.filter((task) => t !== task)
      this.changed()
    } catch {
      this.message(
        'Could not remove the local copy. Close other tabs and try again.',
      )
    }
  }
  async request(key: string, peer: string) {
    const asset = this.catalog.assets.get(key)
    if (!asset) return
    const ok = await this.signaling.send(peer, {
      type: 'request',
      media: { kind: asset.kind, key },
    })
    this.message(
      ok
        ? 'Requested from ' + this.name(peer) + '. They can choose to share it.'
        : 'Request failed. Check the connection and retry.',
    )
  }
  async use(t: Task, save: boolean) {
    if (t.sending || t.status !== 'completed' || t.busy) return
    if (this.tasks.filter((row) => row.busy).length >= limits.concurrent)
      return this.message('Finish another file operation first.')
    t.busy = true
    t.checked = 0
    const generation = t.generation
    let opening = false
    this.changed()
    try {
      const file = t.file ?? (await storedFile(t.m))
      if (generation !== t.generation) return
      if (!t.file) {
        const disk = (t.disk = new Disk((n) => {
          t.checked = n
          this.changed()
        }))
        if (
          (await disk.run<string>({ op: 'hash', source: file })) !==
          t.m.file.hash
        )
          throw new Error('File changed')
        if (generation !== t.generation) return
        // Keep the same read-only File snapshot for both export and preparation.
        t.file = file
      }
      this.remember(t)
      if (save) download(file)
      else {
        const ref = t.m.file.media
        const asset = ref && this.catalog.assets.get(ref.key)
        if (!asset || asset.kind !== ref.kind)
          return this.message(
            'This selection changed. Save the file to keep a copy.',
          )
        await holdFile(t.m.key, this.usage.signal)
        opening = true
        this.close()
        await asset.open(file)
      }
    } catch {
      if (generation === t.generation) {
        if (opening) {
          this.open()
          return this.message(
            'Cannot prepare this file for playback. Check the media format or save a copy.',
          )
        }
        t.file = undefined
        this.message(
          'Stored copy is unavailable or changed. Remove it and request a new transfer.',
        )
      }
    } finally {
      if (generation === t.generation) {
        t.disk?.stop()
        t.disk = undefined
        t.busy = false
        this.changed()
      }
    }
  }
  private connect(t: Task) {
    t.move('connecting')
    t.confirmed = true
    const id = t.m.peer
    let peer = this.sessions.get(id)
    if (!peer) {
      peer = new Peer(
        this.signaling,
        this.self,
        id,
        {
          open: () => {
            for (const item of this.forPeer(id))
              if (item.status === 'connecting' && item.confirmed)
                this.startFlow(item)
          },
          data: (data) => this.packet(id, data),
          low: this.scheduler.wake,
          route: (route) => {
            for (const item of this.forPeer(id))
              if (item.flow) item.route = route
            this.changed()
          },
          lost: () => this.lost(id),
        },
        limits.high / 2,
      )
      this.sessions.set(id, peer)
    }
    if (peer.open) this.startFlow(t)
    this.changed()
  }
  private startFlow(t: Task) {
    const peer = this.sessions.get(t.m.peer)
    if (!peer?.open || t.flow || !t.confirmed) return
    t.route = peer.route
    const hooks = {
      progress: (bytes: number) => {
        t.progress(bytes)
        this.changed()
      },
      checking: (bytes: number) => {
        t.activity = Date.now()
        t.checked = bytes
        this.changed()
      },
      complete: () => this.end(t, 'completed'),
      verify: () => {
        t.move('verifying')
        this.changed()
      },
      fail: (error: string, fatal?: boolean) => {
        if (t.sending) t.file = undefined
        this.fail(t, error, fatal)
      },
      lost: () => this.lost(t.m.peer),
    }
    try {
      t.move('transferring')
      t.flow = t.sending
        ? new Upload(t.m, peer, hooks, this.scheduler, t.file!)
        : new Download(t.m, peer, hooks)
      this.changed()
    } catch {
      this.fail(t, 'Cannot start transfer. Reconnect and retry.')
    }
  }
  private packet(id: string, data: unknown) {
    try {
      const p = decode(data)
      const t = this.forPeer(id).find(
        (t) => t.m.id === p.id && t.m.token === p.token && t.flow,
      )
      if (!t) return
      if (p.kind === 'pause') return this.pause(t, false)
      if (p.kind === 'cancel') return this.end(t, 'cancelled')
      t.activity = Date.now()
      t.flow!.packet(p)
    } catch {
      for (const t of this.forPeer(id))
        if (t.active)
          this.fail(t, 'Invalid transfer data. Discard this attempt.', true)
      this.prune(id)
    }
  }
}
