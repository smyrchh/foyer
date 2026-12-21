export type Status =
  | 'hashing'
  | 'offered'
  | 'awaiting acceptance'
  | 'connecting'
  | 'transferring'
  | 'paused'
  | 'reconnecting'
  | 'waiting for sender'
  | 'waiting for source file'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed'

const live: Status[] = [
  'paused',
  'reconnecting',
  'waiting for sender',
  'waiting for source file',
  'failed',
  'cancelled',
  'completed',
]
const edges: Record<Status, Status[]> = {
  hashing: [
    'connecting',
    'awaiting acceptance',
    'waiting for source file',
    'failed',
    'cancelled',
    'reconnecting',
  ],
  offered: ['connecting', 'rejected', 'cancelled', 'failed', 'paused'],
  'awaiting acceptance': [...live, 'connecting', 'rejected'],
  connecting: [
    ...live,
    'transferring',
    'verifying',
    'awaiting acceptance',
    'rejected',
  ],
  transferring: [...live, 'verifying', 'connecting', 'awaiting acceptance'],
  paused: [
    'waiting for sender',
    'connecting',
    'awaiting acceptance',
    'reconnecting',
    'waiting for source file',
    'cancelled',
    'failed',
    'completed',
    'hashing',
    'rejected',
  ],
  reconnecting: [
    ...live,
    'connecting',
    'transferring',
    'awaiting acceptance',
    'verifying',
    'rejected',
    'hashing',
  ],
  'waiting for sender': [
    'connecting',
    'reconnecting',
    'paused',
    'cancelled',
    'failed',
    'verifying',
    'completed',
    'rejected',
  ],
  'waiting for source file': [
    'hashing',
    'cancelled',
    'failed',
    'completed',
    'rejected',
    'paused',
  ],
  verifying: [...live, 'transferring', 'connecting', 'awaiting acceptance'],
  failed: [
    'hashing',
    'offered',
    'connecting',
    'reconnecting',
    'cancelled',
    'waiting for sender',
    'waiting for source file',
    'awaiting acceptance',
    'completed',
    'rejected',
  ],
  completed: [],
  cancelled: [],
  rejected: [],
}
export function canMove(from: Status, to: Status) {
  return from === to || edges[from].includes(to)
}
export function terminal(status: Status) {
  return !edges[status].length
}

export class Rate {
  private at = performance.now()
  private base = 0
  private samples = 0
  private intervals = 0
  private average = 0
  get measured() {
    return this.intervals >= 3
  }
  get sustainable() {
    // Do not mistake one slow verification block for an empty link. Include
    // elapsed time since the last commit if it exceeds recent block cadence.
    if (!this.measured) return this.speed
    return (
      this.average *
      Math.min(
        1,
        this.cadence / Math.max(1, performance.now() - this.committedAt),
      )
    )
  }
  private cadence = 0
  private committedAt = this.at
  private committedBytes = 0
  get settled() {
    return this.samples >= 4
  }
  speed = 0
  reset(bytes: number) {
    this.at = performance.now()
    this.base = bytes
    this.committedBytes = bytes
    this.committedAt = this.at
    this.intervals = 0
    this.average = this.cadence = 0
    this.speed = 0
    this.samples = 0
  }
  sample(bytes: number) {
    const now = performance.now()
    const seconds = (now - this.at) / 1000
    if (bytes < this.base) return this.reset(bytes)
    const elapsed = now - this.committedAt
    if (bytes > this.committedBytes && elapsed >= 500) {
      const rate = (1000 * (bytes - this.committedBytes)) / elapsed
      this.average = this.intervals ? this.average * 0.65 + rate * 0.35 : rate
      this.cadence = this.intervals
        ? this.cadence * 0.65 + elapsed * 0.35
        : elapsed
      this.intervals++
      this.committedBytes = bytes
      this.committedAt = now
    }
    if (seconds < 0.5) return
    const rate = (bytes - this.base) / seconds
    this.samples = rate > 0 ? this.samples + 1 : 0
    this.speed = this.speed ? 0.7 * this.speed + 0.3 * rate : rate
    this.at = now
    this.base = bytes
  }
}
