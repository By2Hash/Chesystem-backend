// ---------------------------------------------------------------------------
// Entrada de la API en Cloudflare Workers.
//
// Corre la misma app de Express que se usa en local (src/server.js) a través
// del adaptador `cloudflare:node`. Las variables y secretos de Cloudflare se
// copian a process.env para que env.js los lea igual que en Node, y los
// bindings (como el limitador de intentos) quedan en globalThis.__cfEnv.
// ---------------------------------------------------------------------------
import { createServer } from 'node:http'
import { httpServerHandler } from 'cloudflare:node'

let handler

export default {
  async fetch(request, env, ctx) {
    try {
      globalThis.__cfEnv = env
      if (env && typeof process !== 'undefined' && process.env) {
        for (const [key, value] of Object.entries(env)) {
          if (typeof value === 'string') process.env[key] = value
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
      // El detalle queda en los logs de Cloudflare; al navegador, nunca.
      console.error('[worker]', err)
      return Response.json(
        { error: { code: 'internal_error', message: 'Error interno del servidor' } },
        { status: 500 },
      )
    }
  },
}
