import { useEffect, useRef, type RefObject } from 'react'

function averageQuadrant(
  pixels: Uint8ClampedArray,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
): string {
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * 8 + x) * 4
      r += pixels[idx]
      g += pixels[idx + 1]
      b += pixels[idx + 2]
      count++
    }
  }
  if (!count) return 'rgb(38, 36, 46)'
  const tone = (sum: number) =>
    Math.max(18, Math.min(128, Math.round((sum / count) * 0.55)))
  return `rgb(${tone(r)}, ${tone(g)}, ${tone(b)})`
}

export default function AmbientVideoGlow({
  video,
  active = true,
}: {
  video: RefObject<HTMLVideoElement>
  active?: boolean
}) {
  const glow = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = video.current
    const node = glow.current
    if (!el || !node || !active) return

    const canvas = document.createElement('canvas')
    canvas.width = 8
    canvas.height = 8
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let timer: number | undefined

    const sample = () => {
      if (
        !el ||
        el.readyState < 2 ||
        document.hidden ||
        !glow.current
      ) {
        return
      }
      try {
        ctx.drawImage(el, 0, 0, 8, 8)
        const pixels = ctx.getImageData(0, 0, 8, 8).data
        const tl = averageQuadrant(pixels, 0, 4, 0, 4)
        const tr = averageQuadrant(pixels, 4, 8, 0, 4)
        const bl = averageQuadrant(pixels, 0, 4, 4, 8)
        const br = averageQuadrant(pixels, 4, 8, 4, 8)
        glow.current.style.setProperty('--glow-tl', tl)
        glow.current.style.setProperty('--glow-tr', tr)
        glow.current.style.setProperty('--glow-bl', bl)
        glow.current.style.setProperty('--glow-br', br)
      } catch {
        /* Fallback neutral ambient tones remain if frame sampling fails. */
      }
    }

    const schedule = () => {
      window.clearInterval(timer)
      if (document.hidden) return
      sample()
      if (!el.paused && !motion?.matches) {
        timer = window.setInterval(sample, 1100)
      }
    }

    schedule()
    el.addEventListener('loadeddata', sample)
    el.addEventListener('seeked', sample)
    el.addEventListener('play', schedule)
    el.addEventListener('pause', schedule)
    document.addEventListener('visibilitychange', schedule)
    motion?.addEventListener('change', schedule)

    return () => {
      window.clearInterval(timer)
      el.removeEventListener('loadeddata', sample)
      el.removeEventListener('seeked', sample)
      el.removeEventListener('play', schedule)
      el.removeEventListener('pause', schedule)
      document.removeEventListener('visibilitychange', schedule)
      motion?.removeEventListener('change', schedule)
    }
  }, [video, active])

  return <div ref={glow} className="ambient-video-glow" aria-hidden="true" />
}
