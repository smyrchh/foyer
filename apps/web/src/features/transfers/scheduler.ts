import { limits } from './limits'

export type Pump = {
  buffered: () => number
  // Send at most one frame. A pending disk read returns false and wakes
  // the scheduler when ready. No await is allowed in the shared loop.
  step: () => boolean
  failed: () => void
}

export class Scheduler {
  private pumps = new Set<Pump>()
  private timer?: number
  add(pump: Pump) {
    this.pumps.add(pump)
    this.wake()
  }
  remove(pump: Pump) {
    this.pumps.delete(pump)
  }
  wake = () => {
    if (this.timer !== undefined) return
    this.timer = window.setTimeout(this.run, 0)
  }
  private run = () => {
    this.timer = undefined
    let remaining = 64
    while (remaining > 0) {
      let progress = false
      for (const p of this.pumps) {
        try {
          if (p.buffered() < limits.high && p.step()) {
            remaining--
            progress = true
          }
        } catch {
          this.remove(p)
          p.failed()
        }
      }
      if (!progress) return
    }
    this.wake()
  }
  close() {
    window.clearTimeout(this.timer)
    this.pumps.clear()
  }
}
