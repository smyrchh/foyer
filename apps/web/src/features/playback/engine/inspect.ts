import { rangeInput, type RangeReader } from './range-source'
import {
  BlobSource,
  Input,
  MP4,
  WEBM,
  MATROSKA,
  type InputTrack,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { inspectMatroska } from '../matroska'
import { mp4Captions } from './mp4Captions'
import { selectedAudio, type Probes, type Inspection } from './plan'

export function openLocal(file: File) {
  return new Input({
    source: new BlobSource(file, { maxCacheSize: 8 * 1024 * 1024 }),
    formats: [MP4, WEBM, MATROSKA],
  })
}

async function describe(t: InputTrack) {
  const raw = await t.getInternalCodecId()
  return {
    id: t.id,
    codec: (await t.getCodec()) ?? (typeof raw === 'string' ? raw : 'unknown'),
    parameter: await t.getCodecParameterString().catch(() => null),
    language: await t.getLanguageCode(),
    name: await t.getName(),
    default: (await t.getDisposition()).default,
    ticksPerSecond: await t.getTimeResolution(),
    decodable: await t.canDecode(),
  }
}

export async function inspect(
  file: File | RangeReader,
  signal: AbortSignal,
): Promise<Inspection> {
  signal.throwIfAborted()
  const input =
    file instanceof File ? openLocal(file) : rangeInput(file, signal)
  const stop = () => input.dispose()
  signal.addEventListener('abort', stop, { once: true })
  try {
    const format = await input.getFormat()
    const container = format === MP4 ? 'mp4' : format === WEBM ? 'webm' : 'mkv'
    const primary = await input.getPrimaryVideoTrack()
    if (!primary) throw new Error('No readable video stream in this file.')
    const duration =
      (await input.getDurationFromMetadata()) ?? (await input.computeDuration())
    if (!Number.isFinite(duration) || duration <= 0 || duration > 86400)
      throw new Error('Select a readable video up to 24 hours long.')
    const video = []
    for (const t of await input.getVideoTracks()) {
      const stats = await t.computePacketStats(32, { metadataOnly: true })
      video.push({
        ...(await describe(t)),
        width: await t.getDisplayWidth(),
        height: await t.getDisplayHeight(),
        fps: stats.averagePacketRate,
      })
    }
    const audio = []
    for (const t of await input.getAudioTracks())
      audio.push({
        ...(await describe(t)),
        channels: await t.getNumberOfChannels(),
        sampleRate: await t.getSampleRate(),
      })
    const captions = !(file instanceof File)
      ? []
      : container === 'mp4'
        ? await mp4Captions(file, signal)
        : (await inspectMatroska(file, signal))
            .filter((t) => t.type === 'subtitle')
            .map((t) => ({
              id: t.id ?? 0,
              codec: t.codec,
              language: t.language ?? 'und',
              name: t.name,
              supported: !!t.id && t.codec === 'S_TEXT/UTF8' && !t.encoded,
            }))
    signal.throwIfAborted()
    return {
      container,
      duration,
      video,
      audio,
      captions,
      primaryVideo: primary.id,
      primaryAudio: (await input.getPrimaryAudioTrack())?.id ?? audio[0]?.id,
    }
  } finally {
    signal.removeEventListener('abort', stop)
    input.dispose()
  }
}

export function browserProbes(info: Inspection, audioId?: number): Probes {
  const player = document.createElement('video')
  const video = info.video.find((t) => t.id === info.primaryVideo)!
  const audio = selectedAudio(info, audioId)
  return {
    native: (mime) => !!player.canPlayType(mime),
    mse: (mime) => !!globalThis.MediaSource?.isTypeSupported(mime),
    videoEncoder: (codec) =>
      canEncodeVideo(codec, {
        width: video.width,
        height: video.height,
        frameRate: video.fps || 30,
      }).catch(() => false),
    audioEncoder: (codec) =>
      canEncodeAudio(codec, {
        numberOfChannels: audio?.channels,
        sampleRate: 48000,
      }).catch(() => false),
  }
}
