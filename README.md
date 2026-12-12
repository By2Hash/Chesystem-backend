# CheSystem · Backend

API de CheSystem (Express 5 + Neon Postgres). En producción corre en
**Cloudflare Workers**; en desarrollo, con Node.

## Desarrollo local

Requisitos: **Node 22** o superior.

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
```

Completar en `.env`:

- `DATABASE_URL`: la cadena *Pooled connection* de Neon (conviene una branch
  de pruebas) o un Postgres local (`postgresql://usuario:clave@localhost:5432/base`).
- `JWT_SECRET`: una clave al azar de al menos 32 caracteres:
  `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

```bash
npm run db:ping                 # prueba la conexión
npm run db:schema -- --si       # crea / actualiza las tablas (idempotente)
npm run dev                     # API en http://localhost:3001
```

## Tests

25+ tests de integración contra un Postgres **real**. Borran todos los datos
de la base indicada, por eso usan `TEST_DATABASE_URL` y no `DATABASE_URL`:

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/chesystem_test npm test
```

## Producción (Cloudflare Workers)

1. Secretos (no van en `wrangler.jsonc`):
   ```bash
   npx wrangler secret put DATABASE_URL
   npx wrangler secret put JWT_SECRET
   ```
2. `CORS_ORIGIN` en `wrangler.jsonc`: la dirección del frontend.
3. Esquema en Neon (una vez, y cada vez que cambie `db/schema.sql`):
   `npm run db:schema -- --si` con el `DATABASE_URL` de producción en `.env`.
4. `npx wrangler deploy`.

**Plan de Workers:** hace falta **Workers Paid**. Verificar una contraseña con
bcrypt tarda bastante más que los 10 ms de CPU por pedido del plan gratuito, así
que el login, la configuración inicial y el alta de usuarios fallarían.

### Cómo se conecta a Neon (`src/db.js`)

- Consultas sueltas: HTTP (rápido, sin sesión).
- Transacciones (`pool.connect()`): un `Client` real por WebSocket que se abre y
  se cierra dentro del mismo pedido. Así `begin` / `commit` / `rollback` y
  `for update` funcionan de verdad: una venta que falla a mitad de camino no
  queda guardada a medias.
- Con una URL que no es de Neon (desarrollo, tests) se usa el driver `pg`.

### Seguridad

- Límite de intentos: 10 por minuto para cada correo en el login (limitador
  nativo de Cloudflare, `ratelimits` en `wrangler.jsonc`).
- Los errores 500 nunca devuelven el detalle interno al navegador; queda en los
  logs de Cloudflare (`npx wrangler tail`).
