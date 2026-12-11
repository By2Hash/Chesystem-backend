// ---------------------------------------------------------------------------
// Aplica backend/db/schema.sql sobre la base de Neon.
// Uso:  npm run db:schema -- --si
// El flag --si evita ejecutarlo sin querer.
// ---------------------------------------------------------------------------
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { pool, query, close } from './db.js'

if (!process.argv.includes('--si')) {
  console.log('Este script crea/actualiza tablas en tu base de Neon.')
  console.log('Ejecutalo de nuevo con:  npm run db:schema -- --si')
  process.exit(0)
}

const here = dirname(fileURLToPath(import.meta.url))

try {
  const sql = await readFile(join(here, '..', 'db', 'schema.sql'), 'utf8')
  // Varios comandos en un solo texto: necesitan una sesión (no van por HTTP).
  const client = await pool.connect()
  try {
    await client.query(sql)
  } finally {
    client.release()
  }
  console.log('✅ Esquema aplicado correctamente')

  const { rows } = await query(`
    select table_name
    from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
    order by table_name
  `)
  console.log(`   ${rows.length} tablas:`, rows.map((r) => r.table_name).join(', '))
} catch (error) {
  console.error('❌ Error al aplicar el esquema')
  console.error('  ', error.message)
  process.exitCode = 1
} finally {
  await close()
}
