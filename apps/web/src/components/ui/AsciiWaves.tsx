import { useEffect, useRef } from 'react'

// One canvas and a deliberately coarse grid keep this decorative layer inexpensive.
export default function AsciiWaves() {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const element = canvas.current
    if (!element || typeof CanvasRenderingContext2D === 'undefined') return
    const context = element.getContext('2d')
    if (!context) return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0
    let height = 0
    let timer: number | undefined
    let phase = 0
    let pointerX = -1
    let pointerY = -1
    const characters = ['.', ':', '+']

    const resize = () => {
      const bounds = element.getBoundingClientRect()
      width = Math.min(1200, Math.max(1, Math.round(bounds.width)))
      height = Math.min(900, Math.max(1, Math.round(bounds.height)))
      element.width = width
      element.height = height
    }
    const draw = () => {
      context.clearRect(0, 0, width, height)
      context.font = '10px monospace'
      context.textBaseline = 'middle'
      const spacing = Math.max(11, Math.ceil(width / 100))
      for (let y = 0; y < height; y += 15) {
        for (let x = 0; x < width; x += spacing) {
          const nx = x / width
          const ny = y / height
          const distance = Math.hypot(nx - pointerX, ny - pointerY)
          const influence =
            pointerX < 0 ? 0 : Math.max(0, 1 - distance * 3) * 0.16
          const wave =
            Math.sin(nx * 11 + ny * 5 + phase + influence) +
            Math.cos(ny * 13 - nx * 4 - phase * 0.65)
          const ridge = Math.abs(ny - (0.5 + wave * 0.12))
          if (ridge > 0.33 || wave < -0.85) continue
          const opacity = Math.max(0, (1 - ridge / 0.33) * 0.48)
          context.fillStyle =
            nx + ny > 1.05
              ? `rgba(170, 152, 196, ${opacity})`
              : `rgba(141, 158, 135, ${opacity})`
          context.fillText(
            characters[Math.min(2, Math.floor((wave + 2) / 1.35))],
            x,
            y,
          )
        }
      }
    }
    const tick = () => {
      phase += 0.025
      draw()
      timer = window.setTimeout(tick, 100)
    }
    const update = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      draw()
      if (!reduced.matches) timer = window.setTimeout(tick, 100)
    }
    const onResize = () => {
      resize()
      update()
    }
    const onPointer = (event: PointerEvent) => {
      const bounds = element.getBoundingClientRect()
      pointerX = (event.clientX - bounds.left) / bounds.width
      pointerY = (event.clientY - bounds.top) / bounds.height
    }
    const onLeave = () => {
      pointerX = pointerY = -1
    }
    resize()
    update()
    window.addEventListener('resize', onResize)
    window.addEventListener('pointermove', onPointer, { passive: true })
    document.addEventListener('pointerleave', onLeave)
    document.addEventListener('visibilitychange', update)
    reduced.addEventListener('change', update)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pointermove', onPointer)
      document.removeEventListener('pointerleave', onLeave)
      document.removeEventListener('visibilitychange', update)
      reduced.removeEventListener('change', update)
    }
  }, [])

  return (
    <div className="ascii-landscape" aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  )
}
