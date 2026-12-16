import { nativeDecodeProbe, prepareMkv } from '../mkv'
import { inspect, browserProbes } from './inspect'
import { mimeFor, planOutput, type Inspection } from './plan'
import { streamMedia } from './stream'

export type LocalSource = {
  url: string
  info: Inspection
  audioId?: number
  mode: string
  start: number
  attach?: (video: HTMLVideoElement) => void
  dispose: () => void
}

export async function prepare(
  file: File,
  signal: AbortSignal,
  progress: (text: string) => void,
  fail: (message: string) => void,
  options: { force: boolean; audioId?: number; position: number },
): Promise<LocalSource> {
  progress('Inspecting local streams…')
  const info = await inspect(file, signal).catch((cause: unknown) => {
    signal.throwIfAborted()
    if (cause instanceof Error && /No readable|24 hours/.test(cause.message))
      throw cause
    throw new Error(
      'Cannot read the media container. Check the file is complete and choose a valid MP4, WebM or MKV.',
    )
  })
  progress('Checking browser codecs…')
  const probes = browserProbes(info, options.audioId)
  const hasStreaming = !!globalThis.MediaSource && !!globalThis.Worker
  const force = options.force || info.audio.length > 1
  let audioId = options.audioId ?? info.primaryAudio
  async function choose() {
    let failure: unknown
    const choices =
      options.audioId !== undefined
        ? [options.audioId]
        : [
            audioId,
            ...info.audio.filter((t) => t.id !== audioId).map((t) => t.id),
          ]
    for (const id of choices) {
      signal.throwIfAborted()
      try {
        const plan = await planOutput(
          info,
          id === audioId ? probes : browserProbes(info, id),
          force ? id : undefined,
          force,
        )
        if (
          plan === 'direct' &&
          info.container === 'mkv' &&
          !(await nativeDecodeProbe(file, signal))
        )
          return await planOutput(info, probes, id, true)
        audioId = id
        return plan
      } catch (e) {
        failure ??= e
      }
    }
    throw failure
  }
  const plan = await choose().catch((e) => {
    signal.throwIfAborted()
    // Disk fallback is copy-only. Test the actual streams rather than an
    // unrelated baseline codec before spending space on the full file.
    if (info.container === 'mkv' && info.audio.length <= 1) {
      const video = info.video.find((t) => t.id === info.primaryVideo)
      const audio = info.audio[0]
      if (
        video &&
        ['mp4', 'webm'].some((format) => {
          const mime = mimeFor(format, video.parameter, audio?.parameter)
          return mime && probes.native(mime)
        })
      )
        return 'disk' as const
    }
    throw e
  })
  signal.throwIfAborted()
  const common = { info, audioId, start: 0 }
  if (plan === 'direct')
    return {
      ...common,
      mode: 'Direct playback',
      url: URL.createObjectURL(file),
      dispose: () => {},
    }
  if (plan === 'disk' || !hasStreaming) {
    if (info.container !== 'mkv' || info.audio.length > 1)
      throw new Error(
        'Streaming conversion requires MediaSource and workers. Try a different browser.',
      )
    const disk = await prepareMkv(file, signal, progress, true)
    return {
      ...common,
      url: URL.createObjectURL(disk.blob),
      mode: 'Local disk remux',
      dispose: () => {
        void disk.cleanup()
      },
    }
  }
  const changes = [
    plan.video !== 'copy' && 'video → ' + plan.video.toUpperCase(),
    plan.audio !== 'copy' && 'audio → ' + plan.audio.toUpperCase(),
  ].filter(Boolean)
  const mode = changes.length
    ? 'Transcoding ' + changes.join(', ')
    : 'Remuxing to ' + plan.format.toUpperCase()
  progress(mode + ' locally…')
  const source = new MediaSource()
  const start = Math.min(
    Math.max(0, info.duration - 0.1),
    Math.max(0, options.position),
  )
  const pump = streamMedia(source, file, plan, info.duration, start, fail)
  return {
    info,
    audioId,
    mode,
    start,
    url: URL.createObjectURL(source),
    attach: pump.attach,
    dispose: pump.stop,
  }
}
