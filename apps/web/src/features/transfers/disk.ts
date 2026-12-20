import type { Checkpoint } from './integrity'
import type { Geometry } from './protocol'
export const directory = 'afterhours-transfers-v1'
export type DiskJob =
  | { op: 'probe' }
  | { op: 'hash'; source: File }
  | { op: 'open'; key: string; file: Geometry }
  | { op: 'put'; index: number; hash: string; data: ArrayBuffer }
  | { op: 'inspect'; entries: Checkpoint[]; final: boolean }
  | { op: 'read'; start: number; end: number }
  | { op: 'close' }
type Response = {
  id: number
  error?: string
  progress?: number
  value?: unknown
}

export class Disk {
  private worker = new Worker(new URL('./disk.worker.ts', import.meta.url), {
    type: 'module',
  })
  private jobs = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >()
  private next = 0
  private stopped = false
  constructor(progress: (bytes: number) => void = () => {}) {
    this.worker.onerror = () => this.stop()
    this.worker.onmessageerror = () => this.stop()
    this.worker.onmessage = ({ data }: MessageEvent<Response>) => {
      const job = this.jobs.get(data.id)
      if (!job) return
      if (data.progress !== undefined) return progress(data.progress)
      this.jobs.delete(data.id)
      if (data.error) job.reject(new Error(data.error))
      else job.resolve(data.value)
    }
  }
  async run<T = void>(job: DiskJob): Promise<T> {
    if (this.stopped || this.jobs.size >= 40)
      throw new Error('Storage unavailable')
    const id = this.next++
    return (await new Promise<unknown>((resolve, reject) => {
      this.jobs.set(id, { resolve, reject })
      this.worker.postMessage({ id, job }, job.op === 'put' ? [job.data] : [])
    })) as T
  }
  stop() {
    this.stopped = true
    this.worker.terminate()
    for (const job of this.jobs.values())
      job.reject(new DOMException('Stopped', 'AbortError'))
    this.jobs.clear()
  }
}

export async function checkSupport() {
  if (
    !window.isSecureContext ||
    !window.RTCPeerConnection ||
    !window.Worker ||
    !navigator.storage?.getDirectory ||
    !navigator.storage.estimate ||
    !window.indexedDB ||
    !navigator.locks ||
    !crypto.subtle ||
    !crypto.randomUUID ||
    !('download' in document.createElement('a'))
  )
    throw new Error(
      'Use a secure browser with WebRTC, local disk storage and downloads.',
    )
  const disk = new Disk()
  try {
    await disk.run({ op: 'probe' })
  } finally {
    disk.stop()
  }
}
