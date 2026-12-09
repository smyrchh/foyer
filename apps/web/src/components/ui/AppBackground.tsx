import PixelBlast from './PixelBlast'

export type BackgroundProfile = 'landing' | 'room' | 'music' | 'video'

const PROFILES: Record<
  BackgroundProfile,
  {
    patternScale: number
    patternDensity: number
    softness: number
    smoothing: number
    glow: number
    twinkle: number
    speed: number
    drift: number
    hoverEffect: 'reveal' | 'none'
    hoverRadius: number
    enableRipples: boolean
    rippleSpeed: number
    rippleIntensityScale: number
    edgeFade: number
  }
> = {
  landing: {
    patternScale: 1.45,
    patternDensity: 0.68,
    softness: 0.55,
    smoothing: 0.9,
    glow: 0.16,
    twinkle: 0.12,
    speed: 0.22,
    drift: 0.08,
    hoverEffect: 'reveal',
    hoverRadius: 140,
    enableRipples: true,
    rippleSpeed: 0.3,
    rippleIntensityScale: 0.6,
    edgeFade: 0.1,
  },
  room: {
    patternScale: 1.5,
    patternDensity: 0.58,
    softness: 0.55,
    smoothing: 0.92,
    glow: 0.1,
    twinkle: 0.08,
    speed: 0.15,
    drift: 0.05,
    hoverEffect: 'reveal',
    hoverRadius: 110,
    enableRipples: true,
    rippleSpeed: 0.28,
    rippleIntensityScale: 0.35,
    edgeFade: 0.18,
  },
  music: {
    patternScale: 1.6,
    patternDensity: 0.5,
    softness: 0.6,
    smoothing: 0.94,
    glow: 0.06,
    twinkle: 0.06,
    speed: 0.11,
    drift: 0.03,
    hoverEffect: 'none',
    hoverRadius: 90,
    enableRipples: false,
    rippleSpeed: 0.25,
    rippleIntensityScale: 0.2,
    edgeFade: 0.22,
  },
  video: {
    patternScale: 1.65,
    patternDensity: 0.44,
    softness: 0.65,
    smoothing: 0.95,
    glow: 0.04,
    twinkle: 0.04,
    speed: 0.08,
    drift: 0.02,
    hoverEffect: 'none',
    hoverRadius: 80,
    enableRipples: false,
    rippleSpeed: 0.25,
    rippleIntensityScale: 0.15,
    edgeFade: 0.28,
  },
}

export default function AppBackground({
  profile,
  paused = false,
}: {
  profile: BackgroundProfile
  paused?: boolean
}) {
  const settings = PROFILES[profile]
  return (
    <div
      className={`app-environment environment-${profile}`}
      data-profile={profile}
      aria-hidden="true"
    >
      <PixelBlast
        variant="square"
        pixelSize={3}
        color="#B497CF"
        accentColor="#9CA98B"
        transparent
        autoPauseOffscreen
        dpr={1}
        variation={3}
        intro={false}
        paused={paused}
        {...settings}
      />
    </div>
  )
}
