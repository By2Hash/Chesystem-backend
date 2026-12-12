// ---------------------------------------------------------------------------
// Carga de variables de entorno (compatible con local y Cloudflare Workers).
// ---------------------------------------------------------------------------
import { config } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

try {
  config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true })
} catch {
  // En Cloudflare Workers no existe sistema de archivos local para .env
}

// Sin JWT_SECRET en desarrollo se usa una clave temporal, pero LA MISMA en
// todo el proceso (si cambiara en cada lectura, ningún token sería válido).
let devSecret = null

function cleanEnv(value) {
  if (typeof value !== 'string') return value
  return value.trim().replace(/^['"]|['"]$/g, '')
}

export const env = {
  get nodeEnv() {
    return cleanEnv(process.env.NODE_ENV) ?? 'production'
  },
  get isProd() {
    return this.nodeEnv === 'production'
  },
  get port() {
    return Number(process.env.PORT ?? 3001)
  },
  get databaseUrl() {
    return cleanEnv(process.env.DATABASE_URL)
  },
  get corsOrigins() {
    return (cleanEnv(process.env.CORS_ORIGIN) ?? 'http://localhost:5173,http://localhost:4173')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  },
  get jwtSecret() {
    const secret = cleanEnv(process.env.JWT_SECRET)
    if (secret && secret.length >= 32) return secret
    if (this.isProd) {
      throw new Error('Falta JWT_SECRET (mínimo 32 caracteres) en las variables de entorno.')
    }
    if (!devSecret) {
      devSecret = randomBytes(48).toString('hex')
      console.warn('[env] JWT_SECRET no está definido: se usa uno temporal de desarrollo.')
    }
    return devSecret
  },
  get jwtExpiresIn() {
    return cleanEnv(process.env.JWT_EXPIRES_IN) ?? '7d'
  },
}
