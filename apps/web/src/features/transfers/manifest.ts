import { z } from 'zod'
import {
  fileOfferSchema,
  sha256Schema,
  transferVersion,
} from '@foyer/contracts'
import { directory } from './disk'
import type { Checkpoint } from './integrity'
import { limits } from './limits'

const id = z.string().uuid()
export const manifestSchema = z
  .object({
    version: z.literal(transferVersion),
    key: id,
    room: id,
    self: id,
    peer: id,
    id,
    token: id,
    direction: z.enum(['send', 'receive']),
    file: fileOfferSchema,
    fingerprint: sha256Schema.optional(),
    pinned: z.boolean().optional(),
    retainDays: z.union([z.literal(2), z.literal(7), z.literal(30)]).optional(),
    duration: z.number().positive().optional(),
    received: z.number().positive().optional(),
    created: z.number().int().positive(),
    touched: z.number().int().positive(),
    phase: z.enum([
      'pending',
      'accepted',
      'paused',
      'completed',
      'cancelled',
      'rejected',
      'failed',
    ]),
  })
  .strict()
export type Manifest = z.infer<typeof manifestSchema>
const day = 86400000
export const storageLock = (self: string, room: string) =>
  'transfers:' + room + ':' + self
export const expired = (m: Manifest, now = Date.now()) =>
  !m.pinned &&
  now - m.touched >
    (m.phase === 'completed'
      ? (m.retainDays ?? 7)
      : m.phase === 'accepted' || m.phase === 'paused'
        ? 2
        : 1) *
      day

const openDB = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('afterhours-transfers', 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('files', { keyPath: 'key' })
      req.result.createObjectStore('blocks', { keyPath: ['key', 'index'] })
    }
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
async function transaction<T>(
  mode: IDBTransactionMode,
  apply: (files: IDBObjectStore, blocks: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await openDB()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(
        ['files', 'blocks'],
        mode,
        mode === 'readwrite' ? { durability: 'strict' } : undefined,
      )
      const request = apply(tx.objectStore('files'), tx.objectStore('blocks'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Checkpoint failed'))
    })
  } finally {
    db.close()
  }
}
const keys = (key: string) =>
  IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
export function checkpoint(m: Manifest, block?: Checkpoint) {
  m.touched = Date.now()
  const value = manifestSchema.parse(m)
  return transaction('readwrite', (files, blocks) => {
    if (block) blocks.put({ key: value.key, ...block })
    return files.put(value)
  })
}
export async function committed(m: Manifest): Promise<Checkpoint[]> {
  const entries = await transaction('readonly', (_, blocks) =>
    blocks.getAll(keys(m.key)),
  )
  return entries.filter(
    (e) =>
      Number.isSafeInteger(e.index) &&
      e.index >= 0 &&
      e.index < Math.ceil(m.file.size / m.file.blockSize) &&
      sha256Schema.safeParse(e.hash).success,
  )
}
export function invalidate(key: string, indices: number[]) {
  return transaction('readwrite', (_, blocks) => {
    for (const i of indices) blocks.delete([key, i])
    return blocks.count(keys(key))
  })
}
async function folder() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(
    directory,
    { create: true },
  )
}
export function holdFile(key: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    void navigator.locks
      .request('media:' + key, { mode: 'shared', signal }, async () => {
        signal.throwIfAborted()
        resolve()
        await new Promise<void>((release) =>
          signal.addEventListener('abort', () => release(), { once: true }),
        )
      })
      .catch(reject)
  })
}
export async function library(self: string) {
  const values = await transaction('readonly', (files) => files.getAll())
  return values
    .flatMap((v) => {
      const m = manifestSchema.safeParse(v).data
      return m?.self === self &&
        m.direction === 'receive' &&
        !['pending', 'rejected'].includes(m.phase)
        ? [m]
        : []
    })
    .sort((a, b) => b.touched - a.touched)
}
export async function touchCopy(m: Manifest) {
  await navigator.locks.request(
    storageLock(m.self, m.room),
    { ifAvailable: true },
    async (lock) => {
      if (!lock) return
      const current = manifestSchema.safeParse(
        await transaction('readonly', (files) => files.get(m.key)),
      ).data
      if (
        current?.self === m.self &&
        current.room === m.room &&
        current.phase === 'completed'
      )
        await checkpoint(current)
    },
  )
}
export async function removeManifest(m: Manifest) {
  return navigator.locks.request(
    'media:' + m.key,
    { ifAvailable: true },
    async (lock) => {
      if (!lock)
        throw new Error('File in use. Close playback or leave the room first.')
      if (m.direction === 'receive') {
        try {
          await (await folder()).removeEntry(m.key)
        } catch (err) {
          if (!(err instanceof DOMException && err.name === 'NotFoundError'))
            throw err
        }
      }
      await transaction('readwrite', (files, blocks) => {
        blocks.delete(keys(m.key))
        return files.delete(m.key)
      })
    },
  )
}
export async function storedFile(m: Manifest) {
  if (m.direction !== 'receive' || m.phase !== 'completed')
    throw new Error('File is incomplete')
  const blob = await (await (await folder()).getFileHandle(m.key)).getFile()
  if (blob.size !== m.file.size) throw new Error('Storage was cleared')
  return new File([blob], m.file.name, { type: 'application/octet-stream' })
}
export async function restore(self: string, room: string) {
  const all = await transaction('readonly', (files) => files.getAll())
  const retained = new Set<string>()
  const result: Manifest[] = []
  for (const value of all) {
    const m = manifestSchema.safeParse(value).data
    if (!m) continue
    retained.add(m.key)
    const local = m.self === self && m.room === room
    if (expired(m)) {
      // The current scope is already locked. Avoid collecting another tab's
      // open files, including a transfer just resumed after a long sleep.
      if (local) await removeManifest(m).catch(() => {})
      else
        await navigator.locks.request(
          storageLock(m.self, m.room),
          { ifAvailable: true },
          async (lock) => {
            if (!lock) return
            const current = manifestSchema.safeParse(
              await transaction('readonly', (files) => files.get(m.key)),
            ).data
            if (current && expired(current))
              await removeManifest(current).catch(() => {})
          },
        )
    } else if (local) result.push(m)
  }
  const dir = (await folder()) as FileSystemDirectoryHandle & {
    values: () => AsyncIterable<FileSystemHandle>
  }
  if (dir.values) {
    for await (const entry of dir.values()) {
      if (
        entry.kind !== 'file' ||
        retained.has(entry.name) ||
        !id.safeParse(entry.name.replace(/^probe-/, '')).success
      )
        continue
      const file = await (entry as FileSystemFileHandle)
        .getFile()
        .catch(() => null)
      if (
        file &&
        file.lastModified < Date.now() - day &&
        !(await transaction('readonly', (files) => files.count(entry.name)))
      ) {
        await dir.removeEntry(entry.name).catch(() => {})
      }
    }
  }
  return result.sort((a, b) => b.touched - a.touched).slice(0, limits.history)
}
export async function checkSpace(required: number) {
  const { usage, quota } = await navigator.storage.estimate()
  if (quota !== undefined && quota - (usage ?? 0) < required)
    throw new DOMException(
      'Not enough browser storage. Free space and retry.',
      'QuotaExceededError',
    )
}
