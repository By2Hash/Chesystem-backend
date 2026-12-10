import { httpServerHandler } from 'cloudflare:node'
import { createApp } from './app.js'

let handler

export default {
  async fetch(request, env, ctx) {
    if (!handler) {
      const app = createApp()
      handler = httpServerHandler(app)
    }
    return handler.fetch(request, env, ctx)
  },
}
