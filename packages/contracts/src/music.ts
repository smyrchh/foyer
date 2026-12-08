import { z } from 'zod'

const id = z.string().uuid()
const label = z.string().trim().max(255)
export const audioTrackSchema = z
  .object({
    title: label.min(1),
    artist: label,
    album: label,
    duration: z.number().finite().positive().max(86400),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type AudioTrack = z.infer<typeof audioTrackSchema>
export type QueueEntry = AudioTrack & { id: string }
export const musicSyncSchema = z.object({ roomId: id }).strict()
export const musicReadySchema = musicSyncSchema.extend({
  trackId: id,
  ready: z.boolean(),
})
export const musicActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('add'),
      tracks: z.array(audioTrackSchema).min(1).max(32),
    })
    .strict(),
  z.object({ type: z.literal('remove'), id }).strict(),
  z
    .object({
      type: z.literal('move'),
      id,
      index: z.number().int().min(0).max(99),
    })
    .strict(),
  z.object({ type: z.literal('select'), id }).strict(),
  z
    .object({
      type: z.literal('seek'),
      position: z.number().finite().nonnegative(),
    })
    .strict(),
  z
    .object({ type: z.literal('repeat'), mode: z.enum(['off', 'one', 'all']) })
    .strict(),
  ...(['play', 'pause', 'previous', 'next', 'ended', 'shuffle'] as const).map(
    (type) => z.object({ type: z.literal(type) }).strict(),
  ),
])
export type MusicAction = z.infer<typeof musicActionSchema>
export const musicCommandSchema = musicSyncSchema.extend({
  serverSessionId: id,
  revision: z.number().int().nonnegative(),
  action: musicActionSchema,
})
export type MusicCommand = z.infer<typeof musicCommandSchema>
export type MusicState = {
  roomId: string
  serverSessionId: string
  revision: number
  sequence: number
  queue: QueueEntry[]
  trackId: string | null
  playing: boolean
  position: number
  updatedAt: number
  repeat: 'off' | 'all' | 'one'
  ready: Record<string, boolean>
}
