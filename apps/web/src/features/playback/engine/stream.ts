import type { RangeReader } from './range-source'
import type { Fragment, Job } from './messages'
import type { Recipe } from './plan'

export function bufferedEnd(ranges: TimeRanges, t: number) {
  for (let i = 0; i < ranges.length; i++)
    if (ranges.start(i) <= t + 0.05 && ranges.end(i) > t) return ranges.end(i)
  return undefined
}

export function update(buffer: EventTarget, operation: () => void) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      buffer.removeEventListener('updateend', done)
      buffer.removeEventListener('error', failed)
      buffer.removeEventListener('abort', failed)
    }
    function done() {
      cleanup()
      resolve()
    }
    function failed() {
      cleanup()
      reject(
        new Error(
          'The browser rejected a media fragment. Try another track or browser.',
        ),
      )
    }
    buffer.addEventListener('updateend', done)
    buffer.addEventListener('error', failed)
    buffer.addEventListener('abort', failed)
    try {
      operation()
    } catch (e) {
      cleanup()
      reject(e)
    }
  })
}

export class BufferQueue {
  private tail = Promise.resolve()
  private generation = 0
  invalidate() {
    return ++this.generation
  }
  current(id: number) {
    return this.generation === id
  }
  enqueue(
    id: number,
    work: () => Promise<void>,
    fail: (cause: unknown) => void,
  ) {
    this.tail = this.tail
      .then(async () => {
        if (this.current(id)) await work()
      })
      .catch((cause: unknown) => {
        if (this.current(id)) fail(cause)
      })
  }
}

// The player owns currentTime. This pump responds to decoder demand only.
// A new worker per unbuffered seek also frees in-flight WebCodecs resources.
export function streamMedia(
  source: MediaSource,
  file: File | RangeReader,
  recipe: Recipe,
  duration: number,
  initialTime: number,
  fail: (message: string) => void,
) {
  const queue = new BufferQueue()
  const listeners = new AbortController()
  let reads = new AbortController()
  const progressive = !(file instanceof File)
  let worker: Worker | undefined
  let buffer: SourceBuffer | undefined
  let video: HTMLVideoElement | undefined
  let throttled = false
  let target = 0
  let resetting = false
  let done = false
  let started = false
  const stop = () => {
    reads.abort()
    queue.invalidate()
    worker?.terminate()
    worker = undefined
    listeners.abort()
    if (source.readyState === 'open' && buffer?.updating) {
      try {
        buffer.abort()
      } catch {
        /* A removal must finish on its own. */
      }
    }
    video = undefined
  }
  const error = (cause: unknown) => {
    if (listeners.signal.aborted) return
    stop()
    fail(
      cause instanceof DOMException && cause.name === 'QuotaExceededError'
        ? 'Local video buffer is full. Close other media tabs and retry.'
        : cause instanceof Error
          ? cause.message
          : 'Media processing failed. Reopen the file or try another browser.',
    )
  }
  function release() {
    if (!throttled || !buffer || !video) return
    const now = video.currentTime
    const ahead = (bufferedEnd(buffer.buffered, now) ?? now) - now
    if (ahead >= (progressive ? 68 : document.hidden ? 8 : 24)) return
    // currentTime changes synchronously. A timeupdate or updateend can run
    // before the queued seeking event retargets this worker. Its old ranges
    // cannot diagnose a gap at the new playhead. Let demand() decide first.
    if (
      !ahead &&
      video.seeking &&
      (!resetting || Math.abs(now - target) > 0.05)
    )
      return
    // A gap at the playhead must not disable backpressure indefinitely.
    if (
      buffer.buffered.length &&
      buffer.buffered.end(buffer.buffered.length - 1) - now > 45 &&
      !ahead
    ) {
      error(
        new Error(
          'A gap in this track prevents playback here. Retry or choose another track.',
        ),
      )
      return
    }
    throttled = false
    worker?.postMessage('next')
  }
  function begin(position: number) {
    reads.abort()
    reads = new AbortController()
    const id = queue.invalidate()
    worker?.terminate()
    worker = undefined
    resetting = true
    target = position
    done = false
    throttled = false
    queue.enqueue(
      id,
      async () => {
        if (!buffer) {
          source.duration = duration
          buffer = source.addSourceBuffer(recipe.mime)
        } else {
          // Drain the old update before resetting the parser. Discard old
          // islands so waiting at a range edge cannot jump to a stale segment.
          const sb = buffer
          if (sb.buffered.length) await update(sb, () => sb.remove(0, Infinity))
          if (!queue.current(id)) return
          if (source.readyState === 'open') sb.abort()
          source.duration = duration
        }
        const job = new Worker(
          new URL('./convert.worker.ts', import.meta.url),
          { type: 'module' },
        )
        worker = job
        job.onerror = () => {
          if (queue.current(id))
            error(
              new Error(
                'The local media worker failed to start. Reload and retry.',
              ),
            )
        }
        job.onmessage = (event: MessageEvent<Fragment>) =>
          queue.enqueue(
            id,
            async () => {
              const message = event.data
              const sb = buffer!
              if (message.type === 'error') throw new Error(message.message)
              if (message.type === 'start') {
                sb.timestampOffset = message.offset
                return
              }
              if (message.type === 'done') {
                done = true
                worker?.terminate()
                worker = undefined
                if (!sb.buffered.length)
                  throw new Error(
                    'No playable frames were produced. Try another file.',
                  )
                if (source.readyState === 'open') source.endOfStream()
                return
              }
              const time = video?.currentTime ?? 0
              if (
                time > 17 &&
                sb.buffered.length &&
                sb.buffered.start(0) < time - 17
              )
                await update(sb, () => sb.remove(0, time - 12))
              if (!queue.current(id)) return
              const append = () =>
                update(sb, () => sb.appendBuffer(message.data))
              try {
                await append()
              } catch (e) {
                if (!queue.current(id)) return
                if (
                  !(e instanceof DOMException) ||
                  e.name !== 'QuotaExceededError' ||
                  time <= 3
                )
                  throw e
                await update(sb, () => sb.remove(0, time - 2))
                if (queue.current(id)) await append()
              }
              if (!queue.current(id)) return
              if (bufferedEnd(sb.buffered, target) !== undefined)
                resetting = false
              throttled = true
              release()
            },
            error,
          )
        if (file instanceof File)
          job.postMessage({ file, recipe, position } satisfies Job)
        else {
          const { serve } = await import('./range-source')
          if (!queue.current(id)) return
          const remote = serve(file, reads.signal)
          job.postMessage({ file: remote, recipe, position } satisfies Job, [
            remote.port,
          ])
        }
      },
      error,
    )
  }
  function demand(event: Event) {
    if (!video || !buffer) return
    const t = video.currentTime
    // A rapid seek can return to a range queued for removal. Retarget the
    // generation even if that old range is still visible to the element.
    if (event.type === 'seeking' && resetting && Math.abs(t - target) > 0.05) {
      begin(t)
      return
    }
    if (bufferedEnd(buffer.buffered, t) !== undefined) {
      release()
      return
    }
    if (video.ended) return
    if (
      event.type === 'seeking' &&
      (done || Math.abs(t - target) > 0.05 || buffer.buffered.length)
    )
      begin(t)
    else if (done && t < duration - 0.25)
      error(
        new Error(
          'Missing media near this position. Seek to another scene or reload the file.',
        ),
      )
    else release()
  }
  function attach(element: HTMLVideoElement) {
    if (video || listeners.signal.aborted) return
    video = element
    const options = { signal: listeners.signal }
    element.addEventListener('timeupdate', release, options)
    element.addEventListener('seeking', demand, options)
    element.addEventListener('waiting', demand, options)
    document.addEventListener('visibilitychange', release, options)
    function open() {
      if (started || !video) return
      started = true
      begin(initialTime)
    }
    source.addEventListener('sourceopen', open, options)
    if (source.readyState === 'open') open()
  }
  return { attach, stop }
}
