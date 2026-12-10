// ---------------------------------------------------------------------------
// Conexión a Neon Postgres vía HTTP stateless (ideal para Cloudflare Workers).
// Este archivo NUNCA debe importarse desde el frontend: contiene credenciales.
// ---------------------------------------------------------------------------
import { neon } from '@neondatabase/serverless'
import { env } from './env.js'

if (!env.databaseUrl) {
  console.warn(
    '[db] Falta DATABASE_URL. Configurala en Variables and Secrets de Cloudflare.',
  )
}

function getSql() {
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL no está configurada')
  }
  return neon(env.databaseUrl, { fullResults: true })
}

/**
 * Ejecuta una consulta parametrizada devolviendo un objeto compatible con `pg`
 * (`{ rows, rowCount, ... }`).
 */
export async function query(text, params = []) {
  const sql = getSql()
  return await sql.query(text, params)
}

/**
 * Objeto `pool` de compatibilidad por si alguna ruta llama a `pool.query(...)`
 * o `pool.connect()`.
 */
export const pool = {
  query: (text, params = []) => query(text, params),
  async connect() {
    return {
      query: (text, params = []) => query(text, params),
      release() {},
    }
  },
  async end() {},
}

/** Comprueba la conexión y devuelve la hora del servidor. */
export async function ping() {
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL está vacía en process.env')
  }
  const { rows } = await query('select now() as ahora, version() as version')
  return rows[0]
}

/** Cierra el pool (no-op en modo HTTP stateless). */
export async function close() {}
