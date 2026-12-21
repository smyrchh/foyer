// The remuxer holds the named lock until it releases its playback URL.
export async function temporaryStorage(root: FileSystemDirectoryHandle) {
  let temp = 0
  const dir = root as FileSystemDirectoryHandle & {
    values(): AsyncIterable<FileSystemHandle>
  }
  if (dir.values)
    for await (const item of dir.values()) {
      if (
        item.kind !== 'file' ||
        !/^(?:foyer|afterhours)-remux-[\da-f-]{36}$/.test(item.name)
      )
        continue
      const file = await (item as FileSystemFileHandle).getFile()
      if (
        file.lastModified < Date.now() - 86400000 &&
        (await navigator.locks.request(
          item.name,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) return false
            await dir.removeEntry(item.name)
            return true
          },
        ))
      )
        continue
      temp += file.size
    }
  return temp
}
