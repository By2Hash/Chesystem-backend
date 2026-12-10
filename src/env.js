// ---------------------------------------------------------------------------
// Carga de variables de entorno.
// Se resuelve la ruta absoluta para que funcione igual desde la raíz del
// repositorio (`npm run dev -w backend`) o desde `backend/`.
// ---------------------------------------------------------------------------
import { config } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true })

const origins = (process.env.CORS_ORIGIN ?? 'http://localhost:5173,http://localhost:4173')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

const isProd = process.env.NODE_ENV === 'production'

// Clave para firmar los tokens de sesión. En producción es obligatoria: sin
// ella cualquiera podría fabricar un token. En desarrollo se genera una al
// azar (las sesiones se pierden al reiniciar la API, y está bien).
let jwtSecret = process.env.JWT_SECRET
if (!jwtSecret || jwtSecret.length < 32) {
  if (isProd) {
    throw new Error('Falta JWT_SECRET (mínimo 32 caracteres) en las variables de entorno.')
  }
  jwtSecret = randomBytes(48).toString('hex')
  console.warn('[env] JWT_SECRET no está definido: se usa uno temporal de desarrollo.')
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProd,
  port: Number(process.env.PORT ?? 3001),
  databaseUrl: process.env.DATABASE_URL,
  corsOrigins: origins,
  jwtSecret,
  /** Duración de la sesión. Larga a propósito: la app trabaja sin conexión. */
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
}
