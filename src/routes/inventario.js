// ---------------------------------------------------------------------------
// Sincronización del inventario con Neon.
//
// El frontend manda una foto de las sucursales, categorías, productos e
// inventarios que tiene en IndexedDB. Acá se aplica en una sola transacción y
// de forma idempotente (upsert), así se puede repetir sin duplicar nada:
//
//   POST /api/inventario/sync
//   GET  /api/inventario/resumen
//
// El dinero llega en centavos y se guarda como numeric(12,2); las fechas llegan
// en epoch (ms) y se guardan como timestamptz.
// ---------------------------------------------------------------------------
import { randomUUID } from 'node:crypto'
import { Router } from 'express'

import { pool } from '../db.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'

const router = Router()

// Antes esta ruta estaba abierta: cualquiera podía pisar el inventario.
// Ahora exige sesión, y la carga completa (que FIJA el stock) es solo para el
// dueño: sirve para migrar el inventario que se cargó antes de tener la API.
// La operación diaria va por /api/sync, que calcula el stock con movimientos.
router.use(requireAuth)

const MAX_ROWS = 20_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function badRequest(message) {
  const error = new Error(message)
  error.status = 400
  error.code = 'invalid_payload'
  return error
}

function asArray(value, name) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw badRequest(`"${name}" tiene que ser una lista.`)
  if (value.length > MAX_ROWS) {
    throw badRequest(`"${name}" supera el máximo de ${MAX_ROWS} filas por envío.`)
  }
  return value
}

const uuid = (value) => {
  const text = String(value ?? '').trim()
  return UUID_RE.test(text) ? text : null
}

const text = (value, max) => {
  if (value === null || value === undefined) return null
  const clean = String(value).trim()
  return clean ? clean.slice(0, max) : null
}

/** Centavos (entero) → pesos con dos decimales para numeric(12,2). */
const money = (cents) => {
  const number = Number(cents)
  return Number.isFinite(number) ? (Math.max(0, Math.round(number)) / 100).toFixed(2) : '0.00'
}

/** Cantidad con hasta 3 decimales, nunca negativa. */
const quantity = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? (Math.max(0, number) || 0).toFixed(3) : '0.000'
}

const unit = (value) => {
  const key = String(value ?? '').trim().toLowerCase()
  return key === 'kg' || key === 'pack' ? key : 'u'
}

const order = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return 99
  return Math.min(32767, Math.max(0, Math.round(number)))
}

const timestamp = (value) => {
  if (value === null || value === undefined || value === '') return null
  const date = new Date(Number(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Inserta filas en bloques para no pasarse del límite de parámetros. */
async function runChunks(client, rows, size, build) {
  for (let start = 0; start < rows.length; start += size) {
    const chunk = rows.slice(start, start + size)
    const { sql, params } = build(chunk)
    await client.query(sql, params)
  }
}

// ---------------------------------------------------------------------------
// POST /api/inventario/sync
// ---------------------------------------------------------------------------
router.post('/sync', requirePermission('usuarios'), async (req, res, next) => {
  const body = req.body ?? {}
  const sucursales = asArray(body.sucursales, 'sucursales')
  const categorias = asArray(body.categorias, 'categorias')
  const productos = asArray(body.productos, 'productos')
  const inventarios = asArray(body.inventarios, 'inventarios')

  const client = await pool.connect()
  try {
    await client.query('begin')

    // ---- Sucursales --------------------------------------------------------
    // El id lo genera cada dispositivo, así que un segundo dispositivo podría
    // mandar la misma sucursal con otro UUID. Se reconoce por nombre para no
    // duplicarla y los inventarios apuntan a la fila que ya existe.
    const sucursalMap = new Map()
    const branches = await client.query('select id_sucursal, lower(nombre) as nombre from sucursales')
    const branchById = new Set(branches.rows.map((row) => row.id_sucursal))
    const branchByName = new Map(
      branches.rows.map((row) => [String(row.nombre).trim(), row.id_sucursal]),
    )

    for (const row of sucursales) {
      const localId = uuid(row.idSucursal)
      const nombre = text(row.nombre, 100)
      if (!nombre) continue

      let id = localId ?? randomUUID()
      const sameName = branchByName.get(nombre.toLowerCase())
      if (!branchById.has(id) && sameName) id = sameName

      if (branchById.has(id)) {
        await client.query(
          `update sucursales set
             nombre = $2, nombre_corto = $3, direccion = $4,
             telefono = $5, activa = $6
           where id_sucursal = $1::uuid`,
          [
            id,
            nombre,
            text(row.nombreCorto, 40),
            text(row.direccion, 200) ?? '',
            text(row.telefono, 50),
            row.activa !== false,
          ],
        )
      } else {
        await client.query(
          `insert into sucursales
              (id_sucursal, nombre, nombre_corto, direccion, telefono, activa, fecha_creacion)
           values ($1::uuid, $2, $3, $4, $5, $6, coalesce($7::timestamptz, current_timestamp))`,
          [
            id,
            nombre,
            text(row.nombreCorto, 40),
            text(row.direccion, 200) ?? '',
            text(row.telefono, 50),
            row.activa !== false,
            timestamp(row.fechaCreacion),
          ],
        )
        branchById.add(id)
      }

      branchByName.set(nombre.toLowerCase(), id)
      if (localId) sucursalMap.set(localId, id)
    }

    // ---- Categorías --------------------------------------------------------
    // El nombre es único en Postgres. Si ya existe con otro id, se reutiliza
    // ese id para que los productos apunten a la fila correcta.
    const categoriaMap = new Map()
    for (const row of categorias) {
      const localId = uuid(row.idCategoria)
      const nombre = text(row.nombre, 100)
      if (!nombre) continue

      const found = await client.query(
        'select id_categoria from categorias where id_categoria = $1::uuid or nombre = $2 limit 1',
        [localId, nombre],
      )

      let neonId
      if (found.rows.length) {
        neonId = found.rows[0].id_categoria
        await client.query(
          'update categorias set nombre = $2, descripcion = $3 where id_categoria = $1::uuid',
          [neonId, nombre, text(row.descripcion, 500)],
        )
      } else {
        neonId = localId ?? randomUUID()
        await client.query(
          'insert into categorias (id_categoria, nombre, descripcion) values ($1::uuid, $2, $3)',
          [neonId, nombre, text(row.descripcion, 500)],
        )
      }

      if (localId) categoriaMap.set(localId, neonId)
    }

    const knownCategories = new Set(
      (await client.query('select id_categoria from categorias')).rows.map((row) => row.id_categoria),
    )

    // ---- Productos ---------------------------------------------------------
    // Se resuelven primero los choques de código de barras: si el código ya
    // existe en Neon con otro id, se actualiza esa fila y se guarda el id real
    // para que los inventarios apunten bien.
    const existing = await client.query('select id_producto, codigo_barras, nombre from productos')
    const byId = new Map(existing.rows.map((row) => [row.id_producto, row]))
    const byCode = new Map(
      existing.rows.filter((row) => row.codigo_barras).map((row) => [row.codigo_barras, row.id_producto]),
    )
    // Productos sin código (la planilla lo traía inválido): se reconocen por
    // nombre para que otro dispositivo no los duplique. Solo se comparan con
    // filas sin código, porque un producto con código puede llamarse igual.
    const normName = (value) => String(value ?? '').trim().toLowerCase()
    const byName = new Map(
      existing.rows
        .filter((row) => !row.codigo_barras)
        .map((row) => [normName(row.nombre), row.id_producto]),
    )

    const productoMap = new Map()
    const productosFinales = []

    for (const row of productos) {
      const localId = uuid(row.idProducto)
      const nombre = text(row.nombre, 150)
      if (!nombre) continue

      const codigo = text(row.codigoBarras, 100)
      let neonId = localId ?? null

      if (!neonId || !byId.has(neonId)) {
        if (codigo && byCode.has(codigo)) {
          neonId = byCode.get(codigo)
        } else if (!codigo && byName.has(normName(nombre))) {
          neonId = byName.get(normName(nombre))
        } else {
          neonId = neonId ?? randomUUID()
        }
      }

      const categoriaLocal = uuid(row.idCategoria)
      const categoriaNeon = categoriaLocal ? (categoriaMap.get(categoriaLocal) ?? categoriaLocal) : null

      productosFinales.push({
        id: neonId,
        idCategoria: categoriaNeon && knownCategories.has(categoriaNeon) ? categoriaNeon : null,
        codigo,
        nombre,
        descripcion: text(row.descripcion, 2000),
        precio: money(row.precioVentaCents),
        costo: money(row.costoCents),
        unidad: unit(row.unidad),
        orden: order(row.orden),
        activo: row.activo !== false,
        fechaCreacion: timestamp(row.fechaCreacion) ?? new Date().toISOString(),
        fechaActualizacion: timestamp(row.fechaActualizacion) ?? new Date().toISOString(),
      })

      if (localId) productoMap.set(localId, neonId)
      if (codigo) byCode.set(codigo, neonId)
      else byName.set(normName(nombre), neonId)
      byId.set(neonId, { id_producto: neonId, codigo_barras: codigo })
    }

    // Si dos filas de la planilla comparten código, la segunda chocaría con la
    // restricción unique. Se descarta la repetida antes del insert.
    const codigosUsados = new Set()
    const idsUsados = new Set()
    const sinRepetidos = productosFinales.filter((row) => {
      if (idsUsados.has(row.id)) {
        console.warn('[inventario.sync] id repetido:', row.id, row.nombre)
        return false
      }
      if (row.codigo) {
        if (codigosUsados.has(row.codigo)) {
          console.warn('[inventario.sync] código repetido:', row.codigo, row.nombre)
          return false
        }
        codigosUsados.add(row.codigo)
      }
      idsUsados.add(row.id)
      return true
    })

    await runChunks(client, sinRepetidos, 200, (chunk) => {
      const params = []
      const values = chunk.map((row, index) => {
        const base = index * 12
        params.push(
          row.id,
          row.idCategoria,
          row.codigo,
          row.nombre,
          row.descripcion,
          row.precio,
          row.costo,
          row.unidad,
          row.orden,
          row.activo,
          row.fechaCreacion,
          row.fechaActualizacion,
        )
        return `($${base + 1}::uuid, $${base + 2}::uuid, $${base + 3}, $${base + 4}, $${base + 5},
                 $${base + 6}::numeric, $${base + 7}::numeric, $${base + 8}, $${base + 9}::smallint,
                 $${base + 10}::boolean, $${base + 11}::timestamptz, $${base + 12}::timestamptz)`
      })

      return {
        sql: `insert into productos
                 (id_producto, id_categoria, codigo_barras, nombre, descripcion,
                  precio_venta, costo, unidad, orden, activo, fecha_creacion, fecha_actualizacion)
              values ${values.join(', ')}
              on conflict (id_producto) do update set
                 id_categoria = excluded.id_categoria,
                 codigo_barras = excluded.codigo_barras,
                 nombre = excluded.nombre,
                 descripcion = excluded.descripcion,
                 precio_venta = excluded.precio_venta,
                 costo = excluded.costo,
                 unidad = excluded.unidad,
                 orden = excluded.orden,
                 activo = excluded.activo,
                 fecha_actualizacion = excluded.fecha_actualizacion`,
        params,
      }
    })

    // ---- Inventarios -------------------------------------------------------
    const inventariosFinales = []
    for (const row of inventarios) {
      const sucursalId = sucursalMap.get(uuid(row.idSucursal)) ?? uuid(row.idSucursal)
      const productoLocal = uuid(row.idProducto)
      if (!sucursalId || !productoLocal) continue

      const productoNeon = productoMap.get(productoLocal) ?? productoLocal
      if (!byId.has(productoNeon)) continue

      inventariosFinales.push({
        id: uuid(row.idInventario) ?? randomUUID(),
        idSucursal: sucursalId,
        idProducto: productoNeon,
        stockActual: quantity(row.stockActual),
        stockMinimo: quantity(row.stockMinimo),
        ultimaActualizacion: timestamp(row.ultimaActualizacion) ?? new Date().toISOString(),
      })
    }

    await runChunks(client, inventariosFinales, 300, (chunk) => {
      const params = []
      const values = chunk.map((row, index) => {
        const base = index * 6
        params.push(
          row.id,
          row.idSucursal,
          row.idProducto,
          row.stockActual,
          row.stockMinimo,
          row.ultimaActualizacion,
        )
        return `($${base + 1}::uuid, $${base + 2}::uuid, $${base + 3}::uuid,
                 $${base + 4}::numeric, $${base + 5}::numeric, $${base + 6}::timestamptz)`
      })

      return {
        sql: `insert into inventarios
                 (id_inventario, id_sucursal, id_producto, stock_actual, stock_minimo, ultima_actualizacion)
              values ${values.join(', ')}
              on conflict (id_sucursal, id_producto) do update set
                 stock_actual = excluded.stock_actual,
                 stock_minimo = excluded.stock_minimo,
                 ultima_actualizacion = excluded.ultima_actualizacion`,
        params,
      }
    })

    await client.query('commit')

    res.json({
      ok: true,
      sucursales: sucursales.length,
      categorias: categoriaMap.size,
      productos: sinRepetidos.length,
      inventarios: inventariosFinales.length,
    })
  } catch (error) {
    try {
      await client.query('rollback')
    } catch {
      // La transacción ya estaba cerrada.
    }
    next(error)
  } finally {
    client.release()
  }
})

// ---------------------------------------------------------------------------
// GET /api/inventario/resumen
// ---------------------------------------------------------------------------
router.get('/resumen', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `select
          (select count(*) from sucursales)              as sucursales,
          (select count(*) from categorias)              as categorias,
          (select count(*) from productos)               as productos,
          (select count(*) from inventarios)             as inventarios,
          (select coalesce(sum(stock_actual), 0) from inventarios) as stock_total,
          (select max(fecha_actualizacion) from productos)         as ultima_actualizacion`,
    )
    const row = rows[0]
    res.json({
      ok: true,
      sucursales: Number(row.sucursales),
      categorias: Number(row.categorias),
      productos: Number(row.productos),
      inventarios: Number(row.inventarios),
      stockTotal: Number(row.stock_total),
      ultimaActualizacion: row.ultima_actualizacion,
    })
  } catch (error) {
    next(error)
  }
})

export default router
