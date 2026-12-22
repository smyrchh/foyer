import { createPortal } from 'react-dom'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Play, Pause, Volume2, VolumeX } from 'lucide-react'
import { KeycapButton } from '../ui/KeycapButton'

export function rangeFill(fraction: number): React.CSSProperties {
  const percent = Math.min(1, Math.max(0, fraction)) * 100
  return {
    background: `linear-gradient(to right,currentColor ${percent}%,var(--rail) ${percent}%) center/100% 4px no-repeat`,
  }
}

export function timeLabel(seconds: number) {
  const n = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
}
export function TransportControls({
  playing,
  onToggle,
  disabled = false,
}: {
  playing: boolean
  onToggle: () => void
  disabled?: boolean
}) {
  return (
    <KeycapButton
      className="transport"
      aria-label={playing ? 'Pause playback' : 'Play playback'}
      onClick={onToggle}
      disabled={disabled}
    >
      {playing ? <Pause /> : <Play />}
    </KeycapButton>
  )
}
const seekKeys = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
])

export function MediaTimeline({
  position,
  duration,
  onSeek,
  onSeekStart,
  onSeekCancel,
  disabled = false,
}: {
  position: number
  duration: number
  onSeek: (n: number) => void
  onSeekStart?: () => void
  onSeekCancel?: () => void
  disabled?: boolean
}) {
  const [draft, setDraft] = useState<number | null>(null)
  const gesture = useRef<'pointer' | 'keyboard' | null>(null)
  const current = draft ?? Math.min(duration, position)
  // A disconnect or permission change can disable the input before release.
  useEffect(() => {
    if ((disabled || !duration) && gesture.current) {
      gesture.current = null
      setDraft(null)
      onSeekCancel?.()
    }
  }, [disabled, duration, onSeekCancel])
  function begin(kind: 'pointer' | 'keyboard') {
    if (gesture.current) return
    gesture.current = kind
    onSeekStart?.()
  }
  function finish(target?: number) {
    if (!gesture.current) return
    gesture.current = null
    setDraft(null)
    if (target === undefined) onSeekCancel?.()
    else onSeek(target)
  }
  return (
    <label className="media-timeline">
      <span>{timeLabel(current)}</span>
      <input
        type="range"
        aria-label="Seek playback"
        aria-valuetext={timeLabel(current)}
        min={0}
        max={duration || 1}
        step={0.1}
        disabled={disabled || !duration}
        value={current}
        style={rangeFill(current / (duration || 1))}
        onPointerDown={(event) => {
          if (event.nativeEvent.isTrusted)
            event.currentTarget.setPointerCapture(event.pointerId)
          begin('pointer')
        }}
        onKeyDown={(e) => {
          if (seekKeys.has(e.key)) begin('keyboard')
        }}
        // A native change can arrive after pointerup with the old playback
        // position. Only a new gesture may suspend room reconciliation.
        onInput={(e) => {
          const value = e.currentTarget.valueAsNumber
          if (gesture.current) setDraft(value)
          else onSeek(value) // Assistive input without a pointer or key event.
        }}
        onPointerUp={(e) => {
          if (gesture.current === 'pointer')
            finish(e.currentTarget.valueAsNumber)
        }}
        onPointerCancel={() => finish()}
        onBlur={() => finish()}
        onLostPointerCapture={() => {
          if (gesture.current === 'pointer') finish()
        }}
        onKeyUp={(e) => {
          if (gesture.current === 'keyboard' && seekKeys.has(e.key))
            finish(draft ?? undefined)
        }}
      />
      <span>−{timeLabel(duration - current)}</span>
    </label>
  )
}
export function VolumeControl({
  element,
  disabled = false,
}: {
  disabled?: boolean
  element: RefObject<HTMLMediaElement>
}) {
  const [value, setValue] = useState(element.current?.volume ?? 1)
  const [muted, setMuted] = useState(element.current?.muted ?? false)
  useEffect(() => {
    const media = element.current
    if (!media) return
    const read = () => {
      setValue(media.volume)
      setMuted(media.muted)
    }
    read()
    media.addEventListener('volumechange', read)
    return () => media.removeEventListener('volumechange', read)
  }, [element])
  return (
    <div className="volume-control">
      <KeycapButton
        disabled={disabled}
        aria-label={muted ? 'Unmute' : 'Mute'}
        onClick={() => {
          if (element.current) {
            element.current.muted = !muted
            setMuted(!muted)
          }
        }}
      >
        {muted || !value ? <VolumeX /> : <Volume2 />}
      </KeycapButton>
      <input
        disabled={disabled}
        aria-label="Local volume"
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={muted ? 0 : value}
        style={rangeFill(muted ? 0 : value)}
        onChange={(e) => {
          const v = e.target.valueAsNumber
          if (element.current) {
            element.current.volume = v
            element.current.muted = false
          }
          setValue(v)
          setMuted(false)
        }}
      />
    </div>
  )
}

export function MediaPlayerShell({
  children,
  outlet,
  ...props
}: React.ComponentProps<'section'> & { outlet?: HTMLElement | null }) {
  const panel = <section {...props}>{children}</section>
  return outlet ? createPortal(panel, outlet) : panel
}
export function SyncIndicator({ children }: { children: React.ReactNode }) {
  return (
    <span role="status" className="sync-indicator">
      {children}
    </span>
  )
}
