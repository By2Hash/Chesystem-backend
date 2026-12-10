// ---------------------------------------------------------------------------
// Autenticación y autorización de cada pedido.
//
//   requireAuth          → exige un token válido de un usuario ACTIVO
//   requirePermission(p) → además exige un permiso (ver lib/roles.js)
//
// El usuario se vuelve a leer de la base en cada pedido: si el dueño lo
// desactiva o le cambia el rol, el cambio rige en el acto aunque el token
// todavía no haya vencido.
// ---------------------------------------------------------------------------
import { findUserById, readToken } from '../lib/auth.js'
import { can, forbidden } from '../lib/roles.js'

function unauthorized(message = 'Tenés que iniciar sesión.') {
  const error = new Error(message)
  error.status = 401
  error.code = 'unauthorized'
  return error
}

export async function requireAuth(req, res, next) {
  const header = req.get('authorization') ?? ''
  const [scheme, token] = header.split(' ')
  if (scheme !== 'Bearer' || !token) return next(unauthorized())

  let payload
  try {
    payload = await readToken(token)
  } catch {
    return next(unauthorized('La sesión venció. Volvé a iniciar sesión.'))
  }

  const row = await findUserById(payload.sub)
  if (!row || !row.activo) return next(unauthorized('La cuenta no existe o está desactivada.'))

  req.user = {
    id: row.id_usuario,
    nombre: row.nombre,
    email: row.email,
    rol: row.rol,
    idSucursal: row.id_sucursal_defecto ?? null,
  }
  next()
}

export function requirePermission(permiso) {
  return (req, res, next) => {
    if (!can(req.user, permiso)) return next(forbidden())
    next()
  }
}
