// Test-only supervisor: never imported by the production server.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { localStun } from './stun.js'
const stun = localStun()
let child: ChildProcess
const start = () => {
  child = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/index.ts'],
    { stdio: 'inherit', env: process.env },
  )
}
start()
let restarting = false
const control = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/restart' || restarting) {
    res.writeHead(404).end()
    return
  }
  restarting = true
  try {
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.kill('SIGKILL')
    })
    start()
    for (let i = 0; i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      try {
        if ((await fetch('http://127.0.0.1:4311/health')).ok) {
          res.end('restarted')
          return
        }
      } catch {
        /* Starting */
      }
    }
    res.writeHead(503).end('restart timeout')
  } finally {
    restarting = false
  }
})
control.listen(4312, '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    child.kill('SIGTERM')
    control.close()
    stun.close()
    process.exit()
  })
