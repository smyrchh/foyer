import type { Manifest } from './manifest'
import { Rate, canMove, type Status } from './state'
import type { Disk } from './disk'
import type { Upload, Download } from './flow'
import type { Route } from './peer'

export class Task {
  bytes = 0
  checked = 0
  activity = Date.now()
  private lastCommit = this.activity
  private measuredSpeed = 0
  get warning() {
    if (this.status !== 'transferring' || this.waitingForCheckpoint) return
    const now = Date.now()
    if (now - this.lastCommit < 20000) return
    if (this.flow?.diskBusy) return 'disk'
    // A large block can take time on a slow link. Frames are activity,
    // but only a verified checkpoint is progress.
    if (!this.sending && now - this.activity < 10000) return 'receiving'
    return 'stalled'
  }
  get completedSpeed() {
    return this.status === 'completed' ? this.measuredSpeed : 0
  }
  retries = 0
  due = 0
  generation = 0
  rate = new Rate()
  error = ''
  confirmed = false
  fatal = false
  busy = false
  waitingForCheckpoint = true
  route: Route = 'unknown'
  file?: File
  disk?: Disk
  unhash?: () => void
  flow?: Upload | Download
  constructor(
    public m: Manifest,
    public status: Status,
  ) {}
  get sending() {
    return this.m.direction === 'send'
  }
  get active() {
    return ['connecting', 'transferring', 'verifying'].includes(this.status)
  }
  get ref() {
    return { transferId: this.m.id, token: this.m.token }
  }
  move(next: Status, error = '') {
    if (!canMove(this.status, next)) return false
    if (next === 'transferring') this.measuredSpeed = 0
    if (next === 'verifying' && !this.sending && this.rate.measured)
      this.measuredSpeed = this.rate.sustainable
    if (next !== 'completed' && next !== 'transferring' && next !== 'verifying')
      this.route = 'unknown'
    this.status = next
    this.error = error
    this.activity = Date.now()
    this.checked = 0
    this.due = 0
    this.rate.reset(this.bytes)
    return true
  }
  progress(bytes: number) {
    this.activity = Date.now()
    if (this.waitingForCheckpoint || bytes > this.bytes)
      this.lastCommit = this.activity
    if (this.waitingForCheckpoint) this.rate.reset(bytes)
    this.waitingForCheckpoint = false
    if (bytes > this.bytes) this.retries = 0
    this.bytes = bytes
    this.rate.sample(bytes)
  }
  stop() {
    this.generation++
    this.confirmed = false
    this.waitingForCheckpoint = true
    this.busy = false
    this.unhash?.()
    this.unhash = undefined
    this.disk?.stop()
    this.disk = undefined
    this.flow?.stop()
    this.flow = undefined
  }
}

export function safeName(raw: string) {
  const name = raw
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!name) return 'received-file'
  const shortened =
    name.length <= 198 ? name : name.slice(0, 145) + '…' + name.slice(-50)
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(shortened)
    ? '_' + shortened
    : shortened
}

export function download(file: File) {
  const a = document.createElement('a')
  const url = URL.createObjectURL(file)
  a.href = url
  const name = safeName(file.name)
  a.download = /\.(mp4|mkv|webm|srt|vtt|mp3|wav|m4a|aac|ogg|oga|flac)$/i.test(
    name,
  )
    ? name
    : name + '.download'
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
