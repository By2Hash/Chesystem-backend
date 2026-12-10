// ---------------------------------------------------------------------------
// Entrada de la API en Vercel (función serverless).
// Vercel redirige /api/* acá (ver vercel.json) y Express resuelve la ruta.
// En local se usa backend/src/server.js, que levanta la misma app.
// ---------------------------------------------------------------------------
import { createApp } from '../backend/src/app.js'

export default createApp()
