import { remoteReader, rangeInput } from './range-source'
import {
  AppendOnlyStreamTarget,
  Conversion,
  EncodedPacketSink,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
} from 'mediabunny'
import { openLocal } from './inspect'
import { startOffset, type Job, type Fragment } from './messages'

const send = (message: Fragment) =>
  self.postMessage(message, {
    transfer: message.type === 'bytes' ? [message.data] : [],
  })
let acknowledge: (() => void) | undefined

async function convert({ file, recipe, position }: Job) {
  const input =
    file instanceof File
      ? openLocal(file)
      : rangeInput(remoteReader(file), new AbortController().signal)
  try {
    const video = (await input.getVideoTracks()).find(
      (t) => t.id === recipe.videoId,
    )
    if (!video) throw new Error('The selected video track is missing.')
    if (recipe.ac3) {
      try {
        const { registerAc3Decoder } = await import('@mediabunny/ac3')
        registerAc3Decoder()
      } catch {
        throw new Error(
          'Could not load the local AC-3 decoder. Retry or choose another audio track.',
        )
      }
    }
    const key =
      position > 0
        ? await new EncodedPacketSink(video).getKeyPacket(position, {
            verifyKeyPackets: true,
          })
        : null
    const offset = startOffset(position, key?.timestamp)
    send({ type: 'start', offset })
    // One transferable write in flight. The consumer releases us after
    // updateend and only while the playhead needs more data.
    const stream = new WritableStream<Uint8Array>({
      write(chunk) {
        return new Promise<void>((resolve) => {
          acknowledge = resolve
          send({ type: 'bytes', data: chunk.slice().buffer })
        })
      },
    })
    const output = new Output({
      format:
        recipe.format === 'webm'
          ? new WebMOutputFormat({
              appendOnly: true,
              minimumClusterDuration: 1,
            })
          : new Mp4OutputFormat({
              fastStart: 'fragmented',
              minimumFragmentDuration: 1,
            }),
      target: new AppendOnlyStreamTarget(stream),
    })
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'all',
      trim: { start: offset },
      showWarnings: false,
      copy: {
        mode:
          recipe.video === 'copy' && recipe.audio === 'copy'
            ? 'forced'
            : 'preferred',
      },
      video: (t) =>
        t.id !== recipe.videoId
          ? { discard: true }
          : recipe.video === 'copy'
            ? {}
            : {
                codec: recipe.video,
                forceTranscode: true,
                keyFrameInterval: 2,
              },
      audio: (t) =>
        t.id !== recipe.audioId
          ? { discard: true }
          : recipe.audio === 'copy'
            ? {}
            : { codec: recipe.audio, forceTranscode: true, sampleRate: 48000 },
    })
    const rejected = conversion.discardedTracks.find(
      (d) => d.track.id === recipe.videoId || d.track.id === recipe.audioId,
    )
    if (rejected || !conversion.isValid)
      throw new Error(
        `Cannot prepare ${rejected?.track.type ?? 'media'} (${rejected?.reason.replaceAll('_', ' ') ?? 'unsupported conversion'}). Try another track or browser.`,
      )
    await conversion.execute()
    send({ type: 'done' })
  } finally {
    input.dispose()
  }
}

self.onmessage = (event: MessageEvent<Job | 'next'>) => {
  if (event.data === 'next') {
    acknowledge?.()
    acknowledge = undefined
    return
  }
  void convert(event.data).catch((e: unknown) =>
    send({
      type: 'error',
      message: e instanceof Error ? e.message : 'Local conversion failed.',
    }),
  )
}
