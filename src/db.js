// ---------------------------------------------------------------------------
// Conexión a Neon Postgres (adaptado para Cloudflare Workers + Node.js).
// Este archivo NUNCA debe importarse desde el frontend: contiene credenciales.
// ---------------------------------------------------------------------------
import { Pool } from '@neondatabase/serverless'
import { env } from './env.js'

if (!env.databaseUrl) {
  console.warn(
    '[db] Falta DATABASE_URL. Configurala en .env (local) o en Variables and Secrets de Cloudflare.',
  )
}

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
})

pool.on('error', (error) => {
  console.error('[db] Error inesperado en el pool de conexiones', error)
})

/** Ejecuta una consulta parametrizada. */
export const query = (text, params) => pool.query(text, params)

/** Comprueba la conexión y devuelve la hora del servidor. */
export async function ping() {
  const { rows } = await query('select now() as ahora, version() as version')
  return rows[0]
}

/** Cierra el pool (útil para scripts de una sola ejecución y al apagar el server). */
export async function close() {
  await pool.end()
}
