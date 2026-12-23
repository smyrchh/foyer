import type { AudioTrack } from '@foyer/contracts'
import { fingerprintFile } from '../playback/media'

export const audioAccept = 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.flac'
export type LocalTrack = { metadata: AudioTrack; file: File; art?: Blob }
class AudioFileError extends Error {}

export function audioProblem(error: unknown) {
  return error instanceof AudioFileError
    ? error.message
    : 'Cannot read this track. Check file access and choose the original again.'
}

export function audioDecodeProblem(code?: number, identified = false) {
  if (code === 2)
    return 'The audio file is no longer readable. Select the file again.'
  if (code === 4 && identified)
    return 'This browser cannot play the detected audio codec or container. Try MP3 or AAC in an M4A file.'
  if (code === 4)
    return 'Unsupported or unreadable audio format. Choose a playable MP3, WAV or M4A file.'
  return 'Audio decoding failed. Check for a damaged track or try a browser with the required codec.'
}

export async function inspectAudio(file: File): Promise<LocalTrack> {
  if (!file.size)
    throw new AudioFileError(
      'This track is empty. Select a complete audio file.',
    )
  if (!globalThis.crypto?.subtle)
    throw new AudioFileError(
      'Audio matching requires secure hashing. Open Foyer over HTTPS in an up-to-date browser.',
    )
  const { parseBlob, selectCover } = await import('music-metadata')
  // Raw browser-playable streams can have missing or malformed tag blocks.
  const tags = await parseBlob(file, { duration: true }).catch(() => null)
  const common = tags?.common
  const audio = document.createElement('audio')
  const url = URL.createObjectURL(file)
  let timer: number | undefined
  try {
    const decoded = await new Promise<number>((resolve, reject) => {
      timer = window.setTimeout(
        () =>
          reject(
            new AudioFileError(
              'Reading audio took too long. Download the track locally and try again.',
            ),
          ),
        15000,
      )
      audio.onloadedmetadata = () => resolve(audio.duration)
      audio.onerror = () =>
        reject(
          new AudioFileError(
            audioDecodeProblem(audio.error?.code, !!tags?.format.codec),
          ),
        )
      audio.preload = 'metadata'
      audio.src = url
    })
    const duration = Number.isFinite(decoded) ? decoded : tags?.format.duration
    if (
      !duration ||
      duration < 0 ||
      !Number.isFinite(duration) ||
      duration > 86400
    )
      throw new AudioFileError(
        'Choose a complete audio track with a readable duration of up to 24 hours.',
      )
    const cover = selectCover(common?.picture)
    const art =
      cover &&
      cover.data.length <= 8 * 1024 * 1024 &&
      /^image\/(jpeg|png|webp)$/i.test(cover.format)
        ? new Blob([new Uint8Array(cover.data)], { type: cover.format })
        : undefined
    return {
      file,
      art,
      metadata: {
        title: (common?.title?.trim() || file.name).slice(0, 255),
        artist: (common?.artist ?? '').slice(0, 255),
        album: (common?.album ?? '').slice(0, 255),
        duration,
        fingerprint: await fingerprintFile(file),
      },
    }
  } finally {
    window.clearTimeout(timer)
    audio.onerror = null
    audio.onloadedmetadata = null
    audio.removeAttribute('src')
    audio.load()
    URL.revokeObjectURL(url)
  }
}
export function audioMismatchReason(local: LocalTrack, track: AudioTrack) {
  if (local.metadata.fingerprint !== track.fingerprint)
    return 'The sampled audio contents differ. Choose the queued copy or request it from a participant.'
  if (!(Math.abs(local.metadata.duration - track.duration) <= 0.5))
    return 'Track durations differ. Choose the same edit or request the queued copy.'
  return ''
}

export function matchesAudio(local: LocalTrack | undefined, track: AudioTrack) {
  return !!local && !audioMismatchReason(local, track)
}
