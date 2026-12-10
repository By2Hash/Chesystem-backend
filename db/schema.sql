-- ===========================================================================
-- CheSystem · Esquema de Postgres (Neon)
--
-- Este archivo es la FUENTE DE VERDAD del modelo de datos. Está escrito para
-- poder aplicarse varias veces sin romper nada (idempotente) y refleja
-- exactamente lo que existe hoy en Neon, más las tablas y columnas que el
-- frontend necesita y que se agregaron para la versión final.
--
-- Equivalencias con IndexedDB (frontend/src/lib/db.js):
--   · misma tabla y misma columna, en camelCase
--   · dinero: numeric(12,2) acá → entero en CENTAVOS allá (*Cents)
--   · fechas: timestamptz acá → epoch en milisegundos allá
--   · booleanos: boolean acá → 0 / 1 allá
--
-- Uso:  npm run db:schema --workspace backend -- --si
-- ===========================================================================

create extension if not exists "uuid-ossp";

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'rol_usuario' and n.nspname = 'public') then
    create type rol_usuario as enum ('ADMIN', 'DUEÑO', 'EMPLEADO', 'SUPERADMIN');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'estado_transferencia' and n.nspname = 'public') then
    create type estado_transferencia as enum ('PENDIENTE', 'EN_TRANSITO', 'COMPLETADA', 'CANCELADA');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'metodo_pago_enum' and n.nspname = 'public') then
    create type metodo_pago_enum as enum ('EFECTIVO', 'TRANSFERENCIA');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'estado_venta' and n.nspname = 'public') then
    create type estado_venta as enum ('COMPLETADA', 'CANCELADA');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'estado_caja' and n.nspname = 'public') then
    create type estado_caja as enum ('ABIERTA', 'CERRADA');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where t.typname = 'tipo_movimiento_caja' and n.nspname = 'public') then
    create type tipo_movimiento_caja as enum ('INGRESO', 'EGRESO');
  end if;
end $$;

-- Formas de pago que usa el punto de venta.
alter type metodo_pago_enum add value if not exists 'DEBITO';
alter type metodo_pago_enum add value if not exists 'CREDITO';
alter type metodo_pago_enum add value if not exists 'QR';
alter type metodo_pago_enum add value if not exists 'MIXTO';

-- ---------------------------------------------------------------------------
-- Categorías (proveedores / rubros)
-- ---------------------------------------------------------------------------
create table if not exists categorias (
  id_categoria uuid primary key default uuid_generate_v4(),
  nombre       varchar(100) not null,
  descripcion  text,
  constraint categorias_nombre_key unique (nombre)
);

-- ---------------------------------------------------------------------------
-- Sucursales
-- ---------------------------------------------------------------------------
create table if not exists sucursales (
  id_sucursal    uuid primary key default uuid_generate_v4(),
  nombre         varchar(100) not null,
  nombre_corto   varchar(40),
  direccion      varchar(200) not null,
  telefono       varchar(50),
  activa         boolean default true,
  fecha_creacion timestamptz default current_timestamp
);

alter table sucursales add column if not exists nombre_corto varchar(40);

-- ---------------------------------------------------------------------------
-- Usuarios
-- ---------------------------------------------------------------------------
create table if not exists usuarios (
  id_usuario           uuid primary key default uuid_generate_v4(),
  id_sucursal_defecto  uuid references sucursales(id_sucursal) on delete set null,
  nombre               varchar(100) not null,
  email                varchar(100) not null,
  password_hash        varchar(255) not null,
  rol                  rol_usuario not null default 'EMPLEADO',
  activo               boolean default true,
  fecha_creacion       timestamptz default current_timestamp,
  constraint usuario_email_key unique (email)
);

-- ---------------------------------------------------------------------------
-- Productos
-- ---------------------------------------------------------------------------
create table if not exists productos (
  id_producto         uuid primary key default uuid_generate_v4(),
  id_categoria        uuid references categorias(id_categoria) on delete set null,
  codigo_barras       varchar(100),
  nombre              varchar(150) not null,
  descripcion         text,
  precio_venta        numeric(12,2) not null default 0,
  costo               numeric(12,2) not null default 0,
  unidad              varchar(10) not null default 'u',
  orden               smallint not null default 99,
  activo              boolean default true,
  fecha_creacion      timestamptz default current_timestamp,
  fecha_actualizacion timestamptz default current_timestamp,
  constraint productos_codigo_barras_key unique (codigo_barras)
);

alter table productos add column if not exists costo  numeric(12,2) not null default 0;
alter table productos add column if not exists unidad varchar(10) not null default 'u';
alter table productos add column if not exists orden  smallint not null default 99;

-- ---------------------------------------------------------------------------
-- Inventarios (stock por sucursal)
-- ---------------------------------------------------------------------------
create table if not exists inventarios (
  id_inventario        uuid primary key default uuid_generate_v4(),
  id_sucursal          uuid not null references sucursales(id_sucursal) on delete cascade,
  id_producto          uuid not null references productos(id_producto) on delete cascade,
  stock_actual         numeric(10,3) not null default 0,
  stock_minimo         numeric(10,3) not null default 0,
  ultima_actualizacion timestamptz default current_timestamp,
  constraint uq_sucursal_producto unique (id_sucursal, id_producto)
);

-- ---------------------------------------------------------------------------
-- Ventas
-- ---------------------------------------------------------------------------
create table if not exists ventas (
  id_venta    uuid primary key default uuid_generate_v4(),
  codigo      varchar(20),
  id_sucursal uuid not null references sucursales(id_sucursal),
  id_usuario  uuid not null references usuarios(id_usuario),
  fecha_venta timestamptz not null default current_timestamp,
  subtotal    numeric(12,2) not null default 0,
  descuento   numeric(12,2) not null default 0,
  total       numeric(12,2) not null,
  metodo_pago metodo_pago_enum not null default 'EFECTIVO',
  estado      estado_venta not null default 'COMPLETADA'
);

alter table ventas add column if not exists codigo    varchar(20);
alter table ventas add column if not exists subtotal  numeric(12,2) not null default 0;
alter table ventas add column if not exists descuento numeric(12,2) not null default 0;
alter table ventas add column if not exists estado    estado_venta not null default 'COMPLETADA';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ventas_codigo_key') then
    alter table ventas add constraint ventas_codigo_key unique (codigo);
  end if;
end $$;

-- Detalle de venta. `id_producto` puede ser nulo para ítems manuales (algo que
-- se cobra sin estar cargado en el inventario).
create table if not exists detalle_ventas (
  id_detalle       uuid primary key default uuid_generate_v4(),
  id_venta         uuid not null references ventas(id_venta) on delete cascade,
  id_producto      uuid references productos(id_producto),
  nombre_producto  varchar(150),
  cantidad         numeric(10,3) not null,
  precio_unitario  numeric(12,2) not null,
  subtotal         numeric(12,2) not null
);

alter table detalle_ventas alter column id_producto drop not null;
alter table detalle_ventas add column if not exists nombre_producto varchar(150);

-- Pagos de una venta (permite pago dividido).
create table if not exists pagos_venta (
  id_pago  uuid primary key default uuid_generate_v4(),
  id_venta uuid not null references ventas(id_venta) on delete cascade,
  metodo   metodo_pago_enum not null,
  monto    numeric(12,2) not null,
  constraint pagos_venta_monto_check check (monto > 0)
);

-- ---------------------------------------------------------------------------
-- Transferencias entre sucursales
-- ---------------------------------------------------------------------------
create table if not exists transferencias (
  id_transferencia   uuid primary key default uuid_generate_v4(),
  codigo             varchar(20),
  id_sucursal_origen  uuid not null references sucursales(id_sucursal),
  id_sucursal_destino uuid not null references sucursales(id_sucursal),
  id_usuario_envia    uuid not null references usuarios(id_usuario),
  id_usuario_recibe   uuid references usuarios(id_usuario),
  estado              estado_transferencia not null default 'PENDIENTE',
  fecha_envio         timestamptz default current_timestamp,
  fecha_recepcion     timestamptz,
  constraint chk_sucursales_distintas check (id_sucursal_origen <> id_sucursal_destino)
);

alter table transferencias add column if not exists codigo varchar(20);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transferencias_codigo_key') then
    alter table transferencias add constraint transferencias_codigo_key unique (codigo);
  end if;
end $$;

create table if not exists detalle_transferencias (
  id_detalle_transf  uuid primary key default uuid_generate_v4(),
  id_transferencia   uuid not null references transferencias(id_transferencia) on delete cascade,
  id_producto        uuid not null references productos(id_producto),
  cantidad           numeric(10,3) not null,
  cantidad_recibida  numeric(10,3)
);

alter table detalle_transferencias add column if not exists cantidad_recibida numeric(10,3);

-- Historial de estados de una transferencia (quién la pidió, despachó, recibió o
-- canceló, y cuándo). Se guarda aparte para no perder el rastro.
create table if not exists transferencias_eventos (
  id_evento        uuid primary key default uuid_generate_v4(),
  id_transferencia uuid not null references transferencias(id_transferencia) on delete cascade,
  id_usuario       uuid references usuarios(id_usuario),
  estado           estado_transferencia not null,
  nota             text,
  fecha_creacion   timestamptz not null default current_timestamp
);

-- ---------------------------------------------------------------------------
-- Caja
-- ---------------------------------------------------------------------------
create table if not exists caja_sesiones (
  id_sesion            uuid primary key default uuid_generate_v4(),
  id_sucursal          uuid not null references sucursales(id_sucursal),
  id_usuario_apertura  uuid not null references usuarios(id_usuario),
  id_usuario_cierre    uuid references usuarios(id_usuario),
  fecha_apertura       timestamptz not null default current_timestamp,
  monto_apertura       numeric(12,2) not null default 0,
  fecha_cierre         timestamptz,
  monto_esperado       numeric(12,2),
  monto_contado        numeric(12,2),
  diferencia           numeric(12,2),
  estado               estado_caja not null default 'ABIERTA',
  notas                text
);

create table if not exists caja_movimientos (
  id_movimiento  uuid primary key default uuid_generate_v4(),
  id_sesion      uuid not null references caja_sesiones(id_sesion) on delete cascade,
  id_usuario     uuid not null references usuarios(id_usuario),
  tipo           tipo_movimiento_caja not null,
  monto          numeric(12,2) not null,
  nota           text,
  fecha_creacion timestamptz not null default current_timestamp,
  constraint caja_movimientos_monto_check check (monto > 0)
);

-- ---------------------------------------------------------------------------
-- Auditoría (solo lectura: la escribe el sistema, nunca el usuario)
-- ---------------------------------------------------------------------------
create table if not exists auditoria (
  id_auditoria   uuid primary key default uuid_generate_v4(),
  id_usuario     uuid references usuarios(id_usuario) on delete set null,
  nombre_usuario varchar(100) not null,
  rol            varchar(20),
  id_sucursal    uuid references sucursales(id_sucursal) on delete set null,
  tipo           varchar(30) not null,
  texto          text not null,
  fecha_creacion timestamptz not null default current_timestamp
);

-- ---------------------------------------------------------------------------
-- Cola de sincronización (la usa el frontend offline; la API la vacía)
-- ---------------------------------------------------------------------------
create table if not exists sincronizacion (
  id_sincronizacion      uuid primary key default uuid_generate_v4(),
  entidad                varchar(40) not null,
  operacion              varchar(20) not null,
  id_entidad             text not null,
  payload                jsonb,
  sincronizado           boolean not null default false,
  fecha_creacion         timestamptz not null default current_timestamp,
  fecha_sincronizacion   timestamptz
);

-- ---------------------------------------------------------------------------
-- Ajustes clave/valor (contadores de códigos, dispositivo, preferencias)
-- ---------------------------------------------------------------------------
create table if not exists ajustes (
  clave       varchar(60) primary key,
  valor       jsonb,
  actualizado timestamptz not null default current_timestamp
);

-- ---------------------------------------------------------------------------
-- Restricciones que las tablas existentes no traen por `if not exists`
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'productos_precio_venta_check') then
    alter table productos add constraint productos_precio_venta_check check (precio_venta >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'productos_costo_check') then
    alter table productos add constraint productos_costo_check check (costo >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'productos_unidad_check') then
    alter table productos add constraint productos_unidad_check check (unidad in ('u', 'kg', 'pack'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'inventarios_stock_actual_check') then
    alter table inventarios add constraint inventarios_stock_actual_check check (stock_actual >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ventas_total_check') then
    alter table ventas add constraint ventas_total_check check (total >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'detalle_ventas_cantidad_check') then
    alter table detalle_ventas add constraint detalle_ventas_cantidad_check check (cantidad > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'detalle_ventas_precio_unitario_check') then
    alter table detalle_ventas add constraint detalle_ventas_precio_unitario_check check (precio_unitario >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'detalle_ventas_subtotal_check') then
    alter table detalle_ventas add constraint detalle_ventas_subtotal_check check (subtotal >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'detalle_transferencias_cantidad_check') then
    alter table detalle_transferencias add constraint detalle_transferencias_cantidad_check check (cantidad > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'detalle_transferencias_recibida_check') then
    alter table detalle_transferencias add constraint detalle_transferencias_recibida_check
      check (cantidad_recibida is null or cantidad_recibida >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caja_sesiones_monto_apertura_check') then
    alter table caja_sesiones add constraint caja_sesiones_monto_apertura_check check (monto_apertura >= 0);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Ventas perdidas: lo que un cliente pidió y no se pudo vender por falta de
-- stock. Es la información que el sistema anterior nunca registraba.
-- ---------------------------------------------------------------------------
create table if not exists ventas_perdidas (
  id_venta_perdida uuid primary key default uuid_generate_v4(),
  id_sucursal      uuid not null references sucursales(id_sucursal),
  id_usuario       uuid references usuarios(id_usuario) on delete set null,
  id_producto      uuid references productos(id_producto) on delete set null,
  nombre_producto  varchar(150) not null,
  cantidad         numeric(10,3) not null default 0,
  stock_disponible numeric(10,3) not null default 0,
  motivo           varchar(40) not null default 'SIN_STOCK',
  fecha_creacion   timestamptz not null default current_timestamp
);

-- ---------------------------------------------------------------------------
-- Alias de productos: si dos dispositivos crean sin conexión el mismo producto
-- (mismo código de barras) con ids distintos, el segundo id queda como alias
-- del primero y las ventas o ajustes que lo usen siguen funcionando.
-- ---------------------------------------------------------------------------
create table if not exists productos_alias (
  id_alias    uuid primary key,
  id_producto uuid not null references productos(id_producto) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Sincronización incremental.
-- Cada tabla que baja a los dispositivos lleva `actualizado`, que se renueva
-- en cada insert/update. El dispositivo pide "lo que cambió desde X".
-- ---------------------------------------------------------------------------
create or replace function set_actualizado() returns trigger
language plpgsql as $$
begin
  new.actualizado := clock_timestamp();
  return new;
end $$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'categorias', 'sucursales', 'usuarios', 'productos', 'inventarios', 'ventas',
    'caja_sesiones', 'caja_movimientos', 'transferencias', 'transferencias_eventos',
    'auditoria', 'ventas_perdidas'
  ] loop
    execute format(
      'alter table %I add column if not exists actualizado timestamptz not null default clock_timestamp()', t);
    execute format('create index if not exists %I on %I (actualizado)', 'idx_' || t || '_actualizado', t);
    if not exists (select 1 from pg_trigger where tgname = 'trg_' || t || '_actualizado') then
      execute format(
        'create trigger %I before insert or update on %I for each row execute function set_actualizado()',
        'trg_' || t || '_actualizado', t);
    end if;
  end loop;
end $$;

-- La cola `sincronizacion` del servidor guarda cada operación que mandó un
-- dispositivo (mismo id que en el dispositivo) para no aplicarla dos veces.
alter table sincronizacion add column if not exists id_usuario uuid references usuarios(id_usuario) on delete set null;
alter table sincronizacion add column if not exists error text;

-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------
create index if not exists idx_productos_codigo_barras on productos (codigo_barras);
create index if not exists idx_productos_categoria on productos (id_categoria);
create index if not exists idx_inventario_sucursal on inventarios (id_sucursal);
create index if not exists idx_inventario_producto on inventarios (id_producto);
create index if not exists idx_ventas_sucursal_fecha on ventas (id_sucursal, fecha_venta);
create index if not exists idx_ventas_fecha on ventas (fecha_venta desc);
create index if not exists idx_detalle_ventas_venta on detalle_ventas (id_venta);
create index if not exists idx_pagos_venta_venta on pagos_venta (id_venta);
create index if not exists idx_transferencias_estado on transferencias (estado);
create index if not exists idx_detalle_transferencias_transferencia on detalle_transferencias (id_transferencia);
create index if not exists idx_transferencias_eventos_transferencia on transferencias_eventos (id_transferencia);
create index if not exists idx_caja_sesiones_sucursal_estado on caja_sesiones (id_sucursal, estado);
create index if not exists idx_caja_movimientos_sesion on caja_movimientos (id_sesion);
create index if not exists idx_auditoria_fecha on auditoria (fecha_creacion desc);
create index if not exists idx_auditoria_tipo on auditoria (tipo);
create index if not exists idx_sincronizacion_pendientes on sincronizacion (sincronizado, fecha_creacion);
create index if not exists idx_ventas_perdidas_sucursal_fecha on ventas_perdidas (id_sucursal, fecha_creacion);
