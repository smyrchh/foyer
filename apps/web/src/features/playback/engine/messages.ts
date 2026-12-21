import type { Recipe } from './plan'
export type Job = {
  file: File | import('./range-source').Remote
  recipe: Recipe
  position: number
}
export type Fragment =
  | { type: 'start'; offset: number }
  | { type: 'bytes'; data: ArrayBuffer }
  | { type: 'done' }
  | { type: 'error'; message: string }

export function startOffset(position: number, keyTime: number | undefined) {
  // The trim origin, not the requested playhead, is the MSE timestamp offset.
  return Math.max(0, Math.min(position, keyTime ?? 0))
}
