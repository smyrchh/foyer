import {
  Input,
  BlobSource,
  MATROSKA,
  WEBM,
  Output,
  Mp4OutputFormat,
  WebMOutputFormat,
  StreamTarget,
  Conversion,
} from 'mediabunny'
import { inspectMatroska } from './matroska'

export async function nativeDecodeProbe(file: File, signal: AbortSignal) {
  signal.throwIfAborted()
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const finish = (supported: boolean) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        resolve(supported)
      }
      const abort = () => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        reject(signal.reason)
      }
      const timeout = window.setTimeout(() => finish(false), 4000)
      signal.addEventListener('abort', abort, { once: true })
      video.onloadeddata = () => {
        video.onloadeddata = null
        if (!Number.isFinite(video.duration) || video.duration <= 0)
          return finish(false)
        // A decodable first frame alone does not establish random-access support.
        const target = video.duration / 2
        video.onseeked = () =>
          finish(
            video.readyState >= 2 && Math.abs(video.currentTime - target) < 1,
          )
        video.currentTime = target
      }
      video.onerror = () => finish(false)
      video.preload = 'auto'
      video.muted = true
      video.src = url
    })
  } finally {
    video.onloadeddata = null
    video.onseeked = null
    video.onerror = null
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export async function prepareMkv(
  file: File,
  signal: AbortSignal,
  progress: (message: string) => void,
  forceRemux = false,
): Promise<{ blob: Blob; cleanup: () => Promise<void> }> {
  const input = new Input({
    source: new BlobSource(file, { maxCacheSize: 8 * 1024 * 1024 }),
    formats: [WEBM, MATROSKA],
  })
  let conversion: Conversion | undefined
  let writable: FileSystemWritableFileStream | undefined
  let cleanup = async () => {}
  const cancel = () => {
    void conversion?.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel)
  try {
    signal.throwIfAborted()
    progress('Inspecting MKV streams…')
    const streams = await inspectMatroska(file, signal)
    const embedded = streams.filter((stream) => stream.type === 'subtitle')
    const tracks = await input.getTracks()
    const video = await input.getPrimaryVideoTrack()
    if (!video) throw new Error('This MKV has no supported video stream.')
    const details = await Promise.all(
      tracks.map(
        async (track) =>
          `${track.type}: ${(await track.getCodec()) ?? (await track.getInternalCodecId())}`,
      ),
    )
    progress(
      details.join(' · ') +
        ` · ${embedded.length} embedded subtitle tracks (${embedded.map((s) => s.codec).join(', ')}). Use external SRT/VTT captions.`,
    )
    const codecs = await Promise.all(
      tracks.map((track) => track.getCodecParameterString()),
    )
    const element = document.createElement('video')
    const originalMime = `video/x-matroska; codecs="${codecs.filter(Boolean).join(',')}"`
    if (
      !forceRemux &&
      codecs.every(Boolean) &&
      element.canPlayType(originalMime) &&
      (await nativeDecodeProbe(file, signal))
    )
      return { blob: file, cleanup }
    const webm =
      ['vp8', 'vp9', 'av1'].includes((await video.getCodec()) ?? '') &&
      (
        await Promise.all(
          tracks.filter((t) => t.isAudioTrack()).map((t) => t.getCodec()),
        )
      ).every((c) => c === 'opus' || c === 'vorbis')
    const mime = webm ? 'video/webm' : 'video/mp4'
    if (
      !codecs.every(Boolean) ||
      !element.canPlayType(`${mime}; codecs="${codecs.join(',')}"`)
    )
      throw new Error(
        `Unsupported MKV codecs (${details.join(', ')}). Remuxing cannot change codecs. Convert a copy locally to H.264/AAC MP4; the original remains unchanged.`,
      )
    if (!navigator.storage?.getDirectory)
      throw new Error(
        'This browser cannot create disk-backed temporary media. Use a browser with Origin Private File System support or convert this MKV locally.',
      )
    const estimate = await navigator.storage.estimate()
    if (
      estimate.quota &&
      file.size * 1.15 > estimate.quota - (estimate.usage ?? 0)
    )
      throw new Error(
        'Not enough browser storage to remux this MKV. Free local space or convert it outside the browser.',
      )
    const directory = await navigator.storage.getDirectory()
    const name = `afterhours-remux-${crypto.randomUUID()}`
    const lifetime = new AbortController()
    if (navigator.locks)
      await new Promise<void>((resolve, reject) => {
        void navigator.locks
          .request(name, async () => {
            resolve()
            await new Promise<void>((done) =>
              lifetime.signal.addEventListener('abort', () => done(), {
                once: true,
              }),
            )
          })
          .catch(reject)
      })
    cleanup = async () => {
      lifetime.abort()
      await directory.removeEntry(name).catch(() => {})
    }
    const handle = await directory.getFileHandle(name, { create: true })

    writable = await handle.createWritable()
    const output = new Output({
      format: webm
        ? new WebMOutputFormat()
        : new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(writable),
    })
    conversion = await Conversion.init({
      input,
      output,
      copy: { mode: 'forced' },
      showWarnings: false,
    })
    if (!conversion.isValid || conversion.discardedTracks.length) {
      await writable.abort()
      throw new Error(
        `This MKV cannot be remuxed without dropping tracks (${details.join(', ')}). Convert a copy locally; no tracks were silently removed.`,
      )
    }
    conversion.onProgress = (value) =>
      progress(
        `Remuxing locally: ${Math.round(value * 100)}% · ${details.join(' · ')}`,
      )
    signal.throwIfAborted()
    await conversion.execute()
    signal.throwIfAborted()
    return { blob: await handle.getFile(), cleanup }
  } catch (error) {
    await conversion?.cancel().catch(() => {})
    await writable?.abort().catch(() => {})
    await cleanup()
    signal.throwIfAborted()
    throw error
  } finally {
    input.dispose()
    signal.removeEventListener('abort', cancel)
  }
}
