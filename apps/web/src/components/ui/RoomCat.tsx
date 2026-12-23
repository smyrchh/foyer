import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'

type Point = { x: number; y: number }

export type CatPose =
  | 'idle'
  | 'sit'
  | 'looking'
  | 'walk'
  | 'stretch'
  | 'groom'
  | 'sleep'
  | 'happy'
  | 'paw'
  | 'held'

const CAT_SIZE = 68
const EDGE_MARGIN = 8
const DRAG_THRESHOLD = 6
const HOLD_PET_MS = 260

const clamp = (p: Point): Point => ({
  x: Math.max(
    EDGE_MARGIN,
    Math.min(
      Math.max(EDGE_MARGIN, window.innerWidth - CAT_SIZE - EDGE_MARGIN),
      p.x,
    ),
  ),
  y: Math.max(
    EDGE_MARGIN,
    Math.min(
      Math.max(EDGE_MARGIN, window.innerHeight - CAT_SIZE - EDGE_MARGIN),
      p.y,
    ),
  ),
})

function initialPosition(): Point {
  try {
    const saved = JSON.parse(
      localStorage.getItem('afterhours.cat.position') || 'null',
    )
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      return clamp(saved)
    }
  } catch {
    /* Optional local preference. */
  }
  return clamp({
    x: window.innerWidth - CAT_SIZE - 28,
    y: window.innerHeight - CAT_SIZE - 28,
  })
}

const OBSTACLE_SELECTOR =
  'input, select, textarea, button:not([data-cat]), a, video, audio, .player-controls, .record-controls, .media-timeline, .turntable, .tilted-card, .subtitle-settings, .entry-form, .queue, .listen-main header, .sync-summary, .mini-player, summary, .public-page :is(p, h1, h2, h3, .sync-preview, .album-preview, .guide li), .lobby-actions .connection, .participant-list, .watch-heading, .decoder-notices, .video-stage, .local-readiness, .room-id, .record-info'

function obstacles() {
  return Array.from(document.querySelectorAll(OBSTACLE_SELECTOR), (el) =>
    el.getBoundingClientRect(),
  )
}

function isOccupied(p: Point, bounds = obstacles()): boolean {
  return bounds.some((r) => {
    return (
      r.width > 0 &&
      r.height > 0 &&
      p.x < r.right + 8 &&
      p.x + CAT_SIZE > r.left - 8 &&
      p.y < r.bottom + 8 &&
      p.y + CAT_SIZE > r.top - 8
    )
  })
}

function findNearbyElement(p: Point): DOMRect | null {
  const cx = p.x + CAT_SIZE / 2
  const cy = p.y + CAT_SIZE / 2
  let closest: DOMRect | null = null
  let best = 150
  for (const el of document.querySelectorAll(
    '.turntable, .tilted-card, .entry-form, .film-shell, .queue',
  )) {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const dx = Math.max(r.left - cx, 0, cx - r.right)
    const dy = Math.max(r.top - cy, 0, cy - r.bottom)
    const dist = Math.hypot(dx, dy)
    if (dist < best) {
      best = dist
      closest = r
    }
  }
  return closest
}

function findMusicFocalPoint(): Point | null {
  const active = document.querySelector(
    '[data-music-playing="true"] .turntable, [data-music-playing="true"] .tilted-card, [data-music-playing="true"] .listen-main',
  )
  if (!active) return null
  const r = active.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

export default function RoomCat({
  toggleOutlet,
}: {
  toggleOutlet?: HTMLElement | null
}) {
  const [enabled, setEnabled] = useState(
    () => localStorage.getItem('afterhours.cat') !== 'off',
  )
  const [pose, setPose] = useState<CatPose>('sit')
  const [blink, setBlink] = useState(false)
  const [earTwitch, setEarTwitch] = useState(false)
  const [facing, setFacing] = useState<1 | -1>(1)
  const [hidden, setHidden] = useState(false)

  const catRef = useRef<HTMLButtonElement>(null)
  const eyesRef = useRef<SVGGElement>(null)
  const posRef = useRef<Point>(initialPosition())
  const poseRef = useRef<CatPose>('sit')
  const targetRef = useRef<Point | null>(null)
  const dragRef = useRef<{
    id: number
    x: number
    y: number
    origin: Point
    moved: boolean
    holdTimer: number
  } | null>(null)
  const happyUntilRef = useRef(0)
  const lookUntilRef = useRef(0)
  const lastStrokeRef = useRef(0)

  const updatePose = (next: CatPose) => {
    poseRef.current = next
    setPose(next)
  }

  const draw = () => {
    if (catRef.current) {
      catRef.current.style.transform = `translate3d(${posRef.current.x}px, ${posRef.current.y}px, 0)`
    }
  }

  const savePosition = () => {
    try {
      localStorage.setItem(
        'afterhours.cat.position',
        JSON.stringify(posRef.current),
      )
    } catch {
      /* Optional local preference. */
    }
  }

  const setGaze = (targetX: number, targetY: number) => {
    if (!eyesRef.current) return
    const cx = posRef.current.x + CAT_SIZE / 2
    const cy = posRef.current.y + CAT_SIZE * 0.42
    const dx = targetX - cx
    const dy = targetY - cy
    const gx = Math.max(-1.1, Math.min(1.1, dx / 130)) * facing
    const gy = Math.max(-0.7, Math.min(0.7, dy / 170))
    eyesRef.current.setAttribute(
      'transform',
      `translate(${gx.toFixed(2)} ${gy.toFixed(2)})`,
    )
  }

  const pet = (durationMs = 1800) => {
    targetRef.current = null
    happyUntilRef.current = Date.now() + durationMs
    updatePose('happy')
  }

  useEffect(() => {
    if (!enabled) return
    draw()
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let loopTimer = 0
    let blinkTimer = 0
    let doubleBlinkTimer = 0
    let twitchTimer = 0
    let frame = 0
    let last = 0
    let nextPoseAt = Date.now() + 5500
    let nextBlinkAt = Date.now() + 2400 + Math.random() * 2000
    let nextTwitchAt = Date.now() + 4500 + Math.random() * 5000

    const triggerBlink = (double = false) => {
      if (poseRef.current === 'sleep' || poseRef.current === 'happy') return
      setBlink(true)
      window.clearTimeout(blinkTimer)
      window.clearTimeout(doubleBlinkTimer)
      blinkTimer = window.setTimeout(() => {
        setBlink(false)
        if (double) {
          doubleBlinkTimer = window.setTimeout(() => {
            setBlink(true)
            blinkTimer = window.setTimeout(() => setBlink(false), 120)
          }, 130)
        }
      }, 130)
    }

    const stepWalk = (time: number) => {
      if (
        !targetRef.current ||
        dragRef.current ||
        document.hidden ||
        motion?.matches
      ) {
        return
      }
      const delta = Math.min(32, time - (last || time)) / 1000
      last = time
      const dx = targetRef.current.x - posRef.current.x
      const dy = targetRef.current.y - posRef.current.y
      const dist = Math.hypot(dx, dy)
      if (dist < 1.5) {
        targetRef.current = null
        updatePose(Math.random() < 0.35 ? 'idle' : 'sit')
        savePosition()
        return
      }
      if (Math.abs(dx) > 2) setFacing(dx < 0 ? -1 : 1)
      const step = Math.min(dist, delta * 30)
      const candidate = clamp({
        x: posRef.current.x + (dx / dist) * step,
        y: posRef.current.y + (dy / dist) * step,
      })
      if (isOccupied(candidate)) {
        targetRef.current = null
        updatePose(findNearbyElement(posRef.current) ? 'paw' : 'sit')
        savePosition()
        return
      }
      posRef.current = candidate
      draw()
      frame = requestAnimationFrame(stepWalk)
    }

    const tick = () => {
      const now = Date.now()
      if (!dragRef.current && !motion?.matches) {
        if (happyUntilRef.current && now > happyUntilRef.current) {
          happyUntilRef.current = 0
          updatePose('sit')
          nextPoseAt = now + 6500 + Math.random() * 5000
        }

        if (lookUntilRef.current && now > lookUntilRef.current) {
          lookUntilRef.current = 0
          if (poseRef.current === 'looking') updatePose('sit')
        }

        if (now > nextBlinkAt) {
          const isDouble = Math.random() < 0.24
          triggerBlink(isDouble)
          nextBlinkAt = now + 2200 + Math.random() * 4400
        }

        if (now > nextTwitchAt) {
          if (poseRef.current !== 'sleep' && poseRef.current !== 'held') {
            setEarTwitch(true)
            window.clearTimeout(twitchTimer)
            twitchTimer = window.setTimeout(() => setEarTwitch(false), 380)
          }
          nextTwitchAt = now + 5000 + Math.random() * 7500
        }

        const musicSpot = findMusicFocalPoint()
        if (
          musicSpot &&
          poseRef.current !== 'happy' &&
          poseRef.current !== 'held'
        ) {
          setGaze(musicSpot.x, musicSpot.y)
        }

        if (!happyUntilRef.current && !targetRef.current && now > nextPoseAt) {
          const inVideoRoom =
            location.pathname.includes('/room/') &&
            !location.pathname.endsWith('/music')
          const nearEl = findNearbyElement(posRef.current)
          const pool: CatPose[] = inVideoRoom
            ? ['sleep', 'sleep', 'sit', 'idle', 'groom']
            : musicSpot
              ? ['sit', 'looking', 'idle', 'groom', 'stretch', 'sleep']
              : [
                  'idle',
                  'sit',
                  'looking',
                  'stretch',
                  'groom',
                  'sleep',
                  'walk',
                  ...(nearEl ? (['paw'] as const) : []),
                ]

          const next = pool[Math.floor(Math.random() * pool.length)]
          targetRef.current = null
          updatePose(next)

          if (next === 'looking') {
            const lx = posRef.current.x + (Math.random() > 0.5 ? 160 : -160)
            const ly = posRef.current.y + (Math.random() - 0.5) * 90
            setFacing(lx < posRef.current.x ? -1 : 1)
            setGaze(lx, ly)
            lookUntilRef.current = now + 2200
          } else if (next === 'walk') {
            const angle = Math.random() * Math.PI * 2
            const distance = 45 + Math.random() * 65
            const dest = clamp({
              x: posRef.current.x + Math.cos(angle) * distance,
              y: posRef.current.y + Math.sin(angle) * (distance * 0.4),
            })
            if (!isOccupied(dest)) {
              targetRef.current = dest
              setFacing(dest.x < posRef.current.x ? -1 : 1)
              last = 0
              frame = requestAnimationFrame(stepWalk)
            } else {
              updatePose('sit')
            }
          }

          nextPoseAt =
            next === 'sleep'
              ? now + 12000 + Math.random() * 10000
              : next === 'stretch' || next === 'paw'
                ? now + 2600 + Math.random() * 1400
                : now + 6500 + Math.random() * 8000
        }
      }
      loopTimer = window.setTimeout(tick, 180)
    }

    const onPointerMove = (e: globalThis.PointerEvent) => {
      if (motion?.matches || document.hidden || dragRef.current) return
      const cx = posRef.current.x + CAT_SIZE / 2
      const cy = posRef.current.y + CAT_SIZE / 2
      const dist = Math.hypot(e.clientX - cx, e.clientY - cy)
      if (!findMusicFocalPoint()) {
        setGaze(e.clientX, e.clientY)
      }
      if (
        dist < 130 &&
        poseRef.current !== 'happy' &&
        poseRef.current !== 'sleep' &&
        poseRef.current !== 'held' &&
        !targetRef.current &&
        !lookUntilRef.current
      ) {
        setFacing(e.clientX < cx ? -1 : 1)
        updatePose('looking')
        lookUntilRef.current = Date.now() + 900
      }
    }

    // Route changes, scrolling and media loads can move controls under a
    // stationary companion. Read bounds once per layout, even in reduced motion.
    let layoutFrame = 0
    const place = () => {
      layoutFrame = 0
      if (dragRef.current || document.hidden || document.fullscreenElement)
        return
      const bounds = obstacles()
      let next: Point | null = clamp(posRef.current)
      if (isOccupied(next, bounds)) {
        next = null
        targetRef.current = null
        for (let y = EDGE_MARGIN; y < innerHeight && !next; y += 32) {
          for (const x of [
            innerWidth - CAT_SIZE - EDGE_MARGIN,
            EDGE_MARGIN,
            (innerWidth - CAT_SIZE) / 2,
          ]) {
            const point = clamp({ x, y })
            if (!isOccupied(point, bounds)) {
              next = point
              break
            }
          }
        }
      }
      setHidden(!next)
      if (next) {
        posRef.current = next
        draw()
      }
    }
    const onResize = () => {
      if (!layoutFrame) layoutFrame = requestAnimationFrame(place)
    }
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(onResize)
    observer?.observe(document.body)
    window.addEventListener('scroll', onResize, { passive: true })
    window.addEventListener('pointerup', onResize)

    const onVisibility = () => {
      window.clearTimeout(loopTimer)
      window.clearTimeout(blinkTimer)
      window.clearTimeout(doubleBlinkTimer)
      window.clearTimeout(twitchTimer)
      cancelAnimationFrame(frame)
      setHidden(document.hidden || !!document.fullscreenElement)
      targetRef.current = null
      if (!document.hidden) {
        setBlink(false)
        tick()
      }
    }

    tick()
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('fullscreenchange', onVisibility)

    return () => {
      window.clearTimeout(loopTimer)
      window.clearTimeout(blinkTimer)
      window.clearTimeout(doubleBlinkTimer)
      window.clearTimeout(twitchTimer)
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize)
      window.removeEventListener('pointerup', onResize)
      observer?.disconnect()
      cancelAnimationFrame(layoutFrame)
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('fullscreenchange', onVisibility)
    }
  }, [enabled, facing])

  const finishPointer = (
    e: ReactPointerEvent<HTMLButtonElement>,
    cancelled = false,
  ) => {
    const active = dragRef.current
    if (!active || active.id !== e.pointerId) return
    window.clearTimeout(active.holdTimer)
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (!active.moved && !cancelled) {
      pet()
    } else if (poseRef.current === 'held') {
      updatePose('sit')
    }
    savePosition()
  }

  const toggleButton = (
    <button
      type="button"
      className="cat-toggle"
      aria-pressed={enabled}
      onClick={() => {
        const next = !enabled
        localStorage.setItem('afterhours.cat', next ? 'on' : 'off')
        setEnabled(next)
      }}
    >
      Cat {enabled ? 'on' : 'off'}
    </button>
  )

  return (
    <>
      {toggleOutlet ? createPortal(toggleButton, toggleOutlet) : toggleButton}
      {enabled && (
        <button
          type="button"
          data-cat
          ref={catRef}
          hidden={hidden}
          data-pose={pose}
          className={`companion ${pose}${blink ? ' blinking' : ''}${earTwitch ? ' ear-twitch' : ''}${facing < 0 ? ' facing-left' : ''}`}
          aria-label="Pet or drag the cat"
          title="Drag to move · click or stroke to pet · arrow keys to move"
          onClick={(e) => {
            if (e.detail === 0) pet()
          }}
          onKeyDown={(e) => {
            const steps: Record<string, Point> = {
              ArrowLeft: { x: -20, y: 0 },
              ArrowRight: { x: 20, y: 0 },
              ArrowUp: { x: 0, y: -20 },
              ArrowDown: { x: 0, y: 20 },
            }
            const step = steps[e.key]
            if (step) {
              e.preventDefault()
              targetRef.current = null
              if (step.x !== 0) setFacing(step.x < 0 ? -1 : 1)
              posRef.current = clamp({
                x: posRef.current.x + step.x,
                y: posRef.current.y + step.y,
              })
              draw()
              savePosition()
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.stopPropagation()
            e.preventDefault()
            e.currentTarget.focus({ preventScroll: true })
            e.currentTarget.setPointerCapture(e.pointerId)
            targetRef.current = null
            const holdTimer = window.setTimeout(() => {
              if (dragRef.current && !dragRef.current.moved) {
                pet(2200)
              }
            }, HOLD_PET_MS)
            dragRef.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              origin: { ...posRef.current },
              moved: false,
              holdTimer,
            }
            if (poseRef.current !== 'happy') updatePose('looking')
          }}
          onPointerMove={(e) => {
            const d = dragRef.current
            if (d && d.id === e.pointerId) {
              e.stopPropagation()
              const dx = e.clientX - d.x
              const dy = e.clientY - d.y
              if (Math.hypot(dx, dy) > DRAG_THRESHOLD) {
                d.moved = true
                window.clearTimeout(d.holdTimer)
                if (Math.abs(dx) > 3) setFacing(dx < 0 ? -1 : 1)
                updatePose('held')
                posRef.current = clamp({
                  x: d.origin.x + dx,
                  y: d.origin.y + dy,
                })
                draw()
              }
            } else if (
              Date.now() - lastStrokeRef.current > 240 &&
              Math.abs(e.movementX) + Math.abs(e.movementY) > 1.5
            ) {
              lastStrokeRef.current = Date.now()
              pet(1800)
            }
          }}
          onPointerUp={(e) => finishPointer(e)}
          onPointerCancel={(e) => finishPointer(e, true)}
          onLostPointerCapture={(e) => finishPointer(e, true)}
        >
          <svg
            viewBox="0 0 32 32"
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            {/* Ground shadow */}
            <rect
              className="cat-shadow"
              x="7"
              y="29"
              width="17"
              height="2"
              fill="#000"
              opacity="0.35"
            />
            <g className="cat-sprite">
              {/* Articulated tail */}
              <g className="cat-tail">
                <path d="M21 25h3v-2h2v-5h2v-3h-2v2h-2v4h-3z" fill="#242925" />
                <path d="M22 24h2v-2h2v-4h1v-2h-1v1h-2v5h-2z" fill="#0d0f0e" />
                <rect x="26" y="15" width="1" height="1" fill="#e8e7df" />
              </g>

              {/* Main black tuxedo torso + subtle charcoal rim for dark-surface contrast */}
              <g className="cat-body">
                {/* Back & flanks rim */}
                <path d="M8 17h14v11H8z" fill="#222724" />
                <path d="M9 18h12v10H9z" fill="#0d0f0e" />
                {/* Subtle shoulder & haunch highlight */}
                <path d="M18 19h2v4h-2z" fill="#171b18" />

                {/* White tuxedo chest bib */}
                <path d="M11 19h5v6h-1v2h-3v-2h-1z" fill="#eceae0" />

                {/* Back paws (white mittens) */}
                <rect
                  className="cat-leg-back"
                  x="18"
                  y="27"
                  width="4"
                  height="2"
                  fill="#eceae0"
                />
                {/* Front left paw */}
                <rect
                  className="cat-leg-front-a"
                  x="9"
                  y="27"
                  width="3"
                  height="2"
                  fill="#eceae0"
                />
                {/* Front right / grooming / pawing paw */}
                <rect
                  className="cat-leg-front-b"
                  x="14"
                  y="27"
                  width="3"
                  height="2"
                  fill="#eceae0"
                />
              </g>

              {/* Articulated head */}
              <g className="cat-head">
                {/* Head outline rim */}
                <path d="M7 7h3v2h8V7h3v8h1v4H6v-4h1z" fill="#242925" />
                {/* Head black base */}
                <path d="M8 8h2v2h8V8h2v7h1v3H7v-3h1z" fill="#0d0f0e" />
                {/* Left & right ear tips (twitchable) */}
                <g className="cat-ear-left">
                  <rect x="7" y="6" width="2" height="3" fill="#242925" />
                  <rect x="8" y="7" width="1" height="2" fill="#0d0f0e" />
                  <rect x="8" y="8" width="1" height="2" fill="#9e838e" />
                </g>
                <g className="cat-ear-right">
                  <rect x="19" y="6" width="2" height="3" fill="#242925" />
                  <rect x="19" y="7" width="1" height="2" fill="#0d0f0e" />
                  <rect x="19" y="8" width="1" height="2" fill="#9e838e" />
                </g>

                {/* White tuxedo inverted-V face blaze & cheeks */}
                <path d="M13 13h2v2h2v1h3v2H8v-2h3v-1h2z" fill="#eceae0" />

                {/* Open expressive eyes */}
                <g className="cat-eyes">
                  <rect x="9" y="12" width="3" height="3" fill="#d4e58b" />
                  <rect x="16" y="12" width="3" height="3" fill="#d4e58b" />
                  <g ref={eyesRef} className="cat-pupils">
                    <rect x="10" y="13" width="2" height="2" fill="#0e100f" />
                    <rect x="17" y="13" width="2" height="2" fill="#0e100f" />
                    <rect x="10" y="12" width="1" height="1" fill="#f7f7ef" />
                    <rect x="17" y="12" width="1" height="1" fill="#f7f7ef" />
                  </g>
                </g>

                {/* Happy curved ^ ^ eyes when petted */}
                <g className="cat-happy-eyes">
                  <path
                    d="M9 14h1v-1h1v1h1v-1h-3zm7 0h1v-1h1v1h1v-1h-3z"
                    fill="#eceae0"
                  />
                  <rect x="9" y="13" width="3" height="1" fill="#d4e58b" />
                  <rect x="16" y="13" width="3" height="1" fill="#d4e58b" />
                  {/* Subtle cheek blush */}
                  <rect
                    x="8"
                    y="15"
                    width="2"
                    height="1"
                    fill="#c795a0"
                    opacity="0.7"
                  />
                  <rect
                    x="18"
                    y="15"
                    width="2"
                    height="1"
                    fill="#c795a0"
                    opacity="0.7"
                  />
                </g>

                {/* Closed relaxed / sleeping / blinking eyes */}
                <g className="cat-closed-eyes">
                  <rect x="9" y="14" width="3" height="1" fill="#d4e58b" />
                  <rect x="16" y="14" width="3" height="1" fill="#d4e58b" />
                </g>

                {/* Nose & little mouth */}
                <rect x="13" y="15" width="2" height="1" fill="#c795a0" />
                <rect x="12" y="17" width="1" height="1" fill="#9ea397" />
                <rect x="15" y="17" width="1" height="1" fill="#9ea397" />
              </g>
            </g>

            {/* Floating pixel sleep Z */}
            <g className="cat-sleep-z">
              <path
                d="M23 5h3v1h-1v1h-1v1h2v1h-3V8h1V7h1V6h-2z"
                fill="#b5b4b1"
              />
            </g>

            {/* Floating pixel heart on petting */}
            <g className="cat-heart">
              <path d="M23 5h1v1h1V5h1v2h-1v1h-1V7h-1z" fill="var(--accent)" />
            </g>
          </svg>
        </button>
      )}
    </>
  )
}
