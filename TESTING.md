# Testing completo de CheSystem

**Fecha:** 9 de diciembre de 2026
**Alcance:** PWA offline-first (React + Dexie), API (Express + Neon), base de datos, importación de planillas, sincronización y roles.
**Resultado:** ✅ lint y build limpios, **25/25 tests de API** y **29/29 verificaciones E2E** en verde. Se encontró y corrigió la causa de las alertas de stock masivas. No se tocó la base de producción durante esta ronda.

---

## 1. Resumen ejecutivo

| Área | Estado | Qué se verificó |
|---|---|---|
| Configuración inicial | ✅ | Alta del dueño, dos sucursales, primer ingreso y pull completo |
| Login / sesión | ✅ | Login online, persistencia de sesión y recarga sin perder datos |
| Panel | ✅ | KPIs, cajas, más vendidos, reportes y alertas de stock corregidas |
| Inventario | ✅ | Alta de producto con categoría nueva, búsqueda, stock y mínimo |
| Carga masiva | ✅ | CSV con dos productos, stock 0 y mínimo 0 |
| Punto de venta | ✅ | Venta en efectivo, comprobante y venta sin conexión |
| Caja | ✅ | Apertura con fondo, ingreso, egreso y cierre con arqueo |
| Transferencias | ✅ | Solicitud → despacho → recepción, con stock de ida y vuelta |
| Historial | ✅ | Comprobante y anulación con devolución de stock |
| Usuarios | ✅ | Alta de empleado y **baja definitiva** de cuenta sin historial |
| Auditoría | ✅ | Configuración, anulación de venta y movimientos de caja |
| Ajustes / respaldo | ✅ | Export JSON descargable y conteo local |
| Offline / PWA | ✅ | Banner sin conexión, venta offline y cola que se vacía al reconectar |

- `npm run lint` → sin errores.
- `npm run build` → correcto (321 módulos, PWA con 39 entradas precacheadas y `dist/sw.js`).
- `npm test` (backend) → **25 tests, 8 suites, 0 fallas** (~90 s).
- E2E navegador real → **29/29 checks**, 0 respuestas 5xx y solo el error de consola esperado del modo offline (`ERR_INTERNET_DISCONNECTED`).

---

## 2. Cómo se probó

1. **Estático:** `npm run lint` y `npm run build` en el workspace.
2. **Integración de API:** suite de `backend/test/api.test.js` contra una **branch descartable de Neon** (`br-super-silence-b5shcmpc`, proyecto `dark-mountain-41998502`, padre `main`). La suite recrea el esquema, así que nunca se apunta a producción.
3. **E2E de navegador:** Chromium headless (Playwright core 1.65.2), contexto nuevo por corrida, viewport 1440×950, locale `es-AR`, zona `America/Argentina/Cordoba`. API en `localhost:3002` y Vite en `localhost:5174`, ambos apuntando a la branch.
4. **Casos de borde de API:** pruebas directas de `DELETE /api/usuarios/:id` (permisos, cuenta propia, inexistente, con historial y sin historial).
5. **Limpieza:** la branch se truncó al terminar y la base de producción no se modificó.

> El análisis inicial de datos reales (2.308 productos, 4.616 inventarios, 3.411 alertas) se hizo antes de esta ronda sobre una copia de producción en los puertos 3001/5173. Las conclusiones de la sección 3 siguen siendo válidas; la corrección se verificó después en la branch.

---

## 3. La alerta de stock: no era “stock viejo”

La pregunta original fue si las alertas aparecían porque el stock estaba viejo. **No.** El problema era la regla que decidía cuándo alertar.

### Causa

En `frontend/src/lib/db.js` y en el bucle de `DashboardPage.jsx`:

```js
if (qty <= 0 || qty < min * 0.5) → crítica
else if (qty < min)              → baja
```

Con `stockMinimo = 0` en todas las filas (la importación no trae mínimos), **cualquier producto con stock 0 se marcaba como crítico**. Además, un producto sin fila de inventario en una sucursal se leía como `qty = 0, min = 0`, y también entraba como crítico. En producción eso daba 3.411 alertas:

| Sucursal | Productos | En cero |
|---|---|---|
| Rosario de Santa Fe | 2.308 | 1.103 |
| Dr. Agustín Garzón Agulla (nunca operó) | 2.308 | 2.308 |
| **Total** | | **3.411** |

El KPI además mostraba el número de críticos (`3.411`) con el texto “artículos por debajo del mínimo”, aunque en realidad eran productos **sin stock**.

### Corrección aplicada

1. `stockStatus(qty, min)`:
   - `min <= 0` ya no genera “crítico”: sin mínimo definido no hay umbral contra el cual alertar.
   - `qty = 0` con mínimo > 0 sigue siendo crítico (es una reposición real).
2. `DashboardPage`:
   - ignora productos **sin fila de inventario** en esa sucursal;
   - ignora filas con `stockMinimo = 0`;
   - indexa el inventario en un `Map` (`sucursal:producto`) para no recorrer toda la tabla dentro del doble bucle;
   - el KPI ahora vale `alerts.length` y el texto secundario dice `N en estado crítico` (o “Artículos por debajo del mínimo” si no hay críticos).
3. Se verificó en el E2E: con Salame (10/5), Bondiola (6/8) y Queso (0/0), el panel muestra **3 alertas**, ninguna por el producto con mínimo 0, y el KPI coincide con el detalle.

**Pendiente de decisión de negocio:** mientras no se puedan definir mínimos reales (hallazgo P1-2), el panel ya no inventa alertas, pero tampoco avisa de los productos en cero. Si se quiere un aviso de “sin stock”, conviene un KPI separado y no mezclarlo con “bajo mínimo”.

---

## 4. Módulos y flujos verificados (E2E)

| # | Flujo | Resultado |
|---|---|---|
| 1 | Configuración inicial con dueño y dos sucursales | ✅ |
| 2 | Panel vacío: KPI de alertas en 0 | ✅ |
| 3 | Alta de producto con categoría nueva, código, precio, costo, stock 10 y mínimo 5 | ✅ |
| 4 | Importación CSV de 2 productos (Queso 0/0 y Bondiola 6/8) | ✅ |
| 5 | Alertas: 3 reales, 0 falsas por mínimo 0, KPI = detalle | ✅ |
| 6 | Venta en efectivo y comprobante `V-XXXX-0001` | ✅ |
| 7 | Apertura de caja con fondo de $10.000 | ✅ |
| 8 | Ingreso de $500 y egreso de $200 con notas | ✅ |
| 9 | Cierre de caja con arqueo y confirmación escribiendo el texto | ✅ |
| 10 | Transferencia: solicitud, despacho y recepción (stock sale del origen y entra al destino) | ✅ |
| 11 | Historial: abrir comprobante del ticket | ✅ |
| 12 | Anulación de venta escribiendo el código y devolución de stock | ✅ |
| 13 | Alta de empleado con sucursal asignada | ✅ |
| 14 | El dueño no ve el botón para eliminarse a sí mismo | ✅ |
| 15 | Baja definitiva de una cuenta sin historial | ✅ |
| 16 | Auditoría: configuración inicial, anulación y caja | ✅ |
| 17 | Respaldo JSON descargable | ✅ |
| 18 | Ajustes: conteo de datos locales | ✅ |
| 19 | Modo offline: banner “Sin conexión” | ✅ |
| 20 | Venta completa sin red | ✅ |
| 21 | Reconexión: 20 cambios pendientes → cola vaciada | ✅ |
| 22 | Recarga: sesión y datos persisten (vuelve a la misma pantalla) | ✅ |

Durante toda la corrida: **0 respuestas 5xx**. El único error de consola fue el `fetch` fallido esperado mientras el contexto estaba offline.

### Nota de rendimiento

En la branch gratuita de Neon cada `sync/push` tarda entre 10 y 25 s y cada `pull` entre 2 y 4 s. No es un problema de la app, pero conviene esperar la cola (hasta 60 s) antes de cerrar el navegador en pruebas o demos.

---

## 5. Baja definitiva de cuentas (verificada)

`DELETE /api/usuarios/:id` (solo dueño) aplica estas reglas:

| Caso | Resultado esperado | Verificado |
|---|---|---|
| Dueño intenta borrarse a sí mismo | `400 self_delete` | ✅ |
| ID inexistente | `404` | ✅ |
| Empleado intenta borrar una cuenta | `403` | ✅ |
| Empleado con ventas/cajas/transferencias | `409 usuario_con_historial` con detalle (“tiene 1 caja en el sistema…”) | ✅ |
| Empleado sin historial | `200` y desaparece de la lista | ✅ |
| Registro de la acción | Se escribe en `auditoria` | ✅ |

En la UI: el dueño ve el botón de eliminar solo en cuentas de empleado; la confirmación exige escribir el correo. La lista local del dispositivo se sincroniza al abrir Usuarios, de modo que la cuenta borrada también desaparece de otros equipos.

---

## 6. Hallazgos

### P1 — Riesgo de datos u operación

#### P1-1. Se puede vender sin caja abierta → la caja no cuadra
`PosPage.jsx` no exige una sesión de caja abierta para cobrar. En la prueba inicial se registraron ventas en efectivo antes de abrir la caja y el cierre calculó el esperado solo con la sesión abierta, dejando esas ventas fuera del arqueo.

> **Recomendación:** bloquear el cobro sin caja abierta (con acceso directo para abrirla) o sumar al esperado todas las ventas en efectivo del día, estén o no en la sesión.

#### P1-2. El stock mínimo no se puede editar en productos existentes
- En la tabla, “Mínimo” es texto de solo lectura (`StockPage.jsx:347`).
- En el modal, el campo está bloqueado para productos existentes (`readOnly={!isNew}`, `StockPage.jsx:787`).
- El texto de ayuda dice lo contrario: “el mínimo se edita por sucursal desde la fila”.

**Consecuencia:** las filas importadas quedan con `stock_minimo = 0` y la alerta nunca se puede calibrar.

> **Recomendación:** habilitar el mínimo por sucursal en la fila o en el modal y corregir el texto.

#### P1-3. Suite de tests destructiva
`backend/test/api.test.js` hace `drop schema public cascade` y solo corre si existe `TEST_DATABASE_URL`.

> **Estado:** el script temporal `backend/tmp-reset.mjs` ya se eliminó. La recomendación sigue: usar siempre una branch descartable, documentarlo y agregar una guarda que aborte si la URL apunta al host de producción.

### P2 — Funcionalidad incorrecta o confusa

| # | Hallazgo | Estado |
|---|---|---|
| P2-1 | Las alertas mezclaban “sin stock” con “bajo mínimo” | ✅ **Corregido** en esta ronda |
| P2-2 | `nombre_corto` de sucursales quedó como “Sucursal 1/2” | Abierto (dato) |
| P2-3 | El aviso de pago dividido muestra un solo método (`PosPage.jsx:321`) | Abierto |
| P2-4 | No se puede guardar un producto existente sin código de barras (`/^\d{8,14}$/`) | Abierto |
| P2-5 | El importador acepta códigos repetidos y descarta filas sin avisar | Abierto |
| P2-6 | `/api/auth/estado` puede devolver un 500 crudo si la base está caída | Abierto |
| P2-7 | Escanear dos veces un producto sin stock duplica la venta perdida | Abierto |

### P3 — Detalles de UX

| # | Detalle |
|---|---|
| P3-1 | “Volver a bajar todo” reemplaza el estado local sin confirmación |
| P3-2 | Al elegir “Nueva categoría…” el foco no salta al campo nuevo |
| P3-3 | Con un modal abierto, “Cerrar sesión” del topbar no responde |
| P3-4 | El selector de filas por página se lee “Mostrar [50]”, sin unidad |
| P3-5 | La configuración inicial sobre una base ya configurada crea sucursales duplicadas |
| P3-6 | Un empleado que entra a una ruta sin permiso es redirigido sin explicación |

---

## 7. Entorno de prueba y estado de la base

- Branch: `br-super-silence-b5shcmpc` (Neon, proyecto `dark-mountain-41998502`, padre `main`).
- La branch se truncó antes y después de las corridas.
- **La base de producción no se tocó en esta ronda.** El relevamiento inicial (sección 3) fue de solo lectura.
- Advertencia: nunca definir `TEST_DATABASE_URL` con la URL de producción. La suite borra el esquema.

La app quedó con:

- `frontend/src/lib/db.js` → `stockStatus` corregido.
- `frontend/src/features/dashboard/DashboardPage.jsx` → alertas filtradas, índice de inventario y KPI coherente.
- `backend/src/routes/usuarios.js` → `DELETE /api/usuarios/:id` con permisos y control de historial.
- `frontend/src/features/users/UsersPage.jsx`, `lib/actions.js`, `lib/api.js` → baja definitiva desde la UI.

---

## 8. Checklist manual pendiente (no cubierto por el E2E)

- [ ] Lector de código de barras físico y teclado numérico en el POS.
- [ ] Impresora de tickets (si se usa) y comprobante impreso.
- [ ] Instalación de la PWA en un celular/tablet real y uso con pantalla chica.
- [ ] Dos dispositivos vendiendo a la vez sobre el mismo stock (conflictos de sincronización).
- [ ] Próxima planilla real de Excel: revisar códigos repetidos y filas sin nombre (P2-5).
- [ ] Definir `stock_minimo` real por producto y sucursal (P1-2) y decidir si se muestra un KPI de “sin stock”.
- [ ] Decidir el comportamiento de venta sin caja abierta (P1-1).

---

## 9. Cómo correr los tests

> ⚠️ `backend/test/api.test.js` hace `drop schema public cascade`. **Nunca** lo apuntes a la base real.

```bash
# 1. Crear una branch descartable en Neon (o una base local).
# 2. Exportar SOLO esa URL:
set TEST_DATABASE_URL=postgres://...branch-descartable...
set JWT_SECRET=secreto-de-prueba

# 3. Suite de API (25 tests)
npm test --prefix backend

# 4. Estático
npm run lint
npm run build
```

Para el E2E se usó un script Playwright temporal (fuera del repo) con un contexto nuevo por corrida, la API apuntando a la branch y Vite en otro puerto. Los pasos manuales equivalentes son los de la tabla de la sección 4.

---

## 10. Anexo — datos de la corrida E2E (branch)

| Dato | Valor |
|---|---|
| Dueño | `ana@chesystem.test` / `clave-segura-2026` |
| Sucursales | Sucursal Centro (Centro), Sucursal Norte (Norte) |
| Producto | Salame criollo, `7791234567890`, $8.500, costo $5.200, stock 10, mínimo 5 |
| Importados | Queso cremoso (0/0), Bondiola (6/8) |
| Empleado creado y eliminado | `beto@chesystem.test` |
| Venta | 1 Salame criollo, efectivo, $8.500 (anulada después) |
| Caja | Apertura $10.000, ingreso $500, egreso $200, cierre por $10.300 |
| Transferencia | 2 Salame criollo entre sucursales, completada |
| Offline | Venta local + 20 cambios sincronizados al reconectar |

Toda la branch se truncó al finalizar.
