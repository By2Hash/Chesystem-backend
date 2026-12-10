// Script temporal: respalda y vacía la base para entregar el sistema limpio.
// Se borra después de usarlo. No se commitea.
import { writeFile } from 'node:fs/promises'
import { pool, query, close } from './src/db.js'

const TODAS = [
  'ajustes',
  'auditoria',
  'caja_movimientos',
  'caja_sesiones',
  'categorias',
  'detalle_transferencias',
  'detalle_ventas',
  'inventarios',
  'pagos_venta',
  'productos',
  'productos_alias',
  'sincronizacion',
  'sucursales',
  'transferencias',
  'transferencias_eventos',
  'usuarios',
  'ventas',
  'ventas_perdidas',
]

// Orden hijos -> padres (evita violar claves foráneas).
const VACIAR = [
  'detalle_ventas',
  'pagos_venta',
  'ventas_perdidas',
  'ventas',
  'detalle_transferencias',
  'transferencias_eventos',
  'transferencias',
  'caja_movimientos',
  'caja_sesiones',
  'inventarios',
  'productos_alias',
  'productos',
  'categorias',
  'ajustes',
  'auditoria',
  'sincronizacion',
]

const contar = async () => {
  const salida = {}
  for (const t of TODAS) {
    const { rows } = await query(`select count(*)::int as n from "${t}"`)
    salida[t] = rows[0].n
  }
  return salida
}

// 1. Respaldo completo antes de tocar nada.
const backup = {}
for (const t of TODAS) {
  const { rows } = await query(
    `select coalesce(json_agg(x), '[]'::json) as filas from (select * from "${t}") x`,
  )
  backup[t] = rows[0].filas
}
const antes = await contar()
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const archivo = `C:\\Users\\baupe\\AppData\\Local\\Temp\\opencode\\backup-chesystem-${stamp}.json`
await writeFile(
  archivo,
  JSON.stringify({ creado: new Date().toISOString(), base: 'neon-chesystem', conteos: antes, tablas: backup }, null, 2),
  'utf8',
)
console.log('respaldo:', archivo)
console.log('filas antes:', JSON.stringify(antes))

// 2. Borrado en una sola transacción.
const client = await pool.connect()
try {
  await client.query('begin')
  for (const t of VACIAR) {
    const r = await client.query(`delete from "${t}"`)
    console.log(`delete ${t}: ${r.rowCount}`)
  }
  await client.query('commit')
  console.log('commit OK')
} catch (error) {
  await client.query('rollback').catch(() => {})
  console.error('rollback por error:', error.message)
  process.exitCode = 1
} finally {
  client.release()
}

// 3. Verificación.
const despues = await contar()
console.log('filas después:', JSON.stringify(despues))
const { rows: usuarios } = await query(
  'select nombre, email, rol, activo from usuarios order by nombre',
)
console.log('usuarios que quedan:', usuarios)
const { rows: sucursales } = await query('select nombre, nombre_corto from sucursales order by nombre')
console.log('sucursales que quedan:', sucursales)

await close()
