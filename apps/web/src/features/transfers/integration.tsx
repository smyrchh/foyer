import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { can, type RoomSnapshot } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import type { Asset } from './catalog'
import { TransferManager } from './manager'
import { terminal } from './state'
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'

const Context = createContext<TransferManager | null>(null)
export function TransferProvider({
  room,
  self,
  socket,
  children,
}: {
  room: RoomSnapshot | null
  self?: string
  socket: RoomSocket | null
  children: ReactNode
}) {
  const [manager, setManager] = useState<TransferManager | null>(null)
  useEffect(() => {
    if (!room || !self) {
      setManager(null)
      return
    }
    const active = new TransferManager(room, self)
    setManager(active)
    active.start()
    return () => active.stop()
  }, [room?.roomId, self])
  useEffect(() => {
    if (
      manager &&
      room?.roomId === manager.room.roomId &&
      self === manager.self
    ) {
      manager.update(room)
      if (socket) manager.bind(socket)
    }
  }, [room, manager, socket, self])
  return (
    <Context.Provider
      value={
        manager?.room.roomId === room?.roomId && manager?.self === self
          ? manager
          : null
      }
    >
      {children}
    </Context.Provider>
  )
}
const empty = () => () => {}
export function useTransfers() {
  const m = useContext(Context)
  useSyncExternalStore(m?.subscribe ?? empty, m?.snapshot ?? (() => 0))
  return m
}

export function useLibraryTarget(
  kind: Asset['kind'],
  open: (file: File) => Promise<void> | void,
) {
  const manager = useContext(Context)
  const latest = useRef(open)
  latest.current = open
  useEffect(() => {
    if (!manager) return
    manager.catalog.local.set(kind, (file) => latest.current(file))
    return () => {
      manager.catalog.local.delete(kind)
    }
  }, [manager, kind])
}
export function useTransferAsset(asset: Asset | null) {
  const m = useContext(Context)
  const ref = useRef(asset)
  ref.current = asset
  useEffect(() => {
    if (m && asset)
      return m.catalog.register({
        ...asset,
        watch: asset.watch ? (task) => ref.current?.watch?.(task) : undefined,
        open: (file) =>
          ref.current?.key === asset.key ? ref.current.open(file) : undefined,
      })
  }, [m, asset?.key, asset?.file, asset?.title, !!asset?.watch])
}

export function MediaTransfer({
  asset,
  compact = false,
}: {
  asset: Asset
  compact?: boolean
}) {
  useTransferAsset(asset)
  const m = useTransfers()
  if (!m || m.issue || (asset.file && !can(m.room, m.self, 'offer')))
    return null
  const task = m.tasks.find(
    (t) =>
      !t.sending &&
      t.m.file.media?.key === asset.key &&
      (!terminal(t.status) || t.status === 'completed'),
  )
  const copy = asset.fingerprint && m.match(asset.fingerprint)
  const label = asset.file
    ? 'Share ' + asset.kind
    : task
      ? task.status === 'completed'
        ? 'Prepare ' + asset.kind
        : task.status === 'offered'
          ? 'Review offer'
          : task.status +
            ' · ' +
            Math.floor((100 * task.bytes) / task.m.file.size) +
            '%'
      : copy
        ? 'Use device copy'
        : 'Request ' + asset.kind
  if (!copy && !asset.file && !task && !m.catalog.owners(asset.key).length)
    return null
  return (
    <button
      type="button"
      className="media-transfer"
      title={label}
      aria-label={compact ? label + ' · ' + asset.title : label}
      onClick={() => m.open(asset.key)}
    >
      {asset.file ? (
        <ArrowUpFromLine size={15} />
      ) : (
        <ArrowDownToLine size={15} />
      )}
      {!compact && label}
    </button>
  )
}
