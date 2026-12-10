// ---------------------------------------------------------------------------
// Administración de usuarios (solo dueño / admin). Requiere conexión: las
// contraseñas se procesan únicamente en el servidor.
//
//   GET    /api/usuarios
//   POST   /api/usuarios
//   PUT    /api/usuarios/:id
//   DELETE /api/usuarios/:id   (solo el dueño y solo empleados sin historial)
// ---------------------------------------------------------------------------
import { Router } from 'express'

import { pool, query } from '../db.js'
import { hashPassword, publicUser, validatePassword } from '../lib/auth.js'
import { ROLES, badRequest, forbidden, isOwner, needsBranch } from '../lib/roles.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'

const router = Router()
router.use(requireAuth, requirePermission('usuarios'))

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ROLE_LABEL = {
  'DUEÑO': 'Dueño',
  ADMIN: 'Administrador',
  SUPERADMIN: 'Superadministrador',
  EMPLEADO: 'Empleado/a',
}

async function validate(body, { isNew }) {
  const nombre = String(body?.nombre ?? '').trim()
  const email = String(body?.email ?? '').trim().toLowerCase()
  const rol = String(body?.rol ?? '')
  const idSucursal = body?.idSucursalDefecto || null

  if (nombre.length < 2) throw badRequest('Escribí el nombre completo.')
  if (!EMAIL_RE.test(email)) throw badRequest('El correo no es válido.')
  if (!ROLES.includes(rol)) throw badRequest('El rol no es válido.')
  if (idSucursal && !UUID_RE.test(idSucursal)) throw badRequest('La sucursal no es válida.')
  if (needsBranch(rol) && !idSucursal) {
    throw badRequest('Ese rol trabaja en una sola sucursal: elegí cuál.')
  }
  if (idSucursal) {
    const { rowCount } = await query('select 1 from sucursales where id_sucursal = $1', [idSucursal])
    if (!rowCount) throw badRequest('La sucursal no existe.')
  }
  if (isNew || body?.password) {
    const error = validatePassword(body?.password)
    if (error) throw badRequest(error)
  }
  return {
    nombre: nombre.slice(0, 100),
    email,
    rol,
    // Los roles globales no quedan atados a una sucursal.
    idSucursal: needsBranch(rol) ? idSucursal : null,
    activo: body?.activo !== false && body?.activo !== 0,
  }
}

function duplicateEmail(error) {
  if (error?.code === '23505') {
    const conflict = new Error('Ya existe un usuario con ese correo.')
    conflict.status = 409
    conflict.code = 'duplicate_email'
    return conflict
  }
  return error
}

/** 409: el pedido está bien formado pero no se puede aplicar con estos datos. */
function conflict(message, code = 'conflict') {
  const error = new Error(message)
  error.status = 409
  error.code = code
  return error
}

/** Arma la lista legible de lo que la persona ya hizo ("3 ventas, 1 caja"). */
function usoEnPalabras(uso) {
  const partes = []
  if (uso.ventas) partes.push(`${uso.ventas} ${uso.ventas === 1 ? 'venta' : 'ventas'}`)
  if (uso.cajas) partes.push(`${uso.cajas} ${uso.cajas === 1 ? 'caja' : 'cajas'}`)
  if (uso.movimientos) {
    partes.push(
      `${uso.movimientos} ${uso.movimientos === 1 ? 'movimiento de caja' : 'movimientos de caja'}`,
    )
  }
  if (uso.transferencias) {
    partes.push(
      `${uso.transferencias} ${uso.transferencias === 1 ? 'transferencia' : 'transferencias'}`,
    )
  }
  if (uso.eventos) {
    partes.push(
      `${uso.eventos} ${uso.eventos === 1 ? 'evento de transferencia' : 'eventos de transferencia'}`,
    )
  }
  return partes
}

router.get('/', async (req, res) => {
  const { rows } = await query('select * from usuarios order by nombre')
  res.json({ usuarios: rows.map(publicUser) })
})

router.post('/', async (req, res) => {
  const data = await validate(req.body, { isNew: true })
  const passwordHash = await hashPassword(req.body.password)
  let row
  try {
    const { rows } = await query(
      `insert into usuarios (id_sucursal_defecto, nombre, email, password_hash, rol, activo)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [data.idSucursal, data.nombre, data.email, passwordHash, data.rol, data.activo],
    )
    row = rows[0]
  } catch (error) {
    throw duplicateEmail(error)
  }
  await query(
    `insert into auditoria (id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto)
     values ($1, $2, $3, $4, 'usuario', $5)`,
    [req.user.id, req.user.nombre, req.user.rol, row.id_sucursal_defecto,
      `Creó el usuario ${row.nombre} (${ROLE_LABEL[row.rol] ?? row.rol})`],
  )
  res.status(201).json({ usuario: publicUser(row) })
})

router.put('/:id', async (req, res) => {
  const id = req.params.id
  if (!UUID_RE.test(id)) throw badRequest('Usuario inválido.')
  const data = await validate(req.body, { isNew: false })

  const client = await pool.connect()
  try {
    await client.query('begin')
    const { rows: found } = await client.query(
      'select * from usuarios where id_usuario = $1 for update', [id])
    const before = found[0]
    if (!before) {
      const error = new Error('El usuario no existe.')
      error.status = 404
      throw error
    }

    // Nunca puede quedar el sistema sin un dueño activo.
    const losesOwner = isOwner(before.rol) && before.activo && (!isOwner(data.rol) || !data.activo)
    if (losesOwner) {
      const { rows } = await client.query(
        `select count(*)::int as n from usuarios
         where activo and rol in ('DUEÑO','ADMIN','SUPERADMIN') and id_usuario <> $1`, [id])
      if (rows[0].n === 0) throw badRequest('Tiene que quedar al menos un dueño activo.')
    }

    const params = [id, data.idSucursal, data.nombre, data.email, data.rol, data.activo]
    let sql = `update usuarios set id_sucursal_defecto = $2, nombre = $3, email = $4, rol = $5, activo = $6`
    if (req.body?.password) {
      params.push(await hashPassword(req.body.password))
      sql += `, password_hash = $7`
    }
    let row
    try {
      const { rows } = await client.query(`${sql} where id_usuario = $1 returning *`, params)
      row = rows[0]
    } catch (error) {
      throw duplicateEmail(error)
    }

    const cambios = []
    if (before.rol !== row.rol) cambios.push(`rol ${ROLE_LABEL[before.rol] ?? before.rol} → ${ROLE_LABEL[row.rol] ?? row.rol}`)
    if (before.activo !== row.activo) cambios.push(row.activo ? 'lo reactivó' : 'lo desactivó')
    if (req.body?.password) cambios.push('cambió la contraseña')
    await client.query(
      `insert into auditoria (id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto)
       values ($1, $2, $3, $4, 'usuario', $5)`,
      [req.user.id, req.user.nombre, req.user.rol, row.id_sucursal_defecto,
        `Editó el usuario ${row.nombre}${cambios.length ? ` (${cambios.join(', ')})` : ''}`],
    )
    await client.query('commit')
    res.json({ usuario: publicUser(row) })
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
})

/**
 * Elimina una cuenta de empleado de la base. Solo el dueño, y solo si la
 * persona no dejó historial: las ventas, cajas y transferencias guardan el
 * id del usuario y borrarlo obligaría a perder o falsear esos datos. En ese
 * caso la respuesta explica que hay que darla de baja.
 */
router.delete('/:id', async (req, res) => {
  const id = req.params.id
  if (!UUID_RE.test(id)) throw badRequest('Usuario inválido.')
  if (!isOwner(req.user.rol)) throw forbidden('Solo el dueño puede eliminar cuentas.')
  if (id === req.user.id) {
    throw badRequest('No podés eliminar tu propia cuenta.', 'self_delete')
  }

  const client = await pool.connect()
  try {
    await client.query('begin')
    const { rows: found } = await client.query(
      'select * from usuarios where id_usuario = $1 for update',
      [id],
    )
    const target = found[0]
    if (!target) {
      const error = new Error('El usuario no existe.')
      error.status = 404
      throw error
    }
    if (isOwner(target.rol)) {
      throw badRequest(
        'Solo se pueden eliminar empleados. Para una cuenta de dueño, usá «Dar de baja».',
        'owner_delete',
      )
    }

    // ¿Ya operó? Esas tablas tienen FK obligatoria a usuarios.
    const { rows: refs } = await client.query(
      `select
         (select count(*) from ventas where id_usuario = $1)::int as ventas,
         (select count(*) from caja_sesiones
           where id_usuario_apertura = $1 or id_usuario_cierre = $1)::int as cajas,
         (select count(*) from caja_movimientos where id_usuario = $1)::int as movimientos,
         (select count(*) from transferencias
           where id_usuario_envia = $1 or id_usuario_recibe = $1)::int as transferencias,
         (select count(*) from transferencias_eventos where id_usuario = $1)::int as eventos`,
      [id],
    )
    const partes = usoEnPalabras(refs[0])
    if (partes.length) {
      throw conflict(
        `${target.nombre} tiene ${partes.join(', ')} en el sistema y no se puede borrar sin perder el historial. Usá «Dar de baja».`,
        'usuario_con_historial',
      )
    }

    await client.query('delete from usuarios where id_usuario = $1', [id])
    await client.query(
      `insert into auditoria (id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto)
       values ($1, $2, $3, $4, 'usuario', $5)`,
      [req.user.id, req.user.nombre, req.user.rol, target.id_sucursal_defecto ?? null,
        `Eliminó la cuenta de ${target.nombre} (${target.email})`],
    )
    await client.query('commit')
    res.json({ ok: true, idUsuario: id })
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
})

export default router
