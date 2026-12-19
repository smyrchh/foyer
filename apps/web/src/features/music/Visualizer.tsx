import { useEffect, useRef } from 'react'

// The analyser is connected by a user gesture so suspended audio contexts cannot silence playback.
export function Visualizer({ analyser }: { analyser: AnalyserNode | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (
      !canvas ||
      !ctx ||
      !analyser ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return
    const ink = getComputedStyle(canvas).color
    const bins = new Uint8Array(analyser.frequencyBinCount)
    let frame = 0
    function draw() {
      analyser!.getByteFrequencyData(bins)
      ctx!.clearRect(0, 0, 192, 36)
      ctx!.fillStyle = ink
      for (let i = 0; i < 32; i++) {
        const h = Math.max(
          1,
          (bins[Math.floor(Math.pow(i / 32, 1.8) * (bins.length - 1))] / 255) *
            35,
        )
        ctx!.fillRect(i * 6, 36 - h, 3, h)
      }
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => {
      cancelAnimationFrame(frame)
      ctx.clearRect(0, 0, 192, 36)
    }
  }, [analyser])
  return <canvas aria-hidden="true" ref={ref} width="192" height="36" />
}
