// ---------------------------------------------------------------------------
// Sincronización en las dos direcciones.
//
//   POST /api/sync/push  → el dispositivo sube su cola de operaciones
//   GET  /api/sync/pull  → el dispositivo baja lo que cambió desde su cursor
//
// PUSH: cada operación lleva el id que le dio el dispositivo. Se registra en
// la tabla `sincronizacion` dentro de la MISMA transacción que la aplica, así
// que reenviar una operación (porque se cortó la red) nunca la duplica.
//
// PULL: cada tabla tiene la columna `actualizado`. El cursor que se devuelve
// es la hora del servidor menos un margen, para no perder filas de
// transacciones que todavía no habían confirmado. Bajar una fila dos veces no
// hace daño: el dispositivo la reemplaza.
// ---------------------------------------------------------------------------
import { Router } from 'express'

import { pool, query } from '../db.js'
import { toClient } from '../lib/convert.js'
import { badRequest, can, isGlobal } from '../lib/roles.js'
import { requireAuth } from '../middleware/auth.js'
import { handlerFor } from '../sync/operations.js'

const router = Router()
router.use(requireAuth)

const MAX_OPS = 200
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Errores que significan "esta operación no se puede aplicar" (no "reintentá"). */
function isPermanent(error) {
  if (error?.status && error.status < 500) return true
  // 22xxx: dato inválido · 23xxx: viola una restricción (FK, unique, check)
  return typeof error?.code === 'string' && /^2[23]/.test(error.code)
}

function friendly(error) {
  if (error?.status && error.status < 500) return error.message
  if (error?.code === '23505') return 'Ya existe un registro con ese dato (por ejemplo, el mismo código de barras).'
  if (error?.code === '23503') return 'Hace referencia a algo que no existe en el servidor.'
  if (error?.code === '23514') return 'Un valor no cumple las reglas (por ejemplo, un monto negativo).'
  return 'Dato inválido.'
}

/**
 * Quién hizo la operación. Si la cola de un dispositivo se sube durante el
 * turno de otra persona, la operación se atribuye a su autor real siempre que
 * esté activo y sea de la misma sucursal (o quien sube sea el dueño).
 * Si no, se atribuye a quien sube.
 */
async function resolveActor(req, idUsuario, cache) {
  if (!idUsuario || idUsuario === req.user.id || !UUID_RE.test(idUsuario)) return req.user
  if (!cache.has(idUsuario)) {
    const { rows } = await query('select * from usuarios where id_usuario = $1', [idUsuario])
    const row = rows[0]
    const sameScope =
      row && row.activo &&
      (isGlobal(req.user.rol) || (row.id_sucursal_defecto && row.id_sucursal_defecto === req.user.idSucursal))
    cache.set(
      idUsuario,
      sameScope
        ? { id: row.id_usuario, nombre: row.nombre, email: row.email, rol: row.rol, idSucursal: row.id_sucursal_defecto ?? null }
        : req.user,
    )
  }
  return cache.get(idUsuario)
}

router.post('/push', async (req, res) => {
  const actors = new Map()
  const operaciones = req.body?.operaciones
  if (!Array.isArray(operaciones)) throw badRequest('"operaciones" tiene que ser una lista.')
  if (operaciones.length > MAX_OPS) throw badRequest(`Máximo ${MAX_OPS} operaciones por envío.`)

  const resultados = []
  // Una sola conexión para todo el envío (en Workers, abrir una por
  // operación sería lento y gastaría subpedidos); cada operación igual va en
  // su propia transacción.
  const client = await pool.connect()
  try {
    for (const op of operaciones) {
      const id = String(op?.idSincronizacion ?? '')
      if (!UUID_RE.test(id)) {
        resultados.push({ id, estado: 'rechazada', error: 'Operación sin id válido.' })
        continue
      }

      // ¿Ya se procesó? (reintento después de un corte)
      const { rows: seen } = await client.query(
        'select sincronizado, error from sincronizacion where id_sincronizacion = $1',
        [id],
      )
      if (seen[0]) {
        resultados.push(
          seen[0].sincronizado
            ? { id, estado: 'duplicada' }
            : { id, estado: 'rechazada', error: seen[0].error },
        )
        continue
      }

      const handler = handlerFor(op.entidad, op.operacion)
      if (!handler) {
        const error = `Operación desconocida: ${op.entidad}/${op.operacion}`
        await record(client, op, id, req.user.id, false, error)
        resultados.push({ id, estado: 'rechazada', error })
        continue
      }

      const actor = await resolveActor(req, op.idUsuario, actors)
      await client.query('begin')
      try {
        await handler(client, actor, op.payload ?? {})
        await record(client, op, id, actor.id, true, null)
        await client.query('commit')
        resultados.push({ id, estado: 'ok' })
      } catch (error) {
        await client.query('rollback')
        if (!isPermanent(error)) throw error
        const message = friendly(error)
        await record(client, op, id, actor.id, false, message)
        resultados.push({ id, estado: 'rechazada', error: message })
      }
    }
  } finally {
    client.release()
  }

  res.json({ resultados })
})

async function record(client, op, id, idUsuario, ok, error) {
  // La importación masiva puede pesar varios MB: no se guarda el detalle.
  const payload = op.operacion === 'import' ? { lote: true } : (op.payload ?? null)
  await client.query(
    `insert into sincronizacion
       (id_sincronizacion, entidad, operacion, id_entidad, payload, sincronizado,
        fecha_sincronizacion, id_usuario, error)
     values ($1, $2, $3, $4, $5, $6, now(), $7, $8)
     on conflict (id_sincronizacion) do nothing`,
    [
      id,
      String(op.entidad ?? '?').slice(0, 40),
      String(op.operacion ?? '?').slice(0, 20),
      String(op.idEntidad ?? '').slice(0, 200),
      JSON.stringify(payload),
      ok,
      idUsuario,
      error,
    ],
  )
}

// ---------------------------------------------------------------------------
// PULL
// ---------------------------------------------------------------------------

/** Margen de seguridad del cursor. */
const CURSOR_MARGIN = "interval '2 minutes'"

/** Ventana del primer pull (dispositivo nuevo): historial reciente. */
const INITIAL_DAYS_GLOBAL = 120
const INITIAL_DAYS_BRANCH = 45

router.get('/pull', async (req, res) => {
  const user = req.user
  const global = isGlobal(user.rol)
  const raw = req.query.desde
  let desde = null
  if (raw) {
    const date = new Date(String(raw))
    if (Number.isNaN(date.getTime())) throw badRequest('"desde" no es una fecha válida.')
    desde = date.toISOString()
  }

  const { rows: clock } = await query(`select (clock_timestamp() - ${CURSOR_MARGIN}) as cursor`)
  const cursor = clock[0].cursor

  const days = global ? INITIAL_DAYS_GLOBAL : INITIAL_DAYS_BRANCH
  // Si es el primer pull, se limita el historial; si no, solo lo nuevo.
  const since = desde ?? new Date(Date.now() - days * 86_400_000).toISOString()
  const changed = desde ? 'actualizado > $1' : 'true'
  const recent = (column) => (desde ? 'actualizado > $1' : `${column} >= $1`)
  const params = [since]

  // Filtro de sucursal para los roles que trabajan en una sola.
  const branchParam = global ? null : user.idSucursal
  const own = (column) => (global ? 'true' : `${column} = $2::uuid`)
  const scoped = global ? params : [since, branchParam]

  const run = async (sql, values) => (await query(sql, values)).rows

  const [sucursales, categorias, productos, inventarios] = await Promise.all([
    run(`select * from sucursales where ${changed}`, desde ? params : []),
    run(`select * from categorias where ${changed}`, desde ? params : []),
    run(`select * from productos where ${changed}`, desde ? params : []),
    run(`select * from inventarios where ${changed}`, desde ? params : []),
  ])

  // Usuarios: el dueño ve todo (menos el hash); el resto, lo mínimo para
  // mostrar nombres en tickets e historial.
  const usuariosRows = await run(
    `select id_usuario, id_sucursal_defecto, nombre, ${can(user, 'usuarios') ? 'email,' : ''}
            rol, activo, fecha_creacion
     from usuarios where ${changed}`,
    desde ? params : [],
  )

  const ventas = await run(
    `select * from ventas where ${recent('fecha_venta')} and ${own('id_sucursal')}`,
    scoped,
  )
  const ventaIds = ventas.map((row) => row.id_venta)
  const [detalleVentas, pagosVenta] = ventaIds.length
    ? await Promise.all([
      run('select * from detalle_ventas where id_venta = any($1::uuid[])', [ventaIds]),
      run('select * from pagos_venta where id_venta = any($1::uuid[])', [ventaIds]),
    ])
    : [[], []]

  const cajaSesiones = await run(
    `select * from caja_sesiones where (${recent('fecha_apertura')} or estado = 'ABIERTA') and ${own('id_sucursal')}`,
    scoped,
  )
  const cajaMovimientos = await run(
    `select m.* from caja_movimientos m join caja_sesiones s using (id_sesion)
     where ${desde ? 'm.actualizado > $1' : 's.fecha_apertura >= $1'} and ${own('s.id_sucursal')}`,
    scoped,
  )

  const transferScope = global
    ? 'true'
    : '(id_sucursal_origen = $2::uuid or id_sucursal_destino = $2::uuid)'
  const transferencias = await run(
    `select * from transferencias
     where (${recent('fecha_envio')} or (${desde ? 'false' : "estado in ('PENDIENTE','EN_TRANSITO')"}))
       and ${transferScope}`,
    scoped,
  )
  // Los eventos nuevos de transferencias viejas también tienen que bajar.
  const eventos = await run(
    `select e.* from transferencias_eventos e join transferencias t using (id_transferencia)
     where (${desde ? 'e.actualizado > $1' : "t.fecha_envio >= $1 or t.estado in ('PENDIENTE','EN_TRANSITO')"})
       and ${global ? 'true' : '(t.id_sucursal_origen = $2::uuid or t.id_sucursal_destino = $2::uuid)'}`,
    scoped,
  )
  const transferIds = [...new Set([
    ...transferencias.map((row) => row.id_transferencia),
    ...eventos.map((row) => row.id_transferencia),
  ])]
  const [transferenciasExtra, detalleTransferencias] = transferIds.length
    ? await Promise.all([
      run(
        'select * from transferencias where id_transferencia = any($1::uuid[]) and not (id_transferencia = any($2::uuid[]))',
        [transferIds, transferencias.map((row) => row.id_transferencia)],
      ),
      run('select * from detalle_transferencias where id_transferencia = any($1::uuid[])', [transferIds]),
    ])
    : [[], []]

  const ventasPerdidas = await run(
    `select * from ventas_perdidas where ${recent('fecha_creacion')} and ${own('id_sucursal')}`,
    scoped,
  )

  const auditoria = can(user, 'auditoria')
    ? await run(
      `select * from auditoria where ${desde ? 'actualizado > $1' : 'fecha_creacion >= $1'}
       order by fecha_creacion desc limit 5000`,
      params,
    )
    : []

  const map = (rows) => rows.map((row) => toClient(row))
  res.json({
    cursor: new Date(cursor).toISOString(),
    completo: !desde,
    datos: {
      sucursales: map(sucursales),
      categorias: map(categorias),
      productos: map(productos),
      inventarios: map(inventarios),
      usuarios: map(usuariosRows),
      ventas: map(ventas),
      detalleVentas: map(detalleVentas),
      pagosVenta: map(pagosVenta),
      cajaSesiones: map(cajaSesiones),
      cajaMovimientos: map(cajaMovimientos),
      transferencias: map([...transferencias, ...transferenciasExtra]),
      detalleTransferencias: map(detalleTransferencias),
      transferenciasEventos: map(eventos),
      ventasPerdidas: map(ventasPerdidas),
      auditoria: map(auditoria),
    },
  })
})

export default router
