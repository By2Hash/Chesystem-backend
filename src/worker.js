import { httpServerHandler } from 'cloudflare:node'

let handler

export default {
  async fetch(request, env, ctx) {
    if (!handler) {
      const { createApp } = await import('./app.js')
      handler = httpServerHandler(createApp())
    }
    return handler.fetch(request, env, ctx)
  },
}
