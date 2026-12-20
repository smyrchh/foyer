import type { MediaParticipantStatus } from '@afterhours/contracts'
export type LocalStatus =
  'waiting' | 'checking' | 'ready' | 'mismatch' | 'unsupported'
export function mediaStatusText(status: MediaParticipantStatus | LocalStatus) {
  switch (status) {
    case 'checking':
      return 'Checking file'
    case 'ready':
      return 'Ready'
    case 'mismatch':
      return 'File mismatch'
    case 'unsupported':
      return 'Unsupported media'
    default:
      return 'Waiting for file'
  }
}
