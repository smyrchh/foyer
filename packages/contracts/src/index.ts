import type {
  LeaseGrant,
  TransferLease,
  TransferRoute,
  TransferPeer,
  TransferSignal,
  PrivateSignal,
  IceConfig,
} from './transfers.js'
export * from './transfers.js'
import type {
  MusicCommand,
  MusicState,
  musicReadySchema,
  musicSyncSchema,
} from './music.js'
export * from './music.js'
import { z } from 'zod'
export const roomIdSchema = z.string().uuid()
export const usernameSchema = z.string().trim().min(1).max(32)
export type RoomId = z.infer<typeof roomIdSchema>
export type Username = z.infer<typeof usernameSchema>

import {
  grantsSchema,
  nameSchema,
  policySchema,
  type Settings,
  type Members,
  type Profile,
  type bufferReportSchema,
} from './rooms.js'
import { fileOfferSchema } from './transfers.js'
export * from './rooms.js'
export const roomCreateSchema = z.object({
  username: usernameSchema,
  name: nameSchema.default('Foyer'),
  persistent: z.boolean().optional(),
  grants: grantsSchema.optional(),
})
export const roomJoinSchema = z.object({
  invite: roomIdSchema.optional(),
  roomId: roomIdSchema,
  username: usernameSchema,
})
export const roomLeaveSchema = z.object({ roomId: roomIdSchema })
export const roomSyncSchema = z.object({ roomId: roomIdSchema })
export const localMediaSchema = z.object({
  filename: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  mimeType: z.enum(['video/mp4', 'video/webm', 'video/x-matroska']),
  durationSeconds: z
    .number()
    .finite()
    .positive()
    .max(24 * 60 * 60),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
})
export const mediaSelectSchema = z.object({
  roomId: roomIdSchema,
  media: localMediaSchema,
  expectedMediaId: z.string().uuid().nullable().optional(),
})
export const mediaRemoveSchema = z.object({
  roomId: roomIdSchema,
  mediaId: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative(),
  serverSessionId: z.string().uuid(),
})
export const mediaReadySchema = z.object({
  roomId: roomIdSchema,
  mediaId: z.string().uuid(),
  status: z.enum(['waiting', 'checking', 'ready', 'mismatch', 'unsupported']),
})
export const playbackCommandSchema = z.discriminatedUnion('action', [
  z.object({
    roomId: roomIdSchema,
    mediaId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    serverSessionId: z.string().optional(),
    action: z.literal('play'),
    positionSeconds: z.number().finite().nonnegative(),
  }),
  z.object({
    roomId: roomIdSchema,
    mediaId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    serverSessionId: z.string().optional(),
    action: z.literal('pause'),
    positionSeconds: z.number().finite().nonnegative(),
  }),
  z.object({
    roomId: roomIdSchema,
    mediaId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    serverSessionId: z.string().optional(),
    action: z.literal('seek'),
    positionSeconds: z.number().finite().nonnegative(),
  }),
])
export const playbackSyncSchema = z.object({
  roomId: roomIdSchema,
  clientSentAt: z.number().finite(),
})
export const subtitleMetadataSchema = z
  .object({
    subtitleId: z.string().uuid(),
    filename: z.string().min(1).max(255),
    format: z.enum(['srt', 'vtt']),
    language: z.string().trim().min(2).max(35).nullable(),
    sizeBytes: z.number().int().positive().max(1_048_576),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
    revision: z.number().int().positive(),
  })
  .strict()
export const subtitleSelectSchema = z
  .object({
    roomId: roomIdSchema,
    mediaId: z.string().uuid(),
    subtitle: subtitleMetadataSchema.omit({ revision: true }).nullable(),
  })
  .strict()
export const subtitleReadySchema = z
  .object({
    roomId: roomIdSchema,
    subtitleId: z.string().uuid(),
    revision: z.number().int().positive(),
    status: z.enum(['checking', 'ready', 'mismatch', 'skipped', 'unsupported']),
  })
  .strict()
export type RoomCreateInput = z.input<typeof roomCreateSchema>
export type RoomJoinInput = z.infer<typeof roomJoinSchema>
export type LocalMediaMetadata = z.infer<typeof localMediaSchema>
export type MediaParticipantStatus = z.infer<typeof mediaReadySchema>['status']
export type PlaybackCommandInput = z.infer<typeof playbackCommandSchema>
export type SubtitleMetadata = z.infer<typeof subtitleMetadataSchema>
export type SubtitleStatus =
  'waiting' | 'checking' | 'ready' | 'mismatch' | 'skipped' | 'unsupported'
export type SubtitleState = {
  serverSessionId?: string
  roomId: RoomId
  mediaId: string | null
  subtitle: SubtitleMetadata | null
  participants: Array<{ userId: string; status: SubtitleStatus }>
  revision: number
}
export const roomSnapshotSchema = z
  .object({
    roomId: roomIdSchema,
    hostUserId: z.string().uuid(),
    persistent: z.boolean().optional(),
    ownerId: roomIdSchema.optional(),
    name: nameSchema.optional(),
    grants: grantsSchema.optional(),
    policy: policySchema.optional(),
    version: z.number().int().nonnegative().optional(),
    locked: z.boolean().optional(),
    history: z.array(localMediaSchema).max(20).optional(),
    files: z.array(fileOfferSchema).max(20).optional(),
    participants: z
      .array(
        z.object({
          userId: z.string().uuid(),
          username: usernameSchema,
          isHost: z.boolean(),
          online: z.boolean(),
        }),
      )
      .max(3),
    maxParticipants: z.literal(3),
    status: z.enum(['open', 'closed', 'expired']),
  })
  .refine(
    ({ participants }) =>
      new Set(participants.map((participant) => participant.userId)).size ===
      participants.length,
  )
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>
export type RoomAck =
  | { ok: true; room: RoomSnapshot }
  | { ok: false; error: { code: string; message: string } }
export type RoomMediaMetadata = LocalMediaMetadata & { mediaId: string }
export type MediaReadiness = { userId: string; status: MediaParticipantStatus }
export type MediaState = {
  serverSessionId?: string
  playbackRevision?: number
  roomId: RoomId
  media: RoomMediaMetadata | null
  participants: MediaReadiness[]
}
export type PlaybackState = {
  playbackRate?: number
  serverSessionId?: string
  roomId: RoomId
  mediaId: string | null
  positionSeconds: number
  buffering?: boolean
  isPlaying: boolean
  revision: number
  updatedAt: number
}
export type PlaybackSyncResponse = {
  roomId: RoomId
  clientSentAt: number
  serverTime: number
  serverReceivedAt?: number
  mediaState: MediaState
  playback: PlaybackState
  subtitleState: SubtitleState
}
export type FeatureAck<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string } }
export interface ClientToServerEvents {
  profile: (
    username: string | null,
    ack: (response: FeatureAck<Profile>) => void,
  ) => void
  'room:settings': (
    input: Settings,
    ack: (response: FeatureAck<{ invite?: string; members?: Members }>) => void,
  ) => void
  'playback:buffer': (input: z.infer<typeof bufferReportSchema>) => void
  'transfer:route': (input: TransferRoute) => void
  'transfer:lease': (
    input: TransferLease,
    ack: (result: FeatureAck<LeaseGrant>) => void,
  ) => void
  'transfer:ice': (
    input: TransferLease,
    ack: (result: FeatureAck<IceConfig>) => void,
  ) => void
  'transfer:signal': (
    input: TransferSignal,
    ack: (result: FeatureAck<null>) => void,
  ) => void
  'music:command': (
    input: MusicCommand,
    ack: (result: FeatureAck<null>) => void,
  ) => void
  'music:sync': (
    input: z.infer<typeof musicSyncSchema>,
    ack: (
      result: FeatureAck<{ state: MusicState; serverTime: number }>,
    ) => void,
  ) => void
  'music:ready': (
    input: z.infer<typeof musicReadySchema>,
    ack: (result: FeatureAck<null>) => void,
  ) => void
  'room:create': (
    input: RoomCreateInput,
    ack: (result: RoomAck) => void,
  ) => void
  'room:join': (input: RoomJoinInput, ack: (result: RoomAck) => void) => void
  'room:leave': (
    input: z.infer<typeof roomLeaveSchema>,
    ack: (result: RoomAck) => void,
  ) => void
  'room:sync': (
    input: z.infer<typeof roomSyncSchema>,
    ack: (result: RoomAck) => void,
  ) => void
  'media:select': (
    input: z.infer<typeof mediaSelectSchema>,
    ack: (
      result: FeatureAck<{ mediaState: MediaState; playback: PlaybackState }>,
    ) => void,
  ) => void
  'media:remove': (
    input: z.infer<typeof mediaRemoveSchema>,
    ack: (
      result: FeatureAck<{ mediaState: MediaState; playback: PlaybackState }>,
    ) => void,
  ) => void
  'media:ready': (
    input: z.infer<typeof mediaReadySchema>,
    ack: (result: FeatureAck<MediaState>) => void,
  ) => void
  'playback:command': (
    input: PlaybackCommandInput,
    ack: (result: FeatureAck<PlaybackState>) => void,
  ) => void
  'playback:sync': (input: z.infer<typeof playbackSyncSchema>) => void
  'subtitle:select': (
    input: z.infer<typeof subtitleSelectSchema>,
    ack: (result: FeatureAck<SubtitleState>) => void,
  ) => void
  'subtitle:ready': (
    input: z.infer<typeof subtitleReadySchema>,
    ack: (result: FeatureAck<SubtitleState>) => void,
  ) => void
}
export interface ServerToClientEvents {
  'transfer:signal': (message: PrivateSignal) => void
  'transfer:peer': (message: TransferPeer & { roomId: string }) => void
  'music:state': (state: MusicState) => void
  'room:created': (room: RoomSnapshot) => void
  'room:joined': (room: RoomSnapshot) => void
  'room:state': (room: RoomSnapshot) => void
  'room:presence': (room: RoomSnapshot) => void
  'room:error': (error: { code: string; message: string }) => void
  'media:state': (state: MediaState) => void
  'media:participant-ready': (readiness: {
    roomId: RoomId
    userId: string
    status: MediaParticipantStatus
  }) => void
  'playback:state': (state: PlaybackState) => void
  'playback:sync-response': (response: PlaybackSyncResponse) => void
  'subtitle:state': (state: SubtitleState) => void
}
