import {
  leaseMs,
  privateSignalSchema,
  transferVersion,
  type SignalBody,
  type TransferPeer,
  type TransferRoute,
  type IceConfig,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'

type Events = {
  change: (peer: string, online: boolean) => void
  rejoined: (peer: string) => void
  signal: (peer: string, body: SignalBody) => void
  expired: () => void
}

// The Supabase identity survives socket replacement. Session IDs survive a
// socket reconnect, but change on a new document, including page refresh.
export class Signaling {
  private socket?: RoomSocket
  private session = ''
  private peers = new Map<
    string,
    { session: string; last: number; until: number }
  >()
  private sequence = 0
  private until = 0
  private next = 0
  private renewing = false
  private publishing = false
  private clock?: number
  private events: Events
  constructor(
    private roomId: string,
    private userId: string,
    events: Events,
  ) {
    this.events = events
  }
  get lease() {
    return { roomId: this.roomId, session: this.session }
  }
  has(id: string) {
    return (
      Date.now() < this.until && Date.now() < (this.peers.get(id)?.until ?? 0)
    )
  }
  private add = (peer: TransferPeer, now: number) => {
    const until = Math.min(this.until, now + peer.remainingMs)
    const known = this.peers.get(peer.userId)
    if (known?.session === peer.session) {
      known.until = until
      if (this.publishing) this.events.rejoined(peer.userId)
      return
    }
    if (known) this.drop(peer.userId)
    this.peers.set(peer.userId, { session: peer.session, last: 0, until })
    this.events.change(peer.userId, true)
  }
  drop(id: string) {
    if (this.peers.delete(id)) this.events.change(id, false)
  }
  private arrived = (peer: TransferPeer & { roomId: string }) => {
    if (peer.roomId === this.roomId && this.until > Date.now())
      this.add(peer, Date.now())
  }
  private receive = (raw: unknown) => {
    const m = privateSignalSchema.safeParse(raw).data
    if (
      !m ||
      m.to !== this.userId ||
      m.roomId !== this.roomId ||
      m.target !== this.session ||
      !this.has(m.from)
    )
      return
    const p = this.peers.get(m.from)!
    if (m.session !== p.session || m.sequence <= p.last) return
    p.last = m.sequence
    this.events.signal(m.from, m.body)
  }
  private tick = () => {
    const now = Date.now()
    if (this.until && now >= this.until) {
      this.until = 0
      this.events.expired()
    }
    for (const [id, p] of this.peers) if (now >= p.until) this.drop(id)
    const socket = this.socket
    if (!socket?.connected || this.renewing || this.next > now) return
    this.renewing = true
    this.next = now + 7000
    const connection = socket.id
    socket.timeout(5000).emit('transfer:lease', this.lease, (err, result) => {
      if (socket !== this.socket || socket.id !== connection) return
      this.renewing = false
      if (err || !result.ok) {
        this.next = now + 3000
        return
      }
      this.until = now + Math.min(leaseMs, result.value.remainingMs)
      for (const p of result.value.peers) this.add(p, now)
      this.publishing = false
    })
  }
  private rejoin = () => {
    this.publishing = true
    this.renewing = false
    this.next = 0
    this.tick()
  }
  bind(socket?: RoomSocket) {
    this.socket
      ?.off('room:joined', this.rejoin)
      .off('transfer:signal', this.receive)
      .off('transfer:peer', this.arrived)
    this.socket = socket
    window.clearInterval(this.clock)
    if (!socket) return
    this.session ||= crypto.randomUUID()
    socket
      .on('room:joined', this.rejoin)
      .on('transfer:signal', this.receive)
      .on('transfer:peer', this.arrived)
    this.clock = window.setInterval(this.tick, 1000)
    this.rejoin()
  }
  reportCompletion(
    transferId: string,
    token: string,
    route: TransferRoute['route'],
  ) {
    if (this.socket?.connected)
      this.socket.volatile.emit('transfer:route', {
        ...this.lease,
        transferId,
        token,
        route,
      })
  }
  async send(id: string, body: SignalBody): Promise<boolean> {
    const socket = this.socket
    if (!socket?.connected || !this.has(id)) return false
    const target = this.peers.get(id)!.session
    try {
      const result = await socket.timeout(6000).emitWithAck('transfer:signal', {
        ...this.lease,
        version: transferVersion,
        to: id,
        target,
        sequence: ++this.sequence,
        body,
      })
      return result.ok
    } catch {
      return false
    }
  }
  async ice(): Promise<IceConfig> {
    if (!this.socket?.connected) throw new Error('Offline')
    const reply = await this.socket
      .timeout(6000)
      .emitWithAck('transfer:ice', this.lease)
    if (!reply.ok) throw new Error('No ICE configuration')
    return reply.value
  }
}
