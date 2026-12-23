import type { LocalMediaMetadata, RoomMediaMetadata } from '@foyer/contracts'

const CHUNK_BYTES = 64 * 1024

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () =>
      reject(reader.error ?? new Error('Could not read the selected file.'))
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result)
      else reject(new Error('Could not read the selected file.'))
    }
    reader.readAsArrayBuffer(blob)
  })
}

export function supportedVideoMime(
  file: File,
): LocalMediaMetadata['mimeType'] | null {
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (extension === 'mkv') return 'video/x-matroska'
  if (file.type === 'video/mp4' || file.type === 'video/webm') return file.type
  if (extension === 'mp4') return 'video/mp4'
  if (extension === 'webm') return 'video/webm'
  return null
}

export async function fingerprintFile(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle)
    throw new Error(
      'Secure file matching is unavailable. Open Foyer over HTTPS in an up-to-date browser.',
    )
  const first = new Uint8Array(await readBlob(file.slice(0, CHUNK_BYTES)))
  const last = new Uint8Array(
    await readBlob(file.slice(Math.max(0, file.size - CHUNK_BYTES), file.size)),
  )
  return fingerprintSamples(file.size, first, last)
}

export async function fingerprintSamples(
  length: number,
  first: Uint8Array,
  last: Uint8Array,
) {
  const size = new ArrayBuffer(8)
  new DataView(size).setBigUint64(0, BigInt(length))
  const sample = new Uint8Array(
    size.byteLength + first.byteLength + last.byteLength,
  )
  sample.set(new Uint8Array(size), 0)
  sample.set(first, size.byteLength)
  sample.set(last, size.byteLength + first.byteLength)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', sample)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export async function createFileMetadata(
  file: File,
  durationSeconds: number,
  mimeType: LocalMediaMetadata['mimeType'],
): Promise<LocalMediaMetadata> {
  if (file.size <= 0 || !Number.isSafeInteger(file.size))
    throw new Error('This video file is empty or too large to inspect safely.')
  if (file.name.length > 255)
    throw new Error('This video filename is too long to share with the room.')
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0)
    throw new Error('This file does not contain a readable video duration.')
  if (durationSeconds > 24 * 60 * 60)
    throw new Error('Videos longer than 24 hours are not supported.')
  return {
    filename: file.name,
    sizeBytes: file.size,
    mimeType,
    durationSeconds,
    fingerprint: await fingerprintFile(file),
  }
}

export function mediaMatches(
  local: LocalMediaMetadata,
  host: RoomMediaMetadata,
  durationToleranceSeconds = 0.5,
) {
  return !mismatchReason(local, host, durationToleranceSeconds)
}

export function mismatchReason(
  local: LocalMediaMetadata,
  host: RoomMediaMetadata,
  tolerance = 0.5,
) {
  if (local.sizeBytes !== host.sizeBytes) return 'File sizes differ.'
  if (local.mimeType !== host.mimeType) return 'Video formats differ.'
  if (local.fingerprint !== host.fingerprint)
    return 'The sampled file contents differ.'
  if (!(Math.abs(local.durationSeconds - host.durationSeconds) <= tolerance))
    return 'Video durations differ.'
  return ''
}
