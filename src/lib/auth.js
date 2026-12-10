// ---------------------------------------------------------------------------
// Contraseñas (bcrypt) y sesiones (JWT).
// ---------------------------------------------------------------------------
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

import { env } from '../env.js'
import { query } from '../db.js'

const BCRYPT_ROUNDS = 11

export const MIN_PASSWORD = 8

export function validatePassword(password) {
  const value = String(password ?? '')
  if (value.length < MIN_PASSWORD) {
    return `La contraseña tiene que tener al menos ${MIN_PASSWORD} caracteres.`
  }
  if (value.length > 128) return 'La contraseña es demasiado larga.'
  return null
}

export const hashPassword = (password) => bcrypt.hash(String(password), BCRYPT_ROUNDS)

/** Compara contra un hash bcrypt. Devuelve false ante cualquier formato raro. */
export async function verifyPassword(password, hash) {
  if (!hash || !String(hash).startsWith('$2')) return false
  try {
    return await bcrypt.compare(String(password), hash)
  } catch {
    return false
  }
}

export function signToken(usuario) {
  return jwt.sign(
    { sub: usuario.id_usuario, rol: usuario.rol },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn, algorithm: 'HS256' },
  )
}

export function readToken(token) {
  return jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] })
}

/** Fila de `usuarios` → forma que viaja al frontend (sin el hash, nunca). */
export function publicUser(row) {
  if (!row) return null
  return {
    idUsuario: row.id_usuario,
    idSucursalDefecto: row.id_sucursal_defecto ?? null,
    nombre: row.nombre,
    email: row.email,
    rol: row.rol,
    activo: row.activo ? 1 : 0,
    fechaCreacion: row.fecha_creacion ? new Date(row.fecha_creacion).getTime() : null,
  }
}

export async function findUserById(id) {
  const { rows } = await query('select * from usuarios where id_usuario = $1', [id])
  return rows[0] ?? null
}
