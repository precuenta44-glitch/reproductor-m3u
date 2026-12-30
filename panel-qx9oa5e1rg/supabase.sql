-- =====================================================================
--  Catálogo del Reproductor M3U en Supabase
-- =====================================================================
--  PASOS (una sola vez):
--  1. Entra a supabase.com y crea un proyecto GRATIS (plan Free).
--  2. En tu proyecto, abre "SQL Editor" en el menú de la izquierda.
--  3. Pega TODO este archivo y toca "Run".
--  4. Ve a Project Settings -> API y copia:
--       - Project URL        (ejemplo: https://tuproyecto.supabase.co)
--       - anon public key    (la clave que dice "anon")
--  5. Pega esos dos datos en la sección 6 del panel y toca
--     "Publicar catálogo ahora".
--
--  Cómo queda:
--  - Tabla "catalogo" con UNA fila (id = 1). El catálogo completo va
--    en el campo "datos" (jsonb), con el mismo formato de catalogo.json.
--  - La app Android lee esa fila con la clave anon (es pública, va en
--    la app). El panel publica/actualiza la misma fila.
--  - La clave de TMDb NUNCA va aquí ni en la app: se queda en el
--    navegador donde usas el panel.
--
--  ⚠️ OJO HONESTO: estas políticas dejan que cualquiera con la clave
--  anon lea Y publique (así el panel funciona sin contraseña, igual
--  que tu panel de Anita). Por eso el link del panel se guarda en
--  PRIVADO: quien tenga el link del panel + la clave anon podría
--  cambiar el catálogo. No compartas el link del panel.
-- =====================================================================

-- Tabla del catálogo: una sola fila (id = 1).
create table if not exists public.catalogo (
  id integer primary key,
  datos jsonb not null,
  actualizado timestamptz not null default now()
);

-- Seguridad por filas activada: sin políticas nadie entra.
alter table public.catalogo enable row level security;

-- Permisos base para el rol anon (el que usa la app y el panel).
grant select, insert, update on public.catalogo to anon;

-- Políticas: la app lee; el panel inserta la primera vez y actualiza después.
drop policy if exists "catalogo lectura publica" on public.catalogo;
create policy "catalogo lectura publica"
  on public.catalogo
  for select
  to anon
  using (true);

drop policy if exists "catalogo publicar primera vez" on public.catalogo;
create policy "catalogo publicar primera vez"
  on public.catalogo
  for insert
  to anon
  with check (id = 1);

drop policy if exists "catalogo actualizar" on public.catalogo;
create policy "catalogo actualizar"
  on public.catalogo
  for update
  to anon
  using (id = 1)
  with check (id = 1);

-- Sin política de DELETE a propósito: nadie puede borrar la fila
-- desde la app o el panel. Para vaciarla, se hace desde Supabase.

-- =====================================================================
--  Para comprobar que quedó bien, después de publicar desde el panel
--  puedes ejecutar esta línea en el SQL Editor:
--
--    select id, actualizado, jsonb_array_length(datos -> 'fichas') as fichas
--    from public.catalogo;
--
--  Debe salir 1 fila con la cantidad de fichas de tu catálogo.
-- =====================================================================
