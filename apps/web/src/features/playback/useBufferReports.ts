import { useEffect, useRef, type RefObject } from 'react'
import type { PlaybackState } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { bufferedEnd } from './engine/stream'
import { thresholds } from './engine/admission'

export function useBufferReports(
  socket: RoomSocket,
  video: RefObject<HTMLVideoElement>,
  playback: PlaybackState | null,
  ready: boolean,
  progressive: boolean,
  together: boolean,
) {
  const latest = useRef(playback)
  latest.current = playback
  const mediaId = playback?.mediaId
  useEffect(() => {
    if (!mediaId || !ready || !together) return
    let waiting = false,
      since = 0,
      last = 0,
      revision = -1
    function report(wait: boolean) {
      const state = latest.current
      if (
        !mediaId ||
        !socket.connected ||
        !state?.serverSessionId ||
        state.mediaId !== mediaId
      )
        return
      socket.emit('playback:buffer', {
        roomId: state.roomId,
        mediaId,
        serverSessionId: state.serverSessionId,
        revision: state.revision,
        waiting: wait,
      })
      last = performance.now()
      revision = state.revision
    }
    const timer = setInterval(() => {
      const el = video.current,
        p = latest.current
      if (!el || !p || el.ended || el.error || (!p.isPlaying && !p.buffering)) {
        if (waiting) report(false)
        waiting = false
        since = 0
        return
      }
      const now = performance.now()
      const ahead =
        (bufferedEnd(el.buffered, el.currentTime) ?? el.currentTime) -
        el.currentTime
      const remaining = el.duration - el.currentTime
      const short = remaining <= ahead + 0.3
      const low =
        (el.readyState < 3 && remaining > 0.35) ||
        (!short && progressive && ahead < thresholds.stop)
      const recovered =
        el.readyState >= 3 &&
        !el.seeking &&
        (!progressive || short || ahead >= thresholds.recover)
      if ((!waiting && !low) || (waiting && !recovered)) since = 0
      else if (!since) since = now
      else if (now - since >= (waiting ? 650 : 1400)) {
        waiting = !waiting
        since = 0
        report(waiting)
      }
      if (waiting && (now - last > 5000 || revision !== p.revision))
        report(true)
    }, 250)
    return () => {
      clearInterval(timer)
      if (waiting) report(false)
    }
  }, [socket, video, mediaId, ready, progressive, together])
}
