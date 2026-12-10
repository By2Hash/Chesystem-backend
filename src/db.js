// ---------------------------------------------------------------------------
// Conexión a Neon Postgres.
// Este archivo NUNCA debe importarse desde el frontend: contiene credenciales.
// ---------------------------------------------------------------------------
import pg from 'pg'
import { env } from './env.js'

const { Pool } = pg

if (!env.databaseUrl) {
  console.warn(
    '[db] Falta DATABASE_URL. Copiá backend/.env.example a backend/.env y pegá tu connection string de Neon.',
  )
}

/**
 * Neon siempre pide TLS, pero `sslmode=require` en la URL hace que `pg` emita
 * un aviso de deprecación. Se quita el parámetro y el TLS se configura abajo,
 * que es exactamente lo mismo que ya venía haciendo.
 */
function stripSslMode(raw) {
  if (!raw) return raw
  try {
    const url = new URL(raw)
    url.searchParams.delete('sslmode')
    return url.toString()
  } catch {
    return raw
  }
}

const wantsTls = Boolean(env.databaseUrl?.includes('sslmode=require'))

export const pool = new Pool({
  connectionString: stripSslMode(env.databaseUrl),
  // Neon exige TLS. `rejectUnauthorized: false` evita problemas con el CA de Neon.
  ssl: wantsTls ? { rejectUnauthorized: false } : undefined,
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
