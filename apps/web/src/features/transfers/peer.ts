import type { SignalBody } from '@foyer/contracts'
import type { Signaling } from './signaling'

export type Route = 'unknown' | 'direct' | 'relayed'
// Never infer relay use from a configured server or a merely nominated pair.
export function selectedRoute(stats: RTCStatsReport): Route {
  let route: Route = 'unknown'
  stats.forEach((transport) => {
    if (transport.type !== 'transport' || !transport.selectedCandidatePairId)
      return
    const pair = stats.get(transport.selectedCandidatePairId)
    if (!pair || (pair.state && pair.state !== 'succeeded')) return
    const local = stats.get(pair.localCandidateId)?.candidateType
    const remote = stats.get(pair.remoteCandidateId)?.candidateType
    if (local === 'relay' || remote === 'relay') route = 'relayed'
    else if (local && remote) route = 'direct'
  })
  return route
}
type Callbacks = {
  open: () => void
  data: (data: unknown) => void
  route: (route: Route) => void
  lost: () => void
  low: () => void
}
export const channelLabel = 'afterhours-v1'

// Both ends negotiate stream 0. Only the smaller stable user ID can offer
// (including an ICE restart), so simultaneous sends cannot create glare.
export class Peer {
  private pc?: RTCPeerConnection
  channel?: RTCDataChannel
  route: Route = 'unknown'
  private attempt = ''
  private closed = false
  private pending = new Map<string, RTCIceCandidateInit[]>()
  private queue = Promise.resolve()
  private inspection = 0
  private statsTimer?: number
  private timeout?: number
  private disconnected?: number
  private restarting = false
  private retired = new Set<string>()
  private leader: boolean
  private queued = 0

  constructor(
    private signaling: Signaling,
    self: string,
    private id: string,
    private events: Callbacks,
    private lowWater: number,
  ) {
    this.leader = self < id
    this.arm()
    this.run(async () => {
      if (this.leader) await this.offer(false)
      else await this.send({ type: 'connect' })
    })
  }
  get authorized() {
    return this.signaling.has(this.id)
  }
  get open() {
    return this.channel?.readyState === 'open'
  }
  get maxSize() {
    return this.pc?.sctp?.maxMessageSize || 65536
  }
  private arm() {
    window.clearTimeout(this.timeout)
    this.timeout = window.setTimeout(this.fail, 18000)
  }
  private run(job: () => Promise<void>) {
    if (++this.queued > 64) return this.fail()
    this.queue = this.queue
      .then(() => {
        if (!this.closed) return job()
      })
      .catch(this.fail)
      .finally(() => {
        this.queued--
      })
  }
  private async send(body: SignalBody) {
    if (!this.closed && !(await this.signaling.send(this.id, body))) this.fail()
  }
  private async setup() {
    const config = await this.signaling.ice()
    if (this.closed) throw new Error('Closed')
    this.release()
    const pc = (this.pc = new RTCPeerConnection(config))
    const dc = (this.channel = pc.createDataChannel(channelLabel, {
      negotiated: true,
      id: 0,
      ordered: true,
    }))
    dc.binaryType = 'arraybuffer'
    dc.bufferedAmountLowThreshold = this.lowWater
    dc.onbufferedamountlow = this.events.low
    let notified = false
    const opened = () => {
      if (notified || dc !== this.channel || !this.open) return
      if (!this.authorized) return this.fail()
      notified = true
      window.clearTimeout(this.timeout)
      this.events.open()
      if (this.pc !== pc) return
      void this.inspect(pc)
      this.statsTimer = window.setInterval(() => void this.inspect(pc), 5000)
    }
    dc.onopen = opened
    dc.onmessage = (e) => {
      if (dc !== this.channel) return
      if (!this.authorized) return this.fail()
      // A negotiated channel can already be open when its first message
      // arrives. Install the accepted flows before dispatching that message.
      opened()
      if (dc === this.channel && notified) this.events.data(e.data)
    }
    dc.onclose = dc.onerror = this.fail
    pc.ondatachannel = (e) => e.channel.close()
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || this.closed || pc !== this.pc) return
      const {
        candidate: value,
        sdpMid,
        sdpMLineIndex,
        usernameFragment,
      } = candidate
      void this.send({
        type: 'ice',
        attempt: this.attempt,
        candidate: {
          candidate: value,
          sdpMid,
          sdpMLineIndex,
          usernameFragment,
        },
      })
    }
    pc.onconnectionstatechange = () => {
      window.clearTimeout(this.disconnected)
      if (pc !== this.pc) return
      if (pc.connectionState !== 'connected') this.resetRoute()
      switch (pc.connectionState) {
        case 'failed':
          this.restart()
          break
        case 'closed':
          this.fail()
          break
        case 'disconnected':
          this.disconnected = window.setTimeout(() => this.restart(), 2500)
          break
        case 'connected':
          if (this.open) {
            window.clearTimeout(this.timeout)
            this.restarting = false
            void this.inspect(pc)
          }
      }
    }
    return pc
  }
  private setRoute(route: Route) {
    if (this.route === route) return
    this.route = route
    this.events.route(route)
  }
  private resetRoute() {
    this.inspection++
    this.setRoute('unknown')
  }
  private async inspect(pc: RTCPeerConnection) {
    if (
      pc !== this.pc ||
      !this.open ||
      pc.connectionState !== 'connected' ||
      this.restarting
    )
      return
    const check = ++this.inspection
    let route: Route = 'unknown'
    try {
      route = selectedRoute(await pc.getStats())
    } catch {
      // Some browsers omit statistics. Never retain a stale route.
    }
    if (pc === this.pc && check === this.inspection) this.setRoute(route)
  }
  private restart() {
    if (this.closed || this.restarting) return
    this.resetRoute()
    this.restarting = true
    this.arm()
    this.run(() =>
      this.leader
        ? this.offer(true)
        : this.send({ type: 'restart', attempt: this.attempt }),
    )
  }
  private async offer(restart: boolean) {
    const pc = restart && this.pc ? this.pc : await this.setup()
    this.attempt = crypto.randomUUID()
    if (restart) pc.restartIce()
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: restart }))
    await this.send({
      type: 'sdp-offer',
      attempt: this.attempt,
      sdp: pc.localDescription!.sdp,
      restart,
    })
  }
  signal(body: SignalBody) {
    this.run(async () => {
      if ('attempt' in body && this.retired.has(body.attempt)) return
      if (
        body.type === 'restart' &&
        this.leader &&
        body.attempt === this.attempt
      )
        this.restart()
      if (body.type === 'connect' && this.leader && this.open) {
        // The other endpoint has discarded its connection.
        this.fail()
        return
      }
      if (body.type === 'ice') {
        if (
          body.attempt === this.attempt &&
          this.pc?.remoteDescription &&
          this.pc.signalingState === 'stable'
        ) {
          await this.pc.addIceCandidate(body.candidate)
        } else {
          if (this.leader && body.attempt !== this.attempt) return
          const list = this.pending.get(body.attempt) ?? []
          if (list.length >= 32 || this.pending.size >= 4) return
          list.push(body.candidate)
          this.pending.set(body.attempt, list)
        }
        return
      }
      if (
        body.type === 'sdp-offer' &&
        !this.leader &&
        body.attempt !== this.attempt
      ) {
        if (this.attempt) {
          if (this.retired.size >= 16) return this.fail()
          this.retired.add(this.attempt)
        }
        if (body.restart) this.resetRoute()
        const pc = body.restart && this.pc ? this.pc : await this.setup()
        this.attempt = body.attempt
        await pc.setRemoteDescription({ type: 'offer', sdp: body.sdp })
        await pc.setLocalDescription(await pc.createAnswer())
        await this.send({
          type: 'sdp-answer',
          attempt: this.attempt,
          sdp: pc.localDescription!.sdp,
          restart: body.restart,
        })
      } else if (
        body.type === 'sdp-answer' &&
        this.leader &&
        body.attempt === this.attempt &&
        this.pc?.signalingState === 'have-local-offer'
      ) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: body.sdp })
      } else return
      for (const c of this.pending.get(this.attempt) ?? [])
        await this.pc!.addIceCandidate(c)
      this.pending.clear()
      if (this.open && this.pc?.connectionState === 'connected') {
        this.restarting = false
        window.clearTimeout(this.timeout)
        void this.inspect(this.pc)
      }
    })
  }
  private fail = () => {
    if (this.closed) return
    this.close()
    this.events.lost()
  }
  private release() {
    window.clearInterval(this.statsTimer)
    this.resetRoute()
    window.clearTimeout(this.disconnected)
    if (this.channel) {
      const dc = this.channel
      dc.onmessage =
        dc.onopen =
        dc.onclose =
        dc.onerror =
        dc.onbufferedamountlow =
          null
      dc.close()
      this.channel = undefined
    }
    if (this.pc) {
      this.pc.onicecandidate =
        this.pc.onconnectionstatechange =
        this.pc.ondatachannel =
          null
      this.pc.close()
      this.pc = undefined
    }
  }
  close() {
    this.closed = true
    window.clearTimeout(this.timeout)
    this.pending.clear()
    this.retired.clear()
    this.release()
  }
}
