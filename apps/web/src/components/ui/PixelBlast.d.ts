import type { ComponentType, CSSProperties } from 'react'
declare const PixelBlast: ComponentType<{
  variant?: 'square' | 'circle' | 'triangle' | 'diamond' | 'cross' | 'ring'
  color?: string
  accentColor?: string
  className?: string
  style?: CSSProperties
  pixelSize?: number
  patternScale?: number
  patternDensity?: number
  softness?: number
  glow?: number
  twinkle?: number
  drift?: number
  speed?: number
  edgeFade?: number
  hoverEffect?: 'reveal' | 'grow' | 'none'
  hoverRadius?: number
  enableRipples?: boolean
  dpr?: number
  variation?: number
  intro?: boolean
  autoRipple?: number
  smoothing?: number
  rippleSpeed?: number
  rippleThickness?: number
  rippleIntensityScale?: number
  transparent?: boolean
  autoPauseOffscreen?: boolean
  paused?: boolean
}>
export default PixelBlast
