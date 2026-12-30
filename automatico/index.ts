// completar-catalogo — Razer Max v31
// Completa portadas/fondos sin nombre/logos/tráilers en TMDb y
// publica en la app SIN que el panel esté abierto. Lo despierta
// pg_cron cada 15 minutos (ver supabase-automatico.sql).
//
// Cuota Supabase gratis (5 GB/mes) cuidada así:
// - Si no hay trabajo, solo lee una fila chica de estado (KB).
// - Trabaja por tandas de 500 fichas y guarda el avance en la
//   fila id=2 (borrador); la app lee id=1 y solo baja el
//   catálogo completo cuando se promueve: cada 2.000 fichas
//   completadas, a las 6 horas con avance, o al terminar.
// - Lo ya revisado lleva rev=1 y no se vuelve a buscar.
//
// Secretos (Edge Functions -> Secrets, NUNCA en el código):
//   TMDB_API_KEY  = clave TMDb de Erick
//   CRON_SECRET   = una clave inventada por Erick (la misma que
//                   va en supabase-automatico.sql)
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo.

const TANDA = 500;
const CONCURRENCIA = 8;
const PROMOVER_CADA = 2000;
const PROMOVER_MS = 6 * 60 * 60 * 1000;
const BLOQUEO_MS = 10 * 60 * 1000;
const IDIOMAS = "es,en,null,pt,fr,it,de,nl,ca,gl,eu,pl,cs,sk,hu,ro,tr,id,vi,ms,tl,sv,da,no,fi,hr,sl,lt,lv,et,sq,bs,af,sw,hi,ja,ko,zh,ru,uk,ar,fa,he,th,el,bg,sr,mk,be,ka,hy,az,kk,uz,mn,ps,ku,am,ha,yo,ig,zu,xh,ur,bn,ta,te,ml,kn,mr,pa,gu,ne,si,km,my,lo,la,eo";
const LATINOS = ["pt","fr","it","de","nl","ca","gl","eu","pl","cs","sk","hu","ro","tr","id","vi","ms","tl","sv","da","no","fi","hr","sl","lt","lv","et","sq","bs","af","sw","la","eo"];

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const TMDB_KEY = Deno.env.get("TMDB_API_KEY") || "";
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";

type Ficha = Record<string, any>;

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function rest(ruta: string, opciones: RequestInit = {}): Promise<any> {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + ruta, {
    ...opciones,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      ...(opciones.headers || {}),
    },
  });
  if (!r.ok) throw new Error("Supabase " + r.status + ": " + (await r.text()).slice(0, 200));
  const texto = await r.text();
  return texto ? JSON.parse(texto) : null;
}

function firmaCatalogo(fichas: Ficha[]): string {
  const texto = JSON.stringify(fichas || []);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return h1.toString(16) + "-" + h2.toString(16) + "-" + texto.length;
}

function esTmdb(url: unknown): boolean {
  return /^https?:\/\/image\.tmdb\.org\//i.test(String(url || ""));
}

// Igual que pendienteCompletarServidor de agrupador.js.
function pendiente(f: Ficha): boolean {
  if (!f || f.rev) return false;
  return !f.tmdb_id || !esTmdb(f.portada) || !f.logo ||
    !f.fondoSinTexto || !f.trailer;
}

function sinAcentos(t: string): string {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function clave(t: unknown): string {
  return sinAcentos(String(t || "")).toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
const NUM_PALABRA: Record<string, string> = {
  uno: "1", una: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5",
  seis: "6", siete: "7", ocho: "8", nueve: "9", diez: "10",
  one: "1", two: "2", three: "3", four: "4", five: "5",
  ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8",
};
function claveComp(t: unknown): string {
  return clave(t).split(" ").filter(Boolean)
    .filter((w) => !["parte", "part", "capitulo", "chapter", "episodio", "episode"].includes(w))
    .map((w) => NUM_PALABRA[w] || w).join(" ");
}
function similitud(a: unknown, b: unknown): number {
  const ka = claveComp(a), kb = claveComp(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 100;
  const pa = ka.split(" "), pb = kb.split(" ");
  const setA = new Set(pa), setB = new Set(pb);
  const comunes = pa.filter((p) => setB.has(p)).length;
  if (!comunes) return 0;
  if (comunes === Math.min(setA.size, setB.size)) {
    return Math.round(45 + 30 * (Math.min(setA.size, setB.size) / Math.max(setA.size, setB.size)));
  }
  return Math.round((comunes / new Set([...pa, ...pb]).size) * 90);
}

// Quita el número de catálogo del comienzo («8656 Wonka»), sin
// tocar títulos que SON un número («1917», «300», «007…»).
function tituloLimpio(titulo: unknown, anio: unknown): string {
  const t = String(titulo || "").trim();
  const m = t.match(/^(\d{3,6})\s+(.+)$/);
  if (!m) return t;
  const resto = m[2].trim();
  if (!/[a-záéíóúñ]/i.test(resto)) return t;
  if (/^(19|20)\d{2}$/.test(m[1]) && Number(m[1]) === Number(anio)) return resto;
  return resto;
}

function consultas(titulo: string, anio: number | null) {
  const limpio = tituloLimpio(titulo, anio);
  const lista: { query: string; anio: number | null; idioma: string; minSim: number }[] = [];
  const vistas = new Set<string>();
  const agregar = (query: string, a: number | null, idioma = "es-ES", minSim = 70) => {
    query = query.replace(/\s+/g, " ").trim();
    if (query.length < 2) return;
    const k = clave(query) + "|" + (a || "") + "|" + idioma;
    if (vistas.has(k)) return;
    vistas.add(k);
    lista.push({ query, anio: a, idioma, minSim });
  };
  agregar(limpio, anio);
  if (anio) agregar(limpio, null);
  const sinArticulo = limpio.replace(/^(el|la|los|las|un|una|unos|unas|the|a|an)\s+/i, "");
  if (sinArticulo !== limpio) agregar(sinArticulo, null);
  const corte = limpio.split(/\s*[:\-–—]\s+/)[0];
  if (corte && corte !== limpio && corte.split(" ").length >= 2) agregar(corte, null, "es-ES", 90);
  agregar(limpio, null, "en-US");
  return lista;
}

async function tmdb(ruta: string, params: Record<string, string>): Promise<any> {
  const q = new URLSearchParams({ api_key: TMDB_KEY, ...params });
  const r = await fetch("https://api.themoviedb.org/3/" + ruta + "?" + q);
  if (r.status === 429) throw new Error("tmdb-429");
  if (!r.ok) throw new Error("tmdb-" + r.status);
  return r.json();
}

function anioDe(r: any): number | null {
  const f = r.release_date || r.first_air_date || "";
  const a = parseInt(String(f).slice(0, 4), 10);
  return a > 0 ? a : null;
}

function elegirMejor(resultados: any[], titulo: string, anio: number | null, minSim: number): any {
  let mejor: any = null, mejorPuntaje = -1;
  for (const r of resultados || []) {
    const sim = Math.max(similitud(titulo, r.title || r.name), similitud(titulo, r.original_title || r.original_name));
    const anioR = anioDe(r);
    if (anio && anioR && Math.abs(anio - anioR) > 1) continue;
    if (anio && anioR && Math.abs(anio - anioR) === 1 && sim < 90) continue;
    if ((!anio || !anioR) && sim < 90) continue;
    if (sim < minSim) continue;
    let puntaje = sim + (anio && anioR ? (anio === anioR ? 25 : 8) : 0) +
      (r.poster_path ? 5 : 0) + Math.min((r.popularity || 0) / 100, 5);
    if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = r; }
  }
  return mejor;
}

function elegirFondo(images: any, backdropPath: string) {
  const fondos = (images && images.backdrops) || [];
  let mejor: any = null, mejorPuntaje = -Infinity;
  for (const f of fondos) {
    if (!f || !f.file_path) continue;
    const ancho = f.width || 0, alto = f.height || 0;
    const proporcion = alto ? ancho / alto : 0;
    const puntaje = (!f.iso_639_1 ? 100000 : 0) + (f.vote_average || 0) * 100 +
      Math.min(f.vote_count || 0, 200) + Math.min(ancho, 3840) / 5 +
      (ancho >= 1920 ? 200 : ancho >= 1280 ? 100 : 0) +
      (proporcion >= 1.6 && proporcion <= 1.9 ? 50 : 0);
    if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = f; }
  }
  if (mejor && !mejor.iso_639_1) {
    return { fondo: "https://image.tmdb.org/t/p/original" + mejor.file_path, fondoSinTexto: true };
  }
  if (backdropPath) return { fondo: "https://image.tmdb.org/t/p/original" + backdropPath, fondoSinTexto: false };
  if (mejor) return { fondo: "https://image.tmdb.org/t/p/original" + mejor.file_path, fondoSinTexto: false };
  return { fondo: "", fondoSinTexto: false };
}

function elegirLogo(images: any): string {
  const logos = (images && images.logos) || [];
  let mejor: any = null, mejorPuntaje = -Infinity;
  for (const l of logos) {
    if (!l || !l.file_path) continue;
    const idioma = l.iso_639_1 === "es" ? 30 : l.iso_639_1 === "en" ? 20
      : !l.iso_639_1 ? 10 : LATINOS.includes(l.iso_639_1) ? 5 : 2;
    const puntaje = idioma * 1000 + (/\.png$/i.test(l.file_path) ? 500 : 0) +
      (l.vote_average || 0) * 10 + Math.min(l.vote_count || 0, 50) +
      Math.min((l.width || 0) / 1000, 5);
    if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = l; }
  }
  return mejor ? "https://image.tmdb.org/t/p/original" + mejor.file_path : "";
}

function elegirTrailer(videos: any): string {
  const lista = (videos && videos.results) || [];
  let mejor: any = null, mejorPuntaje = -Infinity;
  for (const v of lista) {
    if (!v || v.site !== "YouTube" || !v.key) continue;
    if (v.type !== "Trailer" && v.type !== "Teaser") continue;
    const puntaje = (v.type === "Trailer" ? 100 : 50) + (v.official ? 20 : 0) +
      (v.iso_639_1 === "es" ? 15 : v.iso_639_1 === "en" ? 10 : 0);
    if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = v; }
  }
  return mejor ? "https://www.youtube.com/watch?v=" + mejor.key : "";
}

const GENEROS: Record<number, string> = {
  28: "Acción", 12: "Aventura", 16: "Animación", 35: "Comedia", 80: "Crimen",
  99: "Documental", 18: "Drama", 10751: "Familia", 14: "Fantasía", 36: "Historia",
  27: "Terror", 10402: "Música", 9648: "Misterio", 10749: "Romance",
  878: "Ciencia ficción", 10770: "Película de TV", 53: "Suspenso",
  10752: "Bélica", 37: "Western", 10759: "Acción y aventura",
  10762: "Infantil", 10763: "Noticias", 10764: "Reality",
  10765: "Ciencia ficción y fantasía", 10766: "Telenovela",
  10767: "Talk show", 10768: "Bélica y política",
};

// Completa UNA ficha: solo rellena lo que falta, nunca pisa lo
// que ya está bien. Al terminar marca rev=1 (búsqueda completa).
async function completarFicha(f: Ficha): Promise<void> {
  const tipo = f.tipo === "serie" ? "serie" : "pelicula";
  const rutaTipo = tipo === "serie" ? "tv" : "movie";
  let tmdbId = f.tmdb_id || null;
  if (!tmdbId) {
    const anio = Number(f.anio) || null;
    for (const c of consultas(String(f.titulo || ""), anio)) {
      const params: Record<string, string> = {
        query: c.query, language: c.idioma, include_adult: "false",
      };
      if (c.anio) params[tipo === "serie" ? "first_air_date_year" : "year"] = String(c.anio);
      const datos = await tmdb("search/" + rutaTipo, params);
      const mejor = elegirMejor(datos.results || [], c.query, c.anio, c.minSim);
      if (mejor) { tmdbId = mejor.id; break; }
    }
  }
  if (!tmdbId) { f.rev = 1; return; } // sin coincidencia: no repetir
  const detalle = await tmdb(rutaTipo + "/" + tmdbId, {
    language: "es-ES",
    append_to_response: "videos,images",
    include_image_language: IDIOMAS,
    include_video_language: "es,en,null",
  });
  f.tmdb_id = tmdbId;
  if (detalle.poster_path && !esTmdb(f.portada)) {
    f.portada = "https://image.tmdb.org/t/p/w500" + detalle.poster_path;
  }
  const fondo = elegirFondo(detalle.images, detalle.backdrop_path || "");
  if (fondo.fondo && fondo.fondoSinTexto && !f.fondoSinTexto) {
    f.fondo = fondo.fondo;
    f.fondoSinTexto = true;
  } else if (fondo.fondo && !esTmdb(f.fondo)) {
    f.fondo = fondo.fondo;
    if (fondo.fondoSinTexto) f.fondoSinTexto = true;
  }
  const logo = elegirLogo(detalle.images);
  if (logo && !f.logo) f.logo = logo;
  const trailer = elegirTrailer(detalle.videos);
  if (trailer && !f.trailer) f.trailer = trailer;
  if (!f.sinopsis && detalle.overview) f.sinopsis = detalle.overview;
  if ((!f.generos || !f.generos.length) && Array.isArray(detalle.genres)) {
    f.generos = detalle.genres.map((g: any) => g && (g.name || GENEROS[g.id])).filter(Boolean);
  }
  if (!f.anio) f.anio = anioDe(detalle) || f.anio || null;
  // Compacto: fuera vacíos, igual que el panel.
  for (const k of Object.keys(f)) {
    const v = f[k];
    if (k !== "temporadas" && k !== "versiones" &&
        (v === "" || v === null || v === false || (Array.isArray(v) && !v.length))) delete f[k];
  }
  f.rev = 1;
}

async function guardarEstado(estado: Record<string, unknown>): Promise<void> {
  await rest("completado_estado?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id: 1, actualizado: new Date().toISOString(), ...estado }),
  });
}

async function guardarCatalogo(id: number, catalogo: any): Promise<void> {
  await rest("catalogo?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id, datos: catalogo, actualizado: catalogo.actualizado }),
  });
}

Deno.serve(async (req: Request) => {
  if (!CRON_SECRET || req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return json({ error: "no autorizado" }, 401);
  }
  if (!TMDB_KEY) return json({ error: "falta el secreto TMDB_API_KEY" }, 500);

  // 1) Estado chico + hash publicado (KB, no el catálogo).
  const estados = await rest("completado_estado?id=eq.1&select=*");
  const estado = (estados && estados[0]) || {};
  const ahora = Date.now();
  if (estado.en_curso && ahora - new Date(estado.en_curso).getTime() < BLOQUEO_MS) {
    return json({ ocupado: true });
  }
  const ligero = await rest(
    "catalogo?id=eq.1&select=" +
    encodeURIComponent("hash:datos->>hash,cantidad:datos->cantidad"));
  const publicado = (ligero && ligero[0]) || null;
  if (!publicado) return json({ sinCatalogo: true });

  // ¿El panel publicó algo nuevo desde la última vez? Entonces
  // hay trabajo. Si el hash es el que promovió esta función, no.
  let pendienteTrabajo = !!estado.pendiente;
  if (publicado.hash !== estado.hash_visto &&
      publicado.hash !== estado.hash_funcion) {
    pendienteTrabajo = true;
  }
  if (!pendienteTrabajo) return json({ sinTrabajo: true });

  await guardarEstado({ en_curso: new Date().toISOString(), pendiente: true });
  try {
    // 2) Borrador id=2 si sigue siendo del mismo catálogo base;
    //    si el panel publicó otro, se parte del publicado.
    let catalogo: any = null;
    const borradores = await rest("catalogo?id=eq.2&select=datos");
    const borrador = borradores && borradores[0] && borradores[0].datos;
    if (borrador && borrador.baseHash === publicado.hash &&
        Array.isArray(borrador.fichas)) {
      catalogo = borrador;
    } else {
      const filas = await rest("catalogo?id=eq.1&select=datos");
      catalogo = filas[0].datos;
      catalogo.baseHash = publicado.hash;
    }
    const fichas: Ficha[] = catalogo.fichas || [];

    // Las que ya están completas se marcan sin gastar TMDb.
    for (const f of fichas) if (!pendiente(f)) f.rev = 1;
    const cola = fichas.filter(pendiente);
    const tanda = cola.slice(0, TANDA);
    let errores = 0;
    for (let i = 0; i < tanda.length; i += CONCURRENCIA) {
      await Promise.all(tanda.slice(i, i + CONCURRENCIA).map(async (f) => {
        try { await completarFicha(f); }
        catch (_e) { errores++; /* queda pendiente: próxima tanda */ }
      }));
    }
    const faltan = fichas.filter(pendiente).length;
    const hechas = fichas.length - faltan;
    const desdePromocion = hechas - (Number(estado.hechas_promovidas) || 0);
    const ultimaPromocion = estado.promovido_en
      ? new Date(estado.promovido_en).getTime() : 0;
    const promover = faltan === 0 || desdePromocion >= PROMOVER_CADA ||
      (desdePromocion > 0 && ahora - ultimaPromocion >= PROMOVER_MS);

    catalogo.actualizado = new Date().toISOString();
    catalogo.cantidad = fichas.length;
    catalogo.completo = true;
    catalogo.hash = firmaCatalogo(fichas);
    // Avance siempre guardado en el borrador (aunque se cierre todo).
    await guardarCatalogo(2, catalogo);

    let hashFuncion = estado.hash_funcion || null;
    let promovidoEn = estado.promovido_en || null;
    let hechasPromovidas = Number(estado.hechas_promovidas) || 0;
    if (promover) {
      const limpio = { ...catalogo };
      delete limpio.baseHash;
      await guardarCatalogo(1, limpio);
      hashFuncion = catalogo.hash;
      promovidoEn = new Date().toISOString();
      hechasPromovidas = hechas;
    }
    await guardarEstado({
      pendiente: faltan > 0,
      faltan,
      hechas,
      hash_visto: publicado.hash,
      hash_funcion: hashFuncion,
      promovido_en: promovidoEn,
      hechas_promovidas: hechasPromovidas,
      en_curso: null,
      mensaje: faltan > 0
        ? "Completando solo, sin el panel: faltan " + faltan + " fichas."
        : "Listo: todo completado y publicado solo, sin el panel.",
    });
    return json({ hechas, faltan, tanda: tanda.length, errores, promovido: promover });
  } catch (e) {
    await guardarEstado({
      en_curso: null,
      pendiente: true,
      mensaje: "El automático falló y reintentará solo: " + String(e).slice(0, 160),
    }).catch(() => {});
    return json({ error: String(e).slice(0, 200) }, 500);
  }
});
