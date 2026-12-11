// ---------------------------------------------------------------------------
// Tests de integración de la API contra un Postgres REAL.
//
// ⚠️  Borra todos los datos de la base que se le indique. Por eso NO usa
// DATABASE_URL: hay que pasarle una base de prueba explícita.
//
//   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/chesystem_test \
//     npm test -w backend
// ---------------------------------------------------------------------------
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

if (!process.env.TEST_DATABASE_URL) {
  console.log('TEST_DATABASE_URL no está definido: se saltean los tests de integración.')
  process.exit(0)
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL
process.env.JWT_SECRET ??= 'test-secret-'.padEnd(48, 'x')

const { pool } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')

let server
let base
const S = {} // estado compartido entre tests

async function api(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  return { status: response.status, data }
}

const op = (entidad, operacion, payload, idEntidad = '') => ({
  idSincronizacion: randomUUID(),
  entidad,
  operacion,
  idEntidad,
  payload,
  fechaCreacion: Date.now(),
})

async function push(token, ...ops) {
  const { status, data } = await api('/api/sync/push', { token, method: 'POST', body: { operaciones: ops } })
  assert.equal(status, 200, JSON.stringify(data))
  return data.resultados
}

async function stock(idSucursal, idProducto) {
  const { rows } = await pool.query(
    'select stock_actual from inventarios where id_sucursal = $1 and id_producto = $2',
    [idSucursal, idProducto],
  )
  return rows[0] ? Number(rows[0].stock_actual) : null
}

before(async () => {
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8')
  await pool.query('drop schema public cascade; create schema public;')
  await pool.query(schema)
  server = createApp().listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await pool.end()
})

describe('autenticación y configuración inicial', () => {
  test('el sistema arranca sin configurar', async () => {
    const { data } = await api('/api/auth/estado')
    assert.equal(data.configurado, false)
  })

  test('las rutas protegidas piden sesión', async () => {
    assert.equal((await api('/api/sync/pull')).status, 401)
    assert.equal((await api('/api/inventario/resumen')).status, 401)
    assert.equal((await api('/api/sync/pull', { token: 'basura' })).status, 401)
  })

  test('setup crea sucursales y dueño, y no se puede repetir', async () => {
    const body = {
      sucursales: [
        { nombre: 'Garzón Agulla', direccion: 'Dr. Agustín Garzón Agulla 105' },
        { nombre: 'Rosario de Santa Fe', direccion: 'Rosario de Santa Fe 1160' },
      ],
      admin: { nombre: 'Nicolás Berardo', email: 'Dueno@CheSalame.com', password: 'clave-segura-1' },
    }
    const short = await api('/api/auth/setup', { method: 'POST', body: { ...body, admin: { ...body.admin, password: '123' } } })
    assert.equal(short.status, 400)

    const { status, data } = await api('/api/auth/setup', { method: 'POST', body })
    assert.equal(status, 201)
    assert.equal(data.usuario.rol, 'DUEÑO')
    assert.equal(data.usuario.email, 'dueno@chesalame.com')
    assert.ok(!('passwordHash' in data.usuario))
    S.owner = data.token

    const again = await api('/api/auth/setup', { method: 'POST', body })
    assert.equal(again.status, 409)

    const { rows } = await pool.query('select id_sucursal, nombre from sucursales order by nombre')
    S.b1 = rows[0].id_sucursal
    S.b2 = rows[1].id_sucursal
    const { rows: users } = await pool.query('select password_hash from usuarios')
    assert.match(users[0].password_hash, /^\$2[aby]\$/, 'la contraseña se guarda con bcrypt')
  })

  test('login: credenciales incorrectas y correctas', async () => {
    const bad = await api('/api/auth/login', { method: 'POST', body: { email: 'dueno@chesalame.com', password: 'otra-clave' } })
    assert.equal(bad.status, 401)
    const ghost = await api('/api/auth/login', { method: 'POST', body: { email: 'nadie@x.com', password: 'otra-clave' } })
    assert.equal(ghost.status, 401)
    assert.equal(ghost.data.error.message, bad.data.error.message, 'no revela qué correos existen')

    const ok = await api('/api/auth/login', { method: 'POST', body: { email: 'DUENO@chesalame.com ', password: 'clave-segura-1' } })
    assert.equal(ok.status, 200)
    assert.ok(ok.data.token)
  })
})

describe('límite de intentos', () => {
  test('más de 10 intentos por minuto para un correo → 429', async () => {
    const body = { email: 'objetivo@x.com', password: 'no-es-esta' }
    const statuses = []
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await api('/api/auth/login', { method: 'POST', body })).status)
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401))
    assert.equal(statuses[10], 429)
    // Otro correo no se ve afectado.
    const other = await api('/api/auth/login', { method: 'POST', body: { email: 'otro@x.com', password: 'x' } })
    assert.equal(other.status, 401)
  })
})

describe('usuarios y roles', () => {
  test('el dueño crea empleados (uno por sucursal)', async () => {
    const create = (data) => api('/api/usuarios', { token: S.owner, method: 'POST', body: data })

    const noBranch = await create({ nombre: 'Ana', email: 'ana@x.com', password: 'clave-ana-1', rol: 'EMPLEADO' })
    assert.equal(noBranch.status, 400, 'un empleado necesita sucursal')

    const vend = await create({ nombre: 'Ana Vendedora', email: 'ana@x.com', password: 'clave-ana-1', rol: 'EMPLEADO', idSucursalDefecto: S.b1 })
    assert.equal(vend.status, 201)
    const enc = await create({ nombre: 'Bea Empleada', email: 'bea@x.com', password: 'clave-bea-1', rol: 'EMPLEADO', idSucursalDefecto: S.b2 })
    assert.equal(enc.status, 201)
    const owner2 = await create({ nombre: 'Gus Socio', email: 'gus@x.com', password: 'clave-gus-1', rol: 'DUEÑO', idSucursalDefecto: S.b1 })
    assert.equal(owner2.status, 201)
    assert.equal(owner2.data.usuario.idSucursalDefecto, null, 'el dueño no queda atado a una sucursal')

    const removed = await create({ nombre: 'Otro', email: 'otro@x.com', password: 'clave-otro-1', rol: 'GERENTE', idSucursalDefecto: S.b1 })
    assert.equal(removed.status, 400, 'solo existen los roles dueño y empleado')

    const dup = await create({ nombre: 'Otra Ana', email: 'ana@x.com', password: 'clave-ana-1', rol: 'EMPLEADO', idSucursalDefecto: S.b1 })
    assert.equal(dup.status, 409)

    const login = async (email, password) =>
      (await api('/api/auth/login', { method: 'POST', body: { email, password } })).data.token
    S.vend = await login('ana@x.com', 'clave-ana-1')
    S.enc = await login('bea@x.com', 'clave-bea-1')
    S.owner2 = await login('gus@x.com', 'clave-gus-1')
    S.vendId = vend.data.usuario.idUsuario
  })

  test('solo el dueño administra usuarios', async () => {
    assert.equal((await api('/api/usuarios', { token: S.vend })).status, 403)
    assert.equal((await api('/api/usuarios', { token: S.enc })).status, 403)
    assert.equal((await api('/api/usuarios', { token: S.owner })).status, 200)
  })

  test('no se puede quedar sin dueño activo', async () => {
    const id = async (email) =>
      (await pool.query('select id_usuario from usuarios where email = $1', [email])).rows[0].id_usuario
    const put = async (email, body) =>
      api(`/api/usuarios/${await id(email)}`, { token: S.owner, method: 'PUT', body })
    const gus = { nombre: 'Gus Socio', email: 'gus@x.com', rol: 'DUEÑO' }

    // Con dos dueños se puede desactivar a uno…
    assert.equal((await put('gus@x.com', { ...gus, activo: false })).status, 200)
    // …pero no al último que queda.
    const last = await put('dueno@chesalame.com', { nombre: 'Nicolás', email: 'dueno@chesalame.com', rol: 'DUEÑO', activo: false })
    assert.equal(last.status, 400)
    const demote = await put('dueno@chesalame.com', { nombre: 'Nicolás', email: 'dueno@chesalame.com', rol: 'EMPLEADO', idSucursalDefecto: S.b1 })
    assert.equal(demote.status, 400)

    assert.equal((await put('gus@x.com', { ...gus, activo: true })).status, 200)
  })
})

describe('stock e importación', () => {
  test('el dueño crea productos (y categoría nueva por nombre)', async () => {
    S.p1 = randomUUID()
    const [r] = await push(S.owner, op('productos', 'create', {
      idProducto: S.p1,
      idCategoria: randomUUID(),
      categoriaNombre: 'Fiambres',
      codigoBarras: '7790001',
      nombre: 'Salame milán',
      precioVentaCents: 450000,
      costoCents: 300000,
      unidad: 'u',
      stockMinimo: 4,
    }))
    assert.equal(r.estado, 'ok', r.error)
    assert.equal(await stock(S.b1, S.p1), 0)
    const { rows } = await pool.query('select stock_minimo from inventarios where id_producto = $1', [S.p1])
    assert.equal(rows.length, 2, 'una fila de inventario por sucursal')
    assert.ok(rows.every((row) => Number(row.stock_minimo) === 4))
  })

  test('importación masiva con stock para una sucursal', async () => {
    S.p2 = randomUUID()
    const p3 = randomUUID()
    const [r] = await push(S.owner, op('productos', 'import', {
      productos: [
        { idProducto: S.p2, categoriaNombre: 'Quesos', codigoBarras: '7790002', nombre: 'Queso cremoso', precioVentaCents: 800000, unidad: 'kg' },
        { idProducto: p3, categoriaNombre: 'quesos', nombre: 'Queso rallado', precioVentaCents: 150000 },
        // El mismo código que un producto existente: se fusiona.
        { idProducto: randomUUID(), codigoBarras: '7790001', nombre: 'Salame milán', precioVentaCents: 460000 },
      ],
      inventarios: [
        { idSucursal: S.b1, idProducto: S.p2, stockActual: 20, stockMinimo: 5 },
        { idSucursal: S.b1, idProducto: S.p1, stockActual: 10 },
        { idSucursal: S.b2, idProducto: S.p1, stockActual: 3 },
      ],
    }))
    assert.equal(r.estado, 'ok', r.error)
    assert.equal(await stock(S.b1, S.p2), 20)
    assert.equal(await stock(S.b1, S.p1), 10)
    assert.equal(await stock(S.b2, S.p1), 3)
    const { rows } = await pool.query('select count(*)::int as n from categorias')
    assert.equal(rows[0].n, 2, '"Quesos" y "quesos" son la misma categoría')
    const { rows: prices } = await pool.query('select precio_venta from productos where id_producto = $1', [S.p1])
    assert.equal(Number(prices[0].precio_venta), 4600)
  })

  test('el empleado ajusta stock solo en su sucursal', async () => {
    const [other] = await push(S.enc, op('inventarios', 'ajuste', { idProducto: S.p1, idSucursal: S.b1, modo: 'add', cantidad: 100 }))
    assert.equal(other.estado, 'rechazada')
    const [ok] = await push(S.enc, op('inventarios', 'ajuste', { idProducto: S.p1, idSucursal: S.b2, modo: 'add', cantidad: 7 }))
    assert.equal(ok.estado, 'ok', ok.error)
    assert.equal(await stock(S.b2, S.p1), 10)
    assert.equal(await stock(S.b1, S.p1), 10)
  })

  test('producto duplicado sin conexión en otro dispositivo → alias', async () => {
    const offlineId = randomUUID()
    const [created] = await push(S.enc, op('productos', 'create', {
      idProducto: offlineId, codigoBarras: '7790002', nombre: 'Queso cremoso', precioVentaCents: 800000,
    }))
    assert.equal(created.estado, 'ok', created.error)
    const [adjust] = await push(S.enc, op('inventarios', 'ajuste', { idProducto: offlineId, idSucursal: S.b2, modo: 'set', cantidad: 6 }))
    assert.equal(adjust.estado, 'ok', adjust.error)
    assert.equal(await stock(S.b2, S.p2), 6, 'el ajuste cae sobre el producto real')
  })
})

describe('ventas', () => {
  test('venta en su sucursal descuenta stock y no se duplica al reenviar', async () => {
    const idVenta = randomUUID()
    const sale = op('ventas', 'create', {
      sale: {
        idVenta, codigo: 'V-0001', idSucursal: S.b1, idUsuario: 'falso', fechaVenta: Date.now(),
        subtotalCents: 920000, descuentoCents: 0, totalCents: 920000, metodoPago: 'EFECTIVO', estado: 'COMPLETADA',
      },
      items: [
        { idDetalle: randomUUID(), idProducto: S.p1, nombreProducto: 'Salame milán', cantidad: 2, precioUnitarioCents: 460000, subtotalCents: 920000 },
        { idDetalle: randomUUID(), idProducto: null, nombreProducto: 'Bolsa', cantidad: 1, precioUnitarioCents: 0, subtotalCents: 0 },
      ],
      payments: [{ idPago: randomUUID(), metodo: 'EFECTIVO', montoCents: 920000 }],
    })
    const [first] = await push(S.vend, sale)
    assert.equal(first.estado, 'ok', first.error)
    assert.equal(await stock(S.b1, S.p1), 8)

    const [again] = await push(S.vend, sale)
    assert.equal(again.estado, 'duplicada')
    assert.equal(await stock(S.b1, S.p1), 8)

    const { rows } = await pool.query('select id_usuario from ventas where id_venta = $1', [idVenta])
    assert.equal(rows[0].id_usuario, S.vendId, 'el vendedor sale del token, no del dispositivo')
    S.sale = idVenta
  })

  test('el mismo código de venta desde otro dispositivo no choca', async () => {
    const idVenta = randomUUID()
    const [r] = await push(S.owner2, op('ventas', 'create', {
      sale: { idVenta, codigo: 'V-0001', idSucursal: S.b2, fechaVenta: Date.now(), subtotalCents: 460000, totalCents: 460000, metodoPago: 'QR' },
      items: [{ idProducto: S.p1, nombreProducto: 'Salame', cantidad: 1, precioUnitarioCents: 460000, subtotalCents: 460000 }],
      payments: [{ metodo: 'QR', montoCents: 460000 }],
    }))
    assert.equal(r.estado, 'ok', r.error)
    const { rows } = await pool.query('select codigo from ventas where id_venta = $1', [idVenta])
    assert.notEqual(rows[0].codigo, 'V-0001')
  })

  test('un empleado no puede vender en otra sucursal', async () => {
    const [r] = await push(S.vend, op('ventas', 'create', {
      sale: { idVenta: randomUUID(), codigo: 'V-0009', idSucursal: S.b2, totalCents: 1 },
      items: [{ idProducto: S.p1, nombreProducto: 'x', cantidad: 1, precioUnitarioCents: 1, subtotalCents: 1 }],
      payments: [],
    }))
    assert.equal(r.estado, 'rechazada')
  })

  test('cancelar: el empleado no puede, el dueño sí y devuelve el stock una sola vez', async () => {
    const [denied] = await push(S.vend, op('ventas', 'cancel', { idVenta: S.sale }))
    assert.equal(denied.estado, 'rechazada')
    const results = await push(
      S.owner,
      op('ventas', 'cancel', { idVenta: S.sale }),
      op('ventas', 'cancel', { idVenta: S.sale }),
    )
    assert.deepEqual(results.map((r) => r.estado), ['ok', 'ok'])
    assert.equal(await stock(S.b1, S.p1), 10)
  })

  test('cola subida en el turno de otra persona: se respeta al autor real', async () => {
    const { rows } = await pool.query(`select id_usuario from usuarios where email = 'gus@x.com'`)
    // El dueño sube (en su sesión) una venta que hizo la empleada → queda a nombre de ella.
    const idVenta = randomUUID()
    const sale = op('ventas', 'create', {
      sale: { idVenta, codigo: 'V-AAAA-0002', idSucursal: S.b1, totalCents: 0 },
      items: [{ idProducto: null, nombreProducto: 'Varios', cantidad: 1, precioUnitarioCents: 0, subtotalCents: 0 }],
      payments: [],
    })
    sale.idUsuario = S.vendId
    const [r] = await push(S.owner2, sale)
    assert.equal(r.estado, 'ok', r.error)
    const { rows: v } = await pool.query('select id_usuario from ventas where id_venta = $1', [idVenta])
    assert.equal(v[0].id_usuario, S.vendId)

    // La empleada de OTRA sucursal no puede firmar a nombre de Ana.
    const other = op('auditoria', 'create', { idAuditoria: randomUUID(), tipo: 'venta', texto: 'x' })
    other.idUsuario = S.vendId
    await push(S.enc, other)
    const { rows: a } = await pool.query('select nombre_usuario from auditoria where id_auditoria = $1', [other.payload.idAuditoria])
    assert.equal(a[0].nombre_usuario, 'Bea Empleada')
    assert.ok(rows[0])
  })

  test('venta perdida', async () => {
    const [r] = await push(S.vend, op('ventasPerdidas', 'create', {
      idVentaPerdida: randomUUID(), idSucursal: S.b1, idProducto: S.p2, nombreProducto: 'Queso cremoso',
      cantidad: 30, stockDisponible: 20, fechaCreacion: Date.now(),
    }))
    assert.equal(r.estado, 'ok', r.error)
  })
})

describe('transferencias entre sucursales', () => {
  test('pedido → despacho en origen → recepción en destino', async () => {
    const id = randomUUID()
    const [created] = await push(S.vend, op('transferencias', 'create', {
      transfer: { idTransferencia: id, codigo: 'T-0001', idSucursalOrigen: S.b1, idSucursalDestino: S.b2, fechaEnvio: Date.now() },
      detail: { idDetalleTransf: randomUUID(), idProducto: S.p1, cantidad: 3 },
      evento: { idEvento: randomUUID(), fechaCreacion: Date.now() },
    }))
    assert.equal(created.estado, 'ok', created.error)

    const [wrongSide] = await push(S.enc, op('transferencias', 'dispatch', { idTransferencia: id }))
    assert.equal(wrongSide.estado, 'rechazada', 'solo despacha el origen')

    const [dispatched] = await push(S.vend, op('transferencias', 'dispatch', { idTransferencia: id, evento: { idEvento: randomUUID() } }))
    assert.equal(dispatched.estado, 'ok', dispatched.error)
    assert.equal(await stock(S.b1, S.p1), 7)

    const [twice] = await push(S.vend, op('transferencias', 'dispatch', { idTransferencia: id }))
    assert.equal(twice.estado, 'rechazada', 'no se despacha dos veces')

    const [received] = await push(S.enc, op('transferencias', 'receive', { idTransferencia: id, cantidadRecibida: 3, evento: { idEvento: randomUUID() } }))
    assert.equal(received.estado, 'ok', received.error)
    assert.equal(await stock(S.b2, S.p1), 12)

    const { rows } = await pool.query('select count(*)::int as n from transferencias_eventos where id_transferencia = $1', [id])
    assert.equal(rows[0].n, 3)
  })
})

describe('caja', () => {
  test('abrir, mover y cerrar', async () => {
    const idSesion = randomUUID()
    const results = await push(
      S.vend,
      op('cajaSesiones', 'create', { idSesion, idSucursal: S.b1, fechaApertura: Date.now(), montoAperturaCents: 1000000 }),
      op('cajaMovimientos', 'create', { idMovimiento: randomUUID(), idSesion, tipo: 'EGRESO', montoCents: 50000, nota: 'Proveedor' }),
      op('cajaSesiones', 'close', { idSesion, fechaCierre: Date.now(), montoEsperadoCents: 950000, montoContadoCents: 940000, diferenciaCents: -10000 }),
    )
    assert.deepEqual(results.map((r) => r.estado), ['ok', 'ok', 'ok'], JSON.stringify(results))
    const { rows } = await pool.query('select estado, diferencia from caja_sesiones where id_sesion = $1', [idSesion])
    assert.equal(rows[0].estado, 'CERRADA')
    assert.equal(Number(rows[0].diferencia), -100)
  })
})

describe('auditoría y bajada de datos', () => {
  test('el registro de auditoría no se puede firmar a nombre de otro', async () => {
    const id = randomUUID()
    await push(S.vend, op('auditoria', 'create', {
      idAuditoria: id, idUsuario: 'otro', nombreUsuario: 'El Dueño', rol: 'DUEÑO', tipo: 'venta', texto: 'Hizo algo', idSucursal: S.b2,
    }))
    const { rows } = await pool.query('select * from auditoria where id_auditoria = $1', [id])
    assert.equal(rows[0].nombre_usuario, 'Ana Vendedora')
    assert.equal(rows[0].rol, 'EMPLEADO')
    assert.equal(rows[0].id_sucursal, S.b1)
  })

  test('pull del empleado: todo el stock, solo sus ventas, sin auditoría ni correos', async () => {
    const { status, data } = await api('/api/sync/pull', { token: S.vend })
    assert.equal(status, 200)
    const d = data.datos
    assert.equal(d.sucursales.length, 2)
    assert.ok(d.inventarios.some((row) => row.idSucursal === S.b2), 've el stock de la otra sucursal')
    assert.ok(d.ventas.length >= 1)
    assert.ok(d.ventas.every((row) => row.idSucursal === S.b1))
    assert.equal(d.auditoria.length, 0)
    assert.ok(d.usuarios.every((row) => !('email' in row) && !('passwordHash' in row)))
    const product = d.productos.find((row) => row.idProducto === S.p1)
    assert.equal(product.precioVentaCents, 460000)
    assert.equal(typeof d.inventarios[0].stockActual, 'number')
    assert.equal(d.transferencias.length, 1)
    assert.equal(d.transferenciasEventos.length, 3)
    S.cursor = data.cursor
  })

  test('pull del dueño incluye auditoría y todas las sucursales', async () => {
    const { data } = await api('/api/sync/pull', { token: S.owner })
    assert.ok(data.datos.auditoria.length > 3)
    assert.ok(data.datos.ventas.some((row) => row.idSucursal === S.b2))
    assert.ok(data.datos.usuarios.every((row) => 'email' in row))
  })

  test('pull incremental trae solo lo nuevo', async () => {
    // Se simula que el cursor quedó atrás del margen.
    // (el trigger renueva `actualizado`: se lo apaga solo para preparar el caso)
    for (const table of ['productos', 'inventarios']) {
      await pool.query(`alter table ${table} disable trigger trg_${table}_actualizado`)
      await pool.query(`update ${table} set actualizado = now() - interval '1 hour'`)
      await pool.query(`alter table ${table} enable trigger trg_${table}_actualizado`)
    }
    const cursor = new Date(Date.now() - 10 * 60_000).toISOString()
    await push(S.owner, op('inventarios', 'ajuste', { idProducto: S.p2, idSucursal: S.b1, modo: 'add', cantidad: 1 }))
    const { data } = await api(`/api/sync/pull?desde=${encodeURIComponent(cursor)}`, { token: S.owner })
    assert.equal(data.completo, false)
    assert.equal(data.datos.inventarios.length, 1)
    assert.equal(data.datos.inventarios[0].stockActual, 21)
    assert.equal(data.datos.productos.length, 0)
  })
})

describe('reportes y sesiones revocadas', () => {
  test('reporte de ventas solo para el dueño', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const q = `/api/reportes/ventas?desde=2020-01-01&hasta=${today}`
    assert.equal((await api(q, { token: S.vend })).status, 403)
    const { status, data } = await api(q, { token: S.owner2 })
    assert.equal(status, 200, JSON.stringify(data))
    assert.equal(data.porSucursal.length, 2)
    assert.ok(data.topProductos.length >= 1)
    assert.equal(data.ventasPerdidas[0].nombre, 'Queso cremoso')
  })

  test('un usuario desactivado pierde el acceso en el acto', async () => {
    const res = await api(`/api/usuarios/${S.vendId}`, {
      token: S.owner,
      method: 'PUT',
      body: { nombre: 'Ana Vendedora', email: 'ana@x.com', rol: 'EMPLEADO', idSucursalDefecto: S.b1, activo: false },
    })
    assert.equal(res.status, 200)
    assert.equal((await api('/api/sync/pull', { token: S.vend })).status, 401)
  })
})
