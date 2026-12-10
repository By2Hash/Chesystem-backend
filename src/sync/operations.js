// ---------------------------------------------------------------------------
// Operaciones que suben los dispositivos (cola `sincronizacion`).
//
// Cada operación se aplica en su propia transacción. El servidor es la fuente
// de verdad: el STOCK se calcula acá a partir de movimientos (venta: −2,
// transferencia recibida: +5…), nunca se copia el número que trae el
// dispositivo. Así dos sucursales vendiendo a la vez no se pisan.
//
// Un handler lanza un error con `status` 4xx cuando la operación no se puede
// aplicar (permiso, estado inválido, dato roto): queda RECHAZADA y el
// dispositivo vuelve a bajar el estado real.
// ---------------------------------------------------------------------------
import { randomUUID } from 'node:crypto'

import {
  delta,
  money,
  order,
  quantity,
  signedMoney,
  text,
  timestamp,
  unit,
  uuid,
} from '../lib/convert.js'
import { badRequest, can, canUseBranch, forbidden } from '../lib/roles.js'

function conflict(message) {
  const error = new Error(message)
  error.status = 409
  error.code = 'conflict'
  return error
}

function requireCan(user, permiso) {
  if (!can(user, permiso)) throw forbidden()
}

function requireBranch(user, idSucursal) {
  if (!canUseBranch(user, idSucursal)) {
    throw forbidden('No podés operar sobre otra sucursal.')
  }
}

const requiredUuid = (value, label) => {
  const id = uuid(value)
  if (!id) throw badRequest(`Falta ${label} o no es válido.`)
  return id
}

async function branchExists(c, idSucursal) {
  const { rowCount } = await c.query('select 1 from sucursales where id_sucursal = $1', [idSucursal])
  if (!rowCount) throw badRequest('La sucursal no existe.')
}

/** Si el código legible ya lo usó otro dispositivo, se le agrega un sufijo. */
async function uniqueCode(c, table, codigo, id) {
  const clean = text(codigo, 14) ?? id.slice(0, 8)
  const { rowCount } = await c.query(`select 1 from ${table} where codigo = $1`, [clean])
  return rowCount ? `${clean}-${id.slice(0, 4)}`.slice(0, 20) : clean
}

// ===========================================================================
// Productos y categorías
// ===========================================================================

/** Devuelve el id real de un producto (resolviendo alias) o null. */
export async function resolveProductIds(c, ids) {
  const clean = [...new Set(ids.map(uuid).filter(Boolean))]
  const map = new Map()
  if (!clean.length) return map
  const { rows } = await c.query(
    `select id_producto as id, id_producto as real from productos where id_producto = any($1::uuid[])
     union all
     select id_alias as id, id_producto as real from productos_alias where id_alias = any($1::uuid[])`,
    [clean],
  )
  for (const row of rows) map.set(row.id, row.real)
  return map
}

async function resolveProductId(c, id) {
  const real = (await resolveProductIds(c, [id])).get(uuid(id))
  if (!real) throw badRequest('El producto no existe en el servidor.')
  return real
}

/**
 * Resuelve las categorías por id o por nombre y crea las que falten.
 * Devuelve Map(clave → id real), con clave = id del dispositivo o nombre.
 */
async function resolveCategories(c, entries) {
  const map = new Map()
  const wanted = entries.filter((entry) => entry.id || entry.nombre)
  if (!wanted.length) return map

  const ids = [...new Set(wanted.map((entry) => uuid(entry.id)).filter(Boolean))]
  const names = [...new Set(wanted.map((entry) => entry.nombre?.toLowerCase()).filter(Boolean))]

  const load = async () => {
    const { rows } = await c.query(
      `select id_categoria, nombre from categorias
       where id_categoria = any($1::uuid[]) or lower(nombre) = any($2::text[])`,
      [ids, names],
    )
    const byId = new Map(rows.map((row) => [row.id_categoria, row.id_categoria]))
    const byName = new Map(rows.map((row) => [row.nombre.toLowerCase(), row.id_categoria]))
    return { byId, byName }
  }

  let { byId, byName } = await load()
  const missing = new Map()
  for (const entry of wanted) {
    const id = uuid(entry.id)
    if (id && byId.has(id)) continue
    if (entry.nombre && byName.has(entry.nombre.toLowerCase())) continue
    if (entry.nombre) missing.set(entry.nombre.toLowerCase(), { id: id ?? randomUUID(), nombre: entry.nombre })
  }
  if (missing.size) {
    await c.query(
      `insert into categorias (id_categoria, nombre)
       select x.id, x.nombre from jsonb_to_recordset($1::jsonb) as x(id uuid, nombre text)
       on conflict do nothing`,
      [JSON.stringify([...missing.values()])],
    )
    ;({ byId, byName } = await load())
  }

  for (const entry of wanted) {
    const id = uuid(entry.id)
    const real =
      (id && byId.get(id)) || (entry.nombre && byName.get(entry.nombre.toLowerCase())) || null
    if (id) map.set(id, real)
    if (entry.nombre) map.set(entry.nombre.toLowerCase(), real)
  }
  return map
}

/**
 * Inserta o actualiza productos en bloque. Si un producto nuevo trae un
 * código de barras que ya existe con otro id (dos dispositivos lo crearon sin
 * conexión), se fusiona con el existente y su id queda como alias.
 *
 * @returns {Promise<Map<string,string>>} id del dispositivo → id real
 */
export async function upsertProducts(c, list) {
  const productos = list
    .map((row) => ({ ...row, idProducto: uuid(row.idProducto), nombre: text(row.nombre, 150) }))
    .filter((row) => row.idProducto && row.nombre)
  const idMap = new Map()
  if (!productos.length) return idMap

  const categories = await resolveCategories(
    c,
    productos.map((row) => ({ id: row.idCategoria, nombre: text(row.categoriaNombre, 100) })),
  )

  const known = await resolveProductIds(c, productos.map((row) => row.idProducto))
  const codes = [...new Set(productos.map((row) => text(row.codigoBarras, 100)).filter(Boolean))]
  const { rows: byCodeRows } = await c.query(
    'select id_producto, codigo_barras from productos where codigo_barras = any($1::text[])',
    [codes],
  )
  const byCode = new Map(byCodeRows.map((row) => [row.codigo_barras, row.id_producto]))

  const finalRows = new Map()
  const aliases = []
  for (const row of productos) {
    const code = text(row.codigoBarras, 100)
    let target = known.get(row.idProducto)
    if (!target && code && byCode.has(code)) target = byCode.get(code)
    if (!target) target = row.idProducto
    if (target !== row.idProducto && !known.has(row.idProducto)) {
      aliases.push({ id_alias: row.idProducto, id_producto: target })
    }
    if (code && !byCode.has(code)) byCode.set(code, target)
    idMap.set(row.idProducto, target)

    const idCategoria =
      categories.get(uuid(row.idCategoria)) ??
      (row.categoriaNombre ? categories.get(String(row.categoriaNombre).trim().toLowerCase()) : null) ??
      null

    // Si el mismo producto viene dos veces en el lote, gana el último.
    finalRows.set(target, {
      id_producto: target,
      id_categoria: idCategoria,
      codigo_barras: code,
      nombre: row.nombre,
      descripcion: text(row.descripcion, 2000),
      precio_venta: money(row.precioVentaCents),
      costo: money(row.costoCents),
      unidad: unit(row.unidad),
      orden: order(row.orden),
      activo: row.activo !== 0 && row.activo !== false,
      fecha_creacion: timestamp(row.fechaCreacion),
    })
  }

  await c.query(
    `insert into productos
       (id_producto, id_categoria, codigo_barras, nombre, descripcion, precio_venta,
        costo, unidad, orden, activo, fecha_creacion, fecha_actualizacion)
     select x.id_producto, x.id_categoria, x.codigo_barras, x.nombre, x.descripcion,
            x.precio_venta, x.costo, x.unidad, x.orden, x.activo, x.fecha_creacion, now()
     from jsonb_to_recordset($1::jsonb) as x(
       id_producto uuid, id_categoria uuid, codigo_barras text, nombre text, descripcion text,
       precio_venta numeric, costo numeric, unidad text, orden smallint, activo boolean,
       fecha_creacion timestamptz)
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
       fecha_actualizacion = now()`,
    [JSON.stringify([...finalRows.values()])],
  )

  if (aliases.length) {
    await c.query(
      `insert into productos_alias (id_alias, id_producto)
       select x.id_alias, x.id_producto from jsonb_to_recordset($1::jsonb) as x(id_alias uuid, id_producto uuid)
       on conflict do nothing`,
      [JSON.stringify(aliases)],
    )
  }

  // Cada producto tiene una fila de inventario en cada sucursal.
  await c.query(
    `insert into inventarios (id_sucursal, id_producto)
     select s.id_sucursal, p.id from sucursales s cross join unnest($1::uuid[]) as p(id)
     on conflict (id_sucursal, id_producto) do nothing`,
    [[...finalRows.keys()]],
  )

  return idMap
}

/**
 * Aplica cambios de inventario en bloque. Cada fila puede traer:
 *   · delta      → suma/resta al stock actual (ventas, transferencias, ajustes)
 *   · stockActual→ fija el stock (conteo o importación con columna de stock)
 *   · stockMinimo→ fija el mínimo
 * El stock nunca queda negativo.
 */
export async function applyInventory(c, changes) {
  const merged = new Map()
  for (const change of changes) {
    const key = `${change.idSucursal}:${change.idProducto}`
    const prev = merged.get(key) ?? {
      id_sucursal: change.idSucursal,
      id_producto: change.idProducto,
      delta: 0,
      set_stock: null,
      minimo: null,
    }
    if (change.stockActual !== undefined && change.stockActual !== null) {
      prev.set_stock = quantity(change.stockActual)
      prev.delta = 0
    }
    if (change.delta) prev.delta = delta(prev.delta + change.delta)
    if (change.stockMinimo !== undefined && change.stockMinimo !== null) {
      prev.minimo = quantity(change.stockMinimo)
    }
    merged.set(key, prev)
  }
  if (!merged.size) return

  const payload = JSON.stringify([...merged.values()])
  // 1) Las filas que todavía no existen se crean en cero.
  await c.query(
    `insert into inventarios (id_sucursal, id_producto)
     select x.id_sucursal, x.id_producto
     from jsonb_to_recordset($1::jsonb) as x(id_sucursal uuid, id_producto uuid)
     on conflict (id_sucursal, id_producto) do nothing`,
    [payload],
  )
  // 2) Se aplica el cambio sobre el valor que hay en la base en este momento.
  await c.query(
    `update inventarios i set
       stock_actual = greatest(0, coalesce(x.set_stock, i.stock_actual) + x.delta),
       stock_minimo = coalesce(x.minimo, i.stock_minimo),
       ultima_actualizacion = now()
     from jsonb_to_recordset($1::jsonb) as x(
       id_sucursal uuid, id_producto uuid, delta numeric, set_stock numeric, minimo numeric)
     where i.id_sucursal = x.id_sucursal and i.id_producto = x.id_producto`,
    [payload],
  )
}

/** Fija el stock mínimo en todas las sucursales (alta de producto). */
async function minimumEverywhere(c, idProducto, stockMinimo) {
  if (stockMinimo === undefined || stockMinimo === null || stockMinimo === '') return
  await c.query(
    `update inventarios set stock_minimo = $2, ultima_actualizacion = now() where id_producto = $1`,
    [idProducto, quantity(stockMinimo)],
  )
}

// ===========================================================================
// Handlers
// ===========================================================================

const handlers = {
  // ---- Categorías y productos --------------------------------------------
  async 'categorias:create'(c, user, p) {
    requireCan(user, 'stock.editar')
    await resolveCategories(c, [{ id: p.idCategoria, nombre: text(p.nombre, 100) }])
  },

  async 'productos:create'(c, user, p) {
    requireCan(user, 'stock.editar')
    const ids = await upsertProducts(c, [p])
    const real = ids.get(uuid(p.idProducto))
    if (!real) throw badRequest('El producto no tiene nombre o id válido.')
    await minimumEverywhere(c, real, p.stockMinimo)
  },

  async 'productos:update'(c, user, p) {
    return handlers['productos:create'](c, user, p)
  },

  async 'productos:delete'(c, user, p) {
    requireCan(user, 'stock.editar')
    const id = await resolveProductId(c, p.idProducto)
    await c.query(
      'update productos set activo = false, fecha_actualizacion = now() where id_producto = $1',
      [id],
    )
  },

  /** Carga masiva: { productos: [...], inventarios: [{idSucursal, idProducto, stockActual?, stockMinimo?}] } */
  async 'productos:import'(c, user, p) {
    requireCan(user, 'stock.editar')
    const productos = Array.isArray(p.productos) ? p.productos : []
    const inventarios = Array.isArray(p.inventarios) ? p.inventarios : []
    if (productos.length > 2000) throw badRequest('Lote de importación demasiado grande.')

    for (const row of inventarios) {
      if (row.stockActual !== undefined && row.stockActual !== null) requireBranch(user, uuid(row.idSucursal))
    }

    const ids = await upsertProducts(c, productos)
    // Filas de inventario de productos que no venían en este lote.
    const others = inventarios.map((row) => uuid(row.idProducto)).filter((id) => id && !ids.has(id))
    for (const [id, real] of await resolveProductIds(c, others)) ids.set(id, real)
    const { rows: branches } = await c.query('select id_sucursal from sucursales')
    const branchIds = new Set(branches.map((row) => row.id_sucursal))

    await applyInventory(
      c,
      inventarios
        .map((row) => ({
          idSucursal: uuid(row.idSucursal),
          idProducto: ids.get(uuid(row.idProducto)),
          stockActual: row.stockActual,
          stockMinimo: row.stockMinimo,
        }))
        .filter((row) => row.idProducto && branchIds.has(row.idSucursal)),
    )
  },

  // ---- Inventario ---------------------------------------------------------
  /** { idProducto, idSucursal, modo: 'add' | 'set', cantidad } */
  async 'inventarios:ajuste'(c, user, p) {
    requireCan(user, 'stock.editar')
    const idSucursal = requiredUuid(p.idSucursal, 'la sucursal')
    requireBranch(user, idSucursal)
    await branchExists(c, idSucursal)
    const idProducto = await resolveProductId(c, p.idProducto)
    if (p.modo === 'set') {
      await applyInventory(c, [{ idSucursal, idProducto, stockActual: p.cantidad }])
    } else {
      await applyInventory(c, [{ idSucursal, idProducto, delta: delta(p.cantidad) }])
    }
  },

  /** { idProducto, idSucursal, stockMinimo } */
  async 'inventarios:minimo'(c, user, p) {
    requireCan(user, 'stock.editar')
    const idSucursal = requiredUuid(p.idSucursal, 'la sucursal')
    requireBranch(user, idSucursal)
    await branchExists(c, idSucursal)
    const idProducto = await resolveProductId(c, p.idProducto)
    await applyInventory(c, [{ idSucursal, idProducto, stockMinimo: p.stockMinimo }])
  },

  // ---- Ventas -------------------------------------------------------------
  /** { sale, items, payments } */
  async 'ventas:create'(c, user, p) {
    requireCan(user, 'ventas')
    const sale = p.sale ?? {}
    const idVenta = requiredUuid(sale.idVenta, 'la venta')
    const idSucursal = requiredUuid(sale.idSucursal, 'la sucursal')
    requireBranch(user, idSucursal)
    await branchExists(c, idSucursal)

    const items = Array.isArray(p.items) ? p.items : []
    const payments = Array.isArray(p.payments) ? p.payments : []
    if (!items.length) throw badRequest('La venta no tiene productos.')

    const productIds = await resolveProductIds(c, items.map((item) => item.idProducto))
    const codigo = await uniqueCode(c, 'ventas', sale.codigo, idVenta)
    const estado = sale.estado === 'CANCELADA' ? 'CANCELADA' : 'COMPLETADA'

    await c.query(
      `insert into ventas (id_venta, codigo, id_sucursal, id_usuario, fecha_venta, subtotal,
                           descuento, total, metodo_pago, estado)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        idVenta, codigo, idSucursal, user.id, timestamp(sale.fechaVenta),
        money(sale.subtotalCents), money(sale.descuentoCents), money(sale.totalCents),
        sale.metodoPago || 'EFECTIVO', estado,
      ],
    )

    const detail = items.map((item) => ({
      id_detalle: uuid(item.idDetalle) ?? randomUUID(),
      id_producto: item.idProducto ? productIds.get(uuid(item.idProducto)) ?? null : null,
      nombre_producto: text(item.nombreProducto, 150) ?? 'Producto',
      cantidad: quantity(item.cantidad),
      precio_unitario: money(item.precioUnitarioCents),
      subtotal: money(item.subtotalCents),
    }))
    if (detail.some((item) => item.cantidad <= 0)) throw badRequest('Hay una cantidad inválida.')

    await c.query(
      `insert into detalle_ventas (id_detalle, id_venta, id_producto, nombre_producto, cantidad, precio_unitario, subtotal)
       select x.id_detalle, $2, x.id_producto, x.nombre_producto, x.cantidad, x.precio_unitario, x.subtotal
       from jsonb_to_recordset($1::jsonb) as x(id_detalle uuid, id_producto uuid, nombre_producto text,
         cantidad numeric, precio_unitario numeric, subtotal numeric)`,
      [JSON.stringify(detail), idVenta],
    )

    const pagos = payments
      .map((payment) => ({
        id_pago: uuid(payment.idPago) ?? randomUUID(),
        metodo: payment.metodo,
        monto: money(payment.montoCents),
      }))
      .filter((payment) => Number(payment.monto) > 0)
    if (pagos.length) {
      await c.query(
        `insert into pagos_venta (id_pago, id_venta, metodo, monto)
         select x.id_pago, $2, x.metodo::metodo_pago_enum, x.monto
         from jsonb_to_recordset($1::jsonb) as x(id_pago uuid, metodo text, monto numeric)`,
        [JSON.stringify(pagos), idVenta],
      )
    }

    if (estado === 'COMPLETADA') {
      await applyInventory(
        c,
        detail
          .filter((item) => item.id_producto)
          .map((item) => ({ idSucursal, idProducto: item.id_producto, delta: -item.cantidad })),
      )
    }
  },

  /** { idVenta, motivo } */
  async 'ventas:cancel'(c, user, p) {
    requireCan(user, 'ventas.cancelar')
    const idVenta = requiredUuid(p.idVenta, 'la venta')
    const { rows } = await c.query('select * from ventas where id_venta = $1 for update', [idVenta])
    const sale = rows[0]
    if (!sale) throw badRequest('La venta no existe.')
    requireBranch(user, sale.id_sucursal)
    if (sale.estado === 'CANCELADA') return

    await c.query(`update ventas set estado = 'CANCELADA' where id_venta = $1`, [idVenta])
    const { rows: items } = await c.query(
      'select id_producto, cantidad from detalle_ventas where id_venta = $1 and id_producto is not null',
      [idVenta],
    )
    await applyInventory(
      c,
      items.map((item) => ({
        idSucursal: sale.id_sucursal,
        idProducto: item.id_producto,
        delta: Number(item.cantidad),
      })),
    )
  },

  /** Venta que no se pudo concretar por falta de stock. */
  async 'ventasPerdidas:create'(c, user, p) {
    requireCan(user, 'ventas')
    const id = requiredUuid(p.idVentaPerdida, 'el registro')
    const idSucursal = requiredUuid(p.idSucursal, 'la sucursal')
    requireBranch(user, idSucursal)
    const productIds = await resolveProductIds(c, [p.idProducto])
    await c.query(
      `insert into ventas_perdidas (id_venta_perdida, id_sucursal, id_usuario, id_producto,
         nombre_producto, cantidad, stock_disponible, motivo, fecha_creacion)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (id_venta_perdida) do nothing`,
      [
        id, idSucursal, user.id, productIds.get(uuid(p.idProducto)) ?? null,
        text(p.nombreProducto, 150) ?? 'Producto', quantity(p.cantidad),
        quantity(p.stockDisponible), text(p.motivo, 40) ?? 'SIN_STOCK',
        timestamp(p.fechaCreacion),
      ],
    )
  },

  // ---- Caja ---------------------------------------------------------------
  async 'cajaSesiones:create'(c, user, p) {
    requireCan(user, 'caja')
    const idSesion = requiredUuid(p.idSesion, 'la sesión de caja')
    const idSucursal = requiredUuid(p.idSucursal, 'la sucursal')
    requireBranch(user, idSucursal)
    await branchExists(c, idSucursal)
    await c.query(
      `insert into caja_sesiones (id_sesion, id_sucursal, id_usuario_apertura, fecha_apertura,
         monto_apertura, estado)
       values ($1, $2, $3, $4, $5, 'ABIERTA')
       on conflict (id_sesion) do nothing`,
      [idSesion, idSucursal, user.id, timestamp(p.fechaApertura), money(p.montoAperturaCents)],
    )
  },

  async 'cajaSesiones:close'(c, user, p) {
    requireCan(user, 'caja')
    const idSesion = requiredUuid(p.idSesion, 'la sesión de caja')
    const { rows } = await c.query('select * from caja_sesiones where id_sesion = $1 for update', [idSesion])
    const session = rows[0]
    if (!session) throw badRequest('La caja no existe.')
    requireBranch(user, session.id_sucursal)
    if (session.estado === 'CERRADA') return
    await c.query(
      `update caja_sesiones set
         estado = 'CERRADA', id_usuario_cierre = $2, fecha_cierre = $3,
         monto_esperado = $4, monto_contado = $5, diferencia = $6, notas = $7
       where id_sesion = $1`,
      [
        idSesion, user.id, timestamp(p.fechaCierre), signedMoney(p.montoEsperadoCents),
        signedMoney(p.montoContadoCents), signedMoney(p.diferenciaCents), text(p.notas, 1000),
      ],
    )
  },

  async 'cajaMovimientos:create'(c, user, p) {
    requireCan(user, 'caja')
    const idMovimiento = requiredUuid(p.idMovimiento, 'el movimiento')
    const idSesion = requiredUuid(p.idSesion, 'la sesión de caja')
    const { rows } = await c.query('select id_sucursal from caja_sesiones where id_sesion = $1', [idSesion])
    if (!rows[0]) throw badRequest('La caja no existe.')
    requireBranch(user, rows[0].id_sucursal)
    if (p.tipo !== 'INGRESO' && p.tipo !== 'EGRESO') throw badRequest('Tipo de movimiento inválido.')
    await c.query(
      `insert into caja_movimientos (id_movimiento, id_sesion, id_usuario, tipo, monto, nota, fecha_creacion)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (id_movimiento) do nothing`,
      [idMovimiento, idSesion, user.id, p.tipo, money(p.montoCents), text(p.nota, 500), timestamp(p.fechaCreacion)],
    )
  },

  // ---- Transferencias -----------------------------------------------------
  /** { transfer, detail, evento } */
  async 'transferencias:create'(c, user, p) {
    requireCan(user, 'transferencias')
    const t = p.transfer ?? {}
    const d = p.detail ?? {}
    const id = requiredUuid(t.idTransferencia, 'la transferencia')
    const origen = requiredUuid(t.idSucursalOrigen, 'la sucursal de origen')
    const destino = requiredUuid(t.idSucursalDestino, 'la sucursal de destino')
    if (origen === destino) throw badRequest('Origen y destino tienen que ser distintos.')
    if (!canUseBranch(user, origen) && !canUseBranch(user, destino)) {
      throw forbidden('Solo podés pedir traslados que involucren a tu sucursal.')
    }
    await branchExists(c, origen)
    await branchExists(c, destino)
    const idProducto = await resolveProductId(c, d.idProducto)
    const cantidad = quantity(d.cantidad)
    if (cantidad <= 0) throw badRequest('La cantidad tiene que ser mayor a cero.')

    const codigo = await uniqueCode(c, 'transferencias', t.codigo, id)
    await c.query(
      `insert into transferencias (id_transferencia, codigo, id_sucursal_origen, id_sucursal_destino,
         id_usuario_envia, estado, fecha_envio)
       values ($1, $2, $3, $4, $5, 'PENDIENTE', $6)`,
      [id, codigo, origen, destino, user.id, timestamp(t.fechaEnvio)],
    )
    await c.query(
      `insert into detalle_transferencias (id_detalle_transf, id_transferencia, id_producto, cantidad)
       values ($1, $2, $3, $4)`,
      [uuid(d.idDetalleTransf) ?? randomUUID(), id, idProducto, cantidad],
    )
    await addEvent(c, user, id, 'PENDIENTE', p.evento)
  },

  /** { idTransferencia, evento } — sale la mercadería del origen. */
  async 'transferencias:dispatch'(c, user, p) {
    requireCan(user, 'transferencias')
    const { transfer, detail } = await lockTransfer(c, p.idTransferencia)
    requireBranch(user, transfer.id_sucursal_origen)
    if (transfer.estado !== 'PENDIENTE') {
      throw conflict(`La transferencia ${transfer.codigo} ya no está pendiente.`)
    }
    await applyInventory(c, [{
      idSucursal: transfer.id_sucursal_origen,
      idProducto: detail.id_producto,
      delta: -Number(detail.cantidad),
    }])
    await c.query(`update transferencias set estado = 'EN_TRANSITO' where id_transferencia = $1`, [transfer.id_transferencia])
    await addEvent(c, user, transfer.id_transferencia, 'EN_TRANSITO', p.evento)
  },

  /** { idTransferencia, cantidadRecibida, fechaRecepcion, evento } */
  async 'transferencias:receive'(c, user, p) {
    requireCan(user, 'transferencias')
    const { transfer, detail } = await lockTransfer(c, p.idTransferencia)
    requireBranch(user, transfer.id_sucursal_destino)
    if (transfer.estado !== 'EN_TRANSITO') {
      throw conflict(`La transferencia ${transfer.codigo} no está en tránsito.`)
    }
    const recibida = quantity(p.cantidadRecibida ?? detail.cantidad)
    await applyInventory(c, [{
      idSucursal: transfer.id_sucursal_destino,
      idProducto: detail.id_producto,
      delta: recibida,
    }])
    await c.query(
      `update transferencias set estado = 'COMPLETADA', id_usuario_recibe = $2, fecha_recepcion = $3
       where id_transferencia = $1`,
      [transfer.id_transferencia, user.id, timestamp(p.fechaRecepcion)],
    )
    await c.query(
      'update detalle_transferencias set cantidad_recibida = $2 where id_detalle_transf = $1',
      [detail.id_detalle_transf, recibida],
    )
    await addEvent(c, user, transfer.id_transferencia, 'COMPLETADA', p.evento)
  },

  /** { idTransferencia, evento } */
  async 'transferencias:reject'(c, user, p) {
    requireCan(user, 'transferencias')
    const { transfer } = await lockTransfer(c, p.idTransferencia)
    if (!canUseBranch(user, transfer.id_sucursal_origen) && !canUseBranch(user, transfer.id_sucursal_destino)) {
      throw forbidden()
    }
    if (transfer.estado !== 'PENDIENTE') {
      throw conflict(`La transferencia ${transfer.codigo} ya no está pendiente.`)
    }
    await c.query(`update transferencias set estado = 'CANCELADA' where id_transferencia = $1`, [transfer.id_transferencia])
    await addEvent(c, user, transfer.id_transferencia, 'CANCELADA', p.evento)
  },

  // ---- Auditoría ------------------------------------------------------------
  /**
   * El texto lo arma el dispositivo, pero QUIÉN lo hizo sale del token: nadie
   * puede firmar un registro a nombre de otra persona.
   */
  async 'auditoria:create'(c, user, p) {
    const id = requiredUuid(p.idAuditoria, 'el registro')
    const tipos = ['sesion', 'venta', 'stock', 'precio', 'transferencia', 'caja', 'usuario']
    const tipo = tipos.includes(p.tipo) ? p.tipo : 'stock'
    const idSucursal = uuid(p.idSucursal)
    const sucursal = idSucursal && canUseBranch(user, idSucursal) ? idSucursal : user.idSucursal
    await c.query(
      `insert into auditoria (id_auditoria, id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto, fecha_creacion)
       select $1, $2, $3, $4, s.id_sucursal, $6, $7, $8
       from (select (select id_sucursal from sucursales where id_sucursal = $5::uuid) as id_sucursal) s
       on conflict (id_auditoria) do nothing`,
      [id, user.id, user.nombre, user.rol, sucursal, tipo, text(p.texto, 1000) ?? '—', timestamp(p.fechaCreacion)],
    )
  },
}

async function lockTransfer(c, rawId) {
  const id = requiredUuid(rawId, 'la transferencia')
  const { rows } = await c.query('select * from transferencias where id_transferencia = $1 for update', [id])
  const transfer = rows[0]
  if (!transfer) throw badRequest('La transferencia no existe.')
  const { rows: details } = await c.query(
    'select * from detalle_transferencias where id_transferencia = $1 order by id_detalle_transf limit 1',
    [id],
  )
  if (!details[0]) throw badRequest('La transferencia no tiene productos.')
  return { transfer, detail: details[0] }
}

async function addEvent(c, user, idTransferencia, estado, evento = {}) {
  await c.query(
    `insert into transferencias_eventos (id_evento, id_transferencia, id_usuario, estado, nota, fecha_creacion)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (id_evento) do nothing`,
    [
      uuid(evento?.idEvento) ?? randomUUID(),
      idTransferencia,
      user.id,
      estado,
      text(evento?.nota, 500),
      timestamp(evento?.fechaCreacion),
    ],
  )
}

export const OPERATIONS = Object.keys(handlers)

export function handlerFor(entidad, operacion) {
  return handlers[`${entidad}:${operacion}`] ?? null
}
