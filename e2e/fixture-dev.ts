import concurrently from 'concurrently'
import config from '../playwright.config.js'

if (Object.keys(process.env).some((name) => name.startsWith('E2E_')))
  throw new Error('Unset E2E overrides to run the disposable local fixture.')
const servers = config.webServer
if (!Array.isArray(servers))
  throw new Error('Missing local server configuration')
const { result } = concurrently(
  servers.map(({ command, env }, index) => ({
    name: ['fixture', 'socket', 'web'][index],
    command,
    env,
  })),
  { killOthersOn: ['success', 'failure'] },
)
await result.catch(() => {
  process.exitCode = 1
})
