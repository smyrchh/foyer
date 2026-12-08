import type { AudioTrack } from '@afterhours/contracts'
import { fingerprintFile } from '../playback/media'

export const audioAccept = 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.flac'
export type LocalTrack = { metadata: AudioTrack; file: File; art?: Blob }
export async function inspectAudio(file: File): Promise<LocalTrack> {
  const { parseBlob, selectCover } = await import('music-metadata')
  // Raw browser-playable streams can have missing or malformed tag blocks.
  const tags = await parseBlob(file, { duration: true }).catch(() => null)
  const common = tags?.common
  const audio = document.createElement('audio')
  const url = URL.createObjectURL(file)
  let timer: number | undefined
  try {
    const decoded = await new Promise<number>((resolve, reject) => {
      const fail = () =>
        reject(new Error('This browser cannot read ' + file.name))
      timer = window.setTimeout(fail, 15000)
      audio.onloadedmetadata = () => resolve(audio.duration)
      audio.onerror = fail
      audio.preload = 'metadata'
      audio.src = url
    })
    const duration = Number.isFinite(decoded) ? decoded : tags?.format.duration
    if (!duration || !Number.isFinite(duration) || duration > 86400)
      throw new Error('Unreadable duration: ' + file.name)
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
export function matchesAudio(local: LocalTrack | undefined, track: AudioTrack) {
  return (
    !!local &&
    local.metadata.fingerprint === track.fingerprint &&
    Math.abs(local.metadata.duration - track.duration) <= 0.5
  )
}
