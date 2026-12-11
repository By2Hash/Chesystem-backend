// ---------------------------------------------------------------------------
// Límite de intentos (contra quien prueba contraseñas una tras otra).
//
// · En Cloudflare Workers usa el limitador nativo (binding `ratelimits` de
//   wrangler.jsonc). La clave es el CORREO que se intenta, no la IP: en un
//   local varias cajas comparten la misma IP, y Cloudflare desaconseja limitar
//   por IP. El conteo de Cloudflare es aproximado y por región: alcanza para
//   frenar a quien prueba contraseñas en masa.
// · En Node (desarrollo y tests) usa un contador en memoria equivalente.
// ---------------------------------------------------------------------------

const memory = new Map()

function memoryAllows(key, limit, periodMs) {
  const now = Date.now()
  const entry = memory.get(key)
  if (!entry || entry.reset <= now) {
    memory.set(key, { count: 1, reset: now + periodMs })
    return true
  }
  entry.count += 1
  return entry.count <= limit
}

/**
 * Middleware de Express: cuenta un intento para la clave y responde 429 si se
 * pasó del límite.
 *
 * @param {object} options
 * @param {string} options.binding  nombre del binding en wrangler.jsonc
 * @param {number} options.limit    intentos por ventana (en Node)
 * @param {number} options.periodMs ventana (en Workers la define wrangler.jsonc)
 * @param {(req) => string} options.keyOf  qué se cuenta (p. ej. el correo)
 * @param {string} options.message
 */
export function attemptsLimiter({ binding, limit, periodMs, keyOf, message }) {
  return async (req, res, next) => {
    const key = keyOf(req)
    if (!key) return next()

    let allowed = true
    const limiter = globalThis.__cfEnv?.[binding]
    if (limiter) {
      try {
        ;({ success: allowed } = await limiter.limit({ key }))
      } catch {
        allowed = true // si el limitador falla, no se bloquea el acceso
      }
    } else {
      allowed = memoryAllows(key, limit, periodMs)
    }

    if (allowed) return next()
    res.status(429).json({ error: { code: 'too_many_attempts', message } })
  }
}
