import { directory, type DiskJob } from './disk'
import {
  commitBlock,
  hashFile,
  inspectBlocks,
  type DiskHandle,
} from './integrity'
import type { Geometry } from './protocol'

const scope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}
let handle: DiskHandle | undefined
let file: Geometry
async function open(name: string) {
  const dir = await (
    await navigator.storage.getDirectory()
  ).getDirectoryHandle(directory, { create: true })
  const entry = (await dir.getFileHandle(name, {
    create: true,
  })) as FileSystemFileHandle & {
    createSyncAccessHandle: () => Promise<DiskHandle>
  }
  return entry.createSyncAccessHandle()
}
async function execute(job: DiskJob, progress: (bytes: number) => void) {
  switch (job.op) {
    case 'probe': {
      const key = 'probe-' + crypto.randomUUID()
      try {
        ;(await open(key)).close()
      } finally {
        const dir = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle(directory)
        await dir.removeEntry(key)
      }
      return
    }
    case 'hash':
      return hashFile(job.source, progress)
    case 'open':
      handle?.close()
      file = job.file
      handle = await open(job.key)
      if (handle.getSize() > file.size) handle.truncate(file.size)
      return
    case 'close':
      handle?.close()
      handle = undefined
      return
  }
  if (!handle) throw new Error('No storage handle')
  if (job.op === 'put')
    return commitBlock(
      handle,
      file,
      job.index,
      new Uint8Array(job.data),
      job.hash,
    )
  if (job.op === 'inspect')
    return inspectBlocks(handle, file, job.entries, job.final, progress)
  const length = job.end - job.start
  if (
    !Number.isSafeInteger(length) ||
    job.start < 0 ||
    job.end > file.size ||
    length <= 0 ||
    length > file.blockSize
  )
    throw new Error('Invalid read')
  const data = new Uint8Array(length)
  if (handle.read(data, { at: job.start }) !== length)
    throw new Error('Short read')
  return data.buffer
}
let queue = Promise.resolve()
self.onmessage = ({
  data: { job, id },
}: MessageEvent<{ job: DiskJob; id: number }>) => {
  const process = async () => {
    let last = 0
    try {
      const value = await execute(job, (progress) => {
        if (performance.now() - last < 150) return
        last = performance.now()
        scope.postMessage({ id, progress })
      })
      scope.postMessage(
        { id, value },
        value instanceof ArrayBuffer ? [value] : [],
      )
    } catch (e) {
      scope.postMessage({
        id,
        error:
          e instanceof DOMException && e.name === 'QuotaExceededError'
            ? 'Storage full. Free disk space and retry.'
            : job.op === 'hash'
              ? 'Cannot read the original. Select it again.'
              : 'Cannot access browser storage. Check free space and close duplicate tabs.',
      })
    }
  }
  // Read only committed ranges. A positional sync read can run between
  // digest awaits during the final scan without moving its read cursor.
  if (job.op === 'read') void process()
  else queue = queue.then(process)
}
