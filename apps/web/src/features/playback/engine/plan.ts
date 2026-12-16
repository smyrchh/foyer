export type Stream = {
  id: number
  codec: string
  parameter: string | null
  language: string
  name: string | null
  default: boolean
  ticksPerSecond: number
  decodable: boolean
}
export type Sound = Stream & { channels: number; sampleRate: number }
export type Picture = Stream & { width: number; height: number; fps: number }
export type Caption = {
  id: number
  codec: string
  language: string
  name?: string
  supported: boolean
}
export type Inspection = {
  container: 'mp4' | 'webm' | 'mkv'
  duration: number
  video: Picture[]
  audio: Sound[]
  captions: Caption[]
  primaryVideo: number
  primaryAudio?: number
}
export type Recipe = {
  mime: string
  format: 'mp4' | 'webm'
  video: 'copy' | 'avc' | 'vp9'
  audio: 'copy' | 'aac' | 'opus'
  videoId: number
  audioId?: number
  ac3: boolean
}
export type Probes = {
  native: (mime: string) => boolean
  mse: (mime: string) => boolean
  videoEncoder: (codec: 'avc' | 'vp9') => Promise<boolean>
  audioEncoder: (codec: 'aac' | 'opus') => Promise<boolean>
}
export function selectedAudio(info: Inspection, id = info.primaryAudio) {
  const track = info.audio.find((t) => t.id === id)
  if (!track && id !== undefined)
    throw new Error('This audio track no longer exists.')
  return track
}

export function mimeFor(
  container: string,
  video: string | null,
  audio?: string | null,
) {
  if (!video || audio === null) return ''
  return `video/${container === 'mkv' ? 'x-matroska' : container}; codecs="${video}${audio ? ',' + audio : ''}"`
}

export async function planOutput(
  info: Inspection,
  probes: Probes,
  audioId?: number,
  force = false,
): Promise<Recipe | 'direct'> {
  const video = info.video.find((t) => t.id === info.primaryVideo)
  if (!video) throw new Error('No readable video stream. Choose a video file.')
  const audio = selectedAudio(info, audioId)
  const original = mimeFor(info.container, video.parameter, audio?.parameter)
  if (!force && audioId === undefined && original && probes.native(original))
    return 'direct'
  const ac3 = audio?.codec === 'ac3' || audio?.codec === 'eac3'
  const videos = ['copy', 'avc', 'vp9'] as const
  const sounds = ['copy', 'aac', 'opus'] as const
  // First minimize the number of encoders. On ties, keep the video bitstream.
  for (const cost of [0, 1, 2])
    for (const v of videos)
      for (const a of sounds) {
        if (Number(v !== 'copy') + Number(a !== 'copy') !== cost) continue
        if (v !== 'copy' && !video.decodable) continue
        if (a !== 'copy' && (!audio || (!audio.decodable && !ac3))) continue
        const vc =
          v === 'copy'
            ? video.parameter
            : v === 'avc'
              ? 'avc1.42001f'
              : 'vp09.00.10.08'
        const ac =
          a === 'copy' ? audio?.parameter : a === 'aac' ? 'mp4a.40.2' : 'opus'
        for (const format of ['webm', 'mp4'] as const) {
          if (
            format === 'webm' &&
            (!['vp8', 'vp9', 'av1'].includes(v === 'copy' ? video.codec : v) ||
              (audio &&
                !['opus', 'vorbis'].includes(a === 'copy' ? audio.codec : a)))
          )
            continue
          const mime = mimeFor(format, vc, ac)
          if (!mime || !probes.mse(mime)) continue
          if (v !== 'copy' && !(await probes.videoEncoder(v))) continue
          if (a !== 'copy' && !(await probes.audioEncoder(a))) continue
          return {
            format,
            mime,
            video: v,
            audio: a,
            videoId: video.id,
            audioId: audio?.id,
            ac3: ac3 && !audio?.decodable && a !== 'copy',
          }
        }
      }
  const reason =
    !video.decodable &&
    !probes.mse(mimeFor('mp4', video.parameter)) &&
    !probes.mse(mimeFor('webm', video.parameter))
      ? `No video decoder for ${video.codec}.`
      : audio && !audio.decodable && !ac3
        ? `No audio decoder for ${audio.codec}. Try another track.`
        : 'No compatible streaming container or encoder on this browser.'
  throw new Error(
    `Unsupported ${info.container.toUpperCase()} codecs (${video.codec}${audio ? ' / ' + audio.codec : ''}). ${reason} Try another browser or convert a copy locally to H.264/AAC MP4.`,
  )
}
