// ---------------------------------------------------------------------------
// Roles y permisos (mismo criterio que frontend/src/lib/constants.js).
//
// Dos roles (el negocio es chico):
//   · DUEÑO     → acceso total a las dos sucursales (ADMIN y SUPERADMIN igual,
//                 se mantienen por compatibilidad con el enum de Neon)
//   · EMPLEADO  → trabaja en SU sucursal: vende, cobra, carga y ajusta stock y
//                 pide/recibe transferencias. No anula ventas, no ve reportes,
//                 auditoría ni usuarios.
//
// El backend es quien decide: la interfaz solo esconde botones.
// ---------------------------------------------------------------------------

export const ROLES = ['DUEÑO', 'ADMIN', 'SUPERADMIN', 'EMPLEADO']

const OWNER_ROLES = new Set(['DUEÑO', 'ADMIN', 'SUPERADMIN'])
const GLOBAL_ROLES = OWNER_ROLES

const PERMISSIONS = {
  DUEÑO: ['ventas', 'caja', 'stock.ver', 'stock.editar', 'transferencias', 'ventas.cancelar', 'auditoria', 'usuarios', 'reportes'],
  ADMIN: ['ventas', 'caja', 'stock.ver', 'stock.editar', 'transferencias', 'ventas.cancelar', 'auditoria', 'usuarios', 'reportes'],
  SUPERADMIN: ['ventas', 'caja', 'stock.ver', 'stock.editar', 'transferencias', 'ventas.cancelar', 'auditoria', 'usuarios', 'reportes'],
  EMPLEADO: ['ventas', 'caja', 'stock.ver', 'stock.editar', 'transferencias'],
}

export const isOwner = (rol) => OWNER_ROLES.has(rol)

/** ¿El rol ve todas las sucursales (true) o solo la suya (false)? */
export const isGlobal = (rol) => GLOBAL_ROLES.has(rol)

/** Los roles de sucursal necesitan una sucursal asignada. */
export const needsBranch = (rol) => !isGlobal(rol)

export const can = (user, permiso) =>
  Boolean(user) && (PERMISSIONS[user.rol] ?? []).includes(permiso)

/** ¿Puede operar sobre esa sucursal? */
export const canUseBranch = (user, idSucursal) =>
  Boolean(user) && (isGlobal(user.rol) || (idSucursal && user.idSucursal === idSucursal))

export function forbidden(message = 'No tenés permiso para hacer esto.') {
  const error = new Error(message)
  error.status = 403
  error.code = 'forbidden'
  return error
}

export function badRequest(message, code = 'invalid_payload') {
  const error = new Error(message)
  error.status = 400
  error.code = code
  return error
}
