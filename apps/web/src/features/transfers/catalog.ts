import type { MediaRef } from '@afterhours/contracts'
import type { Signaling } from './signaling'

export type Asset = MediaRef & {
  watch?: (t: import('./task').Task) => void
  fingerprint?: string
  duration?: number
  title: string
  file?: File
  open: (file: File) => Promise<void> | void
}
export type Request = { peer: string; media: MediaRef }
export class Catalog {
  local = new Map<MediaRef['kind'], (file: File) => void | Promise<void>>()
  assets = new Map<string, Asset>()
  requests: Request[] = []
  available = new Map<string, Set<string>>()
  private timer?: number
  constructor(
    private signal: Signaling,
    private changed: () => void,
  ) {}
  register(asset: Asset) {
    this.assets.set(asset.key, asset)
    this.refresh()
    return () => {
      if (this.assets.get(asset.key) === asset) {
        this.assets.delete(asset.key)
        this.refresh()
      }
    }
  }
  private refresh() {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.requests = this.requests.filter(
        (r) => this.assets.get(r.media.key)?.file,
      )
      for (const peer of this.available.keys()) this.publish(peer)
      this.changed()
    }, 150)
  }
  publish(peer: string) {
    if (!this.available.has(peer)) this.available.set(peer, new Set())
    const items = [...this.assets.values()]
      .filter((a) => a.file)
      .map(({ kind, key }) => ({ kind, key }))
    void this.signal.send(peer, { type: 'available', items })
  }
  forget(peer: string) {
    this.available.delete(peer)
    this.requests = this.requests.filter((r) => r.peer !== peer)
  }
  owners(key: string) {
    return [...this.available]
      .filter(([, keys]) => keys.has(key))
      .map(([peer]) => peer)
  }
  request(peer: string, media: MediaRef) {
    const item = this.assets.get(media.key)
    if (
      !item?.file ||
      item.kind !== media.kind ||
      this.requests.length >= 8 ||
      this.requests.some((r) => r.peer === peer && r.media.key === media.key)
    )
      return
    this.requests.push({ peer, media })
    this.changed()
  }
  dismiss(r: Request) {
    this.requests = this.requests.filter((other) => other !== r)
    this.changed()
  }
  stop() {
    window.clearTimeout(this.timer)
  }
}
