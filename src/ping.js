// ---------------------------------------------------------------------------
// Health check de la conexión a Neon.
// Uso:  npm run db:ping
// ---------------------------------------------------------------------------
import { ping, query, close } from './db.js'

try {
  const { ahora, version } = await ping()
  console.log('✅ Conexión OK')
  console.log('   Hora del servidor:', ahora.toISOString())
  console.log('   Versión:', version.split(' ').slice(0, 2).join(' '))

  const { rows } = await query(`
    select table_name
    from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
    order by table_name
  `)

  if (rows.length === 0) {
    console.log('   Tablas: (ninguna todavía — corré `npm run db:schema`)')
  } else {
    console.log(`   Tablas (${rows.length}):`, rows.map((r) => r.table_name).join(', '))
  }
} catch (error) {
  console.error('❌ No se pudo conectar a Neon')
  console.error('  ', error.message)
  process.exitCode = 1
} finally {
  await close()
}
