import type { PlaybackState } from '@foyer/contracts'

type Decoder = Pick<
  HTMLVideoElement,
  'seeking' | 'readyState' | 'error' | 'paused' | 'ended'
>

// Events are hints to resample the decoder. A queued waiting/stalled event
// can arrive after the element already has enough frames again.
export function decoderStatus(video: Decoder, prepared: boolean) {
  if (video.error) return 'error'
  if (video.seeking) return 'seeking'
  if (video.ended) return 'ended'
  if (!prepared && video.readyState < 2) return 'loading'
  if (video.readyState < 2 || (!video.paused && video.readyState < 3))
    return 'waiting'
  return video.paused ? 'paused' : 'playing'
}

export type PlayerStatus = ReturnType<typeof decoderStatus> | 'idle'

export function tracePlayback(
  event: string,
  origin: string,
  video: HTMLVideoElement | null,
  state: PlaybackState | null,
  connected: boolean,
  expected?: number,
) {
  if (
    !import.meta.env.DEV ||
    localStorage.getItem('afterhours.debugPlayback') !== '1'
  )
    return
  const ranges = (list: TimeRanges) =>
    Array.from({ length: Math.min(list.length, 4) }, (_, i) => [
      list.start(i),
      list.end(i),
    ])
  console.debug('foyer.playback', {
    event,
    origin,
    connected,
    localTime: Date.now(),
    revision: state?.revision,
    serverAnchor: state?.updatedAt,
    desiredPlaying: state?.isPlaying,
    expected,
    position: video?.currentTime,
    duration: video?.duration,
    paused: video?.paused,
    readyState: video?.readyState,
    networkState: video?.networkState,
    seeking: video?.seeking,
    ended: video?.ended,
    error: video?.error?.code,
    decoder: video && decoderStatus(video, true),
    buffered: video && ranges(video.buffered),
    seekable: video && ranges(video.seekable),
  })
}
