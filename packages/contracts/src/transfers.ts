import { z } from 'zod'

export const transferVersion = 1
export const maxFileBytes = 64 * 1024 ** 3
export const leaseMs = 20_000
const id = z.string().uuid()
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
export const mediaRefSchema = z
  .object({
    kind: z.enum(['video', 'audio', 'subtitle']),
    key: id,
  })
  .strict()
export const fileOfferSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .refine(
        (name) =>
          !/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name) && !/^[. ]|[. ]$/.test(name),
      ),
    size: z.number().int().positive().max(maxFileBytes),
    hash: sha256Schema,
    blockSize: z.union([
      z.literal(524288),
      z.literal(1048576),
      z.literal(2097152),
    ]),
    media: mediaRefSchema.optional(),
  })
  .strict()
const attempt = { attempt: id }
const transfer = { transferId: id, token: id }
const dataDescription = z
  .string()
  .min(1)
  .max(16384)
  .refine((sdp) => {
    const media = sdp.split(/[\r\n]+/).filter((line) => line.startsWith('m='))
    return media.length === 1 && media[0].startsWith('m=application ')
  })
export const signalBodySchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('available'),
      items: z.array(mediaRefSchema).max(102),
    })
    .strict(),
  z.object({ type: z.literal('request'), media: mediaRefSchema }).strict(),
  z
    .object({ type: z.literal('offer'), ...transfer, file: fileOfferSchema })
    .strict(),
  z
    .object({
      type: z.enum([
        'accept',
        'reject',
        'pause',
        'resume',
        'cancel',
        'finished',
        'unavailable',
      ]),
      ...transfer,
    })
    .strict(),
  z.object({ type: z.literal('connect') }).strict(),
  z.object({ type: z.literal('restart'), ...attempt }).strict(),
  z
    .object({
      type: z.enum(['sdp-offer', 'sdp-answer']),
      ...attempt,
      sdp: dataDescription,
      restart: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('ice'),
      ...attempt,
      candidate: z
        .object({
          candidate: z.string().max(1024),
          sdpMid: z.string().max(64).nullable(),
          sdpMLineIndex: z.number().int().min(0).max(32).nullable(),
          usernameFragment: z.string().max(256).nullable().optional(),
        })
        .strict(),
    })
    .strict(),
])
export const transferLeaseSchema = z
  .object({ roomId: id, session: id })
  .strict()
// Optional, best-effort diagnostics. Keep them out of the peer protocol.
export const transferRouteSchema = transferLeaseSchema.extend({
  transferId: id,
  token: id,
  route: z.enum(['direct', 'relayed', 'unknown']),
})
export type TransferRoute = z.infer<typeof transferRouteSchema>
export const transferSignalSchema = transferLeaseSchema.extend({
  version: z.literal(transferVersion),
  to: id,
  target: id,
  sequence: z.number().int().positive().safe(),
  body: signalBodySchema,
})
export const privateSignalSchema = transferSignalSchema.extend({ from: id })
export type FileOffer = z.infer<typeof fileOfferSchema>
export type MediaRef = z.infer<typeof mediaRefSchema>
export type SignalBody = z.infer<typeof signalBodySchema>
export type TransferSignal = z.infer<typeof transferSignalSchema>
export type PrivateSignal = z.infer<typeof privateSignalSchema>
export type TransferLease = z.infer<typeof transferLeaseSchema>
export type TransferPeer = {
  userId: string
  session: string
  remainingMs: number
}
export type LeaseGrant = { remainingMs: number; peers: TransferPeer[] }
export type IceConfig = {
  iceServers: { urls: string[]; username?: string; credential?: string }[]
  iceTransportPolicy: 'relay' | 'all'
}
