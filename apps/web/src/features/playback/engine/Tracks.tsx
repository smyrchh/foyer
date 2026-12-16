import type { LocalSource } from './prepare'

export default function Tracks({
  source,
  onSelect,
  busy,
  bufferedTo,
}: {
  source: LocalSource
  onSelect: (id: number) => void
  busy: boolean
  bufferedTo?: string
}) {
  const { info, mode, audioId } = source
  return (
    <div className="local-tracks">
      <span>
        {mode}
        {bufferedTo && source.attach && ' · Buffered to ' + bufferedTo}
      </span>
      {info.audio.length > 0 && (
        <label>
          Audio
          <select
            aria-label="Local audio track"
            disabled={busy || info.audio.length === 1}
            value={audioId}
            onChange={(event) => onSelect(Number(event.target.value))}
          >
            {info.audio.map((t, i) => (
              <option value={t.id} key={t.id}>
                {[
                  i + 1,
                  t.name,
                  t.language === 'und' ? '' : t.language,
                  t.codec.toUpperCase(),
                  t.channels + ' ch',
                  t.sampleRate / 1000 + ' kHz',
                  t.default ? 'Default' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}
