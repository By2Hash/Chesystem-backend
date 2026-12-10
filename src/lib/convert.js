// ---------------------------------------------------------------------------
// Conversión entre el formato del dispositivo (IndexedDB) y Postgres.
//
//   dispositivo                         Postgres
//   camelCase                           snake_case
//   dinero en centavos (*Cents)         numeric(12,2) en pesos
//   fechas en epoch (ms)                timestamptz
//   booleanos 0 / 1                     boolean
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const uuid = (value) => {
  const text = String(value ?? '').trim()
  return UUID_RE.test(text) ? text.toLowerCase() : null
}

export const text = (value, max) => {
  if (value === null || value === undefined) return null
  const clean = String(value).trim()
  return clean ? clean.slice(0, max) : null
}

/** Centavos (entero) → pesos con dos decimales. Nunca negativo. */
export const money = (cents) => {
  const number = Number(cents)
  return Number.isFinite(number) ? (Math.max(0, Math.round(number)) / 100).toFixed(2) : '0.00'
}

/** Centavos con signo (para diferencias de caja). */
export const signedMoney = (cents) => {
  const number = Number(cents)
  return Number.isFinite(number) ? (Math.round(number) / 100).toFixed(2) : null
}

/** Cantidad con hasta 3 decimales, nunca negativa. */
export const quantity = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number * 1000) / 1000) : 0
}

/** Cantidad con signo (ajustes de stock). */
export const delta = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number * 1000) / 1000 : 0
}

export const unit = (value) => {
  const key = String(value ?? '').trim().toLowerCase()
  return key === 'kg' || key === 'pack' ? key : 'u'
}

export const order = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return 99
  return Math.min(32767, Math.max(0, Math.round(number)))
}

/** Epoch (ms) → ISO. Si no hay fecha válida, `fallback` (por defecto, ahora). */
export const timestamp = (value, fallback = new Date().toISOString()) => {
  if (value === null || value === undefined || value === '') return fallback
  const date = new Date(Number(value))
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString()
}

// ---------------------------------------------------------------------------
// Postgres → dispositivo
// ---------------------------------------------------------------------------

/** Columnas de dinero: precio_venta → precioVentaCents. */
const MONEY_COLUMNS = new Set([
  'precio_venta', 'costo', 'subtotal', 'descuento', 'total', 'monto', 'precio_unitario',
  'monto_apertura', 'monto_esperado', 'monto_contado', 'diferencia',
])

/** Columnas numéricas que no son dinero (pg las devuelve como texto). */
const NUMBER_COLUMNS = new Set([
  'stock_actual', 'stock_minimo', 'cantidad', 'cantidad_recibida', 'stock_disponible', 'orden',
])

const camel = (name) => name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())

/** Convierte una fila de Postgres al formato de IndexedDB. */
export function toClient(row, { omit = [] } = {}) {
  const out = {}
  for (const [key, value] of Object.entries(row)) {
    if (key === 'actualizado' || omit.includes(key)) continue
    if (MONEY_COLUMNS.has(key)) {
      out[`${camel(key)}Cents`] = value === null ? null : Math.round(Number(value) * 100)
    } else if (NUMBER_COLUMNS.has(key)) {
      out[camel(key)] = value === null ? null : Number(value)
    } else if (value instanceof Date) {
      out[camel(key)] = value.getTime()
    } else if (typeof value === 'boolean') {
      out[camel(key)] = value ? 1 : 0
    } else if (key === 'codigo_barras' && value === null) {
      // IndexedDB no indexa null en un índice único: se omite la clave.
      continue
    } else {
      out[camel(key)] = value
    }
  }
  return out
}
