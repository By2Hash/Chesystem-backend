import { httpsServerHandler } from 'cloudflare:node'
import { createApp } from './app.js'

const app = createApp()

export default httpServerHandler(app)
