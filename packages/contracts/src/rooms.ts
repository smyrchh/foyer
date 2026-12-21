import { z } from 'zod'
import type { RoomSnapshot } from './index.js'
export const rights = {
  play: 'Play and pause',
  seek: 'Seek',
  video: 'Select or replace video',
  removeVideo: 'Remove video',
  subtitles: 'Select subtitles',
  musicPlay: 'Play and pause music',
  musicSeek: 'Seek in music',
  add: 'Add tracks',
  remove: 'Remove tracks',
  move: 'Reorder tracks',
  skip: 'Change track',
  shuffle: 'Shuffle',
  repeat: 'Repeat',
  offer: 'Offer files',
  invite: 'Invite people',
  manage: 'Remove participants',
  settings: 'Rename and change buffering',
}
export type Right = keyof typeof rights
export const grantsSchema = z
  .array(z.enum(Object.keys(rights) as [Right, ...Right[]]))
  .max(Object.keys(rights).length)
export const collaborative: Right[] = ['offer', 'invite']
export const everyone: Right[] = [
  ...collaborative,
  'play',
  'seek',
  'video',
  'removeVideo',
  'subtitles',
  'musicPlay',
  'musicSeek',
  'add',
  'remove',
  'move',
  'skip',
  'shuffle',
  'repeat',
]
export const legacy: Right[] = [
  ...collaborative,
  'musicPlay',
  'musicSeek',
  'add',
  'remove',
  'move',
  'skip',
  'shuffle',
  'repeat',
]
export const nameSchema = z.string().trim().min(1).max(60)
export const policySchema = z.enum(['together', 'independent'])
export function can(room: RoomSnapshot, user: string, right: Right) {
  if (user === room.ownerId) return true
  if (
    user === room.hostUserId &&
    (!room.persistent || !['manage', 'settings', 'invite'].includes(right))
  )
    return true
  return (room.grants ?? legacy).includes(right)
}
const id = z.string().uuid()
export const settingsSchema = z
  .discriminatedUnion('action', [
    z.object({
      action: z.literal('update'),
      name: nameSchema,
      policy: policySchema,
      grants: grantsSchema.optional(),
    }),
    z.object({ action: z.enum(['removeMember', 'transfer']), target: id }),
    z.object({
      action: z.enum([
        'members',
        'invite',
        'rotate',
        'delete',
        'quit',
        'save',
        'unsave',
        'clearHistory',
      ]),
    }),
  ])
  .and(z.object({ roomId: id, version: z.number().int().nonnegative() }))
export const membersSchema = z
  .array(z.object({ userId: id, username: z.string().min(1).max(32) }))
  .max(100)
export type Members = z.infer<typeof membersSchema>
export type Settings = z.infer<typeof settingsSchema>
export const profileSchema = z.object({
  username: z.string().max(32).nullable(),
  rooms: z.array(
    z.object({
      roomId: id,
      name: nameSchema,
      saved: z.boolean(),
      persistent: z.boolean(),
      visited: z.string(),
      activity: z.string(),
    }),
  ),
})
export type Profile = z.infer<typeof profileSchema>
export const bufferReportSchema = z
  .object({
    roomId: id,
    mediaId: id,
    serverSessionId: id,
    revision: z.number().int().nonnegative(),
    waiting: z.boolean(),
  })
  .strict()
