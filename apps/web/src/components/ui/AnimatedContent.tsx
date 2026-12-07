import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

const WIPE_MASKS = {
  up: 'linear-gradient(to top, #000 calc(var(--ac-wipe) * 140% - 40%), transparent calc(var(--ac-wipe) * 140%))',
  down: 'linear-gradient(to bottom, #000 calc(var(--ac-wipe) * 140% - 40%), transparent calc(var(--ac-wipe) * 140%))',
  left: 'linear-gradient(to left, #000 calc(var(--ac-wipe) * 140% - 40%), transparent calc(var(--ac-wipe) * 140%))',
  right:
    'linear-gradient(to right, #000 calc(var(--ac-wipe) * 140% - 40%), transparent calc(var(--ac-wipe) * 140%))',
  center:
    'radial-gradient(farthest-corner at 50% 50%, #000 calc(var(--ac-wipe) * 140% - 40%), transparent calc(var(--ac-wipe) * 140%))',
} as const

type Direction = 'vertical' | 'horizontal'
type Wipe = 'none' | keyof typeof WIPE_MASKS
type StaggerFrom = 'start' | 'end' | 'center' | 'edges' | 'random'
type Trigger = 'scroll' | 'mount'

type AnimatedContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children' | 'onAnimationStart' | 'onAnimationEnd'
> & {
  children: ReactNode
  container?: string | HTMLElement | Window
  distance?: number
  direction?: Direction
  reverse?: boolean
  duration?: number
  ease?: string
  initialOpacity?: number
  animateOpacity?: boolean
  scale?: number
  blur?: number
  rotate?: number
  tilt?: number
  wipe?: Wipe
  threshold?: number
  delay?: number
  stagger?: number
  staggerFrom?: StaggerFrom
  trigger?: Trigger
  once?: boolean
  scrub?: boolean | number
  disappearAfter?: number
  disappearDuration?: number
  disappearEase?: string
  onStart?: () => void
  onComplete?: () => void
  onDisappearanceComplete?: () => void
  className?: string
  style?: CSSProperties
}

export default function AnimatedContent({
  children,
  container,
  distance = 100,
  direction = 'vertical',
  reverse = false,
  duration = 0.8,
  ease = 'power3.out',
  initialOpacity = 0,
  animateOpacity = true,
  scale = 1,
  blur = 0,
  rotate = 0,
  tilt = 0,
  wipe = 'none',
  threshold = 0.1,
  delay = 0,
  stagger = 0,
  staggerFrom = 'start',
  trigger = 'scroll',
  once = true,
  scrub = false,
  disappearAfter = 0,
  disappearDuration = 0.5,
  disappearEase = 'power3.in',
  onStart,
  onComplete,
  onDisappearanceComplete,
  className = '',
  style,
  ...props
}: AnimatedContentProps) {
  const ref = useRef<HTMLDivElement>(null)
  const callbacksRef = useRef({ onStart, onComplete, onDisappearanceComplete })
  callbacksRef.current = { onStart, onComplete, onDisappearanceComplete }

  useIsomorphicLayoutEffect(() => {
    const element = ref.current
    if (!element) return

    let scroller: string | HTMLElement | Window | null =
      container ?? document.getElementById('snap-main-container')
    if (typeof scroller === 'string')
      scroller = document.querySelector<HTMLElement>(scroller)

    let cancelled = false
    let revert: (() => void) | undefined
    void Promise.all([import('gsap'), import('gsap/ScrollTrigger')])
      .then(([gsapModule, scrollTriggerModule]) => {
        if (cancelled) return
        const { gsap } = gsapModule
        const { ScrollTrigger } = scrollTriggerModule
        const supportsMatchMedia = typeof window.matchMedia === 'function'
        if (supportsMatchMedia) gsap.registerPlugin(ScrollTrigger)
        const reduceMotion =
          !supportsMatchMedia ||
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const thresholdPercent = (1 - Math.max(0, Math.min(1, threshold))) * 100

        const context = gsap.context(() => {
          const targets: Element[] =
            stagger > 0 && element.children.length
              ? Array.from(element.children)
              : [element]
          const horizontal = direction === 'horizontal'
          const axis = horizontal ? 'x' : 'y'
          const sign = reverse ? -1 : 1
          const mask = wipe === 'none' ? undefined : WIPE_MASKS[wipe]

          gsap.set(element, { visibility: 'visible' })

          if (reduceMotion) {
            callbacksRef.current.onComplete?.()
            return
          }

          const from: gsap.TweenVars = {
            [axis]: distance * sign,
            scale,
            opacity: animateOpacity ? initialOpacity : 1,
          }
          const to: gsap.TweenVars = {
            [axis]: 0,
            scale: 1,
            opacity: 1,
            duration,
            ease,
          }
          if (blur > 0) {
            from.filter = `blur(${blur}px)`
            to.filter = 'blur(0px)'
          }
          if (rotate) {
            from.rotation = rotate * sign
            to.rotation = 0
          }
          if (tilt) {
            const tiltAxis = horizontal ? 'rotationY' : 'rotationX'
            from[tiltAxis] = horizontal ? -tilt * sign : tilt * sign
            to[tiltAxis] = 0
            from.transformPerspective = 900
            to.transformPerspective = 900
          }
          if (mask) {
            gsap.set(targets, { maskImage: mask, webkitMaskImage: mask })
            from['--ac-wipe'] = 0
            to['--ac-wipe'] = 1
          }
          if (stagger > 0) to.stagger = { each: stagger, from: staggerFrom }

          const settle = () => {
            if (scrub) return
            gsap.set(targets, {
              clearProps: mask
                ? 'filter,transform,maskImage,webkitMaskImage'
                : 'filter,transform',
            })
          }

          const disappear = () => {
            if (disappearAfter <= 0) return
            const out: gsap.TweenVars = {
              [axis]: -distance * sign,
              scale: 0.8,
              opacity: animateOpacity ? initialOpacity : 0,
              delay: disappearAfter,
              duration: disappearDuration,
              ease: disappearEase,
              onComplete: () =>
                callbacksRef.current.onDisappearanceComplete?.(),
            }
            if (blur > 0) out.filter = `blur(${blur}px)`
            if (stagger > 0) out.stagger = { each: stagger, from: staggerFrom }
            gsap.to(targets, out)
          }

          const timeline = gsap.timeline({
            paused: true,
            onStart: () => callbacksRef.current.onStart?.(),
            onComplete: () => {
              callbacksRef.current.onComplete?.()
              settle()
              if (once && !scrub) disappear()
            },
          })
          timeline.fromTo(targets, from, to, scrub ? 0 : Math.max(delay, 0))

          if (trigger === 'mount') {
            timeline.play()
            return
          }

          const start = `top ${thresholdPercent}%`
          if (scrub) {
            ScrollTrigger.create({
              trigger: element,
              scroller,
              start,
              end: `top ${Math.max(thresholdPercent - 45, 5)}%`,
              scrub: scrub === true ? true : Math.max(Number(scrub) || 0, 0.01),
              animation: timeline,
            })
            return
          }

          ScrollTrigger.create({
            trigger: element,
            scroller,
            start,
            once,
            onEnter: () => timeline.play(),
            onLeaveBack: once
              ? undefined
              : () => {
                  if (mask)
                    gsap.set(targets, {
                      maskImage: mask,
                      webkitMaskImage: mask,
                    })
                  timeline.reverse()
                },
          })
        }, element)

        revert = () => context.revert()
      })
      .catch(() => {
        if (cancelled) return
        element.style.visibility = 'visible'
        callbacksRef.current.onComplete?.()
      })

    return () => {
      cancelled = true
      revert?.()
    }
  }, [
    container,
    distance,
    direction,
    reverse,
    duration,
    ease,
    initialOpacity,
    animateOpacity,
    scale,
    blur,
    rotate,
    tilt,
    wipe,
    threshold,
    delay,
    stagger,
    staggerFrom,
    trigger,
    once,
    scrub,
    disappearAfter,
    disappearDuration,
    disappearEase,
  ])

  return (
    <div
      ref={ref}
      className={className}
      style={{ visibility: 'hidden', ...style }}
      {...props}
    >
      {children}
    </div>
  )
}
