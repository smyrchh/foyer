import { maxFileBytes } from '@afterhours/contracts'
function limit(input: unknown, fallback: number, min: number, max: number) {
  const n = Number(input)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}
const env = import.meta.env
export const limits = {
  concurrent: limit(env.VITE_TRANSFER_CONCURRENCY, 4, 1, 6),
  size:
    limit(env.VITE_TRANSFER_MAX_MIB, 32768, 1, maxFileBytes / 1048576) *
    1048576,
  block:
    env.VITE_TRANSFER_BLOCK_KIB === '512'
      ? 524288
      : env.VITE_TRANSFER_BLOCK_KIB === '2048'
        ? 2097152
        : 1048576,
  frame: limit(env.VITE_TRANSFER_FRAME_KIB, 32, 4, 32) * 1024,
  high: limit(env.VITE_TRANSFER_BUFFER_KIB, 256, 128, 4096) * 1024,
  credits: limit(env.VITE_TRANSFER_WINDOW, 3, 1, 4),
  history: 32,
} as const
export const maxCredits = 4
export function retryDelay(attempt: number, random = Math.random) {
  return Math.min(16000, 500 * 2 ** attempt) * (0.8 + 0.4 * random())
}
