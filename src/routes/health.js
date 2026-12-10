// ---------------------------------------------------------------------------
// GET /api/health → estado del servicio y de la base.
// Pensado para el indicador de conexión del frontend y para monitoreo:
// responde 200 si todo está bien y 503 si Postgres no contesta.
// ---------------------------------------------------------------------------
import { Router } from 'express'
import { query } from '../db.js'
import { SERVICE, VERSION } from '../version.js'

const router = Router()

router.get('/', async (req, res) => {
  const startedAt = performance.now()

  try {
    const { rows } = await query('select now() as ahora')
    res.json({
      ok: true,
      service: SERVICE,
      version: VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      db: {
        ok: true,
        latencyMs: Math.round(performance.now() - startedAt),
        serverTime: rows[0].ahora,
      },
    })
  } catch (error) {
    console.error('[api] La base no respondió al health check', error.message)
    res.status(503).json({
      ok: false,
      service: SERVICE,
      version: VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      db: { ok: false, latencyMs: Math.round(performance.now() - startedAt) },
    })
  }
})

export default router
