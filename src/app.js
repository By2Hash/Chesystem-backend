// ---------------------------------------------------------------------------
// Aplicación Express.
// Separada del arranque (`server.js`) para poder importarla en tests o en
// otros procesos sin abrir un puerto.
// ---------------------------------------------------------------------------
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'

import { env } from './env.js'
import apiRouter from './routes/index.js'
import notFound from './middleware/not-found.js'
import errorHandler from './middleware/error-handler.js'
import { SERVICE, VERSION } from './version.js'

export function createApp() {
  const app = express()

  // No anunciar el framework en las respuestas.
  app.disable('x-powered-by')

  // Detrás de Vercel (u otro proxy) la IP real viene en X-Forwarded-For. Hace
  // falta para que el límite de intentos de login cuente por persona.
  if (env.isProd || process.env.TRUST_PROXY) app.set('trust proxy', 1)

  // Cabeceras de seguridad. La API solo devuelve JSON, así que la CSP no
  // aporta nada acá y se desactiva para no ensuciar las respuestas.
  app.use(helmet({ contentSecurityPolicy: false }))

  // CORS: además de Vite (`:5173`) y la build de preview (`:4173`), se puede
  // sumar cualquier origen con CORS_ORIGIN en el .env (separado por comas).
  // En desarrollo también se acepta cualquier puerto de localhost, porque Vite
  // cambia de puerto si el anterior está ocupado.
  const isLocalDev = (origin) =>
    !env.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)

  app.use(
    cors({
      origin(origin, callback) {
        // Sin encabezado Origin: curl, health checks internos, apps nativas,
        // o el frontend servido desde el mismo dominio (Vercel).
        if (!origin || env.corsOrigins.includes(origin) || isLocalDev(origin)) {
          return callback(null, true)
        }
        // Se niega el encabezado CORS sin romper la petición.
        callback(null, false)
      },
      allowedHeaders: ['Content-Type', 'Authorization'],
    }),
  )

  // El inventario completo (miles de productos) viaja en un solo POST.
  app.use(express.json({ limit: '8mb' }))

  // Log simple en desarrollo, sin dependencias extra.
  if (!env.isProd) {
    app.use((req, res, next) => {
      const startedAt = performance.now()
      res.on('finish', () => {
        const ms = Math.round(performance.now() - startedAt)
        console.log(`[api] ${req.method} ${req.originalUrl} → ${res.statusCode} (${ms} ms)`)
      })
      next()
    })
  }

  app.get('/', (req, res) => {
    res.json({ service: SERVICE, version: VERSION, api: '/api' })
  })

  app.use('/api', apiRouter)

  app.use(notFound)
  app.use(errorHandler)

  return app
}
