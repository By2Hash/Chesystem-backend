import { createServer } from 'node:http'
import { httpServerHandler } from 'cloudflare:node'

let handler

export default {
  async fetch(request, env, ctx) {
    try {
      if (env && typeof process !== 'undefined' && process.env) {
        for (const [key, value] of Object.entries(env)) {
          if (typeof value === 'string') {
            process.env[key] = value
          }
        }
      }

      const url = new URL(request.url)

      // Diagnóstico directo de Neon para ver el error real
      if (url.pathname === '/api/debug-db') {
        const raw = env?.DATABASE_URL || process.env?.DATABASE_URL || ''
        const { ping } = await import('./db.js')
        try {
          const result = await ping()
          return Response.json({
            ok: true,
            hasUrl: Boolean(raw),
            startsWith: raw.slice(0, 15),
            result,
          })
        } catch (dbErr) {
          return Response.json(
            {
              ok: false,
              hasUrl: Boolean(raw),
              startsWith: raw.slice(0, 15),
              errorName: dbErr?.name,
              errorMessage: dbErr?.message,
              errorCause: dbErr?.cause ? String(dbErr.cause) : null,
            },
            { status: 500 },
          )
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
