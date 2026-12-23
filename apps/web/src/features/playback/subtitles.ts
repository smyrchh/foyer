export const MAX_SUBTITLE_FILE_BYTES = 1_048_576
export const MAX_SUBTITLE_CUES = 20_000

export type SubtitleFormat = 'srt' | 'vtt'
export type SubtitleCue = {
  startSeconds: number
  endSeconds: number
  text: string
}

export class SubtitleFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SubtitleFileError'
  }
}

function readFileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () =>
      reject(
        reader.error ?? new Error('Could not read the selected subtitle file.'),
      )
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result)
      else reject(new Error('Could not read the selected subtitle file.'))
    }
    reader.readAsArrayBuffer(file)
  })
}

function timestampSeconds(value: string, format: SubtitleFormat): number {
  const match = value.trim().match(/^(?:(\d{2,}):)?(\d{2}):(\d{2})[,.](\d{3})$/)
  if (!match)
    throw new SubtitleFileError('A subtitle cue has an invalid timestamp.')
  const hours = Number(match[1] ?? 0)
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const milliseconds = Number(match[4])
  if (
    minutes > 59 ||
    seconds > 59 ||
    (format === 'srt' && match[1] === undefined) ||
    !Number.isSafeInteger(hours)
  ) {
    throw new SubtitleFileError('A subtitle cue has an invalid timestamp.')
  }
  return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000
}

function parseTimingLine(line: string, format: SubtitleFormat) {
  const match = line.match(/^(.+?)\s+-->\s+([^\s]+)(?:\s+.*)?$/)
  if (!match) return null
  const startSeconds = timestampSeconds(match[1], format)
  const endSeconds = timestampSeconds(match[2], format)
  if (endSeconds <= startSeconds)
    throw new SubtitleFileError('A subtitle cue must end after it starts.')
  return { startSeconds, endSeconds }
}

function validateCueOrder(cues: SubtitleCue[]) {
  let previousStart = -1
  for (const cue of cues) {
    if (cue.startSeconds < previousStart)
      throw new SubtitleFileError(
        'Subtitle cues must be ordered by start time.',
      )
    previousStart = cue.startSeconds
  }
  if (cues.length === 0)
    throw new SubtitleFileError('The subtitle file contains no cues.')
  if (cues.length > MAX_SUBTITLE_CUES)
    throw new SubtitleFileError(
      `Subtitle files may contain at most ${MAX_SUBTITLE_CUES.toLocaleString()} cues.`,
    )
}

function cueText(lines: string[]) {
  const text = lines.join('\n').trim()
  if (!text) throw new SubtitleFileError('A subtitle cue cannot be empty.')
  return text
}

export function parseSrt(text: string): SubtitleCue[] {
  const normalized = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!normalized) throw new SubtitleFileError('The subtitle file is empty.')
  const cues: SubtitleCue[] = []
  for (const block of normalized.split(/\n\s*\n+/)) {
    const lines = block.split('\n')
    const timingIndex = lines.findIndex((line) => line.includes('-->'))
    if (timingIndex < 0)
      throw new SubtitleFileError(
        'The SRT file contains a block without a cue timestamp.',
      )
    const timing = parseTimingLine(lines[timingIndex], 'srt')
    if (!timing)
      throw new SubtitleFileError('A subtitle cue has an invalid timestamp.')
    cues.push({ ...timing, text: cueText(lines.slice(timingIndex + 1)) })
    if (cues.length > MAX_SUBTITLE_CUES)
      throw new SubtitleFileError(
        `Subtitle files may contain at most ${MAX_SUBTITLE_CUES.toLocaleString()} cues.`,
      )
  }
  validateCueOrder(cues)
  return cues
}

export function parseVtt(text: string): SubtitleCue[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!normalized.trim())
    throw new SubtitleFileError('The subtitle file is empty.')
  const [header, ...content] = normalized.split(/\n\s*\n/)
  if (!/^WEBVTT(?:[ \t].*)?$/.test(header.trim()))
    throw new SubtitleFileError('The VTT file must start with a WEBVTT header.')
  const cues: SubtitleCue[] = []
  for (const block of content) {
    const lines = block.trim().split('\n')
    if (!lines[0]) continue
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue
    const timingIndex = lines.findIndex((line) => line.includes('-->'))
    if (timingIndex < 0) continue
    const timing = parseTimingLine(lines[timingIndex], 'vtt')
    if (!timing)
      throw new SubtitleFileError('A subtitle cue has an invalid timestamp.')
    cues.push({ ...timing, text: cueText(lines.slice(timingIndex + 1)) })
    if (cues.length > MAX_SUBTITLE_CUES)
      throw new SubtitleFileError(
        `Subtitle files may contain at most ${MAX_SUBTITLE_CUES.toLocaleString()} cues.`,
      )
  }
  validateCueOrder(cues)
  return cues
}

function vttTimestamp(seconds: number) {
  const safe = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(safe / 3_600_000)
  const minutes = Math.floor((safe % 3_600_000) / 60_000)
  const wholeSeconds = Math.floor((safe % 60_000) / 1000)
  const milliseconds = safe % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`
}

function escapeCueText(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function serializeWebVtt(cues: SubtitleCue[], offsetSeconds = 0) {
  if (
    !Number.isFinite(offsetSeconds) ||
    offsetSeconds < -10 ||
    offsetSeconds > 10
  )
    throw new SubtitleFileError(
      'Subtitle offset must be between -10 and +10 seconds.',
    )
  const shifted = cues.flatMap((cue) => {
    const startSeconds = cue.startSeconds + offsetSeconds
    const endSeconds = cue.endSeconds + offsetSeconds
    if (endSeconds <= 0) return []
    return [
      { startSeconds: Math.max(0, startSeconds), endSeconds, text: cue.text },
    ]
  })
  const body = shifted
    .map(
      (cue) =>
        `${vttTimestamp(cue.startSeconds)} --> ${vttTimestamp(cue.endSeconds)}\n${escapeCueText(cue.text)}`,
    )
    .join('\n\n')
  return `WEBVTT\n\n${body}${body ? '\n' : ''}`
}

export function subtitleFormat(filename: string): SubtitleFormat {
  const extension = filename.split('.').pop()?.toLowerCase()
  if (extension === 'srt' || extension === 'vtt') return extension
  throw new SubtitleFileError(
    'Unsupported subtitle format. Choose an SRT or WebVTT subtitle file.',
  )
}

export function inferSubtitleLanguage(filename: string): string | null {
  const match = filename.match(
    /(?:[._-])([a-z]{2,3}(?:-[a-z]{2})?)\.(?:srt|vtt)$/i,
  )
  return match?.[1]?.toLowerCase() ?? null
}

export async function prepareSubtitleFile(file: File) {
  if (file.size === 0)
    throw new SubtitleFileError('The subtitle file is empty.')
  if (file.size > MAX_SUBTITLE_FILE_BYTES)
    throw new SubtitleFileError('Subtitle files must be 1 MB or smaller.')
  if (file.name.length > 255)
    throw new SubtitleFileError('The subtitle filename is too long.')
  const format = subtitleFormat(file.name)
  let text: string
  let bytes: ArrayBuffer
  try {
    bytes = await readFileBytes(file)
  } catch {
    throw new SubtitleFileError(
      'Cannot read this subtitle file. Check access and select it again.',
    )
  }
  try {
    text = new TextDecoder('utf-8', { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/, '')
  } catch {
    throw new SubtitleFileError(
      'The subtitle file must contain valid UTF-8 text.',
    )
  }
  if (!text.trim()) throw new SubtitleFileError('The subtitle file is empty.')
  if (!globalThis.crypto?.subtle)
    throw new SubtitleFileError(
      'Secure subtitle matching is unavailable. Use HTTPS in an up-to-date browser.',
    )
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const cues = format === 'srt' ? parseSrt(text) : parseVtt(text)
  return {
    filename: file.name,
    format,
    language: inferSubtitleLanguage(file.name),
    sizeBytes: file.size,
    fingerprint,
    cues,
  }
}

type SubtitleIdentity = {
  format: SubtitleFormat
  sizeBytes: number
  fingerprint: string
}

export function subtitleMismatchReason(
  local: SubtitleIdentity,
  remote: SubtitleIdentity,
) {
  if (local.format !== remote.format) return 'Subtitle formats differ.'
  if (local.sizeBytes !== remote.sizeBytes) return 'Subtitle sizes differ.'
  if (local.fingerprint !== remote.fingerprint)
    return 'Subtitle contents differ.'
  return ''
}

export function subtitleMatches(
  local: SubtitleIdentity,
  remote: SubtitleIdentity,
) {
  return !subtitleMismatchReason(local, remote)
}

export function clampSubtitleOffset(offsetSeconds: number) {
  if (!Number.isFinite(offsetSeconds)) return 0
  return Math.round(Math.max(-10, Math.min(10, offsetSeconds)) * 4) / 4
}
