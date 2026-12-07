import express from 'express'

export function createApp() {
  const app = express()

  app.get('/health', (_request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.json({ status: 'ok', service: 'afterhours-server' })
  })

  return app
}
