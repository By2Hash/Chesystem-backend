// ---------------------------------------------------------------------------
// Arranque del servidor HTTP.
// Uso:  npm run dev -w backend   (recarga automática)
//       npm run start -w backend (una sola ejecución)
// ---------------------------------------------------------------------------
import { createServer } from 'node:http'
import { createApp } from './app.js'
import { env } from './env.js'
import { close } from './db.js'

const server = createServer(createApp())

server.listen(env.port, () => {
  console.log(`[api] CheSystem escuchando en http://localhost:${env.port}`)
  console.log(`[api] Entorno: ${env.nodeEnv}`)
  console.log(`[api] Estado:  http://localhost:${env.port}/api/health`)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[api] El puerto ${env.port} ya está en uso. Cambiá PORT en backend/.env.`)
  } else {
    console.error('[api] No se pudo iniciar el servidor', error)
  }
  process.exitCode = 1
})

/** Cierra ordenadamente: primero deja de aceptar requests, después el pool. */
async function shutdown(signal) {
  console.log(`\n[api] ${signal} recibido, cerrando…`)

  const forceExit = setTimeout(() => {
    console.error('[api] Cierre forzado: quedaron conexiones abiertas')
    process.exit(1)
  }, 8_000)
  forceExit.unref()

  server.close(async () => {
    try {
      await close()
    } catch (error) {
      console.error('[api] Error al cerrar el pool', error)
    }
    console.log('[api] Listo, hasta luego')
    process.exit(0)
  })
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal))
}
