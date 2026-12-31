-- =====================================================================
--  Automático SIN abrir el panel (v31): Supabase completa solo
--  portadas, fondos sin nombre, logos y tráilers, y publica en
--  la app por tandas cuidando la cuota gratis de 5 GB/mes.
--
--  ACTIVACIÓN (una sola vez, en este orden):
--  1. En Supabase -> Edge Functions -> Deploy a new function,
--     crea la función «completar-catalogo» pegando el archivo
--     supabase/functions/completar-catalogo/index.ts del panel.
--  2. En Edge Functions -> Secrets agrega:
--       TMDB_API_KEY = tu clave TMDb (la misma del panel)
--       CRON_SECRET  = una clave inventada por ti
--     Esas claves van SOLO ahí: nunca por chat ni en el código.
--  3. Abajo cambia TU-CLAVE-INVENTADA por la misma del paso 2 y
--     TU-CLAVE-ANON por tu clave anon (Project Settings -> API).
--  4. En SQL Editor pega TODO este archivo y toca Run.
--  5. Listo: ya no dejas el panel abierto. Cada 5 minutos (v41)
--     Supabase revisa (una fila chica); si publicaste una lista
--     nueva, completa solo lo que falta y publica por tandas.
--     En la sección 6 del panel ves el avance.
--
--  Cuota: sin trabajo solo se lee una fila de KB. Completar
--  14.599 fichas son ~15 tandas de 1.000 internas y la app baja el
--  catálogo completo solo al promover (cada 2.000 fichas o al
--  terminar), no en cada tanda. No llena los 5 GB gratis.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Estado chico del automático (el panel lo lee para mostrar avance).
create table if not exists public.completado_estado (
  id integer primary key,
  pendiente boolean not null default false,
  faltan integer not null default 0,
  hechas integer not null default 0,
  hash_visto text,
  hash_funcion text,
  promovido_en timestamptz,
  hechas_promovidas integer not null default 0,
  en_curso timestamptz,
  mensaje text,
  actualizado timestamptz not null default now()
);
alter table public.completado_estado enable row level security;
grant select on public.completado_estado to anon, authenticated;
drop policy if exists "estado lectura publica" on public.completado_estado;
create policy "estado lectura publica"
  on public.completado_estado for select
  to anon, authenticated using (true);
-- Nadie escribe el estado desde fuera: solo la función
-- (service_role, que salta RLS) lo actualiza.

insert into public.completado_estado (id, pendiente, mensaje)
values (1, true, 'Automático activado: revisando tu catálogo…')
on conflict (id) do update set pendiente = true;

-- El borrador de avance va en catalogo id=2 y la app/panel solo
-- leen id=1 (completo) e id=4 (solo cambios/delta): se cierra la
-- lectura pública a esas filas (publicar no cambia: sigue como
-- esté, compatible o solo-tú). v34 cuota: con GITHUB_TOKEN o las
-- claves R2 en Secrets, la función además publica la copia del
-- catálogo en espejos CDN gratis para 100/1000/1M de amigos.
-- v37 memoria permanente: portada/fondo/logo/tráiler/tmdb_id
-- completados viven aparte en catalogo id=3 (oculta: la lectura
-- pública sigue solo id=1 e id=4, la app no la baja). Si una
-- película no viene en la lista nueva se oculta del catálogo
-- pero su memoria no se borra; si vuelve, hereda todo. No hay
-- que correr SQL nuevo: la función crea la fila sola.
-- v38 panel en el servidor: el estado completo del panel
-- (fichas, listas y ajustes seguros) vive en catalogo id=5 +
-- partes, también oculto (lectura pública solo id=1 e id=4).
-- Abrir el panel en cualquier dispositivo se ve igual. No hay
-- que correr SQL nuevo: la función crea las filas sola.
-- v39 clave TMDb en el servidor: se guarda/cambia/borra desde
-- el panel, cifrada en catalogo id=6, también oculta (lectura
-- pública solo id=1 e id=4). El panel nunca la recibe de
-- vuelta: solo sabe si está guardada y la función la usa del
-- lado del servidor. No hay que correr SQL nuevo.
drop policy if exists "catalogo lectura publica" on public.catalogo;
create policy "catalogo lectura publica"
  on public.catalogo for select
  to anon, authenticated using (id in (1, 4));

-- Despertar la función cada 5 minutos (v41: tandas de 1.000).
select cron.unschedule('razer-max-completar')
where exists (select 1 from cron.job where jobname = 'razer-max-completar');
select cron.schedule(
  'razer-max-completar',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://vctqsmkaweuxjnrrhwaf.supabase.co/functions/v1/completar-catalogo',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer TU-CLAVE-ANON',
      'apikey', 'TU-CLAVE-ANON',
      'x-cron-secret', 'TU-CLAVE-INVENTADA'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- v41 velocidad: cron cada 5 min + tandas de 1.000 con 12 hilos.
-- Si ya estaba activado, volver a correr SOLO el bloque cron.schedule
-- de arriba actualiza el horario sin tocar datos ni claves.
