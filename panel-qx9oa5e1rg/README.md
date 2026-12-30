# Panel Reproductor M3U — catálogo de películas y series

Panel web estático (HTML/CSS/JS vanilla, sin frameworks ni CDN) para que Erick
arme el catálogo de su app: importa su lista grande, el panel agrupa las
versiones repetidas en **una sola portada por película**, busca portadas, fondos sin nombre, logos del título y tráilers en
TMDb y publica el catálogo para que la app Android lo descargue sola.

Funciona abriendo `index.html` en el navegador y también en GitHub Pages
(solo hay que subir la carpeta tal cual).

## REGLA PERMANENTE de Erick (código fuente)

> **Cada entrega va con su ZIP de código fuente versionado en la carpeta
> `files` de la meta** (meta de alojamiento de películas propias para su app).
> **Los ZIP de fuente nunca incluyen secretos**: nada de keystore, claves API,
> tokens, `node_modules`, carpetas `build`/`dist` ni APKs compilados.
> Esto aplica a toda entrega: APK, PC, panel y lo que siga.

## Cómo se usa (secciones numeradas del panel)

El panel se navega por secciones (1 Importar, 2 Revisar, 3 Corregir,
4 TMDb, 5 Listas, 6 Publicar): se ve una a la vez, sin bajar hasta
abajo, y recuerda la última. El resumen y la navegación quedan fijos
arriba. Revisar es una lista compacta de filas de texto con chips
(versiones, logo sí/no, tráiler sí/no), sin paredes de portadas; la
portada solo se ve chica al corregir una ficha. Si la clave TMDb ya
está guardada, al importar la búsqueda de portadas/fondo/logo/tráiler
arranca sola en paralelo (3 fichas a la vez, caché, espera ante 429)
con progreso discreto en la barra fija y botón Pausar. Al abrir el panel
con la clave guardada y catálogo cargado, todo se actualiza solo en orden (portadas, fondos, logos y tráilers que falten, 3 películas y 3 series en tendencia) y el catálogo completo se publica solo; las tendencias se renuevan cada semana y si falla internet se reintenta solo, sin publicar a medias
(interruptor en la sección 4 para apagarlo).

1. **Importar tu lista** — tres formas: pegar el link http/https, subir el
   archivo (`.m3u`, `.m3u8` o `.m3u8.cac` tal cual, sin renombrar) o pegar el
   texto. Si el link falla por CORS o por ser http, el panel avisa en simple
   que subas el archivo o pegues el texto. Al importar muestra el resumen:
   entradas, películas únicas, series, versiones agrupadas y sin portada.
   Importar otra lista **suma** sin borrar correcciones anteriores.
   La importación va **por tandas con progreso visible** («Leyendo tu
   lista… X de Y», «Agrupando…», «Sumando…», «Guardando…») cediendo el
   hilo entre tandas: con una lista grande la pestaña ya no se congela
   ni crashea (arreglo 2026-12-30, ver Pruebas). Si subes por error el
   manifiesto HLS de una sola película o un archivo binario, avisa en
   simple en vez de meter miles de segmentos como fichas.
2. **Revisar películas y series** — una tarjeta por ficha, por tandas de 50
   con «Ver más» (no se pintan miles de golpe), buscador y filtros
   (tipo, sin portada, sin coincidencia, destacadas).
3. **Corregir esta ficha** — renombrar, año, tipo (película ↔ serie),
   categoría, portada/fondo sin nombre/logo del título/tráiler de YouTube manuales por link
   (lo manual no lo pisa la búsqueda automática), sinopsis, destacar,
   eliminar ficha,
   eliminar versiones (o versiones de episodio) y buscar en TMDb eligiendo
   el resultado correcto de una lista.
4. **Portadas, fondos, logos y tráilers con TMDb** — la clave API de Erick
   se pega una vez y se guarda **solo en localStorage de ese navegador**.
   «Buscar portadas» busca fichas sin datos de TMDb y, tras elegir la mejor
   coincidencia, pide el detalle con `append_to_response=videos,images` e
   `include_image_language=es,en,null`: guarda portada `w500`, **fondo
   `w1280` sin nombre** (backdrop `iso_639_1` null preferido siempre; si
   TMDb no tiene uno limpio cae al backdrop principal y queda marcado
   para refrescar), **logo del título** `w500` (es > en > sin idioma, PNG
   preferido), **tráiler** YouTube (Trailer oficial es > en > Teaser),
   sinopsis en español, año, géneros y `tmdb_id`. «Buscar fondo, logo y
   tráiler que faltan» completa eso en fichas que ya tienen `tmdb_id`:
   refresca fondos viejos con el nombre escrito cuando TMDb tenga uno
   sin texto, sin rehacer todo ni pisar correcciones manuales (portada,
   fondo, logo o tráiler puestos a mano, y fondos externos que no son de
   TMDb, se respetan); lo que TMDb no tiene queda marcado para no repetir
   el pedido (la casilla de reintentar fuerza). Al terminar esa búsqueda
   (y también con el botón «Actualizar destacadas con lo más visto en
   TMDb») el panel consulta `trending/movie/week` y `trending/tv/week`
   (3 páginas por tipo), cruza por `tmdb_id` y tipo con el catálogo, a
   las que están en tendencia les completa fondo sin nombre y logo si
   les falta, y solo esas quedan **destacadas automáticas** con
   `tendencia` = puesto en su tipo. Las que salieron de tendencia
   pierden la marca automática; la destacada manual
   (`_destacadaManual`, publicada como `destacadaManual`) no se toca.
   Si ninguna del catálogo está en tendencias, avisa en simple y no
   marca ninguna al azar. Todo por cola con
   progreso visible, pausa/reanudar, 3 fichas a la vez, caché en
   localStorage por tipo+título+año (cachés viejas sin logo/tráiler o sin
   la marca de fondo sin texto se completan con el detalle) y espera de
   5 s ante 429. Sin coincidencia = queda marcada. El resumen cuenta
   con/sin logo y con/sin tráiler; sin logo la app muestra el título en
   texto sobre el fondo.
5. **Listas guardadas y borrado** — el trabajo se guarda en **IndexedDB**
   (el catálogo puede ser grande); al cerrar y volver sigue todo. Cada lista
   importada queda registrada (nombre, fecha, entradas) y se puede eliminar:
   se quitan las versiones que solo venían de esa lista. También «Borrar todo».
6. **Publicar el catálogo** — descargar/importar `catalogo.json`, o publicar
   en Supabase con un toque (upsert REST a la tabla `catalogo`, fila `id=1`).
   **El proyecto Supabase ya está creado y conectado por defecto**
   (`config.js`): la sección 6 ya sale con los datos puestos y la app
   Android ya viene conectada al mismo proyecto. Erick solo importa su
   lista, pega su clave TMDb (sección 4), busca portadas y toca
   «Publicar catálogo ahora».

## Agrupación (agrupador.js)

Lógica pura, sin DOM: funciona en el navegador (`window.Agrupador`) y en
Node (`module.exports`) para probarla.

- Normaliza títulos quitando calidad (`CAM`, `TS`, `HD`, `720p`, `1080p`,
  `2160p`, `4K`, `WEB-DL`, `BluRay`, etc.), idioma (`Latino`, `Castellano`,
  `Español`, `Subtitulado`, `Sub`, `Dual`, `VOSE`), año entre paréntesis o
  suelto al final del título limpio, corchetes/etiquetas, puntos y guiones
  bajos.
- Misma película + año = **1 ficha con N versiones**, cada una con etiqueta
  de calidad/idioma detectada (si no se detecta nada, el servidor del link o
  «Versión N»). Un duplicado sin año se une a la ficha con año solo si el
  título normalizado coincide con **una sola** ficha; si hay dos años
  distintos con el mismo título, el sin-año queda como ficha aparte.
- Series por `S01E02`, `S01EP02`, `1x02`, `T1 E2`, `T1 Cap 2`,
  `Temporada 1 Episodio 2`, `Capitulo 5`, `Episodio 5`, `EP05`, `E05`
  o solo `Temporada 1` (episodios numerados por orden): serie →
  temporada → episodio, con versiones por episodio aunque cambie
  calidad/idioma. Si el título no trae episodio, manda la pista del
  `group-title` (`SERIES | NETFLIX`, `TV Shows`), del atributo
  `type`/`tvg-type` o de la ruta del link (`/series/` contra
  `/movie/`); en grupo de series, `Nombre - El regreso` se parte en
  serie + episodio y `Nombre 01`/`Nombre 02` son episodios.
- Al reimportar la misma lista, una serie que había quedado guardada
  como película se corrige a serie (y al revés) conservando
  portada/fondo/logo/tráiler y destacada; el `tmdb_id` del tipo
  anterior se suelta para rebuscar en TV/movie según corresponda.
  Una corrección manual de tipo en el editor (`_tipoManual`) manda
  y no se revierte. Los duplicados guardados película+serie del
  mismo título se consolidan en una ficha.
- Categoría desde `group-title` limpiando prefijos (`Peliculas | Accion` →
  `Accion`). Portada inicial desde `tvg-logo`. IDs estables por hash de
  tipo+título+año. Links repetidos exactos no duplican versión.

## Formato del catálogo publicado (exacto, lo consume la app Android)

```json
{
  "version": 1,
  "actualizado": "2026-12-29T23:35:57.000Z",
  "fichas": [
    {
      "id": "p-1a2b3c4d",
      "tipo": "pelicula",
      "titulo": "Duna",
      "anio": 2021,
      "portada": "https://image.tmdb.org/t/p/w500/…",
      "fondo": "https://image.tmdb.org/t/p/w1280/…",
      "logo": "https://image.tmdb.org/t/p/w500/…logo-es.png",
      "trailer": "https://www.youtube.com/watch?v=…",
      "sinopsis": "…",
      "generos": ["Ciencia ficción", "Aventura"],
      "categoria": "Ciencia ficcion",
      "tmdb_id": 438631,
      "destacada": true,
      "destacadaManual": false,
      "tendencia": 3,
      "fondoSinTexto": true,
      "versiones": [
        { "etiqueta": "1080p · Latino", "link": "https://…", "calidad": "1080p", "idioma": "Latino" }
      ],
      "temporadas": []
    }
  ]
}
```

`logo` y `trailer` pueden venir `""` si TMDb no tiene (la app muestra el
título en texto y sin botón de tráiler). `tendencia` es el puesto en lo más
visto de TMDb de la semana (null si no está; la app ordena las
destacadas por ese número) y solo viene con `destacada: true` si la
ficha tiene logo y fondo sin nombre, salvo destacada manual. Las series llevan `versiones: []` y las temporadas con episodios, cada
episodio con sus `versiones`. Las marcas internas del panel (de qué lista
vino cada versión, «sin coincidencia») **no** salen en el catálogo publicado.

## Supabase (publicar para que la app lea sola) — YA CREADO

El proyecto Supabase de Erick **ya está creado**, con la tabla
`public.catalogo` (RLS activo, políticas anon de lectura/inserción/
actualización, sin DELETE) y la fila `id=1` esperando el primer catálogo.
La URL del proyecto y la clave anon pública van en `config.js`, así que
el panel sale conectado sin pegar datos a mano, y la app Android v2.0.1
trae el mismo proyecto como catálogo por defecto: al abrir descarga sola
`GET /rest/v1/catalogo?id=eq.1&select=*` con la clave anon.

Erick solo tiene que: importar su lista (sección 1), pegar su clave TMDb
y buscar portadas (sección 4) y tocar «Publicar catálogo ahora»
(sección 6). El panel ya está publicado en GitHub Pages con link privado
(ver abajo).

`supabase.sql` queda como respaldo por si algún día hay que recrear la
tabla en otro proyecto; en ese caso se cambian los datos en `config.js`
(panel) y en la app (⚙ Ajustes o una nueva versión).

### Seguridad, honesto

- La clave **anon es pública por diseño**: va dentro de la app para que pueda
  leer el catálogo. Eso está bien.
- Pero quien tenga el **link del panel + la clave anon** podría publicar
  cambios (el panel no tiene contraseña, igual que el panel de Anita).
  **El link del panel se guarda en privado, no se comparte.**
- La clave de **TMDb nunca va a la app, ni a Supabase, ni a ningún archivo**:
  vive solo en localStorage del navegador donde Erick usa el panel.
- `config.js` real trae la URL y la clave anon pública del proyecto ya
  creado; en GitHub Pages queda visible para quien tenga el link del
  panel, por eso ese link es privado. `config.ejemplo.js` sigue siendo
  solo un ejemplo sin claves.

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | La página del panel (secciones numeradas 1–6). |
| `styles.css` | Estilos elegantes tipo Netflix/Razer Max: poco texto, tarjetas, iconos SVG y animaciones fluidas con respeto a `prefers-reduced-motion`. |
| `agrupador.js` | Lógica pura: parsear M3U + agrupar + ayudas TMDb. |
| `panel.js` | La interfaz: importar, fichas, editor, TMDb, IndexedDB, publicar. |
| `supabase.sql` | SQL para crear la tabla del catálogo (con pasos en español). |
| `config.js` | Conexión por defecto al proyecto Supabase ya creado (URL + clave anon pública). |
| `config.ejemplo.js` | Ejemplo de configuración, **sin claves**. |
| `pruebas/agrupador.test.js` | Pruebas del agrupador con lista sucia sintética. |
| `pruebas/rendimiento.test.js` | Rendimiento con 20.000 entradas (regresión del crash). |
| `LEEME.txt` | Guía corta en simple para Erick. |

## Pruebas

```bash
node --check agrupador.js
node --check panel.js
node pruebas/agrupador.test.js
node pruebas/series.test.js
node pruebas/rendimiento.test.js
```

El harness usa una lista sucia sintética (duplicados por calidad/idioma/año,
serie `S01E01`/`S01E02` con versiones, `1x02`, `Temporada 1 Episodio 3`,
categorías con prefijo) y verifica 1 ficha por película, versiones,
episodios, fusión de una segunda lista, el formato exacto del catálogo y la
selección/caché TMDb con respuestas falsas (sin red).

El harness de rendimiento genera 20.000 entradas sucias (4.000 películas
con 4 versiones, 100 series con episodios y versiones, únicas y raras) y
mide parseo/agrupación/fusión reimportando todo. Causa raíz del crash
del 2026-12-30: `fusionarFichas` recorría todo el catálogo recalculando
`claveTitulo` por cada ficha nueva (~14 s en PC con 6.100 fichas; en el
celular el navegador mataba la pestaña). Ahora hay índices por
título, por link y por temporada/episodio, caché de claves y de
categorías, regex de ruido precompilada, y la importación del panel va
por tandas con progreso (`parsearM3UEnTandas`, `agruparEnTandas`,
`fusionarFichasEnTandas`).

## Publicar el panel en GitHub Pages

Estilo visual Razer Max elegante tipo Netflix (fondo negro, verde/lima,
logo R + RAZER MAX, avatar naranja E, resumen en cifras grandes,
navegación por pasos, iconos SVG sin emojis y animaciones fluidas),
mismo panel vinculado a la app: solo cambia cómo se ve, no las
funciones ni la conexión.

Publicado y verificado en vivo el 2026-12-30 en el repo
`precuenta44-glitch/reproductor-m3u`, carpeta privada `panel-qx9oa5e1rg`
(link en privado, no compartir). Para republicar una corrección se suben
los archivos cambiados a esa misma carpeta; `index.html` referencia
`styles.css`, `agrupador.js`, `config.js`, `panel.js` y `logo.png` con `?v=9` para
que el navegador no se quede con la copia vieja en caché.

Nota: en GitHub Pages (https) importar listas por link `http://` puede ser
bloqueado por el navegador; en ese caso el panel avisa y sirve subir el
archivo o pegar el texto, que siempre funciona.
