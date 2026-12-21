import type { RoomMediaMetadata } from '@afterhours/contracts'
import type { Task } from '../../transfers/task'
import { holdFile, storedFile } from '../../transfers/manifest'
import { fingerprintSamples } from '../media'
import { inspect } from './inspect'
import { mimeFor } from './plan'
import type { LocalSource } from './prepare'
import type { RangeReader } from './range-source'
import { streamMedia } from './stream'

// A transfer can replace its Download several times. Never retain the old
// verified set after an interruption. The replacement checks OPFS again.
export function original(task: Task): RangeReader {
  const size = task.m.file.size
  let complete: File | undefined
  return {
    size,
    async read(start, end, signal) {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end > size ||
        end <= start ||
        end - start > task.m.file.blockSize
      )
        throw new Error('Invalid read')
      for (;;) {
        signal.throwIfAborted()
        if (
          task.fatal ||
          task.status === 'cancelled' ||
          task.status === 'rejected'
        )
          throw new Error('Transfer ended')
        if (task.status === 'completed') {
          complete ??= await storedFile(task.m)
          return complete.slice(start, end).arrayBuffer()
        }
        const flow = task.flow
        if (flow && 'readVerified' in flow && flow.readable) {
          try {
            return await flow.readVerified({ start, end }, signal)
          } catch (e) {
            if (flow === task.flow && flow.readable) throw e
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
    },
  }
}

async function fastStart(reader: RangeReader, signal: AbortSignal) {
  let offset = 0
  for (let i = 0; i < 32 && offset + 8 <= reader.size; i++) {
    const header = await reader.read(offset, offset + 8, signal)
    const tag = String.fromCharCode(...new Uint8Array(header, 4))
    const length = new DataView(header).getUint32(0)
    if (
      length < 8 ||
      offset + length > Math.min(reader.size, 16 * 1024 * 1024) ||
      (!i && tag !== 'ftyp')
    )
      break
    if (tag === 'moov') return true
    if (!['ftyp', 'free', 'skip', 'wide'].includes(tag)) break
    offset += length
  }
  return false
}
export async function progressive(
  task: Task,
  media: RoomMediaMetadata,
  position: number,
  signal: AbortSignal,
  fail: (message: string) => void,
): Promise<LocalSource> {
  const reader = original(task)
  if (
    media.mimeType !== 'video/mp4' ||
    reader.size !== media.sizeBytes ||
    task.m.file.media?.key !== media.mediaId
  )
    throw new Error('Different room media')
  await holdFile(task.m.key, signal)
  if (!(await fastStart(reader, signal)))
    throw new Error('Requires fast-start metadata')
  const n = Math.min(reader.size, 65536)
  const [info, first, last] = await Promise.all([
    inspect(reader, signal),
    reader.read(0, n, signal),
    reader.read(reader.size - n, reader.size, signal),
  ])
  if (
    (await fingerprintSamples(
      reader.size,
      new Uint8Array(first),
      new Uint8Array(last),
    )) !== media.fingerprint
  )
    throw new Error('Different room media')
  const [v] = info.video,
    [a] = info.audio
  const mime = mimeFor('mp4', v?.parameter ?? null, a?.parameter)
  if (
    info.video.length !== 1 ||
    info.audio.length !== 1 ||
    v.codec !== 'avc' ||
    a.codec !== 'aac' ||
    !mime ||
    !MediaSource.isTypeSupported(mime) ||
    Math.abs(info.duration - media.durationSeconds) > 1
  )
    throw new Error('Unsupported tracks')
  signal.throwIfAborted()
  const source = new MediaSource()
  const start = Math.max(0, Math.min(position, info.duration - 0.1))
  const pump = streamMedia(
    source,
    reader,
    {
      mime,
      format: 'mp4',
      video: 'copy',
      audio: 'copy',
      videoId: v.id,
      audioId: a.id,
      ac3: false,
    },
    info.duration,
    start,
    fail,
  )
  signal.addEventListener('abort', pump.stop, { once: true })
  return {
    url: URL.createObjectURL(source),
    info,
    audioId: a.id,
    mode: 'Watching while downloading',
    start,
    attach(video) {
      if (start > 0)
        video.addEventListener(
          'loadedmetadata',
          () => {
            video.currentTime = start
          },
          { once: true, signal },
        )
      pump.attach(video)
    },
    dispose: pump.stop,
  }
}
