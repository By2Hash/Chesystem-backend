// ---------------------------------------------------------------------------
// Conexión a Postgres. Este archivo NUNCA debe importarse desde el frontend.
//
// Dos caminos, según la base:
//
//   · Neon (producción, Cloudflare Workers): @neondatabase/serverless.
//       - query()        → HTTP, una consulta suelta (rápido, sin sesión).
//       - pool.connect() → un Client REAL por WebSocket, para transacciones
//                          (begin / commit / rollback / for update). En Workers
//                          la conexión no puede sobrevivir al pedido: se abre
//                          acá y se cierra en release().
//
//   · Postgres común (desarrollo local, tests): el driver `pg` de siempre.
//
// Antes, pool.connect() devolvía un objeto que mandaba cada consulta por
// separado por HTTP: begin/commit/rollback no hacían nada y una venta que
// fallaba a mitad de camino quedaba guardada a medias.
// ---------------------------------------------------------------------------
import { neon, neonConfig, Client as NeonClient } from '@neondatabase/serverless'
import { env } from './env.js'

// En Workers y en Node 22+ existe WebSocket global (lo usa el Client de Neon).
if (typeof WebSocket !== 'undefined' && !neonConfig.webSocketConstructor) {
  neonConfig.webSocketConstructor = WebSocket
}

/** ¿La URL apunta a Neon? (si no, se usa `pg`). */
const isNeon = (url) => /\.neon\.(tech|build)\b/i.test(url ?? '')

function requireUrl() {
  const url = env.databaseUrl
  if (!url) throw new Error('DATABASE_URL no está configurada')
  return url
}

// ---- Postgres común (desarrollo y tests) -----------------------------------
// En Node se reutiliza un pool. Dentro de Workers (p. ej. `wrangler dev` contra
// un Postgres local) una conexión no puede pasar de un pedido a otro: se abre
// un Client por uso y se cierra al terminar.
const inWorkers = () => typeof globalThis.__cfEnv !== 'undefined'

let pgModule = null
async function loadPg() {
  if (!pgModule) pgModule = (await import('pg')).default
  return pgModule
}

let pgPool = null
async function getPgPool() {
  if (!pgPool) {
    const pg = await loadPg()
    pgPool = new pg.Pool({ connectionString: requireUrl(), max: 5 })
  }
  return pgPool
}

async function pgClientForRequest() {
  const pg = await loadPg()
  const client = new pg.Client({ connectionString: requireUrl() })
  await client.connect()
  let released = false
  return {
    query: (text, params) => client.query(text, params),
    release() {
      if (released) return
      released = true
      client.end().catch(() => {})
    },
  }
}

// ---- Neon por HTTP -----------------------------------------------------------
let httpSql = null
let httpUrl = null
function getHttpSql(url) {
  if (!httpSql || httpUrl !== url) {
    httpSql = neon(url, { fullResults: true })
    httpUrl = url
  }
  return httpSql
}

/**
 * Consulta suelta (sin transacción). Devuelve `{ rows, rowCount, ... }` como `pg`.
 * Varios comandos en un solo texto (p. ej. schema.sql) necesitan una sesión:
 * para eso, `pool.connect()`.
 */
export async function query(text, params = []) {
  const url = requireUrl()
  if (isNeon(url)) return getHttpSql(url).query(text, params)
  if (inWorkers()) {
    const client = await pgClientForRequest()
    try {
      return await client.query(text, params)
    } finally {
      client.release()
    }
  }
  return (await getPgPool()).query(text, params)
}

/**
 * Conexión con sesión propia, para transacciones. Siempre hay que llamar a
 * `release()` (en un finally).
 */
async function connect() {
  const url = requireUrl()
  if (!isNeon(url)) return inWorkers() ? pgClientForRequest() : (await getPgPool()).connect()

  const client = new NeonClient(url)
  await client.connect()
  let released = false
  return {
    query: (text, params) => client.query(text, params),
    release() {
      if (released) return
      released = true
      client.end().catch(() => {})
    },
  }
}

/** Interfaz tipo `pg.Pool` que usan las rutas. */
export const pool = {
  query: (text, params = []) => query(text, params),
  connect,
  end: () => close(),
}

/** Comprueba la conexión y devuelve la hora del servidor. */
export async function ping() {
  const { rows } = await query('select now() as ahora, version() as version')
  return rows[0]
}

/** Cierra las conexiones abiertas (solo aplica al pool de `pg`). */
export async function close() {
  if (pgPool) {
    const current = pgPool
    pgPool = null
    await current.end()
  }
}
