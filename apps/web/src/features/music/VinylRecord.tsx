import { useEffect, useRef } from 'react'
import { Disc3 } from 'lucide-react'

export default function VinylRecord({
  art,
  playing,
}: {
  art?: string
  playing: boolean
}) {
  const record = useRef<HTMLDivElement>(null)
  const motion = useRef({ angle: 0, speed: 0 })

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let frame = 0
    let last = 0

    const draw = (time: number) => {
      if (!last) last = time
      const dt = Math.min((time - last) / 1000, 0.05)
      last = time
      if (document.visibilityState !== 'visible') {
        motion.current.speed = 0
        return
      }
      const target = playing && !reduce?.matches ? 22 : 0
      motion.current.speed +=
        (target - motion.current.speed) * Math.min(1, dt * 2.4)
      motion.current.angle =
        (motion.current.angle + motion.current.speed * dt) % 360
      if (record.current) {
        record.current.style.transform = `rotate(${motion.current.angle.toFixed(3)}deg)`
      }
      if (target > 0 || motion.current.speed > 0.05) {
        frame = requestAnimationFrame(draw)
      } else {
        motion.current.speed = 0
      }
    }

    const start = () => {
      cancelAnimationFrame(frame)
      last = 0
      frame = requestAnimationFrame(draw)
    }

    start()
    document.addEventListener('visibilitychange', start)
    reduce?.addEventListener('change', start)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', start)
      reduce?.removeEventListener('change', start)
    }
  }, [playing])

  return (
    <div
      className={`turntable ${playing ? 'is-playing' : ''}`}
      aria-hidden="true"
    >
      <div className="turntable-platter" />
      <div className="vinyl" ref={record}>
        <div className="vinyl-grooves" />
        <div className="vinyl-label">
          {art ? <img src={art} alt="" /> : <Disc3 strokeWidth={1.1} />}
        </div>
        <i className="vinyl-spindle" />
      </div>
      <div className="vinyl-sheen" />
      <div className="tonearm">
        <span className="tonearm-base" />
        <span className="tonearm-arm" />
        <span className="tonearm-head" />
      </div>
    </div>
  )
}
