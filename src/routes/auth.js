// ---------------------------------------------------------------------------
// Sesión y configuración inicial.
//
//   GET  /api/auth/estado     → ¿el sistema ya tiene sucursales y dueño?
//   POST /api/auth/setup      → primera puesta en marcha (solo si está vacío)
//   POST /api/auth/login      → email + contraseña → token
//   GET  /api/auth/yo         → usuario del token
//   POST /api/auth/password   → cambiar la propia contraseña
// ---------------------------------------------------------------------------
import { Router } from 'express'

import { pool, query } from '../db.js'
import {
  hashPassword,
  publicUser,
  signToken,
  validatePassword,
  verifyPassword,
  findUserById,
} from '../lib/auth.js'
import { badRequest } from '../lib/roles.js'
import { requireAuth } from '../middleware/auth.js'
import { attemptsLimiter } from '../middleware/rate-limit.js'

const router = Router()

// Frena a quien prueba contraseñas: 10 intentos por minuto para cada correo.
const loginLimiter = attemptsLimiter({
  binding: 'LOGIN_LIMITER',
  limit: 10,
  periodMs: 60_000,
  keyOf: (req) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    return email ? `login:${email}` : ''
  },
  message: 'Demasiados intentos. Esperá un minuto y probá de nuevo.',
})

// La configuración inicial se hace una sola vez: muy pocos intentos.
const setupLimiter = attemptsLimiter({
  binding: 'SETUP_LIMITER',
  limit: 5,
  periodMs: 60_000,
  keyOf: () => 'setup',
  message: 'Demasiados intentos. Esperá un minuto y probá de nuevo.',
})

// Cambio de contraseña: mismo criterio que el login, por usuario.
const passwordLimiter = attemptsLimiter({
  binding: 'LOGIN_LIMITER',
  limit: 10,
  periodMs: 60_000,
  keyOf: (req) => (req.user ? `password:${req.user.id}` : ''),
  message: 'Demasiados intentos. Esperá un minuto y probá de nuevo.',
})

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const DUMMY_HASH = await hashPassword('chesystem-relleno-para-tiempo-constante')

const cleanEmail = (value) => String(value ?? '').trim().toLowerCase()

async function isConfigured() {
  const { rows } = await query(
    `select (select count(*) from sucursales) as sucursales,
            (select count(*) from usuarios)   as usuarios`,
  )
  return Number(rows[0].sucursales) > 0 && Number(rows[0].usuarios) > 0
}

router.get('/estado', async (req, res) => {
  res.json({ configurado: await isConfigured() })
})

router.post('/setup', setupLimiter, async (req, res) => {
  const sucursales = Array.isArray(req.body?.sucursales) ? req.body.sucursales : []
  const admin = req.body?.admin ?? {}

  if (!sucursales.length) throw badRequest('Cargá al menos una sucursal.')
  if (sucursales.length > 20) throw badRequest('Demasiadas sucursales.')
  for (const sucursal of sucursales) {
    if (!String(sucursal?.nombre ?? '').trim()) throw badRequest('Cada sucursal necesita un nombre.')
    if (!String(sucursal?.direccion ?? '').trim()) throw badRequest('Cada sucursal necesita una dirección.')
  }
  const nombre = String(admin.nombre ?? '').trim()
  const email = cleanEmail(admin.email)
  if (nombre.length < 2) throw badRequest('Escribí el nombre del dueño.')
  if (!EMAIL_RE.test(email)) throw badRequest('El correo no es válido.')
  const passwordError = validatePassword(admin.password)
  if (passwordError) throw badRequest(passwordError)

  const passwordHash = await hashPassword(admin.password)

  const client = await pool.connect()
  try {
    await client.query('begin')
    // Bloqueo para que dos configuraciones simultáneas no creen dos dueños.
    await client.query('lock table usuarios in exclusive mode')
    const { rows: count } = await client.query('select count(*)::int as n from usuarios')
    if (count[0].n > 0) {
      await client.query('rollback')
      const error = new Error('El sistema ya está configurado. Iniciá sesión.')
      error.status = 409
      error.code = 'already_configured'
      throw error
    }

    const branches = []
    for (const sucursal of sucursales) {
      const { rows } = await client.query(
        `insert into sucursales (nombre, nombre_corto, direccion, telefono)
         values ($1, $2, $3, $4) returning *`,
        [
          String(sucursal.nombre).trim().slice(0, 100),
          String(sucursal.nombreCorto ?? '').trim().slice(0, 40) || null,
          String(sucursal.direccion).trim().slice(0, 200),
          String(sucursal.telefono ?? '').trim().slice(0, 50) || null,
        ],
      )
      branches.push(rows[0])
    }

    const { rows: users } = await client.query(
      `insert into usuarios (nombre, email, password_hash, rol)
       values ($1, $2, $3, 'DUEÑO') returning *`,
      [nombre.slice(0, 100), email, passwordHash],
    )
    const usuario = users[0]

    await client.query(
      `insert into auditoria (id_usuario, nombre_usuario, rol, tipo, texto)
       values ($1, $2, $3, 'usuario', $4)`,
      [
        usuario.id_usuario,
        usuario.nombre,
        usuario.rol,
        `Configuró el sistema con ${branches.length} ${branches.length === 1 ? 'sucursal' : 'sucursales'} y creó la cuenta de administrador`,
      ],
    )
    await client.query('commit')

    res.status(201).json({ token: await signToken(usuario), usuario: publicUser(usuario) })
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
})

router.post('/login', loginLimiter, async (req, res) => {
  const email = cleanEmail(req.body?.email)
  const password = String(req.body?.password ?? '')
  if (!email || !password) throw badRequest('Ingresá tu correo y tu contraseña.')

  const { rows } = await query('select * from usuarios where email = $1', [email])
  const usuario = rows[0]
  // Mismo mensaje para "no existe" y "contraseña incorrecta": no se revela
  // qué correos están registrados.
  // Si el correo no existe se compara igual contra un hash de relleno, para
  // que la respuesta tarde lo mismo y no delate qué correos existen.
  const ok = await verifyPassword(password, usuario?.password_hash ?? DUMMY_HASH)
  if (!ok || !usuario) {
    const error = new Error('El correo o la contraseña no son correctos.')
    error.status = 401
    error.code = 'invalid_credentials'
    throw error
  }
  if (!usuario.activo) {
    const error = new Error('Esa cuenta está desactivada. Hablá con el dueño.')
    error.status = 403
    error.code = 'inactive'
    throw error
  }

  await query(
    `insert into auditoria (id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto)
     values ($1, $2, $3, $4, 'sesion', 'Inició sesión')`,
    [usuario.id_usuario, usuario.nombre, usuario.rol, usuario.id_sucursal_defecto],
  )

  res.json({ token: await signToken(usuario), usuario: publicUser(usuario) })
})

router.get('/yo', requireAuth, async (req, res) => {
  res.json({ usuario: publicUser(await findUserById(req.user.id)) })
})

router.post('/password', requireAuth, passwordLimiter, async (req, res) => {
  const actual = String(req.body?.actual ?? '')
  const nueva = String(req.body?.nueva ?? '')
  const passwordError = validatePassword(nueva)
  if (passwordError) throw badRequest(passwordError)

  const row = await findUserById(req.user.id)
  if (!(await verifyPassword(actual, row.password_hash))) {
    throw badRequest('La contraseña actual no es correcta.', 'invalid_credentials')
  }
  await query('update usuarios set password_hash = $2 where id_usuario = $1', [
    row.id_usuario,
    await hashPassword(nueva),
  ])
  await query(
    `insert into auditoria (id_usuario, nombre_usuario, rol, id_sucursal, tipo, texto)
     values ($1, $2, $3, $4, 'usuario', 'Cambió su contraseña')`,
    [row.id_usuario, row.nombre, row.rol, row.id_sucursal_defecto],
  )
  res.json({ ok: true })
})

export default router
