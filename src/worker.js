import { createServer } from 'node:http'
import { httpServerHandler } from 'cloudflare:node'

let handler

export default {
  async fetch(request, env, ctx) {
    try {
      if (env && typeof process !== 'undefined' && process.env) {
        for (const [key, value] of Object.entries(env)) {
          if (typeof value === 'string' && !process.env[key]) {
            process.env[key] = value
          }
        }
      }

      if (!handler) {
        const { createApp } = await import('./app.js')
        const server = createServer(createApp())
        server.listen(0)
        handler = httpServerHandler(server)
      }

      return await handler.fetch(request, env, ctx)
    } catch (err) {
      return new Response(
        JSON.stringify({
          error: err.message,
          stack: err.stack,
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    }
  },
}
