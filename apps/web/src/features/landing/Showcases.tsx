import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Captions, Film, Pause, Play, AudioLines } from 'lucide-react'
import { timeLabel, rangeFill } from '../../components/media/Controls'
import VinylRecord from '../music/VinylRecord'

function useInView() {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (!window.IntersectionObserver) {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, visible }
}

const duration = 24

export function SyncPreview() {
  const media = useRef<HTMLVideoElement>(null)
  const [mounted, setMounted] = useState(false)
  const [position, setPosition] = useState(6)
  const [playing, setPlaying] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [captions, setCaptions] = useState(true)
  const { ref, visible } = useInView()
  useEffect(() => {
    const video = media.current
    if (!video) return
    const pauseHidden = () => {
      if (document.hidden && !video.paused) video.pause()
    }
    document.addEventListener('visibilitychange', pauseHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseHidden)
      if (video.hasAttribute('src')) {
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
    }
  }, [mounted])
  useEffect(() => {
    if (!visible && media.current && !media.current.paused)
      media.current.pause()
  }, [visible])
  useEffect(() => {
    const track = media.current?.textTracks[0]
    if (track) track.mode = captions ? 'showing' : 'disabled'
  }, [captions, loaded, mounted])

  // One local clip drives both indicators. Defer the MP4 until play or seek.
  function getVideo() {
    // Mount inside the initial gesture so play() keeps browser user activation.
    if (!media.current) flushSync(() => setMounted(true))
    return media.current!
  }
  function startAt(time: number) {
    const video = getVideo()
    if (!video.hasAttribute('src') || video.error) {
      setFailed(false)
      video.src = '/tokyo.mp4'
    }
    video.currentTime = time
    setPosition(time)
  }
  function toggle() {
    const video = getVideo()
    if (!video.paused) {
      video.pause()
      setPlaying(false)
      return
    }
    if (video.ended || position >= duration) startAt(0)
    else if (!video.hasAttribute('src') || video.error) startAt(position)
    void video.play().catch((error) => {
      if (video === media.current && video.paused) {
        setPlaying(false)
        if (error.name !== 'AbortError') setFailed(true)
      }
    })
    // play() changes paused synchronously. The queued events can arrive after
    // another click, so render the element's current state on both paths.
    setPlaying(!video.paused)
  }
  return (
    <div
      className="sync-preview"
      id="features"
      ref={ref}
      role="group"
      aria-label="Interactive sync demo"
    >
      <div className="preview-bar">
        <Film size={16} /> Tokyo trains.mp4 <span>Interactive demo</span>
      </div>
      <div className="preview-picture">
        {mounted ? (
          <video
            ref={media}
            aria-label="Trains crossing a bridge at night in Tokyo"
            muted
            playsInline
            preload="none"
            poster="/tokyo.webp"
            onLoadedData={() => setLoaded(true)}
            onTimeUpdate={({ currentTarget: v }) => {
              if (!v.seeking) setPosition(v.currentTime)
            }}
            onPlay={(e) => setPlaying(!e.currentTarget.paused)}
            onPause={(e) => setPlaying(!e.currentTarget.paused)}
            onEnded={(e) => {
              if (!e.currentTarget.ended) return
              setPlaying(false)
              setPosition(duration)
            }}
            onError={() => setFailed(true)}
          >
            <track
              kind="captions"
              src="/tokyo.vtt"
              srcLang="en"
              label="English"
              default={captions}
            />
          </video>
        ) : (
          <img
            src="/tokyo.webp"
            width="800"
            height="450"
            alt="Trains crossing a bridge at night in Tokyo"
          />
        )}
        {captions && !loaded && !failed && <span>Is this the last train?</span>}
        {failed && (
          <span role="alert">Can’t play this MP4. Try another browser.</span>
        )}
      </div>
      <div className="preview-controls">
        <button
          className="keycap transport"
          onClick={toggle}
          aria-label={playing ? 'Pause demo' : 'Play demo'}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <input
          type="range"
          aria-label="Seek demo"
          aria-valuetext={timeLabel(position)}
          max={duration}
          min={0}
          value={Math.floor(position)}
          style={rangeFill(position / duration)}
          onChange={(event) => startAt(event.target.valueAsNumber)}
        />
        <span>{timeLabel(duration)}</span>
        <button
          className="keycap"
          aria-label="Demo captions"
          aria-pressed={captions}
          onClick={() => setCaptions(!captions)}
        >
          <Captions />
        </button>
      </div>
      <div className="preview-people">
        {['You', 'Alex'].map((name) => (
          <div key={name}>
            <span>{name}</span>
            <progress
              value={position}
              max={duration}
              aria-label={name + ' playback'}
            />
            <time>{timeLabel(position)}</time>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ListeningPreview() {
  const { ref, visible } = useInView()
  return (
    <section className="public-width music-preview">
      <div
        className="album-preview"
        ref={ref}
        role="img"
        aria-label="Listening room preview with a spinning record and shared queue"
      >
        <VinylRecord
          playing={visible}
          art={visible ? '/low-tide.svg' : undefined}
        />
        <div className="sample-tracks">
          <strong>Shared queue</strong>
          {['Low Tide', 'Jetty', 'Underwater', 'Breakers'].map((title, i) => (
            <div key={title}>
              {i === 0 ? <AudioLines size={16} /> : <span>0{i + 1}</span>}
              {title}
              <time>{['3:48', '4:16', '2:52', '5:27'][i]}</time>
            </div>
          ))}
        </div>
      </div>
      <div>
        <h2>Listen to an album together.</h2>
        <p>
          Add tracks to the shared queue and match them with your local copies.
          Switch between the record and the album cover, or keep listening with
          the mini-player.
        </p>
      </div>
    </section>
  )
}
