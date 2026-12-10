// ---------------------------------------------------------------------------
// Manejador central de errores.
// Express 5 captura solo las promesas rechazadas de los handlers async; lo que
// se lanza de forma sincrónica también termina acá.
// Nunca se filtra el stack ni el detalle interno en producción.
// ---------------------------------------------------------------------------
import { env } from '../env.js'

export default function errorHandler(error, req, res, next) {
  // Si la respuesta ya salió (por ejemplo, streaming), no se puede escribir otra.
  if (res.headersSent) return next(error)

  const status = error.status ?? error.statusCode ?? 500

  if (status >= 500) {
    console.error(`[api] ${req.method} ${req.originalUrl}`, error)
  }

  res.status(status).json({
    error: {
      code: status >= 500 ? 'internal_error' : (error.code ?? 'request_error'),
      message: status >= 500 && env.isProd ? 'Error interno del servidor' : error.message,
    },
  })
}

export default function errorHandler(err, req, res, next) {
  const status = err.status || 500
  res.status(status).json({
    error: {
      code: err.code || 'internal_error',
      message: err.message || 'Error interno del servidor',
      stack: err.stack,
    },
  })
}

