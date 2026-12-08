import { randomUUID } from 'node:crypto'

// Each process starts with empty media stores and a new revision history.
export const serverSessionId = randomUUID()
