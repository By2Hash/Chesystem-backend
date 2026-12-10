// ---------------------------------------------------------------------------
// Reportes para el dueño, calculados en el servidor sobre TODO el
// historial (el dispositivo solo guarda los últimos meses).
//
//   GET /api/reportes/ventas?desde=2026-11-01&hasta=2026-11-30&sucursal=<uuid>
// ---------------------------------------------------------------------------
import { Router } from 'express'

import { query } from '../db.js'
import { badRequest } from '../lib/roles.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'

const router = Router()
router.use(requireAuth, requirePermission('reportes'))

const TZ = 'America/Argentina/Cordoba'
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const cents = (value) => Math.round(Number(value ?? 0) * 100)

router.get('/ventas', async (req, res) => {
  const desde = String(req.query.desde ?? '')
  const hasta = String(req.query.hasta ?? '')
  const sucursal = req.query.sucursal ? String(req.query.sucursal) : null
  if (!DATE_RE.test(desde) || !DATE_RE.test(hasta)) {
    throw badRequest('Indicá "desde" y "hasta" con el formato AAAA-MM-DD.')
  }
  if (desde > hasta) throw badRequest('"desde" no puede ser posterior a "hasta".')
  if (sucursal && !UUID_RE.test(sucursal)) throw badRequest('Sucursal inválida.')

  // Rango en hora de Argentina, "hasta" inclusive.
  const params = [desde, hasta, sucursal, TZ]
  const rangeFor = (fecha, sucursalCol) => `${fecha} >= ($1::date)::timestamp at time zone $4
             and ${fecha} <  ($2::date + 1)::timestamp at time zone $4
             and ($3::uuid is null or ${sucursalCol} = $3::uuid)`
  const range = rangeFor('fecha_venta', 'id_sucursal')
  const rangeV = rangeFor('v.fecha_venta', 'v.id_sucursal')

  const [porSucursal, porDia, topProductos, porMetodo, perdidas] = await Promise.all([
    query(
      `select s.id_sucursal, s.nombre,
              count(v.*) filter (where v.estado = 'COMPLETADA') as ventas,
              coalesce(sum(v.total) filter (where v.estado = 'COMPLETADA'), 0) as total,
              count(v.*) filter (where v.estado = 'CANCELADA') as canceladas
       from sucursales s
       left join ventas v on v.id_sucursal = s.id_sucursal and ${rangeV}
       where ($3::uuid is null or s.id_sucursal = $3::uuid)
       group by s.id_sucursal, s.nombre order by s.nombre`,
      params,
    ),
    query(
      `select to_char(fecha_venta at time zone $4, 'YYYY-MM-DD') as dia,
              count(*) as ventas, sum(total) as total
       from ventas where estado = 'COMPLETADA' and ${range}
       group by 1 order by 1`,
      params,
    ),
    query(
      `select d.id_producto, coalesce(p.nombre, d.nombre_producto) as nombre,
              sum(d.cantidad) as cantidad, sum(d.subtotal) as total
       from detalle_ventas d
       join ventas v using (id_venta)
       left join productos p on p.id_producto = d.id_producto
       where v.estado = 'COMPLETADA' and ${rangeV}
       group by 1, 2 order by total desc limit 15`,
      params,
    ),
    query(
      `select pv.metodo, sum(pv.monto) as total
       from pagos_venta pv join ventas v using (id_venta)
       where v.estado = 'COMPLETADA' and ${rangeV}
       group by 1 order by 2 desc`,
      params,
    ),
    query(
      `select coalesce(p.nombre, vp.nombre_producto) as nombre, count(*) as veces,
              sum(vp.cantidad) as cantidad
       from ventas_perdidas vp left join productos p using (id_producto)
       where ${rangeFor('vp.fecha_creacion', 'vp.id_sucursal')}
       group by 1 order by veces desc limit 15`,
      params,
    ),
  ])

  res.json({
    desde,
    hasta,
    porSucursal: porSucursal.rows.map((row) => ({
      idSucursal: row.id_sucursal,
      nombre: row.nombre,
      ventas: Number(row.ventas),
      totalCents: cents(row.total),
      canceladas: Number(row.canceladas),
    })),
    porDia: porDia.rows.map((row) => ({ dia: row.dia, ventas: Number(row.ventas), totalCents: cents(row.total) })),
    topProductos: topProductos.rows.map((row) => ({
      idProducto: row.id_producto,
      nombre: row.nombre,
      cantidad: Number(row.cantidad),
      totalCents: cents(row.total),
    })),
    porMetodo: porMetodo.rows.map((row) => ({ metodo: row.metodo, totalCents: cents(row.total) })),
    ventasPerdidas: perdidas.rows.map((row) => ({
      nombre: row.nombre,
      veces: Number(row.veces),
      cantidad: Number(row.cantidad),
    })),
  })
})

export default router
