// ---------------------------------------------------------------------------
// Contraseñas (bcrypt) y sesiones (JWT HS256 nativo con Web Crypto API).
// ---------------------------------------------------------------------------
import bcrypt from 'bcryptjs'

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

// ---------------------------------------------------------------------------
// Helpers JWT HS256 nativos (100% compatibles con Cloudflare Workers)
// ---------------------------------------------------------------------------
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? encoder.encode(input) : new Uint8Array(input)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlDecodeToBytes(str) {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function parseExpiresInSeconds(expiresIn) {
  if (typeof expiresIn === 'number') return expiresIn
  const match = String(expiresIn ?? '7d').trim().match(/^(\d+)([smhd])$/i)
  if (!match) return 7 * 24 * 60 * 60
  const amount = Number(match[1])
  const unit = match[2].toLowerCase()
  const multipliers = { s: 1, m: 60, h: 3600, d: 86400 }
  return amount * multipliers[unit]
}

async function getHmacKey(secret) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('JWT_SECRET no está definido o es inválido.')
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

export async function signToken(usuario) {
  const now = Math.floor(Date.now() / 1000)
  const exp = now + parseExpiresInSeconds(env.jwtExpiresIn)

  const headerPart = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payloadPart = base64UrlEncode(
    JSON.stringify({ sub: usuario.id_usuario, rol: usuario.rol, iat: now, exp }),
  )
  const data = `${headerPart}.${payloadPart}`

  const key = await getHmacKey(env.jwtSecret)
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data))

  return `${data}.${base64UrlEncode(signature)}`
}

export async function readToken(token) {
  const parts = String(token ?? '').split('.')
  if (parts.length !== 3) throw new Error('Token JWT malformado')

  const [headerPart, payloadPart, signaturePart] = parts
  const data = `${headerPart}.${payloadPart}`

  const key = await getHmacKey(env.jwtSecret)
  const signatureBytes = base64UrlDecodeToBytes(signaturePart)
  const valid = await crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(data))
  if (!valid) throw new Error('Firma JWT inválida')

  const payload = JSON.parse(decoder.decode(base64UrlDecodeToBytes(payloadPart)))
  const now = Math.floor(Date.now() / 1000)
  if (payload.exp && now >= payload.exp) {
    const err = new Error('Token expirado')
    err.name = 'TokenExpiredError'
    throw err
  }

  return payload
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
