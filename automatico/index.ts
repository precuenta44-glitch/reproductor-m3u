// completar-catalogo — Razer Max v36 (v34 cuota CDN/delta +
// publicar por partes sin error 500)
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
//   GITHUB_TOKEN  = (opcional, cuota) token fino de GitHub con
//                   permiso Contents en el repo del catálogo:
//                   publica catalogo.json.gz + catalogo-meta.json
//                   en GitHub Pages (CDN gratis, espejo jsDelivr).
//   R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
//   R2_BUCKET     = (opcional, cuota) publica la misma copia en
//                   el R2 de Erick (salida gratis). Sin estos
//                   secretos todo sigue igual por Supabase.
//   PUBLICAR_SOLO_EMAIL = (opcional, modo seguro) correo de Erick:
//                   si está, publicar por partes exige su sesión.
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY
// los pone Supabase solo.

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
const GITHUB_TOKEN = Deno.env.get("GITHUB_TOKEN") || "";
const GITHUB_REPO = Deno.env.get("GITHUB_REPO") ||
  "precuenta44-glitch/reproductor-m3u";
const GITHUB_BRANCH = Deno.env.get("GITHUB_BRANCH") || "main";
const R2_ACCOUNT_ID = Deno.env.get("R2_ACCOUNT_ID") || "";
const R2_ACCESS_KEY_ID = Deno.env.get("R2_ACCESS_KEY_ID") || "";
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY") || "";
const R2_BUCKET = Deno.env.get("R2_BUCKET") || "peliculas";
const MAX_FICHAS_DELTA = 4000;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const PUBLICAR_SOLO_EMAIL =
  (Deno.env.get("PUBLICAR_SOLO_EMAIL") || "").trim().toLowerCase();

type Ficha = Record<string, any>;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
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

// v36: firma estable con claves ordenadas. Postgres jsonb
// reordena las claves al guardar las partes; firmar el texto
// tal cual hacía que nunca calzara con el panel (error 409).
function textoEstable(valor: any): string {
  if (valor === null || typeof valor !== "object") {
    return JSON.stringify(valor === undefined ? null : valor);
  }
  if (Array.isArray(valor)) {
    return "[" + valor.map(textoEstable).join(",") + "]";
  }
  return "{" + Object.keys(valor).sort()
    .filter((k) => valor[k] !== undefined)
    .map((k) => JSON.stringify(k) + ":" + textoEstable(valor[k]))
    .join(",") + "}";
}
function firmaCatalogo(fichas: Ficha[]): string {
  const texto = textoEstable(fichas || []);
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


// ---------- v34 cuota: delta + CDN gratis ----------
function sinRevFichas(fichas: Ficha[]): Ficha[] {
  return (fichas || []).map((f) => {
    const copia: Ficha = {};
    for (const k of Object.keys(f || {})) if (k !== "rev") copia[k] = f[k];
    return copia;
  });
}
function base64Bytes(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(bin);
}
async function gzipTexto(texto: string): Promise<Uint8Array> {
  const stream = new Blob([texto]).stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function publicarGithub(ruta: string, bytes: Uint8Array): Promise<boolean> {
  if (!GITHUB_TOKEN) return false;
  const api = "https://api.github.com/repos/" + GITHUB_REPO +
    "/contents/" + ruta;
  const cab = {
    Authorization: "Bearer " + GITHUB_TOKEN,
    Accept: "application/vnd.github+json",
    "User-Agent": "razer-max-catalogo",
  };
  let sha: string | undefined;
  const actual = await fetch(api + "?ref=" + GITHUB_BRANCH, { headers: cab });
  if (actual.ok) sha = (await actual.json()).sha;
  const r = await fetch(api, {
    method: "PUT",
    headers: { ...cab, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Catálogo CDN " + ruta,
      content: base64Bytes(bytes),
      branch: GITHUB_BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });
  return r.ok;
}
async function sha256Hex(datos: string | Uint8Array): Promise<string> {
  const buf = typeof datos === "string"
    ? new TextEncoder().encode(datos) : datos;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmac(clave: ArrayBuffer | Uint8Array, texto: string) {
  const key = await crypto.subtle.importKey(
    "raw", clave, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, new TextEncoder().encode(texto));
}
// Sube un archivo al R2 de Erick (S3 SigV4). La salida de R2 es
// gratis: 1 millón de descargas no gastan Supabase.
async function publicarR2(ruta: string, bytes: Uint8Array,
    tipo: string): Promise<boolean> {
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    return false;
  }
  const host = R2_ACCOUNT_ID + ".r2.cloudflarestorage.com";
  const ahora = new Date();
  const fecha = ahora.toISOString().replace(/[-:]/g, "").slice(0, 8);
  const amzFecha = fecha + "T" +
    ahora.toISOString().slice(11, 19).replace(/:/g, "") + "Z";
  const payloadHash = await sha256Hex(bytes);
  const cabCanon = "content-type:" + tipo + "\nhost:" + host +
    "\nx-amz-content-sha256:" + payloadHash +
    "\nx-amz-date:" + amzFecha + "\n";
  const cabFirmadas = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canon = ["PUT", "/" + R2_BUCKET + "/" + ruta, "", cabCanon,
    cabFirmadas, payloadHash].join("\n");
  const alcance = fecha + "/auto/s3/aws4_request";
  const aFirmar = "AWS4-HMAC-SHA256\n" + amzFecha + "\n" + alcance +
    "\n" + await sha256Hex(canon);
  let clave: ArrayBuffer | Uint8Array =
    new TextEncoder().encode("AWS4" + R2_SECRET_ACCESS_KEY);
  for (const parte of [fecha, "auto", "s3", "aws4_request"]) {
    clave = await hmac(clave, parte);
  }
  const firma = [...new Uint8Array(await hmac(clave, aFirmar))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const r = await fetch("https://" + host + "/" + R2_BUCKET + "/" + ruta, {
    method: "PUT",
    headers: {
      "Content-Type": tipo,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzFecha,
      Authorization: "AWS4-HMAC-SHA256 Credential=" + R2_ACCESS_KEY_ID +
        "/" + alcance + ", SignedHeaders=" + cabFirmadas +
        ", Signature=" + firma,
    },
    body: bytes,
  });
  return r.ok;
}
// Copia CDN del catálogo: meta chica + completo comprimido sin
// «rev». Mejor esfuerzo: si un espejo falla, el otro sigue y
// Supabase queda de respaldo. Nunca rompe la promoción.
async function publicarCdn(catalogo: any): Promise<Record<string, boolean>> {
  const salida: Record<string, boolean> = { github: false, r2: false };
  if (!GITHUB_TOKEN && !R2_ACCESS_KEY_ID) return salida;
  try {
    const copia = {
      version: 1,
      actualizado: catalogo.actualizado || "",
      completo: true,
      hash: catalogo.hash,
      cantidad: (catalogo.fichas || []).length,
      fichas: sinRevFichas(catalogo.fichas || []),
    };
    const meta = {
      hash: catalogo.hash,
      cantidad: copia.cantidad,
      actualizado: copia.actualizado,
      archivo: "catalogo.json.gz",
    };
    const gz = await gzipTexto(JSON.stringify(copia));
    const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
    // Primero el archivo y después la meta: la meta nunca anuncia
    // un catálogo que todavía no está en el espejo.
    if (GITHUB_TOKEN) {
      salida.github = await publicarGithub("catalogo.json.gz", gz) &&
        await publicarGithub("catalogo-meta.json", metaBytes);
    }
    if (R2_ACCESS_KEY_ID) {
      salida.r2 = await publicarR2("catalogo.json.gz", gz,
          "application/gzip") &&
        await publicarR2("catalogo-meta.json", metaBytes,
          "application/json");
    }
  } catch (_e) { /* respaldo Supabase sigue */ }
  return salida;
}
async function metaCdnAlDia(hash: string): Promise<boolean> {
  const urls = [
    "https://precuenta44-glitch.github.io/reproductor-m3u/catalogo-meta.json",
    "https://pub-2e1220d4a83349dc9cda382fc455a511.r2.dev/catalogo-meta.json",
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url + "?v=" + Date.now());
      if (r.ok && (await r.json()).hash === hash) return true;
    } catch (_e) { /* siguiente espejo */ }
  }
  return false;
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

// ---------- v36: publicar por partes (sin error 500) ----------
// El panel subía los ~9,9 MB de una sola vez con la clave anon
// y Supabase cortaba por tiempo límite: error 500. Ahora sube
// partes chicas aquí; esta función (service_role, tiempo
// amplio) las guarda como filas temporales que nadie lee,
// verifica que estén TODAS y que la firma calce, y recién
// entonces publica el catálogo completo en id=1. Si falta una
// parte o algo no calza, id=1 no se toca: completo o nada.
function idPartePublicacion(sesion: string, parte: number): number {
  let h = 0;
  for (let i = 0; i < sesion.length; i++) {
    h = (Math.imul(h, 31) + sesion.charCodeAt(i)) >>> 0;
  }
  return 10000 + (h % 8000) * 200 + parte;
}
/* v35.1: el panel manda la anon JWT legada de config.js, pero SUPABASE_ANON_KEY aquí es la publishable (sb_publishable_…): no calzan y el panel creía que la función era vieja. Se acepta la JWT legada solo si PostgREST valida su firma. */ async function esAnonLegado(token: string): Promise<boolean> { try { const partes = token.split("."); if (partes.length !== 3) return false; const b64 = partes[1].replace(/-/g, "+").replace(/_/g, "/"); const payload = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="))); const ref = new URL(SUPABASE_URL).hostname.split(".")[0]; if (payload.iss !== "supabase" || payload.ref !== ref || payload.role !== "anon") return false; const r = await fetch(SUPABASE_URL + "/rest/v1/catalogo?id=eq.1&select=id", { headers: { apikey: token, Authorization: "Bearer " + token } }); return r.ok; } catch (_e) { return false; } } async function autorizarPanel(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") || "")
    .replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  if (!PUBLICAR_SOLO_EMAIL && ((ANON_KEY && token === ANON_KEY) || await esAnonLegado(token))) {
    return true; // modo compatible: igual que publicar con anon
  }
  // Sesión de Erick (o cualquier sesión si no hay correo fijado).
  try {
    const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: ANON_KEY || token, Authorization: "Bearer " + token },
    });
    if (!r.ok) return false;
    const usuario = await r.json();
    if (PUBLICAR_SOLO_EMAIL) {
      return String(usuario.email || "").toLowerCase() ===
        PUBLICAR_SOLO_EMAIL;
    }
    return !!usuario.id;
  } catch (_e) {
    return false;
  }
}
function metaPublicacionValida(meta: any): boolean {
  return !!meta && typeof meta.hash === "string" && meta.hash.length > 3 &&
    Number(meta.cantidad) > 0 && meta.completo === true &&
    typeof meta.actualizado === "string" && !!meta.actualizado;
}
async function publicarParte(body: any): Promise<Response> {
  const sesion = String(body.sesion || "");
  const parte = Number(body.parte);
  const totalPartes = Number(body.totalPartes);
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(sesion) ||
      !Number.isInteger(parte) || !Number.isInteger(totalPartes) ||
      totalPartes < 1 || totalPartes > 200 ||
      parte < 0 || parte >= totalPartes ||
      !metaPublicacionValida(body.catalogo) ||
      !Array.isArray(body.fichas) || body.fichas.length > 1000 ||
      body.fichas.some((f: any) => !f || f.id == null || !f.titulo)) {
    return json({ error: "parte invalida" }, 400);
  }
  await guardarCatalogo(idPartePublicacion(sesion, parte), {
    tipo: "parte-publicacion",
    sesion,
    parte,
    totalPartes,
    catalogo: body.catalogo,
    fichas: body.fichas,
    actualizado: body.catalogo.actualizado,
  });
  return json({ ok: true, parte, totalPartes });
}
async function publicarFinalizar(body: any): Promise<Response> {
  const sesion = String(body.sesion || "");
  const totalPartes = Number(body.totalPartes);
  const meta = body.catalogo;
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(sesion) ||
      !Number.isInteger(totalPartes) ||
      totalPartes < 1 || totalPartes > 200 ||
      !metaPublicacionValida(meta)) {
    return json({ error: "finalizar invalido" }, 400);
  }
  const ids = Array.from({ length: totalPartes },
    (_v, i) => idPartePublicacion(sesion, i));
  const filas = await rest(
    "catalogo?id=in.(" + ids.join(",") + ")&select=id,datos");
  const porParte = new Map<number, any>();
  for (const fila of filas || []) {
    const d = fila && fila.datos;
    if (d && d.tipo === "parte-publicacion" && d.sesion === sesion) {
      porParte.set(Number(d.parte), d);
    }
  }
  if (porParte.size !== totalPartes) {
    const faltantes = ids.map((_id, i) => i)
      .filter((i) => !porParte.has(i));
    return json({
      error: "faltan partes", codigo: "faltan-partes",
      recibidas: porParte.size, totalPartes, faltantes,
    }, 409);
  }
  const fichas: Ficha[] = [];
  for (let i = 0; i < totalPartes; i++) {
    const d = porParte.get(i);
    if (!d || d.totalPartes !== totalPartes ||
        !d.catalogo || d.catalogo.hash !== meta.hash ||
        !Array.isArray(d.fichas)) {
      return json({ error: "parte no calza", codigo: "parte-no-calza", parte: i }, 409);
    }
    fichas.push(...d.fichas);
  }
  if (fichas.length !== Number(meta.cantidad) ||
      firmaCatalogo(fichas) !== meta.hash) {
    return json({ error: "catalogo no calza", codigo: "catalogo-no-calza", cantidad: fichas.length, firma: firmaCatalogo(fichas) }, 409);
  }
  const catalogo = {
    version: 1,
    actualizado: meta.actualizado,
    completo: true,
    hash: meta.hash,
    cantidad: fichas.length,
    fichas,
  };
  // Lo publicado manda: no pisar el grande con uno mucho menor.
  const viejas = await rest("catalogo?id=eq.1&select=datos");
  const viejo = viejas && viejas[0] && viejas[0].datos;
  const cantidadVieja = viejo && Array.isArray(viejo.fichas)
    ? viejo.fichas.length : 0;
  if (cantidadVieja >= 100 && fichas.length < cantidadVieja * 0.5) {
    return json({ error: "catalogo menor que el publicado", codigo: "menor-que-publicado", cantidadVieja }, 409);
  }
  // Publicación atómica: una sola escritura del completo ya
  // verificado. Antes de esto, la app siguió viendo el anterior.
  await guardarCatalogo(1, catalogo);
  // Delta id=4 para que las apps bajen solo los cambios.
  let delta = false;
  try {
    if (viejo && viejo.hash && viejo.hash !== catalogo.hash &&
        Array.isArray(viejo.fichas)) {
      const antes = new Map(viejo.fichas.map(
        (f: any) => [String(f.id), JSON.stringify(f)]));
      const cambiadas = fichas.filter(
        (f) => antes.get(String(f.id)) !== JSON.stringify(f));
      const vistos = new Set(fichas.map((f) => String(f.id)));
      const eliminadas = [...antes.keys()].filter((id) => !vistos.has(id));
      if (cambiadas.length <= MAX_FICHAS_DELTA) {
        await guardarCatalogo(4, {
          version: 1,
          tipo: "delta",
          baseHash: viejo.hash,
          baseHashSinRev: firmaCatalogo(sinRevFichas(viejo.fichas)),
          hash: catalogo.hash,
          hashSinRev: firmaCatalogo(sinRevFichas(fichas)),
          cantidad: fichas.length,
          actualizado: catalogo.actualizado,
          completo: true,
          cambiadas,
          eliminadas,
        });
        delta = true;
      } else {
        await rest("catalogo?id=eq.4", { method: "DELETE" })
          .catch(() => {});
      }
    }
  } catch (_e) { /* el completo ya quedó; delta es ahorro */ }
  const cdn = await publicarCdn(catalogo).catch(
    () => ({ github: false, r2: false }));
  // Estado del automático al día con el catálogo nuevo.
  try {
    const faltan = fichas.filter(pendiente).length;
    await guardarEstado({
      pendiente: faltan > 0,
      faltan,
      hechas: fichas.length - faltan,
      hash_visto: faltan > 0 ? (viejo && viejo.hash) || null
        : catalogo.hash,
      hash_funcion: faltan > 0 ? null : catalogo.hash,
      hechas_promovidas: faltan > 0 ? 0 : fichas.length - faltan,
      en_curso: null,
      mensaje: faltan > 0
        ? "Completando solo, sin el panel: faltan " + faltan + " fichas."
        : "Listo: todo completado y publicado solo, sin el panel.",
    });
  } catch (_e) { /* el cron lo recalcula */ }
  // Limpieza de partes temporales (mejor esfuerzo).
  await rest("catalogo?id=in.(" + ids.join(",") + ")",
    { method: "DELETE" }).catch(() => {});
  return json({
    ok: true, hash: catalogo.hash,
    cantidad: fichas.length, delta, cdn,
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  // v36: el panel publica por partes (sin x-cron-secret; se
  // autoriza con su sesión o, en modo compatible, la anon).
  let cuerpo: any = null;
  try { cuerpo = await req.clone().json(); } catch (_e) { /* cron */ }
  if (cuerpo && (cuerpo.accion === "publicar-parte" ||
      cuerpo.accion === "publicar-finalizar" ||
      cuerpo.accion === "publicar-estado")) {
    if (!(await autorizarPanel(req))) {
      return json({ error: PUBLICAR_SOLO_EMAIL ? "solo-erick" : "no autorizado" }, 401);
    }
    try {
      if (cuerpo.accion === "publicar-estado") {
        return json({ ok: true, version: 36, publicarPorPartes: true });
      }
      return cuerpo.accion === "publicar-parte"
        ? await publicarParte(cuerpo)
        : await publicarFinalizar(cuerpo);
    } catch (e) {
      return json({ error: String(e).slice(0, 200) }, 500);
    }
  }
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
  if (!pendienteTrabajo) {
    // Cuota: si el CDN quedó atrasado (p. ej. el token se agregó
    // después), se publica la copia una vez y listo.
    if ((GITHUB_TOKEN || R2_ACCESS_KEY_ID) && publicado.hash &&
        !(await metaCdnAlDia(publicado.hash))) {
      const filas = await rest("catalogo?id=eq.1&select=datos");
      const actual = filas && filas[0] && filas[0].datos;
      if (actual && actual.hash === publicado.hash) {
        const cdn = await publicarCdn(actual);
        return json({ sinTrabajo: true, cdn });
      }
    }
    return json({ sinTrabajo: true });
  }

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
    // v34 delta acumulado desde la última promoción: la app baja
    // solo los cambios (fila id=4), no las 11 mil fichas.
    if (!catalogo._delta || typeof catalogo._delta !== "object") {
      catalogo._delta = {
        baseHash: publicado.hash || null,
        baseHashSinRev: firmaCatalogo(sinRevFichas(fichas)),
        cambiadas: {},
        incompleto: !!(borrador && borrador.baseHash === publicado.hash),
      };
    }
    const deltaAcum = catalogo._delta;
    const anotarCambio = (f: Ficha) => {
      if (f && f.id != null) deltaAcum.cambiadas[String(f.id)] = f;
    };

    // Las que ya están completas se marcan sin gastar TMDb.
    for (const f of fichas) {
      if (!pendiente(f) && !f.rev) { f.rev = 1; anotarCambio(f); }
      else if (!pendiente(f)) f.rev = 1;
    }
    const cola = fichas.filter(pendiente);
    const tanda = cola.slice(0, TANDA);
    const antesTanda = new Map(
      tanda.map((f) => [String(f.id), JSON.stringify(f)]));
    let errores = 0;
    for (let i = 0; i < tanda.length; i += CONCURRENCIA) {
      await Promise.all(tanda.slice(i, i + CONCURRENCIA).map(async (f) => {
        try { await completarFicha(f); }
        catch (_e) { errores++; /* queda pendiente: próxima tanda */ }
      }));
    }
    for (const f of tanda) {
      if (antesTanda.get(String(f.id)) !== JSON.stringify(f)) {
        anotarCambio(f);
      }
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
    let cdn: Record<string, boolean> | null = null;
    if (promover) {
      const limpio = { ...catalogo };
      delete limpio.baseHash;
      delete limpio._delta;
      await guardarCatalogo(1, limpio);
      // Delta para las apps que ya tienen la base: solo cambios.
      const cambiadas = Object.values(deltaAcum.cambiadas || {});
      if (!deltaAcum.incompleto && deltaAcum.baseHash &&
          deltaAcum.baseHash !== catalogo.hash &&
          cambiadas.length <= MAX_FICHAS_DELTA) {
        await guardarCatalogo(4, {
          version: 1,
          tipo: "delta",
          baseHash: deltaAcum.baseHash,
          baseHashSinRev: deltaAcum.baseHashSinRev || null,
          hash: catalogo.hash,
          hashSinRev: firmaCatalogo(sinRevFichas(fichas)),
          cantidad: fichas.length,
          actualizado: catalogo.actualizado,
          completo: true,
          cambiadas,
          eliminadas: [],
        }).catch(() => {});
      }
      cdn = await publicarCdn(limpio);
      // El borrador sigue siendo la base: delta nuevo desde aquí.
      catalogo.baseHash = catalogo.hash;
      catalogo._delta = {
        baseHash: catalogo.hash,
        baseHashSinRev: firmaCatalogo(sinRevFichas(fichas)),
        cambiadas: {},
        incompleto: false,
      };
      await guardarCatalogo(2, catalogo).catch(() => {});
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
    return json({ hechas, faltan, tanda: tanda.length, errores, promovido: promover, cdn });
  } catch (e) {
    await guardarEstado({
      en_curso: null,
      pendiente: true,
      mensaje: "El automático falló y reintentará solo: " + String(e).slice(0, 160),
    }).catch(() => {});
    return json({ error: String(e).slice(0, 200) }, 500);
  }
});
