// ---------------------------------------------------------------------------
// Router principal de la API (`/api`).
// Todo, salvo /health y /auth (login y configuración inicial), exige sesión.
// ---------------------------------------------------------------------------
import { Router } from 'express'
import health from './health.js'
import inventario from './inventario.js'
import auth from './auth.js'
import usuarios from './usuarios.js'
import sync from './sync.js'
import reportes from './reportes.js'
import { SERVICE, VERSION } from '../version.js'

const router = Router()

router.get('/', (req, res) => {
  res.json({
    service: SERVICE,
    version: VERSION,
    endpoints: {
      health: 'GET /api/health',
      estado: 'GET /api/auth/estado',
      setup: 'POST /api/auth/setup',
      login: 'POST /api/auth/login',
      yo: 'GET /api/auth/yo',
      password: 'POST /api/auth/password',
      usuarios: 'GET|POST /api/usuarios · PUT /api/usuarios/:id',
      push: 'POST /api/sync/push',
      pull: 'GET /api/sync/pull?desde=ISO',
      reportes: 'GET /api/reportes/ventas?desde=&hasta=&sucursal=',
      inventarioSync: 'POST /api/inventario/sync (migración, solo dueño)',
      inventarioResumen: 'GET /api/inventario/resumen',
    },
  })
})

router.use('/health', health)
router.use('/auth', auth)
router.use('/usuarios', usuarios)
router.use('/sync', sync)
router.use('/reportes', reportes)
router.use('/inventario', inventario)

export default router
