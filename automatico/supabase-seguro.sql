-- =====================================================================
--  Cerrar la publicación: solo la cuenta de Erick publica.
--  La app sigue leyendo con la clave anon (pública). Nadie más
--  puede cambiar el catálogo aunque tenga la clave anon o el
--  link del panel.
--
--  PASOS EN ORDEN (una sola vez, sin romper nada):
--  1. En supabase.com abre tu proyecto -> Authentication -> Users
--     -> Add user. Crea TU usuario con tu correo y una contraseña
--     tuya. Esa contraseña la pones solo ahí y en el panel
--     (sección 6), nunca por chat.
--  2. Abre el panel, sección 6, inicia sesión con ese correo y
--     contraseña, y toca «Publicar catálogo ahora». Debe decir
--     «publicado y verificado». Si falla, NO sigas: revisa el
--     correo/contraseña. (En este punto todavía publicas en modo
--     compatible, nada se ha cerrado aún.)
--  3. Abajo, cambia TU-CORREO@EJEMPLO.COM por tu correo real
--     (el mismo del paso 1), en todos los lugares donde aparece.
--  4. En Supabase -> SQL Editor, pega TODO este archivo y Run.
--  5. Vuelve al panel (con tu sesión iniciada) y publica otra
--     vez: debe decir «publicado y verificado». Abre la app:
--     debe bajar el catálogo igual que siempre.
--  6. En el panel, sección 6, marca la casilla «Ya activé
--     publicar solo yo». Desde ahí, sin tu sesión el panel
--     ni siquiera intenta publicar.
--
--  Si algo sale mal en el paso 5, la app sigue leyendo el último
--  catálogo publicado; solo hay que revisar la sesión del panel.
--  Para volver atrás, corre supabase.sql (modo compatible).
-- =====================================================================

-- La app (anon) solo lee.
revoke insert, update, delete on public.catalogo from anon;
grant select on public.catalogo to anon;

-- Tu cuenta (authenticated) puede publicar la fila id = 1.
grant select, insert, update on public.catalogo to authenticated;

drop policy if exists "catalogo lectura publica" on public.catalogo;
create policy "catalogo lectura publica"
  on public.catalogo
  for select
  to anon, authenticated
  using (id in (1, 4));

drop policy if exists "catalogo publicar primera vez" on public.catalogo;
drop policy if exists "catalogo actualizar" on public.catalogo;
drop policy if exists "catalogo publicar solo erick" on public.catalogo;
drop policy if exists "catalogo actualizar solo erick" on public.catalogo;

-- CAMBIA este correo por el tuyo (en los tres lugares) antes de correrlo.
create policy "catalogo publicar solo erick"
  on public.catalogo
  for insert
  to authenticated
  with check (
    id in (1, 4)
    and lower(auth.jwt() ->> 'email') = lower('TU-CORREO@EJEMPLO.COM')
  );

create policy "catalogo actualizar solo erick"
  on public.catalogo
  for update
  to authenticated
  using (
    id in (1, 4)
    and lower(auth.jwt() ->> 'email') = lower('TU-CORREO@EJEMPLO.COM')
  )
  with check (
    id in (1, 4)
    and lower(auth.jwt() ->> 'email') = lower('TU-CORREO@EJEMPLO.COM')
  );

-- Sin DELETE para nadie desde la app o el panel, como antes.
