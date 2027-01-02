// completar-catalogo — Razer Max v41 (v34 cuota CDN/delta +
// publicar por partes sin error 500 + memoria permanente de
// metadatos fila oculta id=3 + panel guardado en el servidor
// fila oculta id=5 + clave TMDb oculta en el servidor fila
// id=6: el panel la usa en cualquier dispositivo sin verla)
// Completa portadas/fondos sin nombre/logos/tráilers en TMDb y
// publica en la app SIN que el panel esté abierto. Lo despierta
// pg_cron cada 5 minutos (v41) (ver supabase-automatico.sql).
//
// Cuota Supabase gratis (5 GB/mes) cuidada así:
// - Si no hay trabajo, solo lee una fila chica de estado (KB).
// - Trabaja por tandas seguras de 300 fichas (extras v4: 150;
//   series falsas: 150) con 8 hilos (v41.1/v51/v52: 1000/12
//   moría por recursos con el catálogo real) y guarda el avance en la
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
// v40: borrar una lista publica el resultado (aunque quede
// vacío o mucho menor) y oculta en la app; la memoria id=3
// nunca se borra y el título reaparece heredando al volver.
// v39: la clave TMDb también puede guardarse/cambiarse/borrarse
// desde el panel; queda cifrada en la fila oculta id=6 y nunca
// se devuelve al navegador. TMDB_API_KEY de Secrets sigue
// valiendo si todavía no se guardó ninguna desde el panel.
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY
// los pone Supabase solo.

// v41.1: límites seguros con el catálogo real de Erick
// (14.599 fichas); 1000/12 moría por recursos.
const TANDA = 300;
// v51 CPU probado: extras v4 pide /images+/videos por ficha
// (respuestas grandes); con 300 la función murió por CPU Time
// exceeded y en_curso quedó trabado. Tanda de extras: 150.
// La tanda normal sigue 300/8 como v41.1.
const TANDA_EXTRAS = 150;
const CONCURRENCIA = 8;
const PROMOVER_CADA = 2000;
const PROMOVER_MS = 6 * 60 * 60 * 1000;
// v58 watchdog: la tanda viva late cada 30 s (en_curso
// fresco); si el latido para 4 min, la tanda murio (CPU/wall
// de la plataforma, sin catch) y el siguiente cron la reinicia
// en vez de esperar el bloqueo viejo de 10 min.
const BLOQUEO_MS = 4 * 60 * 1000;
const LATIDO_MS = 10 * 1000;
// v58: presupuesto blando de la tanda. Al vencer no se toman
// fichas nuevas, las en vuelo terminan y el avance se guarda
// en el borrador: nunca se pierde el progreso por un corte
// de la plataforma a mitad de tanda (con 19.650 fichas la
// tanda de extras moria antes de guardar y hechas quedo
// clavado en 16.376 reintentando la misma tanda).
const PRESUPUESTO_TANDA_MS = 60 * 1000;
const TANDA_MINIMA = 10;
// v59: checkpoint incremental en fila oculta id=8 (solo las
// fichas de la tanda en curso, KB): si la plataforma mata la
// tanda a mitad, el avance ya quedo guardado y la siguiente
// lo fusiona sin repetir. El borrador id=2 pasa a formato
// delta (solo cambiadas acumuladas), no el catalogo entero
// de ~17 MB en cada tanda: parsear+firmar+stringificar las
// 19.650 fichas en cada ciclo era el costo fijo que mataba
// la tanda antes de guardar (16.376 clavado, tandas de las
// 01:25/01:30/01:35/01:40 muertas sin latido).
const ID_CHECKPOINT = 8;
const CHECKPOINT_CADA_FICHAS = 10;
const CHECKPOINT_CADA_MS = 15 * 1000;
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

// v50 error 7: ninguna petición sin timeout (una colgada
// frenaba la tanda entera y el bloqueo en_curso).
async function fetchConTimeout(url: string,
    opciones: RequestInit = {}, ms = 30000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opciones, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function rest(ruta: string, opciones: RequestInit = {}): Promise<any> {
  const r = await fetchConTimeout(SUPABASE_URL + "/rest/v1/" + ruta, {
    ...opciones,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      ...(opciones.headers || {}),
    },
  }, 60000);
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
// v51 CPU: misma firma exacta, pero las claves ordenadas se
// cachean por forma (miles de fichas/versiones comparten forma:
// ordenar cada objeto en cada tanda quemaba el límite CPU).
const clavesOrdenadasCache = new Map<string, string[]>();
function clavesOrdenadas(valor: Record<string, any>): string[] {
  const claves = Object.keys(valor);
  const forma = claves.join("\u0001");
  let ordenadas = clavesOrdenadasCache.get(forma);
  if (!ordenadas) {
    ordenadas = [...claves].sort();
    if (clavesOrdenadasCache.size < 512) {
      clavesOrdenadasCache.set(forma, ordenadas);
    }
  }
  return ordenadas;
}
function firmaCatalogo(fichas: Ficha[], sinRev = false): string {
  // v41: misma firma, sin armar el texto completo (~12 MB).
  // v51: sinRev firma saltando «rev» de primer nivel sin copiar
  // las 14 mil fichas (antes sinRevFichas + firma).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let largo = 0;
  const alimentar = (texto: string) => {
    largo += texto.length;
    for (let i = 0; i < texto.length; i++) {
      const c = texto.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
  };
  const recorrer = (valor: any, nivel: number): void => {
    if (valor === null || typeof valor !== "object") {
      alimentar(JSON.stringify(valor === undefined ? null : valor));
      return;
    }
    if (Array.isArray(valor)) {
      alimentar("[");
      for (let i = 0; i < valor.length; i++) {
        if (i) alimentar(",");
        recorrer(valor[i], nivel + 1);
      }
      alimentar("]");
      return;
    }
    alimentar("{");
    let primero = true;
    for (const k of clavesOrdenadas(valor)) {
      if (valor[k] === undefined) continue;
      if (sinRev && nivel === 1 && k === "rev") continue;
      if (!primero) alimentar(",");
      primero = false;
      alimentar(JSON.stringify(k) + ":");
      recorrer(valor[k], nivel + 1);
    }
    alimentar("}");
  };
  recorrer(fichas || [], 0);
  return h1.toString(16) + "-" + h2.toString(16) + "-" + largo;
}

function esTmdb(url: unknown): boolean {
  return /^https?:\/\/image\.tmdb\.org\//i.test(String(url || ""));
}

// v12.0 portadas grises: la portada de la lista en http:// de un
// servidor que ya no resuelve (redworld.pro) no se ve en la app,
// y sin portada tampoco. Esas fichas quedaron rev=1 sin completar
// (memoria heredada) y nunca se buscaban: se re-buscan UNA vez
// (rev pasa a 2 al terminar, haya o no coincidencia).
// v12.1: esa búsqueda rechazó títulos traducidos («27 bodas»
// vs «27 vestidos», similitud baja) y frenó en fichas TMDb sin
// póster: 1.010 quedaron rev=2 sin portada. Se corrige la
// búsqueda y esas fichas vuelven UNA vez (rev pasa a 3).
function sinPortadaVisible(f: Ficha): boolean {
  // v50: portada quitada a mano = decisión, no falta.
  if (f && f._portadaManual && !f.portada) return false;
  const p = String((f && f.portada) || "");
  if (!p) return true;
  return /^http:\/\//i.test(p) && !esTmdb(p) && !f._portadaManual;
}
// v14.9 error 6: rev=1 daba por revisada una ficha con
// portada aunque le faltara logo/fondo sin texto/tráiler
// (~6.061 con algún faltante). Pasada UNA vez rev=4 solo
// para esos faltantes; manual = decisión de Erick, no falta.
// v52 error 8: serie falsa = 1 episodio y todos los enlaces
// /movie/ (769 de 770 en la auditoría). Pasa a película;
// tipoManual de Erick manda; 2+ episodios no se toca.
// v53 CPU546: máximo 150 por corrida. Reclasificar 769 de
// golpe inflaba delta/memoria/CDN y la primera corrida murió
// por CPU; el resto queda en el borrador para la próxima
// tanda (sin recorrer episodios de películas ni asignar
// arrays: solo tipo serie, conteo con corte en 2).
const TANDA_SERIES = 150;
function reclasificarSeriesFalsas(fichas: Ficha[]): Ficha[] {
  const cambiadas: Ficha[] = [];
  let quedan = 0;
  for (const f of fichas || []) {
    if (!f || f.tipo !== "serie" || f._tipoManual || f.tipoManual) continue;
    let episodio: any = null;
    let total = 0;
    for (const t of f.temporadas || []) {
      for (const e of t.episodios || []) {
        total++;
        if (total > 1) break;
        episodio = e;
      }
      if (total > 1) break;
    }
    if (total !== 1 || !episodio) continue;
    let links = 0;
    let falsa = true;
    for (const v of episodio.versiones || []) {
      if (!v || !v.link) continue;
      links++;
      if (!/\/movie\//.test(v.link)) { falsa = false; break; }
    }
    if (!links || !falsa) continue;
    if (cambiadas.length >= TANDA_SERIES) { quedan++; continue; }
    f.versiones = (f.versiones || []).concat(episodio.versiones || []);
    f.temporadas = [];
    f.tipo = "pelicula";
    cambiadas.push(f);
  }
  (cambiadas as any).quedan = quedan;
  return cambiadas;
}
function faltaPortadaTv(f: Ficha): boolean {
  // v68: Portada TV horizontal sin letras, campo aparte del
  // celular. Manual (puesta o quitada por Erick) no es falta.
  return !f.portadaTv && !f._portadaTvManual && !f.portadaTvManual;
}
function faltaExtras(f: Ficha): boolean {
  return (!f.logo && !f._logoManual) ||
    (!f.trailer && !f._trailerManual) ||
    (!f.fondoSinTexto && !f._fondoManual) ||
    faltaPortadaTv(f);
}
// v62 datos finos: una pasada rev=5 para lo que la rev=4 no
// miraba (año/género faltantes con logo/tráiler/fondo ya
// completos nunca entraban) y para reintentar logo/tráiler/
// fondo con búsqueda más fina. Solo TMDb, sin inventar:
// manual sigue siendo decisión de Erick, no falta.
function faltaDatos(f: Ficha): boolean {
  return faltaExtras(f) ||
    (!f.anio && !f._anioManual) ||
    ((!Array.isArray(f.generos) || !f.generos.length) &&
      !f._generosManual);
}
// Igual que pendienteCompletarServidor de agrupador.js.
function pendiente(f: Ficha): boolean {
  if (!f) return false;
  const rev = Number(f.rev) || 0;
  if (sinPortadaVisible(f) && rev < 3) return true;
  if (faltaDatos(f) && rev < 6) return true;
  if (f.rev) return false;
  return !f.tmdb_id ||
    (!esTmdb(f.portada) && !f._portadaManual) ||
    (!f.logo && !f._logoManual) ||
    (!f.fondoSinTexto && !f._fondoManual) ||
    (!f.trailer && !f._trailerManual) ||
    faltaPortadaTv(f);
}
// v54 atasco faltan 11: una ficha cuyo detalle TMDb siempre
// falla (id borrado/inválido) nunca recibía rev y el cron la
// reintentaba en cada tanda sin avanzar ni publicar. Error
// permanente sella al instante; transitorio (429/5xx/red)
// reintenta máximo 3 tandas y luego sella revFinal: la ficha
// queda como está, sin bucle infinito.
function registrarErrorCompletar(f: Ficha, e: unknown): string {
  const msg = String(e || "");
  // v55: clave rechazada/ausente NO es culpa de la ficha: no se
  // sella ni se cuenta; la tanda se detiene y el estado queda
  // detenido-sin-bloquear (publicar nunca queda trabado).
  if (/tmdb-(401|403)/.test(msg) || msg.includes("tmdb-sin-clave")) {
    return "clave";
  }
  const permanente = /tmdb-(400|404|422)/.test(msg);
  const intentos = (Number(f._erroresCompletar) || 0) + 1;
  if (permanente || intentos >= 3) {
    delete f._erroresCompletar;
    // v55: sella directo. v62: rev=5 (datos finos) para que
    // un error permanente no vuelva en cada tanda.
    f.rev = 6;
    return "sellada";
  }
  f._erroresCompletar = intentos;
  return "reintentar";
}
// v55 anti-atasco permanente: marcadores en el mensaje de estado
// (sin SQL nuevo). detenido-sin-bloquear = el panel puede
// publicar igual; reintentar-despues = backoff del cron para no
// reintentar cada 5 min un fallo que no se arregla solo.
const MARCAS_ESTADO = " · búsqueda de extras v4 · datos finos v5 · portada TV v6 · series reales v52";
function marcadorEstado(mensaje: unknown, nombre: string): number {
  const m = String(mensaje || "").match(
    new RegExp(nombre + ":(\\d+)"));
  return m ? Number(m[1]) : 0;
}
// WATCHDOG PURO INICIO
// v58: tanda adaptativa. Si una tanda muere sin guardar
// (en_curso vencido), la siguiente va a la mitad (minimo
// 25): una tanda que la plataforma si deja terminar. Al
// completar una tanda entera, el tope se duplica hasta el
// normal y la marca desaparece. El avance vive en el
// borrador id=2, asi que reiniciar no pierde progreso.
function tandaTrasMuerte(capActual: number): number {
  const base = capActual > 0 ? capActual : 150;
  return Math.max(10, Math.floor(base / 2));
}
function tandaTrasExito(capActual: number, capNormal: number): number {
  if (!capActual || capActual >= capNormal) return 0;
  const siguiente = capActual * 2;
  return siguiente >= capNormal ? 0 : siguiente;
}
function tandaEfectiva(capNormal: number, capActual: number): number {
  return capActual > 0 ? Math.min(capNormal, capActual) : capNormal;
}
// WATCHDOG PURO FIN
function marcaTanda(cap: number): string {
  return cap > 0 ? " \u00b7 tanda-actual:" + cap : "";
}
function mensajeDetenido(texto: string, reintentarEnMs: number,
    extra = ""): string {
  return texto + " Puedes publicar igual: no bloquea tu panel." +
    " · detenido-sin-bloquear · reintentar-despues:" +
    Math.round(reintentarEnMs) + extra + MARCAS_ESTADO;
}
function revFinal(f: Ficha): number {
  // v68: la pasada rev=6 incluye Portada TV sin letras;
  // al terminar sella rev=6, haya o no coincidencia (sin bucle).
  return 6;
}
function revCap(rev: unknown): number {
  const r = Number(rev) || 0;
  return r >= 6 ? 6 : r >= 5 ? 5 : r >= 4 ? 4 : r >= 3 ? 3 : r >= 2 ? 2 : r >= 1 ? 1 : 0;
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
  // v12.1: prefijo de idioma/calidad («ES - …») = cero resultados.
  const limpio = tituloLimpio(titulo, anio)
    .replace(/^(es|lat|cast|sub|hd|4k)\s*[-|:]\s*/i, "")
    .replace(/\[[^\]]*(hd|4k|1080p|720p|latino|castellano|subtitulado|dual)[^\]]*\]/gi, " ")
    .replace(/\b(p|pt|parte|part)\s*\d+\s*$/i, "")
    .replace(/[\s\-–—\\(]+$/, "").trim();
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
  // v12.1: corte de una palabra también («Backrooms: Sin salida»).
  if (corte && corte !== limpio &&
      (corte.split(" ").length >= 2 || corte.length >= 4)) {
    agregar(corte, null, "es-ES", 90);
  }
  agregar(limpio, null, "en-US");
  // v62 consultas finas (solo si las de arriba no encontraron):
  // secuela numerada («Avengers 3 - Infinity War» -> «Avengers
  // Infinity War»), lado derecho del guion («Crepusculo 2 -
  // Luna Nueva» -> «Luna Nueva»), año incrustado con resto
  // («Los Hermanos Marx 1940 Los Hermanos Marx en el Oeste» ->
  // «Los Hermanos Marx») y título bilingüe pegado («The
  // equalizer El protector»): prefijo/sufijo sin 1-2 palabras.
  // Todo con parecido alto (90/95) y año de la ficha cuando hay:
  // no se inventa coincidencia.
  const secuela = limpio.match(/^(.+?)\s+\d+\s*[-–—:]\s*(.+)$/);
  if (secuela) agregar(secuela[1] + " " + secuela[2], null, "es-ES", 90);
  const lados = limpio.split(/\s*[-–—]\s+/);
  if (lados.length > 1) {
    const derecho = lados.slice(1).join(" ")
      .replace(/^\d+\s+/, "").trim();
    if (derecho.length >= 4) agregar(derecho, null, "es-ES", 90);
  }
  const anioIncrustado = limpio.match(/^(.+?)\s+(?:19|20)\d{2}\s+.+$/);
  if (anioIncrustado && anioIncrustado[1].trim().length >= 4) {
    agregar(anioIncrustado[1], null, "es-ES", 90);
  }
  const palabras = limpio.split(" ").filter(Boolean);
  if (palabras.length >= 4) {
    for (const corteN of [1, 2]) {
      agregar(palabras.slice(0, -corteN).join(" "), null, "es-ES", 95);
      agregar(palabras.slice(corteN).join(" "), null, "es-ES", 95);
    }
  }
  return lista;
}

async function pedirTmdbConClave(
  clave: string, ruta: string, params: Record<string, string>,
): Promise<Response> {
  const q = new URLSearchParams(params);
  const cabeceras: Record<string, string> = {
    accept: "application/json",
  };
  if (clave.startsWith("eyJ")) {
    cabeceras.Authorization = "Bearer " + clave; // token v4
  } else {
    q.set("api_key", clave); // clave API v3
  }
  return await fetchConTimeout(
    "https://api.themoviedb.org/3/" + ruta + "?" + q,
    { headers: cabeceras }, 15000);
}
async function tmdb(ruta: string, params: Record<string, string>): Promise<any> {
  const clave = await claveTmdbEfectiva();
  if (!clave) throw new Error("tmdb-sin-clave");
  // v41: 429/5xx se reintenta solo con espera corta; antes esa
  // ficha quedaba pendiente hasta la siguiente tanda.
  for (let intento = 0; intento < 4; intento++) {
    const r = await pedirTmdbConClave(clave, ruta, params);
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && intento < 3) {
      const espera = (r.status === 429 ? 1500 : 700) *
        (intento + 1) + Math.random() * 400;
      await new Promise((res) => setTimeout(res, espera));
      continue;
    }
    throw new Error(r.status === 429 ? "tmdb-429" : "tmdb-" + r.status);
  }
  throw new Error("tmdb-429");
}

function anioDe(r: any): number | null {
  const f = r.release_date || r.first_air_date || "";
  const a = parseInt(String(f).slice(0, 4), 10);
  return a > 0 ? a : null;
}

function elegirMejor(resultados: any[], titulo: string, anio: number | null, minSim: number): any {
  let mejor: any = null, mejorPuntaje = -1;
  let indice = -1;
  for (const r of resultados || []) {
    indice++;
    const sim = Math.max(similitud(titulo, r.title || r.name), similitud(titulo, r.original_title || r.original_name));
    const anioR = anioDe(r);
    if (anio && anioR && Math.abs(anio - anioR) > 1) continue;
    if (anio && anioR && Math.abs(anio - anioR) === 1 && sim < 90) continue;
    if ((!anio || !anioR) && sim < 90) continue;
    // v12.1 título traducido: primera de TMDb (indexa títulos
    // alternativos), con póster, año exacto y algo en común.
    const traduccion = indice === 0 && !!r.poster_path &&
      !!anio && anioR === anio && sim >= 25;
    if (sim < minSim && !traduccion) continue;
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
      (v.iso_639_1 === "es" ? 15 : v.iso_639_1 === "en" ? 10 :
        !v.iso_639_1 ? 5 : 2) + Math.min(v.size || 0, 2160) / 10000;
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
  // v68: si el fondo ya es TMDb sin letras, esa misma imagen
  // horizontal es la Portada TV: sin gastar otra búsqueda.
  // El logo con nombre sigue aparte, en f.logo.
  if (faltaPortadaTv(f) && f.fondoSinTexto && esTmdb(f.fondo)) {
    f.portadaTv = f.fondo;
  }
  const tipo = f.tipo === "serie" ? "serie" : "pelicula";
  const rutaTipo = tipo === "serie" ? "tv" : "movie";
  let tmdbId = f.tmdb_id || null;
  // v12.1: con tmdb_id pero sin portada visible también se
  // re-busca (el id puede ser una ficha sin póster, ej.
  // «Hostiles» 2015, y la buena es otra). Candidato sin póster
  // no frena: queda de respaldo y se sigue probando.
  if (!tmdbId || sinPortadaVisible(f)) {
    const anio = Number(f.anio) || null;
    let respaldo: any = null;
    for (const c of consultas(String(f.titulo || ""), anio)) {
      const params: Record<string, string> = {
        query: c.query, language: c.idioma, include_adult: "false",
      };
      if (c.anio) params[tipo === "serie" ? "first_air_date_year" : "year"] = String(c.anio);
      const datos = await tmdb("search/" + rutaTipo, params);
      const mejor = elegirMejor(datos.results || [], c.query,
        c.anio || (c.minSim >= 90 ? anio : null), c.minSim);
      if (mejor && mejor.poster_path) { tmdbId = mejor.id; respaldo = null; break; }
      if (mejor && !respaldo) respaldo = mejor;
    }
    if (respaldo && !tmdbId) tmdbId = respaldo.id;
  }
  if (!tmdbId) { f.rev = revFinal(f); return; } // sin coincidencia: no repetir
  // v51 CPU (extras v4): con tmdb_id, portada visible y solo
  // faltantes de logo/fondo/tráiler, el detalle completo con
  // imágenes en ~70 idiomas era la respuesta más pesada por
  // ficha y encima se pedía /images otra vez. Camino corto:
  // solo /images si falta logo/fondo y solo /videos si falta
  // tráiler. Manuales intactos; rev=4 igual que antes.
  if (f.tmdb_id && !sinPortadaVisible(f) && faltaExtras(f) &&
      f.sinopsis && f.anio &&
      Array.isArray(f.generos) && f.generos.length) {
    if ((!f.logo && !f._logoManual) ||
        (!f.fondoSinTexto && !f._fondoManual) ||
        faltaPortadaTv(f)) {
      try {
        const imgs = await tmdb(rutaTipo + "/" + tmdbId + "/images", {});
        const fondo = elegirFondo(imgs, "");
        // v68: solo fondo SIN letras (iso_639_1 null) va a
        // Portada TV; con letras no se pone, queda vacío.
        if (faltaPortadaTv(f) && fondo.fondo && fondo.fondoSinTexto) {
          f.portadaTv = fondo.fondo;
        }
        if (!f._fondoManual && fondo.fondo && fondo.fondoSinTexto &&
            !f.fondoSinTexto) {
          f.fondo = fondo.fondo;
          f.fondoSinTexto = true;
        } else if (!f._fondoManual && fondo.fondo &&
            !esTmdb(f.fondo)) {
          f.fondo = fondo.fondo;
          if (fondo.fondoSinTexto) f.fondoSinTexto = true;
        }
        const logo = elegirLogo(imgs);
        if (logo && !f.logo && !f._logoManual) f.logo = logo;
      } catch (_e) { /* rev=4: no repetir en bucle */ }
    }
    if (!f.trailer && !f._trailerManual) {
      try {
        const vids = await tmdb(rutaTipo + "/" + tmdbId + "/videos",
          { include_video_language: IDIOMAS });
        const trailer = elegirTrailer(vids);
        if (trailer) f.trailer = trailer;
      } catch (_e) { /* rev=4: no repetir en bucle */ }
    }
    f.rev = revFinal(f);
    return;
  }
  const detalle = await tmdb(rutaTipo + "/" + tmdbId, {
    language: "es-ES",
    append_to_response: tipo === "serie" ? "videos,images" : "videos,images,release_dates",
    include_image_language: IDIOMAS,
    include_video_language: IDIOMAS,
  });
  f.tmdb_id = tmdbId;
  // v12.1: sin poster_path pero con pósters en images, se usa
  // el mejor (es > en > sin idioma > latinos, por votación).
  let posterPath = detalle.poster_path || "";
  if (!posterPath && detalle.images &&
      Array.isArray(detalle.images.posters)) {
    let mejorPoster: any = null, mejorPuntajePoster = -Infinity;
    for (const p of detalle.images.posters) {
      if (!p || !p.file_path) continue;
      const idioma = p.iso_639_1 === "es" ? 30 : p.iso_639_1 === "en" ? 20
        : !p.iso_639_1 ? 10 : LATINOS.includes(p.iso_639_1) ? 5 : 2;
      const puntaje = idioma * 1000 + (p.vote_average || 0) * 10 +
        Math.min(p.vote_count || 0, 50);
      if (puntaje > mejorPuntajePoster) {
        mejorPuntajePoster = puntaje; mejorPoster = p;
      }
    }
    if (mejorPoster) posterPath = mejorPoster.file_path;
  }
  if (posterPath && !esTmdb(f.portada) && !f._portadaManual) {
    f.portada = "https://image.tmdb.org/t/p/w500" + posterPath;
  }
  // v14.9: si tras el detalle sigue faltando algo, imágenes
  // SIN filtro de idioma (todos) y vídeos es/en/sin idioma.
  // Solo rellena faltantes; nunca pisa lo bueno ni lo manual.
  // v51: /images solo si falta logo/fondo (si solo falta el
  // tráiler, esa respuesta grande no aporta nada).
  if ((!f.logo && !f._logoManual) ||
      (!f.fondoSinTexto && !f._fondoManual) ||
      faltaPortadaTv(f)) {
    try {
      const imgs = await tmdb(rutaTipo + "/" + tmdbId + "/images", {});
      if (imgs && (imgs.logos || imgs.backdrops)) {
        detalle.images = imgs;
      }
    } catch (_e) { /* queda lo del detalle */ }
  }
  if (!f.trailer && !f._trailerManual) {
    try {
      const vids = await tmdb(rutaTipo + "/" + tmdbId + "/videos",
        { include_video_language: IDIOMAS });
      if (vids && vids.results && vids.results.length) {
        detalle.videos = vids;
      }
    } catch (_e) { /* queda lo del detalle */ }
  }
  const fondo = elegirFondo(detalle.images, detalle.backdrop_path || "");
  if (!f._fondoManual && fondo.fondo && fondo.fondoSinTexto && !f.fondoSinTexto) {
    f.fondo = fondo.fondo;
    f.fondoSinTexto = true;
  } else if (!f._fondoManual && fondo.fondo && !esTmdb(f.fondo)) {
    f.fondo = fondo.fondo;
    if (fondo.fondoSinTexto) f.fondoSinTexto = true;
  }
  if (faltaPortadaTv(f) && fondo.fondo && fondo.fondoSinTexto) {
    f.portadaTv = fondo.fondo;
  }
  const logo = elegirLogo(detalle.images);
  if (logo && !f.logo && !f._logoManual) f.logo = logo;
  const trailer = elegirTrailer(detalle.videos);
  if (trailer && !f.trailer && !f._trailerManual) f.trailer = trailer;
  if (!f.sinopsis && detalle.overview) f.sinopsis = detalle.overview;
  if ((!f.generos || !f.generos.length) && !f._generosManual) {
    const desdeDetalle = Array.isArray(detalle.genres)
      ? detalle.genres.map((g: any) => g && (g.name || GENEROS[g.id])).filter(Boolean)
      : [];
    const desdeIds = Array.isArray(detalle.genre_ids)
      ? detalle.genre_ids.map((id: number) => GENEROS[id]).filter(Boolean)
      : [];
    const generos = desdeDetalle.length ? desdeDetalle : desdeIds;
    if (generos.length) f.generos = generos;
  }
  if (!f.anio && !f._anioManual) {
    // v62: sin release_date principal, el año sale de la fecha
    // de estreno más antigua que TMDb tenga (release_dates).
    let anioEstreno = anioDe(detalle);
    if (!anioEstreno && detalle.release_dates &&
        Array.isArray(detalle.release_dates.results)) {
      for (const pais of detalle.release_dates.results) {
        for (const rd of (pais && pais.release_dates) || []) {
          const a = parseInt(String((rd && rd.release_date) || "").slice(0, 4), 10);
          if (a > 0 && (!anioEstreno || a < anioEstreno)) anioEstreno = a;
        }
      }
    }
    if (anioEstreno) f.anio = anioEstreno;
  }
  // Compacto: fuera vacíos, igual que el panel.
  for (const k of Object.keys(f)) {
    const v = f[k];
    if (k !== "temporadas" && k !== "versiones" &&
        (v === "" || v === null || v === false || (Array.isArray(v) && !v.length))) delete f[k];
  }
  f.rev = revFinal(f);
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
let ultimoErrorCdn = "";
async function publicarGithub(ruta: string, bytes: Uint8Array): Promise<boolean> {
  if (!GITHUB_TOKEN) return false;
  const api = "https://api.github.com/repos/" + GITHUB_REPO +
    "/contents/" + ruta;
  const cab = {
    Authorization: "Bearer " + GITHUB_TOKEN,
    Accept: "application/vnd.github+json",
    "User-Agent": "razer-max-catalogo",
  };
  // v56: si otro proceso tocó el archivo entre leer el sha y
  // subir (409/422), se re-lee el sha y se reintenta una vez.
  for (let intento = 0; intento < 2; intento++) {
    let sha: string | undefined;
    const actual = await fetchConTimeout(api + "?ref=" + GITHUB_BRANCH, { headers: cab }, 30000);
    if (actual.ok) sha = (await actual.json()).sha;
    const r = await fetchConTimeout(api, {
      method: "PUT",
      headers: { ...cab, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Catálogo CDN " + ruta,
        content: base64Bytes(bytes),
        branch: GITHUB_BRANCH,
        ...(sha ? { sha } : {}),
      }),
    }, 30000);
    if (r.ok) return true;
    ultimoErrorCdn = ruta + " HTTP " + r.status;
    if (r.status !== 409 && r.status !== 422) return false;
  }
  return false;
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
  const r = await fetchConTimeout("https://" + host + "/" + R2_BUCKET + "/" + ruta, {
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
  }, 30000);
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
      // v65: el vacio confirmado viaja marcado hasta la app.
      borradoConfirmado: (catalogo.fichas || []).length === 0,
      fichas: sinRevFichas(catalogo.fichas || []),
    };
    const meta = {
      hash: catalogo.hash,
      cantidad: copia.cantidad,
      actualizado: copia.actualizado,
      borradoConfirmado: copia.cantidad === 0,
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
  } catch (e) {
    ultimoErrorCdn = String((e as Error)?.message || e).slice(0, 120);
  }
  if (ultimoErrorCdn) (salida as any).error = ultimoErrorCdn;
  return salida;
}
async function metaCdnAlDia(hash: string): Promise<boolean> {
  // v14.6 error 3: R2 retirado (404, nunca se subió el catálogo);
  // solo se comprueba el espejo GitHub que sí publica.
  const urls = [
    "https://precuenta44-glitch.github.io/reproductor-m3u/catalogo-meta.json",
  ];
  for (const url of urls) {
    try {
      const r = await fetchConTimeout(url + "?v=" + Date.now(), {}, 10000);
      if (r.ok && (await r.json()).hash === hash) return true;
    } catch (_e) { /* siguiente espejo */ }
  }
  return false;
}

// v56 paso 1: el espejo rápido (CDN) que bajan los celulares
// de los miles de amigos se mantiene al día SIEMPRE, también
// mientras el servidor completa portadas (antes solo sin
// trabajo pendiente y con espera de 6 h escondida: el espejo
// quedó en 14.597 fichas con 19.650 publicadas). Si falla, se
// reintenta en 15 min y queda visible en el panel con la
// marca cdn-atrasado; nunca bloquea publicar ni completar.
let marcaCdnActual = "";
async function asegurarCdn(publicado: any, estado: any,
    ahora: number): Promise<Record<string, unknown> | null> {
  marcaCdnActual = "";
  if (!(GITHUB_TOKEN || R2_ACCESS_KEY_ID) || !publicado?.hash) {
    return null;
  }
  const despues = marcadorEstado(
    estado?.mensaje, "cdn-reintentar-despues");
  // Marcas viejas de 6 h (v55) no dejan el espejo atrasado:
  // el reintento máximo ahora es 15 min.
  if (despues > ahora && despues <= ahora + 15 * 60 * 1000) {
    marcaCdnActual = " · cdn-atrasado · cdn-reintentar-despues:" +
      Math.round(despues);
    return { atrasado: true, reintentarDespues: despues };
  }
  if (await metaCdnAlDia(publicado.hash)) return { ok: true };
  const filas = await rest("catalogo?id=eq.1&select=datos")
    .catch(() => null);
  const actual = filas && filas[0] && filas[0].datos;
  if (!actual || actual.hash !== publicado.hash) return null;
  const cdn = await publicarCdn(actual);
  const ok = GITHUB_TOKEN ? cdn.github : cdn.r2;
  if (ok) return { ok: true, cdn };
  const reintento = ahora + 15 * 60 * 1000;
  marcaCdnActual = " · cdn-atrasado · cdn-reintentar-despues:" +
    reintento;
  // Visible en el panel desde ya, sin pisar el avance.
  await guardarEstado({
    pendiente: !!estado?.pendiente,
    faltan: Number(estado?.faltan) || 0,
    hechas: Number(estado?.hechas) || 0,
    en_curso: null,
    mensaje: String(estado?.mensaje || "Listo: todo completado " +
      "y publicado solo, sin el panel.")
      .replace(/ · cdn-atrasado · cdn-reintentar-despues:\d+/g, "") +
      marcaCdnActual +
      (String(estado?.mensaje || "").includes("extras v4")
        ? "" : MARCAS_ESTADO),
  }).catch(() => {});
  return { atrasado: true, cdn, reintentarDespues: reintento };
}

async function guardarEstado(estado: Record<string, unknown>): Promise<void> {
  await rest("completado_estado?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id: 1, actualizado: new Date().toISOString(), ...estado }),
  });
}

// v50 error 7: escritura condicional (compare-and-swap). Solo
// escribe si la fila sigue teniendo el hash base que se leyó;
// si Erick publicó/corrigió mientras tanto, devuelve false y
// NO se pisa nada: se re-parte del catálogo nuevo.
async function guardarCatalogoSiHash(id: number, catalogo: any,
    hashEsperado: string): Promise<boolean> {
  const filas = await rest(
    "catalogo?id=eq." + id + "&datos->>hash=eq." +
      encodeURIComponent(hashEsperado) + "&select=id",
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        datos: catalogo, actualizado: catalogo.actualizado,
      }),
    });
  return Array.isArray(filas) && filas.length > 0;
}
async function guardarCatalogo(id: number, catalogo: any): Promise<void> {
  await rest("catalogo?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id, datos: catalogo, actualizado: catalogo.actualizado }),
  });
}
// v64: meta chica de lo publicado en fila oculta id=9.
// Extraer hash/cantidad del JSON gigante id=1
// (datos->>hash) corta por statement timeout 57014 con el
// catálogo real (~17 MB): el panel quedaba detenido en 2%
// antes de subir nada. La meta se siembra una sola vez desde
// id=1 (service_role, timeout amplio) y luego se mantiene en
// cada publicación/corrección/promoción. La lectura pública
// sigue solo id=1 e id=4; id=9 solo sale por esta función ya
// autorizada (sesión de Erick).
const ID_META_PUBLICADO = 9;
async function guardarMetaPublicado(catalogo: any): Promise<void> {
  if (!catalogo || !catalogo.hash) return;
  await guardarCatalogo(ID_META_PUBLICADO, {
    tipo: "meta-publicado",
    version: 1,
    hash: String(catalogo.hash),
    cantidad: Number(catalogo.cantidad) ||
      (Array.isArray(catalogo.fichas) ? catalogo.fichas.length : 0),
    actualizado: String(catalogo.actualizado || ""),
    completo: true,
  }).catch(() => {});
}
async function leerMetaPublicado(): Promise<any> {
  const filas = await rest(
    "catalogo?id=eq." + ID_META_PUBLICADO + "&select=datos")
    .catch(() => null);
  const meta = filas && filas[0] && filas[0].datos;
  if (meta && meta.tipo === "meta-publicado" && meta.hash) {
    const metaOk = {
      hash: String(meta.hash),
      cantidad: Number(meta.cantidad) || 0,
      actualizado: String(meta.actualizado || ""),
    };
    // v66 (Erick subio LISTA OFICIAL 1, panel publicado 100%
    // y la app seguia vacia): si id=1 se escribio pero la meta
    // id=9/estado quedaron en el vacio anterior, el automatico
    // creia que seguia el vacio y la copia CDN nunca subia la
    // lista nueva. La fila id=1 trae su fecha en columna
    // (barata, sin leer el JSON): si es mas nueva que la meta,
    // se lee lo publicado una vez y la meta se cura sola.
    try {
      const filaId1 = await rest(
        "catalogo?id=eq.1&select=actualizado").catch(() => null);
      const tId1 = Date.parse(
        (filaId1 && filaId1[0] && filaId1[0].actualizado) || "") || 0;
      const tMeta = Date.parse(metaOk.actualizado || "") || 0;
      if (tId1 > tMeta + 60000) {
        const completo = await rest(
          "catalogo?id=eq.1&select=datos").catch(() => null);
        const datos = completo && completo[0] && completo[0].datos;
        if (datos && datos.hash && datos.hash !== metaOk.hash) {
          await guardarMetaPublicado(datos);
          return {
            hash: String(datos.hash),
            cantidad: Number(datos.cantidad) ||
              (Array.isArray(datos.fichas) ? datos.fichas.length : 0),
            actualizado: String(datos.actualizado || ""),
          };
        }
      }
    } catch (_e) { /* meta de siempre */ }
    return metaOk;
  }
  // Siembra única (catálogo publicado antes de v64).
  const ligero = await rest(
    "catalogo?id=eq.1&select=" + encodeURIComponent(
      "hash:datos->>hash,cantidad:datos->cantidad," +
      "actualizado:datos->>actualizado")).catch(() => null);
  const fila = (ligero && ligero[0]) || null;
  if (!fila || !fila.hash) return null;
  const sembrada = {
    hash: String(fila.hash),
    cantidad: Number(fila.cantidad) || 0,
    actualizado: String(fila.actualizado || ""),
  };
  await guardarMetaPublicado(sembrada);
  return sembrada;
}
async function leerHashPublicado(): Promise<string> {
  const meta = await leerMetaPublicado().catch(() => null);
  return (meta && meta.hash) || "";
}
// v69 anti-resurrección (2027-01-02): un dispositivo con el
// estado viejo republicó el catálogo anterior (19.639) sobre
// el actual (4.580, LISTA OFICIAL 1) y el automático empezó a
// completar/promover el viejo (faltan 19.639, pasada rev=6).
// El panel guardado en servidor (id=5) manda: si lo publicado
// es muchísimo más grande que el panel actual, es un catálogo
// resucitado de un dispositivo viejo y NO se completa, no se
// promueve y no se sube al CDN. Se alinea el estado y se
// espera que Erick republice el actual desde el panel (esa
// republicación menor sí se permite: restaura el actual).
function esCatalogoResucitado(cantidadPublicada: number,
    panel: any): boolean {
  const cantPanel = panel ? Number(panel.cantidad) || 0 : 0;
  return cantPanel > 0 && cantidadPublicada > cantPanel * 1.5 &&
    cantidadPublicada - cantPanel > 500;
}
function calzaConPanelActual(cantidad: number, panel: any): boolean {
  const cantPanel = panel ? Number(panel.cantidad) || 0 : 0;
  return cantPanel > 0 && cantidad >= cantPanel * 0.5 &&
    cantidad <= cantPanel * 1.5;
}

// ---------- v37: memoria permanente de metadatos ----------
// Portada/fondo/logo/tráiler/tmdb_id ya completados viven
// APARTE del catálogo, en la fila oculta catalogo id=3 (la
// lectura pública solo deja id=1 e id=4: la app no la baja y
// no gasta cuota). Si una película no viene en la lista nueva
// se oculta del catálogo pero su memoria no se borra; si
// vuelve en cualquier lista, hereda todo sin buscar en TMDb.
// Clave: tipo|título limpio normalizado|año (+ alias tmdb_id
// dentro de cada entrada). Misma lógica que agrupador.js.
const ID_MEMORIA = 3;
const MARCAS_MEMORIA = ["_sinLogoTmdb", "_sinTrailerTmdb",
  "_sinFondoSinTextoTmdb", "_sinCoincidencia",
  "_busquedaCompletaV27", "_busquedaAmpliaLogo",
  "_busquedaAmpliaFondo", "_tmdbRevisado",
  "_tmdbCompletoRevisado"];
const MANUALES_MEMORIA = ["_portadaManual", "_fondoManual",
  "_fondoDestacadaManual", "_fondoDetalleManual",
  "_logoManual", "_trailerManual", "_portadaTvManual"];
type Memoria = { version: number; actualizado: string;
  entradas: Record<string, Ficha>; _guardadoEn?: string };

function tipoMemoria(f: Ficha): string {
  return f && f.tipo === "serie" ? "serie" : "pelicula";
}
function anioMemoria(f: Ficha): number | null {
  const a = Number(f && f.anio) || 0;
  return a > 0 ? a : null;
}
function claveMemoria(f: Ficha): string {
  if (!f) return "";
  const c = clave(tituloLimpio(f.titulo, f.anio));
  return c ? tipoMemoria(f) + "|" + c + "|" + (anioMemoria(f) || "") : "";
}
function claveTituloMemoria(f: Ficha): string {
  if (!f) return "";
  const c = clave(tituloLimpio(f.titulo, f.anio));
  return c ? tipoMemoria(f) + "|" + c : "";
}
function claveTmdbMemoria(f: Ficha): string {
  const id = Number(f && f.tmdb_id) || 0;
  return id > 0 ? tipoMemoria(f) + "|tmdb|" + id : "";
}
function entradaMemoria(f: Ficha, claveYa?: string): Ficha | null {
  if (!f || !(claveYa || claveMemoria(f))) return null;
  const e: Ficha = {
    tipo: tipoMemoria(f),
    titulo: tituloLimpio(f.titulo, f.anio),
    anio: anioMemoria(f),
  };
  if (f.tmdb_id) e.tmdb_id = Number(f.tmdb_id) || f.tmdb_id;
  if (f.portada) e.portada = f.portada;
  if (f._portadaM3u) e._portadaM3u = f._portadaM3u;
  if (f.fondo) e.fondo = f.fondo;
  if (f._fondoM3u) e._fondoM3u = f._fondoM3u;
  if (f._fondoSinTextoTmdb || f.fondoSinTexto) e.fondoSinTexto = true;
  // v48: fondos separados escogidos a mano (destacada y Más
  // información). El logo con nombre no se toca.
  for (const campo of ["fondoDestacada", "fondoDetalle"]) {
    if (f[campo]) e[campo] = f[campo];
    if (f["_" + campo + "Manual"] || f[campo + "Manual"]) {
      e["_" + campo + "Manual"] = true;
    }
    if (f["_" + campo + "SinTexto"] || f[campo + "SinTexto"]) {
      e["_" + campo + "SinTexto"] = true;
    }
  }
  if (f.portadaTv) e.portadaTv = f.portadaTv;
  if (f.logo) e.logo = f.logo;
  if (f.trailer) e.trailer = f.trailer;
  if (Array.isArray(f.generos) && f.generos.length) e.generos = f.generos;
  for (const k of MANUALES_MEMORIA) if (f[k]) e[k] = true;
  for (const k of MARCAS_MEMORIA) if (f[k]) e[k] = true;
  if (Number(f.rev) >= 6) e.rev = 6;
  else if (Number(f.rev) >= 5) e.rev = 5;
  else if (Number(f.rev) >= 4) e.rev = 4;
  else if (Number(f.rev) >= 3) e.rev = 3;
  else if (Number(f.rev) >= 2) e.rev = 2;
  else if (f.rev || f._busquedaCompletaV27 ||
      (f._tmdbCompletoRevisado && f._busquedaAmpliaLogo &&
       f._busquedaAmpliaFondo)) e.rev = 1;
  const vale = e.tmdb_id || e.portada || e.fondo ||
    e.fondoDestacada || e.fondoDetalle || e.portadaTv || e.logo ||
    e.trailer || e.rev || MANUALES_MEMORIA.some((k) => e[k]);
  return vale ? e : null;
}
function fusionarEntradaMemoria(vieja: Ficha | undefined,
    nueva: Ficha): Ficha {
  if (!vieja) return nueva;
  const correccion = vieja.tmdb_id && nueva.tmdb_id &&
    Number(vieja.tmdb_id) !== Number(nueva.tmdb_id) &&
    (nueva.rev || nueva._tmdbCompletoRevisado ||
     MANUALES_MEMORIA.some((k) => nueva[k]));
  if (correccion) {
    const limpia: Ficha = {
      tipo: nueva.tipo, titulo: nueva.titulo, anio: nueva.anio,
    };
    for (const k of ["tmdb_id", "portada", "_portadaM3u", "fondo",
        "_fondoM3u", "fondoSinTexto", "fondoDestacada",
        "_fondoDestacadaSinTexto", "fondoDetalle",
        "_fondoDetalleSinTexto", "portadaTv", "logo", "trailer", "generos"]) {
      if (nueva[k]) limpia[k] = nueva[k];
    }
    for (const k of [...MANUALES_MEMORIA, ...MARCAS_MEMORIA]) {
      if (nueva[k]) limpia[k] = true;
    }
    if (nueva.rev) limpia.rev = revCap(nueva.rev);
    return limpia;
  }
  const salida: Ficha = { ...vieja };
  salida.tipo = nueva.tipo || salida.tipo;
  salida.titulo = nueva.titulo || salida.titulo;
  if (!salida.anio && nueva.anio) salida.anio = nueva.anio;
  if ((!Array.isArray(salida.generos) || !salida.generos.length) &&
      Array.isArray(nueva.generos) && nueva.generos.length) {
    salida.generos = nueva.generos;
  }
  if (!salida.tmdb_id && nueva.tmdb_id) salida.tmdb_id = nueva.tmdb_id;
  for (const campo of ["portada", "fondo"]) {
    const manual = "_" + campo + "Manual";
    const respaldo = "_" + campo + "M3u";
    if (nueva[respaldo] && !salida[respaldo]) {
      salida[respaldo] = nueva[respaldo];
    }
    if (nueva[campo] && !esTmdb(nueva[campo]) && !nueva[manual] &&
        !salida[respaldo]) salida[respaldo] = nueva[campo];
    if (nueva[manual] && !nueva[campo]) {
      // v50: quitado a mano manda: la memoria lo borra y no
      // resucita al reimportar.
      delete salida[campo];
      if (campo === "fondo") delete salida.fondoSinTexto;
      salida[manual] = true;
    } else if (nueva[manual] && nueva[campo]) {
      salida[campo] = nueva[campo];
      salida[manual] = true;
    } else if (esTmdb(nueva[campo]) && !salida[manual]) {
      salida[campo] = nueva[campo];
    } else if (!salida[campo] && nueva[campo]) {
      salida[campo] = nueva[campo];
      if (nueva[manual]) salida[manual] = true;
    }
  }
  if (nueva.fondoSinTexto && esTmdb(nueva.fondo) &&
      !salida._fondoManual && !nueva._fondoManual) {
    salida.fondo = nueva.fondo;
    salida.fondoSinTexto = true;
  }
  for (const campo of ["fondoDestacada", "fondoDetalle"]) {
    const manual = "_" + campo + "Manual";
    const sinTexto = "_" + campo + "SinTexto";
    if (nueva[manual] && !nueva[campo]) {
      delete salida[campo];
      delete salida[sinTexto];
      salida[manual] = true;
    } else if (nueva[manual] && nueva[campo]) {
      salida[campo] = nueva[campo];
      salida[manual] = true;
      salida[sinTexto] = !!nueva[sinTexto];
    } else if (!salida[campo] && nueva[campo]) {
      salida[campo] = nueva[campo];
      salida[sinTexto] = !!nueva[sinTexto];
    }
  }
  if (nueva._portadaTvManual && !nueva.portadaTv) {
    delete salida.portadaTv;
    salida._portadaTvManual = true;
  } else if (nueva._portadaTvManual && nueva.portadaTv) {
    salida.portadaTv = nueva.portadaTv;
    salida._portadaTvManual = true;
  } else if (!salida.portadaTv && nueva.portadaTv) {
    salida.portadaTv = nueva.portadaTv;
  }
  if (nueva._logoManual && !nueva.logo) {
    delete salida.logo;
    salida._logoManual = true;
  } else if (nueva._logoManual && nueva.logo) {
    salida.logo = nueva.logo;
    salida._logoManual = true;
  } else if (!salida.logo && nueva.logo) salida.logo = nueva.logo;
  if (nueva._trailerManual && !nueva.trailer) {
    delete salida.trailer;
    salida._trailerManual = true;
  } else if (nueva._trailerManual && nueva.trailer) {
    salida.trailer = nueva.trailer;
    salida._trailerManual = true;
  } else if (!salida.trailer && nueva.trailer) {
    salida.trailer = nueva.trailer;
  }
  for (const k of [...MANUALES_MEMORIA, ...MARCAS_MEMORIA]) {
    if (nueva[k]) salida[k] = true;
  }
  if (nueva.rev) salida.rev = Math.max(Number(salida.rev) || 0, revCap(nueva.rev));
  return salida;
}
// Suma fichas a la memoria. NUNCA borra títulos que no vienen.
function actualizarMemoria(memoria: Memoria, fichas: Ficha[]): number {
  let cambiadas = 0;
  for (const f of fichas || []) {
    const claveM = claveMemoria(f);
    const entrada = entradaMemoria(f, claveM);
    if (!entrada) continue;
    const fusionada = fusionarEntradaMemoria(
      memoria.entradas[claveM], entrada);
    if (JSON.stringify(memoria.entradas[claveM] || null) !==
        JSON.stringify(fusionada)) {
      memoria.entradas[claveM] = fusionada;
      cambiadas++;
    }
  }
  if (cambiadas) memoria.actualizado = new Date().toISOString();
  return cambiadas;
}
// v51 CPU: índices sin re-normalizar cada título de la
// memoria (la clave guardada ya es tipo|título|año: la base
// sale cortando el año) y cambio detectado comparando campos,
// sin JSON.stringify de cada ficha. Devuelve las cambiadas
// para anotar el delta sin re-escanear el catálogo.
function aplicarMemoria(fichas: Ficha[], memoria: Memoria): Ficha[] {
  const porTmdb = new Map<string, Ficha>();
  const porTitulo = new Map<string, Ficha[]>();
  for (const claveM of Object.keys(memoria.entradas)) {
    const e = memoria.entradas[claveM];
    if (!e) continue;
    const ct = claveTmdbMemoria(e);
    if (ct && !porTmdb.has(ct)) porTmdb.set(ct, e);
    const corte = claveM.lastIndexOf("|");
    const base = corte > 0 ? claveM.slice(0, corte) : "";
    if (base) {
      const lista = porTitulo.get(base);
      if (lista) lista.push(e);
      else porTitulo.set(base, [e]);
    }
  }
  const cambiadas: Ficha[] = [];
  for (const f of fichas || []) {
    if (!f) continue;
    let e = porTmdb.get(claveTmdbMemoria(f)) || null;
    if (!e) {
      const exacta = memoria.entradas[claveMemoria(f)];
      if (exacta && !(f.tmdb_id && exacta.tmdb_id &&
          Number(f.tmdb_id) !== Number(exacta.tmdb_id))) e = exacta;
    }
    if (!e) {
      const candidatas = (porTitulo.get(claveTituloMemoria(f)) || [])
        .filter((c) => {
          if (f.tmdb_id && c.tmdb_id &&
              Number(f.tmdb_id) !== Number(c.tmdb_id)) return false;
          if (anioMemoria(f) && c.anio &&
              Number(c.anio) !== anioMemoria(f)) return false;
          return true;
        });
      if (candidatas.length === 1) e = candidatas[0];
    }
    if (!e) continue;
    const antes = [f.tmdb_id, f.anio, f.portada, f.fondo,
      f.fondoDestacada, f.fondoDetalle, f.fondoSinTexto,
      f.logo, f.trailer, f.rev, f.portadaTv];
    if (!f.tmdb_id && e.tmdb_id) f.tmdb_id = e.tmdb_id;
    if (!f.anio && e.anio) f.anio = e.anio;
    if ((!Array.isArray(f.generos) || !f.generos.length) &&
        Array.isArray(e.generos) && e.generos.length &&
        !f._generosManual) f.generos = e.generos;
    for (const campo of ["portada", "fondo"]) {
      const manual = "_" + campo + "Manual";
      const respaldo = "_" + campo + "M3u";
      if (f[manual]) continue;
      if (e[manual] && !e[campo]) {
        // Borrado manual guardado: no resucita al reimportar.
        if (f[campo] && !esTmdb(f[campo])) f[respaldo] = f[campo];
        delete f[campo];
        if (campo === "fondo") delete f.fondoSinTexto;
        f[manual] = true;
        continue;
      }
      if (e[respaldo] && !f[respaldo]) f[respaldo] = e[respaldo];
      if (e[manual] && e[campo]) {
        if (f[campo] && !esTmdb(f[campo])) f[respaldo] = f[campo];
        f[campo] = e[campo];
        f[manual] = true;
      } else if (esTmdb(e[campo]) && !esTmdb(f[campo])) {
        if (f[campo]) f[respaldo] = f[campo];
        f[campo] = e[campo];
      } else if (!f[campo] && e[campo]) f[campo] = e[campo];
    }
    for (const campo of ["fondoDestacada", "fondoDetalle"]) {
      const manual = "_" + campo + "Manual";
      const sinTexto = "_" + campo + "SinTexto";
      if (f[manual] || f[campo + "Manual"]) continue;
      if (e[manual] && !e[campo]) {
        delete f[campo];
        f[manual] = true;
        continue;
      }
      if (e[manual] && e[campo]) {
        f[campo] = e[campo];
        f[campo + "Manual"] = true;
        f[campo + "SinTexto"] = !!e[sinTexto];
      } else if (!f[campo] && e[campo]) {
        f[campo] = e[campo];
        f[campo + "SinTexto"] = !!e[sinTexto];
      }
    }
    if (e.fondoSinTexto && esTmdb(e.fondo) && !f._fondoManual) {
      if (!f.fondoSinTexto) {
        if (f.fondo && !esTmdb(f.fondo)) f._fondoM3u = f.fondo;
        f.fondo = e.fondo;
      }
      f.fondoSinTexto = true;
    }
    if (e._portadaTvManual && !e.portadaTv && !f._portadaTvManual) {
      delete f.portadaTv;
      f._portadaTvManual = true;
    } else if (e._portadaTvManual && e.portadaTv && !f._portadaTvManual) {
      f.portadaTv = e.portadaTv;
      f._portadaTvManual = true;
    } else if (!f.portadaTv && e.portadaTv && !f._portadaTvManual) {
      f.portadaTv = e.portadaTv;
    }
    if (e._logoManual && !e.logo && !f._logoManual) {
      delete f.logo;
      f._logoManual = true;
    } else if (e._logoManual && e.logo && !f._logoManual) {
      f.logo = e.logo;
      f._logoManual = true;
    } else if (!f.logo && e.logo && !f._logoManual) f.logo = e.logo;
    if (e._trailerManual && !e.trailer && !f._trailerManual) {
      delete f.trailer;
      f._trailerManual = true;
    } else if (e._trailerManual && e.trailer && !f._trailerManual) {
      f.trailer = e.trailer;
      f._trailerManual = true;
    } else if (!f.trailer && e.trailer && !f._trailerManual) {
      f.trailer = e.trailer;
    }
    for (const k of MARCAS_MEMORIA) if (e[k] && !f[k]) f[k] = true;
    if (e.rev) f.rev = Math.max(Number(f.rev) || 0, revCap(e.rev));
    if (antes[0] !== f.tmdb_id || antes[1] !== f.anio ||
        antes[2] !== f.portada || antes[3] !== f.fondo ||
        antes[4] !== f.fondoDestacada ||
        antes[5] !== f.fondoDetalle ||
        antes[6] !== f.fondoSinTexto || antes[7] !== f.logo ||
        antes[8] !== f.trailer || antes[9] !== f.rev ||
        antes[10] !== f.portadaTv) {
      cambiadas.push(f);
    }
  }
  return cambiadas;
}
async function leerMemoria(): Promise<Memoria> {
  try {
    const filas = await rest(
      "catalogo?id=eq." + ID_MEMORIA + "&select=datos");
    const datos = filas && filas[0] && filas[0].datos;
    if (datos && datos.entradas &&
        typeof datos.entradas === "object") {
      return {
        version: 1,
        actualizado: datos.actualizado || "",
        entradas: datos.entradas,
        _guardadoEn: datos.actualizado || "",
      } as Memoria;
    }
  } catch (_e) { /* memoria nueva: se siembra del catálogo */ }
  return { version: 1, actualizado: "", entradas: {} };
}
async function guardarMemoria(memoria: Memoria): Promise<boolean> {
  const datosMemoria = {
    tipo: "memoria-metadatos",
    version: 1,
    actualizado: memoria.actualizado || new Date().toISOString(),
    cantidad: Object.keys(memoria.entradas).length,
    completo: true,
    hash: "memoria-" + Object.keys(memoria.entradas).length,
    entradas: memoria.entradas,
  };
  // v50: si otro guardó memoria mientras tanto, no pisar:
  // quien llama re-lee, re-fusiona y reintenta.
  if (memoria._guardadoEn) {
    const filas = await rest(
      "catalogo?id=eq." + ID_MEMORIA + "&datos->>actualizado=eq." +
        encodeURIComponent(memoria._guardadoEn) + "&select=id",
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          datos: datosMemoria,
          actualizado: datosMemoria.actualizado,
        }),
      });
    return Array.isArray(filas) && filas.length > 0;
  }
  await guardarCatalogo(ID_MEMORIA, datosMemoria);
  return true;
}
// Fusiona listas de fichas en la memoria FRESCA (re-leída) y
// guarda con compare-and-swap; si choca, re-fusiona encima de
// lo nuevo. Nunca borra entradas ajenas ni resucita borrados.
async function fusionarYGuardarMemoria(
    listas: Ficha[][], memoriaYa?: Memoria): Promise<number> {
  // v51 CPU: si quien llama ya leyó la memoria en esta misma
  // invocación, se fusiona sobre esa copia y el CAS de
  // guardarMemoria sigue protegiendo: solo si choca se
  // re-lee la fila completa (~5 MB) y se re-fusiona.
  for (let intento = 0; intento < 3; intento++) {
    const memoria = intento === 0 && memoriaYa
      ? memoriaYa : await leerMemoria();
    let cambios = 0;
    for (const fichas of listas) {
      cambios += actualizarMemoria(memoria, fichas || []);
    }
    if (!cambios) {
      return Object.keys(memoria.entradas).length;
    }
    if (await guardarMemoria(memoria)) {
      return Object.keys(memoria.entradas).length;
    }
  }
  const memoria = await leerMemoria();
  return Object.keys(memoria.entradas).length;
}
// El panel pide SOLO las entradas de los títulos que trae su
// lista nueva (claves exactas + bases título|tipo): cuota chica.
async function memoriaObtener(body: any): Promise<Response> {
  const claves = Array.isArray(body.claves)
    ? body.claves.slice(0, 30000).map(String) : [];
  const titulos = new Set(Array.isArray(body.titulos)
    ? body.titulos.slice(0, 30000).map(String) : []);
  const memoria = await leerMemoria();
  const entradas: Record<string, Ficha> = {};
  const porTmdb = new Map<string, string>();
  for (const claveM of Object.keys(memoria.entradas)) {
    const ct = claveTmdbMemoria(memoria.entradas[claveM]);
    if (ct && !porTmdb.has(ct)) porTmdb.set(ct, claveM);
  }
  for (const c of claves) {
    if (memoria.entradas[c]) entradas[c] = memoria.entradas[c];
    const porId = porTmdb.get(c);
    if (porId) entradas[porId] = memoria.entradas[porId];
  }
  if (titulos.size) {
    for (const claveM of Object.keys(memoria.entradas)) {
      if (entradas[claveM]) continue;
      if (titulos.has(claveTituloMemoria(memoria.entradas[claveM]))) {
        entradas[claveM] = memoria.entradas[claveM];
      }
    }
  }
  return json({
    ok: true, version: 41, memoriaMetadatos: true, panelServidor: true,
    claveTmdbServidor: true,
    cantidad: Object.keys(entradas).length, entradas,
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
// v35.1: el panel manda la anon JWT legada de config.js, pero
// SUPABASE_ANON_KEY de este proyecto es la publishable nueva
// (sb_publishable_…): nunca calzan y salía 401 / aviso rojo
// «Falta actualizar la función». Se acepta la legada validada
// de verdad: payload iss/ref/role + PostgREST la acepta
// (firma real; Verify JWT está apagado en la función).
const anonLegadoCache = new Map<string, number>();
async function esAnonLegado(token: string): Promise<boolean> {
  // v41: validar contra PostgREST en CADA parte sumaba un viaje
  // por parte; la misma anon ya validada vale 5 min en esta
  // instancia (la sesión de Erick se sigue validando siempre).
  let huella = 0;
  for (let i = 0; i < token.length; i++) {
    huella = (Math.imul(huella, 31) + token.charCodeAt(i)) >>> 0;
  }
  const claveCache = huella + "-" + token.length;
  if ((anonLegadoCache.get(claveCache) || 0) > Date.now()) return true;
  try {
    const partes = token.split(".");
    if (partes.length !== 3) return false;
    const payload = JSON.parse(atob(
      partes[1].replace(/-/g, "+").replace(/_/g, "/")));
    const ref = new URL(SUPABASE_URL).hostname.split(".")[0];
    if (payload.iss !== "supabase" || payload.ref !== ref ||
        payload.role !== "anon") return false;
    const r = await fetchConTimeout(
      SUPABASE_URL + "/rest/v1/catalogo?id=eq.1&select=id",
      { headers: { apikey: token,
          Authorization: "Bearer " + token } }, 10000);
    if (r.ok) anonLegadoCache.set(claveCache, Date.now() + 300000);
    return r.ok;
  } catch (_e) {
    return false;
  }
}
async function autorizarPanel(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") || "")
    .replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  // v56 paso 1: cerrado por defecto. Sin PUBLICAR_SOLO_EMAIL
  // configurado nadie publica desde el panel (antes la clave
  // anon pública abría la puerta: modo compatible retirado).
  // La app sigue leyendo el catálogo publicado igual.
  if (!PUBLICAR_SOLO_EMAIL) return false;
  // Solo la sesión de Erick.
  try {
    const r = await fetchConTimeout(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: ANON_KEY || token, Authorization: "Bearer " + token },
    }, 10000);
    if (!r.ok) return false;
    const usuario = await r.json();
    return String(usuario.email || "").toLowerCase() ===
      PUBLICAR_SOLO_EMAIL;
  } catch (_e) {
    return false;
  }
}
function metaPublicacionValida(meta: any): boolean {
  return !!meta && typeof meta.hash === "string" && meta.hash.length > 3 &&
    Number(meta.cantidad) >= 0 &&
    (Number(meta.cantidad) > 0 || meta.borradoConfirmado === true) &&
    meta.completo === true &&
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
  // v61: finalizador idempotente y ligero. Con 19.649 fichas
  // (17,6 MB) la escritura atómica sí llegaba, pero la función
  // moría antes de responder y el panel quedaba en 94%
  // reintentando el trabajo pesado entero. Si lo publicado ya
  // es este catálogo, se confirma al instante sin leer partes.
  // Y lo viejo se lee ligero (hash/cantidad), no los 17 MB.
  const viejoLigero = await leerMetaPublicado().catch(() => null);
  if (viejoLigero && viejoLigero.hash === meta.hash &&
      Number(viejoLigero.cantidad) === Number(meta.cantidad)) {
    // v66: ya publicado no significa CDN/estado al dia; si el
    // finalizar anterior murio tras escribir id=1, este
    // reintento deja la marca para que el cron suba la copia.
    await guardarEstado({
      pendiente: true,
      en_curso: null,
      mensaje: "Listo: todo completado y publicado solo, sin " +
        "el panel. · memoria-publicar:1 · cdn-atrasado" +
        " · cdn-reintentar-despues:" + Date.now() +
        MARCAS_ESTADO,
    }).catch(() => {});
    return json({
      ok: true, hash: meta.hash, cantidad: Number(meta.cantidad),
      delta: false, yaPublicado: true,
      cdn: { github: false, r2: false, pendiente: true },
      memoria: false,
    });
  }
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
  const firma = firmaCatalogo(fichas);
  if (fichas.length !== Number(meta.cantidad) ||
      firma !== meta.hash) {
    return json({ error: "catalogo no calza", codigo: "catalogo-no-calza", cantidad: fichas.length, firma }, 409);
  }
  const catalogo = {
    version: 1,
    actualizado: meta.actualizado,
    completo: true,
    hash: meta.hash,
    cantidad: fichas.length,
    borradoConfirmado: fichas.length === 0 &&
      meta.borradoConfirmado === true,
    fichas,
  };
  // Lo publicado manda: no pisar el grande con uno mucho menor.
  const viejo = viejoLigero && viejoLigero.hash
    ? { hash: viejoLigero.hash } : null;
  const cantidadVieja = viejoLigero
    ? Number(viejoLigero.cantidad) || 0 : 0;
  // v69: el panel guardado en servidor manda. Un dispositivo
  // viejo no puede resucitar un catálogo muchísimo más grande
  // que el panel actual; y republicar el actual (menor) sí se
  // permite cuando lo publicado es el resucitado.
  const panelActual = await leerPanelServidor().catch(() => null);
  if (esCatalogoResucitado(fichas.length, panelActual) &&
      !calzaConPanelActual(fichas.length, panelActual)) {
    return json({
      error: "catalogo viejo de otro dispositivo",
      codigo: "catalogo-viejo-dispositivo",
      cantidadPanel: Number(panelActual.cantidad) || 0,
    }, 409);
  }
  const restauraActual = esCatalogoResucitado(cantidadVieja,
      panelActual) && calzaConPanelActual(fichas.length, panelActual);
  if (meta.borradoConfirmado !== true && !restauraActual &&
      cantidadVieja >= 100 &&
      fichas.length < cantidadVieja * 0.5) {
    return json({ error: "catalogo menor que el publicado", codigo: "menor-que-publicado", cantidadVieja }, 409);
  }
  // Publicación atómica: una sola escritura del completo ya
  // verificado. Antes de esto, la app siguió viendo el anterior.
  // v50 error 7: si el automático promovió (o Erick publicó
  // desde otro dispositivo) mientras subían las partes, la
  // base cambió: no pisar, 409 y el panel reintenta solo.
  if (viejo && viejo.hash &&
      !(await guardarCatalogoSiHash(1, catalogo, viejo.hash))) {
    return json({
      error: "la base cambio mientras publicabas",
      codigo: "base-cambio",
    }, 409);
  }
  if (!(viejo && viejo.hash)) await guardarCatalogo(1, catalogo);
  await guardarMetaPublicado(catalogo);
  // v60: tras la escritura atomica NO se hace memoria+delta+
  // CDN en paralelo: con 19.650 fichas eso mataba la funcion
  // (error 500 en el panel aunque el catalogo ya estaba
  // publicado). Cada trabajo pesado va en su propio ciclo del
  // cron: CDN por asegurarCdn (marca cdn-atrasado) y memoria
  // por memoria-publicar. El delta viejo se borra (la app baja
  // el completo del CDN si no calza, sin romperse).
  const faltan = fichas.filter(pendiente).length;
  // v67 error 3: capTanda solo existe en el cron; aqui se
  // conserva la marca tanda-actual del estado guardado (igual
  // que correccionAplicar). Antes esto saltaba ReferenceError
  // despues de escribir id=1 y publicar terminaba en 500 sin
  // guardar las marcas ni borrar partes/delta.
  const estadosPrev = await rest(
    "completado_estado?id=eq.1&select=*").catch(() => null);
  const estPrev = (estadosPrev && estadosPrev[0]) || {};
  await guardarEstado({
    pendiente: faltan > 0,
    faltan,
    hechas: fichas.length - faltan,
    hash_visto: faltan > 0 ? (viejo && viejo.hash) || null
      : catalogo.hash,
    hash_funcion: faltan > 0 ? null : catalogo.hash,
    hechas_promovidas: faltan > 0 ? 0 : fichas.length - faltan,
    en_curso: null,
    mensaje: (faltan > 0
      ? "Completando solo, sin el panel: faltan " + faltan + " fichas."
      : "Listo: todo completado y publicado solo, sin el panel.") +
      " · memoria-publicar:1 · cdn-atrasado" +
      " · cdn-reintentar-despues:" + Date.now() +
      marcaTanda(marcadorEstado(estPrev.mensaje, "tanda-actual")) +
      MARCAS_ESTADO,
  }).catch(() => {});
  await Promise.all([
    rest("catalogo?id=in.(" + ids.join(",") + ")",
      { method: "DELETE" }).catch(() => {}),
    rest("catalogo?id=eq.4", { method: "DELETE" }).catch(() => {}),
  ]);
  const memoriaGuardada = false;
  const delta = false;
  const cdn = { github: false, r2: false, pendiente: true };
  return json({
    ok: true, hash: catalogo.hash,
    cantidad: fichas.length, delta, cdn,
    memoria: memoriaGuardada,
  });
}


// v63 correcciones sin esperar: el panel manda SOLO las fichas
// corregidas y se fusionan sobre lo publicado (id=1) con
// escritura condicional. Si el automatico promueve en el
// medio, se re-lee y se re-aplica: nunca se pisa su avance ni
// la correccion espera a que termine de completar. Los extras
// ya completados en el servidor se conservan si la ficha del
// panel viene sin ellos y no fue decision manual de Erick.
async function correccionAplicar(body: any): Promise<Response> {
  const entrantes: Ficha[] = Array.isArray(body.fichas)
    ? body.fichas : [];
  const eliminadas: string[] = Array.isArray(body.eliminadas)
    ? body.eliminadas.map(String).slice(0, 500) : [];
  if ((!entrantes.length && !eliminadas.length) ||
      entrantes.length > 500 ||
      entrantes.some((f: any) => !f || f.id == null || !f.titulo)) {
    return json({ error: "correccion invalida" }, 400);
  }
  const extras: Array<[string, string]> = [
    ["portada", "_portadaManual"], ["fondo", "_fondoManual"],
    ["fondoSinTexto", "_fondoManual"], ["logo", "_logoManual"],
    ["trailer", "_trailerManual"], ["sinopsis", "_sinopsisManual"],
    ["fondoDestacada", "_fondoDestacadaManual"],
    ["fondoDetalle", "_fondoDetalleManual"],
    ["portadaTv", "_portadaTvManual"],
  ];
  for (let intento = 0; intento < 4; intento++) {
    const filas = await rest("catalogo?id=eq.1&select=datos");
    const publicado = filas && filas[0] && filas[0].datos;
    if (!publicado || !Array.isArray(publicado.fichas)) {
      return json({ error: "sin catalogo publicado" }, 409);
    }
    const porId = new Map<string, number>();
    publicado.fichas.forEach((f: Ficha, i: number) => {
      if (f && f.id != null) porId.set(String(f.id), i);
    });
    for (const nueva of entrantes) {
      if (nueva.portadaTvManual) nueva._portadaTvManual = true;
      const i = porId.get(String(nueva.id));
      if (i == null) {
        porId.set(String(nueva.id), publicado.fichas.length);
        publicado.fichas.push(nueva);
        continue;
      }
      const vieja = publicado.fichas[i];
      const fusionada: Ficha = { ...vieja, ...nueva };
      for (const [campo, manual] of extras) {
        if (!nueva[campo] && vieja[campo] && !nueva[manual]) {
          fusionada[campo] = vieja[campo];
        }
      }
      if (!nueva.tmdb_id && vieja.tmdb_id &&
          nueva.tipo === vieja.tipo) fusionada.tmdb_id = vieja.tmdb_id;
      if (!nueva.anio && vieja.anio) fusionada.anio = vieja.anio;
      if ((!Array.isArray(nueva.generos) || !nueva.generos.length) &&
          Array.isArray(vieja.generos) && vieja.generos.length) {
        fusionada.generos = vieja.generos;
      }
      fusionada.rev = Math.max(Number(vieja.rev) || 0,
        Number(nueva.rev) || 0) || undefined;
      publicado.fichas[i] = fusionada;
      // Portada/fondos manuales tambien a duplicadas mismo
      // tipo+tmdb_id (v47/v48), aunque el panel no las mande.
      if (fusionada.tmdb_id) {
        for (const otra of publicado.fichas) {
          if (!otra || otra === fusionada ||
              otra.tipo !== fusionada.tipo ||
              otra.tmdb_id !== fusionada.tmdb_id) continue;
          for (const campo of ["portada", "fondoDestacada",
              "fondoDetalle", "portadaTv"]) {
            const manual = "_" + campo + "Manual";
            if (nueva[manual]) {
              otra[campo] = nueva[campo] || "";
              otra[manual] = true;
            }
          }
        }
      }
    }
    if (eliminadas.length) {
      const fuera = new Set(eliminadas);
      publicado.fichas = publicado.fichas.filter(
        (f: Ficha) => !fuera.has(String(f && f.id)));
    }
    publicado.cantidad = publicado.fichas.length;
    publicado.completo = true;
    publicado.actualizado = new Date().toISOString();
    publicado.hash = firmaCatalogo(publicado.fichas);
    const ok = await guardarCatalogoSiHash(
      1, publicado, filas[0].datos.hash || "");
    if (!ok) continue; // base cambio: re-leer y re-aplicar
    await guardarMetaPublicado(publicado);
    const faltan = publicado.fichas.filter(pendiente).length;
    const estados = await rest(
      "completado_estado?id=eq.1&select=*").catch(() => null);
    const est = (estados && estados[0]) || {};
    await guardarEstado({
      pendiente: faltan > 0,
      faltan,
      hechas: publicado.fichas.length - faltan,
      hechas_promovidas: Number(est.hechas_promovidas) || 0,
      en_curso: est.en_curso || null,
      mensaje: (faltan > 0
        ? "Completando solo, sin el panel: faltan " + faltan +
          " fichas."
        : "Listo: todo completado y publicado solo, sin el panel.") +
        " · memoria-publicar:1 · cdn-atrasado" +
        " · cdn-reintentar-despues:" + Date.now() +
        marcaTanda(marcadorEstado(est.mensaje, "tanda-actual")) +
        MARCAS_ESTADO,
    }).catch(() => {});
    await rest("catalogo?id=eq.4", { method: "DELETE" })
      .catch(() => {});
    return json({ ok: true, hash: publicado.hash,
      cantidad: publicado.cantidad,
      aplicadas: entrantes.length, eliminadas: eliminadas.length });
  }
  return json({ error: "base cambio", codigo: "base-cambio" }, 409);
}

// ---------- v38: panel guardado en el servidor ----------
// El estado completo del panel (fichas con sus marcas, listas
// y ajustes seguros) vive aparte del catálogo publicado, en la
// fila oculta catalogo id=5 + partes chicas. Abrir el panel en
// cualquier celular/computadora baja ese estado y se ve igual:
// todo importado, sin volver a poner la lista. Solo suben las
// partes que cambiaron. La clave TMDb, la contraseña y la
// sesión nunca viajan. Si dos dispositivos cambian desde la
// misma revisión, el segundo recibe 409 conflicto-panel y no
// se pisa nada hasta que Erick elija.
const ID_PANEL = 5;
function idPartePanel(sesion: string, parte: number): number {
  let h = 0;
  for (let i = 0; i < sesion.length; i++) {
    h = (Math.imul(h, 31) + sesion.charCodeAt(i)) >>> 0;
  }
  return 2000000 + (h % 8000) * 200 + parte;
}
function textoCorto(v: unknown, max: number): string {
  return String(v || "").slice(0, max);
}
function listasPanelValidas(listas: any): Ficha[] | null {
  if (!Array.isArray(listas) || listas.length > 200) return null;
  const salida: Ficha[] = [];
  for (const l of listas) {
    if (!l || !l.id) return null;
    salida.push({
      id: textoCorto(l.id, 120),
      nombre: textoCorto(l.nombre || "Lista", 200),
      fecha: textoCorto(l.fecha, 60),
      entradas: Number(l.entradas) || 0,
    });
  }
  return salida;
}
function ajustesPanelValidos(ajustes: any): Ficha {
  const a = ajustes && typeof ajustes === "object" ? ajustes : {};
  const ultimo = a.ultimoPublicado &&
      typeof a.ultimoPublicado === "object" &&
      a.ultimoPublicado.hash
    ? {
      cantidad: Number(a.ultimoPublicado.cantidad) || 0,
      fecha: textoCorto(a.ultimoPublicado.fecha, 60),
      hash: textoCorto(a.ultimoPublicado.hash, 120),
      semana: textoCorto(a.ultimoPublicado.semana, 20),
    }
    : null;
  return {
    autoTendencia: a.autoTendencia !== false,
    authRequerida: !!a.authRequerida,
    ultimoPublicado: ultimo,
  };
}
async function leerPanelServidor(): Promise<any> {
  const filas = await rest(
    "catalogo?id=eq." + ID_PANEL + "&select=datos");
  const datos = filas && filas[0] && filas[0].datos;
  return datos && datos.tipo === "panel-estado" ? datos : null;
}
async function panelEstadoObtener(): Promise<Response> {
  const estado = await leerPanelServidor();
  const publicado = await leerMetaPublicado().catch(() => null);
  return json({
    ok: true, version: 41, panelServidor: true, claveTmdbServidor: true,
    memoriaMetadatos: true, estado, publicado,
  });
}
async function panelEstadoParte(body: any): Promise<Response> {
  const sesion = String(body.sesion || "");
  const parte = Number(body.parte);
  const totalPartes = Number(body.totalPartes);
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(sesion) ||
      !Number.isInteger(parte) || !Number.isInteger(totalPartes) ||
      totalPartes < 1 || totalPartes > 200 ||
      parte < 0 || parte >= totalPartes ||
      typeof body.hash !== "string" || !body.hash ||
      !Array.isArray(body.fichas) || body.fichas.length > 1000 ||
      body.fichas.some((f: any) => !f || f.id == null || !f.titulo) ||
      firmaCatalogo(body.fichas) !== body.hash) {
    return json({ error: "parte de panel invalida" }, 400);
  }
  await guardarCatalogo(idPartePanel(sesion, parte), {
    tipo: "panel-estado-parte",
    sesion,
    parte,
    totalPartes,
    hash: body.hash,
    cantidad: body.fichas.length,
    fichas: body.fichas,
    actualizado: new Date().toISOString(),
  });
  return json({ ok: true, parte, totalPartes });
}
async function panelEstadoObtenerParte(body: any): Promise<Response> {
  const sesion = String(body.sesion || "");
  const parte = Number(body.parte);
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(sesion) ||
      !Number.isInteger(parte) || parte < 0 || parte >= 200) {
    return json({ error: "parte de panel invalida" }, 400);
  }
  const filas = await rest(
    "catalogo?id=eq." + idPartePanel(sesion, parte) +
    "&select=datos");
  const datos = filas && filas[0] && filas[0].datos;
  if (!datos || datos.tipo !== "panel-estado-parte" ||
      datos.sesion !== sesion || Number(datos.parte) !== parte ||
      !Array.isArray(datos.fichas)) {
    return json({ error: "parte de panel no encontrada" }, 404);
  }
  return json({
    ok: true, parte, hash: datos.hash,
    cantidad: datos.fichas.length, fichas: datos.fichas,
  });
}
async function panelEstadoFinalizar(body: any): Promise<Response> {
  const baseRevision = Number(body.baseRevision);
  const e = body.estado;
  const listas = e ? listasPanelValidas(e.listas) : null;
  if (!Number.isInteger(baseRevision) || baseRevision < 0 ||
      !e || e.version !== 1 ||
      typeof e.actualizado !== "string" || !e.actualizado ||
      !Number.isInteger(Number(e.cantidad)) ||
      Number(e.cantidad) < 0 || Number(e.cantidad) > 100000 ||
      typeof e.hash !== "string" || e.hash.length < 4 ||
      typeof e.hashFichas !== "string" || e.hashFichas.length < 4 ||
      typeof e.hashPublicado !== "string" ||
      !listas || !Array.isArray(e.partes) ||
      e.partes.length < 1 || e.partes.length > 200 ||
      e.partes.some((r: any) => !r ||
        !/^[a-zA-Z0-9-]{8,80}$/.test(String(r.sesion || "")) ||
        !Number.isInteger(Number(r.parte)) ||
        Number(r.parte) < 0 || Number(r.parte) >= 200 ||
        typeof r.hash !== "string" || !r.hash ||
        !Number.isInteger(Number(r.cantidad)) ||
        Number(r.cantidad) < 0 || Number(r.cantidad) > 1000)) {
    return json({ error: "estado de panel invalido" }, 400);
  }
  const actual = await leerPanelServidor();
  const revisionActual = actual ? Number(actual.revision) || 0 : 0;
  if (revisionActual !== baseRevision) {
    return json({
      error: "otro dispositivo guardo cambios",
      codigo: "conflicto-panel",
      estado: actual,
    }, 409);
  }
  const ids = e.partes.map((r: any) =>
    idPartePanel(String(r.sesion), Number(r.parte)));
  const filas = await rest(
    "catalogo?id=in.(" + ids.join(",") + ")&select=id,datos");
  const porId = new Map<number, any>();
  for (const fila of filas || []) {
    if (fila && fila.datos) porId.set(Number(fila.id), fila.datos);
  }
  const fichas: Ficha[] = [];
  for (let i = 0; i < e.partes.length; i++) {
    const ref = e.partes[i];
    const datos = porId.get(ids[i]);
    if (!datos || datos.tipo !== "panel-estado-parte" ||
        datos.sesion !== String(ref.sesion) ||
        Number(datos.parte) !== Number(ref.parte) ||
        datos.hash !== ref.hash ||
        !Array.isArray(datos.fichas) ||
        datos.fichas.length !== Number(ref.cantidad)) {
      return json({
        error: "falta una parte del panel",
        codigo: "faltan-partes-panel", parte: i,
      }, 409);
    }
    fichas.push(...datos.fichas);
  }
  if (fichas.length !== Number(e.cantidad) ||
      firmaCatalogo(fichas) !== e.hashFichas) {
    return json({
      error: "panel no calza", codigo: "panel-no-calza",
      cantidad: fichas.length,
    }, 409);
  }
  const estado = {
    tipo: "panel-estado",
    version: 1,
    revision: revisionActual + 1,
    actualizado: e.actualizado,
    completo: true,
    cantidad: fichas.length,
    hash: e.hash,
    hashFichas: e.hashFichas,
    hashPublicado: e.hashPublicado,
    listas,
    ajustes: ajustesPanelValidos(e.ajustes),
    partes: e.partes.map((r: any) => ({
      sesion: String(r.sesion),
      parte: Number(r.parte),
      hash: r.hash,
      cantidad: Number(r.cantidad),
    })),
  };
  await guardarCatalogo(ID_PANEL, estado);
  return json({ ok: true, version: 41, panelServidor: true, claveTmdbServidor: true, estado });
}


// ---------- v39: clave TMDb oculta en el servidor ----------
// Erick guarda/cambia/borra su clave desde el panel y queda
// CIFRADA en la fila oculta catalogo id=6 (lectura pública solo
// id=1 e id=4: ni la app ni un navegador la pueden leer). El
// panel nunca la recibe de vuelta: solo sabe «guardada sí/no»
// y pide rutas TMDb de una lista blanca; la función pone la
// clave del lado del servidor. Así abre el panel en cualquier
// dispositivo y TMDb ya funciona, sin pegar la clave otra vez
// y sin exponerla. Si todavía no guardó ninguna desde el
// panel, vale el secreto TMDB_API_KEY de siempre. Borrar deja
// una marca «borrada» que también apaga ese secreto, para que
// borrar sea borrar de verdad en todos los dispositivos.
const ID_CLAVE_TMDB = 6;
let claveTmdbCache: Promise<string> | null = null;
function bytesBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(bin);
}
function base64BytesTmdb(texto: string): Uint8Array {
  const bin = atob(texto);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
// v53 error 9: la clave guardada se cifra con la llave ESTABLE
// del servidor (SERVICE_KEY, la pone Supabase), no con
// CRON_SECRET: rotar el secreto del cron ya no la vuelve
// ilegible en silencio. Lo cifrado antes con CRON_SECRET se
// sigue leyendo (legado) y se re-cifra solo con la estable.
async function llaveCifradoClaveTmdb(
  materialTexto?: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      "razer-max-clave-tmdb|" +
      (materialTexto || SERVICE_KEY || CRON_SECRET)));
  return await crypto.subtle.importKey(
    "raw", material, { name: "AES-GCM" }, false,
    ["encrypt", "decrypt"]);
}
async function cifrarClaveTmdb(clave: string): Promise<any> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cifrado = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await llaveCifradoClaveTmdb(),
    new TextEncoder().encode(clave));
  return {
    iv: bytesBase64(iv),
    datos: bytesBase64(new Uint8Array(cifrado)),
  };
}
async function descifrarClaveTmdbDetalle(
  guardado: any): Promise<{ clave: string; legado: boolean }> {
  if (!guardado || !guardado.iv || !guardado.datos) {
    return { clave: "", legado: false };
  }
  const materiales = [SERVICE_KEY || CRON_SECRET];
  if (CRON_SECRET && CRON_SECRET !== materiales[0]) {
    materiales.push(CRON_SECRET); // cifrado viejo pre-v53
  }
  for (let i = 0; i < materiales.length; i++) {
    try {
      const claro = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64BytesTmdb(String(guardado.iv)) },
        await llaveCifradoClaveTmdb(materiales[i]),
        base64BytesTmdb(String(guardado.datos)));
      return {
        clave: new TextDecoder().decode(claro), legado: i > 0,
      };
    } catch (_e) { /* probar el siguiente material */ }
  }
  return { clave: "", legado: false };
}
async function descifrarClaveTmdb(guardado: any): Promise<string> {
  return (await descifrarClaveTmdbDetalle(guardado)).clave;
}
async function leerClaveTmdbGuardada(): Promise<any> {
  const filas = await rest(
    "catalogo?id=eq." + ID_CLAVE_TMDB + "&select=datos");
  const datos = filas && filas[0] && filas[0].datos;
  return datos && datos.tipo === "clave-tmdb" ? datos : null;
}
async function estadoClaveTmdb(): Promise<any> {
  const guardada = await leerClaveTmdbGuardada();
  if (guardada && guardada.borrada) {
    return {
      guardada: false, borrada: true, origen: "",
      actualizada: guardada.actualizado || "",
    };
  }
  if (guardada && guardada.cifrada) {
    // v53: si quedó ilegible (p. ej. se rotó CRON_SECRET antes
    // de esta versión), decirlo claro en vez de «guardada» falso.
    const detalle = await descifrarClaveTmdbDetalle(guardada.cifrada);
    if (!detalle.clave) {
      return {
        guardada: false, borrada: false, origen: "", ilegible: true,
        aviso: "La clave TMDb guardada ya no se puede leer " +
          "(se cambió el secreto del servidor): pégala otra vez " +
          "en la sección 4 y queda guardada de nuevo.",
        actualizada: guardada.actualizado || "",
      };
    }
    return {
      guardada: true, borrada: false, origen: "panel",
      actualizada: guardada.actualizado || "",
    };
  }
  if (TMDB_KEY) {
    return {
      guardada: true, borrada: false, origen: "secreto",
      actualizada: "",
    };
  }
  return { guardada: false, borrada: false, origen: "", actualizada: "" };
}
async function claveTmdbEfectiva(): Promise<string> {
  if (!claveTmdbCache) {
    claveTmdbCache = (async () => {
      const guardada = await leerClaveTmdbGuardada().catch(() => null);
      if (guardada && guardada.borrada) return "";
      if (guardada && guardada.cifrada) {
        const detalle =
          await descifrarClaveTmdbDetalle(guardada.cifrada);
        if (detalle.clave && detalle.legado) {
          // Migración sola a la llave estable: desde aquí rotar
          // CRON_SECRET ya no afecta la clave guardada.
          await guardarCatalogo(ID_CLAVE_TMDB, {
            tipo: "clave-tmdb",
            version: 1,
            cifrada: await cifrarClaveTmdb(detalle.clave),
            actualizado: guardada.actualizado ||
              new Date().toISOString(),
          }).catch(() => {});
        }
        return detalle.clave;
      }
      return TMDB_KEY || "";
    })();
  }
  return await claveTmdbCache;
}
function respuestaEstadoClaveTmdb(estado: any): Response {
  // Solo sí/no y origen: la clave (ni un pedazo) nunca sale.
  return json({
    ok: true, version: 41, claveTmdbServidor: true,
    guardada: !!estado.guardada, borrada: !!estado.borrada,
    ilegible: !!estado.ilegible, aviso: estado.aviso || "",
    origen: estado.origen || "",
    actualizada: estado.actualizada || "",
  });
}
async function tmdbClaveGuardar(body: any): Promise<Response> {
  const clave = String(body.clave || "").trim();
  if (clave.length < 20 || clave.length > 1000 ||
      /\s/.test(clave)) {
    return json({
      error: "clave TMDb invalida", codigo: "clave-mala",
    }, 400);
  }
  // Se prueba contra TMDb ANTES de guardar: una clave mala no
  // pisa la que ya funcionaba.
  let prueba: Response;
  try {
    prueba = await pedirTmdbConClave(clave, "configuration", {});
  } catch (_e) {
    return json({
      error: "no se pudo probar la clave en TMDb",
      codigo: "tmdb-red",
    }, 502);
  }
  if (prueba.status === 401 || prueba.status === 403) {
    return json({
      error: "TMDb rechazo la clave", codigo: "clave-mala",
    }, 401);
  }
  if (!prueba.ok) {
    return json({
      error: "TMDb respondio " + prueba.status,
      codigo: prueba.status === 429 ? "limite" : "tmdb-http",
      estado: prueba.status,
    }, prueba.status === 429 ? 429 : 502);
  }
  const actualizado = new Date().toISOString();
  await guardarCatalogo(ID_CLAVE_TMDB, {
    tipo: "clave-tmdb",
    version: 1,
    cifrada: await cifrarClaveTmdb(clave),
    actualizado,
  });
  claveTmdbCache = Promise.resolve(clave);
  // v55: clave nueva guardada = el automático detenido por clave
  // vuelve en la próxima tanda, sin esperar el backoff.
  await guardarEstado({
    pendiente: true, en_curso: null,
    mensaje: "Clave TMDb guardada: el automático sigue solo." +
      MARCAS_ESTADO,
  }).catch(() => {});
  return respuestaEstadoClaveTmdb({
    guardada: true, borrada: false, origen: "panel", actualizado,
  });
}
async function tmdbClaveBorrar(): Promise<Response> {
  const actualizado = new Date().toISOString();
  await guardarCatalogo(ID_CLAVE_TMDB, {
    tipo: "clave-tmdb",
    version: 1,
    borrada: true,
    actualizado,
  });
  claveTmdbCache = Promise.resolve("");
  await guardarEstado({
    pendiente: true, en_curso: null,
    mensaje: mensajeDetenido(
      "Automático detenido: falta tu clave TMDb en la sección 4.",
      Date.now() + 60 * 60 * 1000),
  }).catch(() => {});
  return respuestaEstadoClaveTmdb({
    guardada: false, borrada: true, origen: "", actualizado,
  });
}
function rutaTmdbPermitida(ruta: string): boolean {
  return /^(search\/(movie|tv)|trending\/(movie|tv)\/week)$/.test(ruta) ||
    /^(movie|tv)\/[0-9]{1,12}(\/images)?$/.test(ruta);
}
function parametrosTmdbSeguros(parametros: any): Record<string, string> {
  const permitidos: Record<string, number> = {
    query: 200, language: 12, include_adult: 5, year: 4,
    first_air_date_year: 4, page: 3, append_to_response: 30,
    include_image_language: 500, include_video_language: 30,
  };
  const salida: Record<string, string> = {};
  if (!parametros || typeof parametros !== "object") return salida;
  for (const clave of Object.keys(permitidos)) {
    let valor = parametros[clave];
    if (valor == null || valor === "") continue;
    valor = String(valor).slice(0, permitidos[clave]);
    if (clave === "page") {
      const pagina = parseInt(valor, 10);
      if (!(pagina >= 1 && pagina <= 10)) continue;
      valor = String(pagina);
    }
    if ((clave === "year" || clave === "first_air_date_year") &&
        !/^[0-9]{4}$/.test(valor)) continue;
    if (clave === "append_to_response" &&
        !/^(videos|images|videos,images|images,videos)$/.test(valor)) {
      continue;
    }
    salida[clave] = valor;
  }
  return salida;
}
async function tmdbPedir(body: any): Promise<Response> {
  const ruta = String(body.ruta || "");
  if (!rutaTmdbPermitida(ruta)) {
    return json({
      error: "ruta TMDb no permitida", codigo: "ruta-no-permitida",
    }, 400);
  }
  const clave = await claveTmdbEfectiva();
  if (!clave) {
    return json({
      error: "falta la clave TMDb", codigo: "sin-clave",
    }, 409);
  }
  let r: Response;
  try {
    r = await pedirTmdbConClave(
      clave, ruta, parametrosTmdbSeguros(body.parametros));
  } catch (_e) {
    return json({
      error: "no se pudo llegar a TMDb", codigo: "tmdb-red",
    }, 502);
  }
  if (r.status === 401 || r.status === 403) {
    return json({
      error: "TMDb rechazo la clave", codigo: "clave-mala",
      estado: r.status,
    }, 401);
  }
  if (r.status === 429) {
    const espera = parseInt(r.headers.get("retry-after") || "5", 10);
    return json({
      error: "TMDb pidio esperar", codigo: "limite",
      estado: 429,
      esperaMs: Math.min(Math.max(espera || 5, 1), 30) * 1000,
    }, 429);
  }
  if (!r.ok) {
    return json({
      error: "TMDb respondio " + r.status,
      codigo: r.status >= 500 ? "servidor" : "http",
      estado: r.status,
    }, r.status >= 500 ? 502 : r.status);
  }
  const datos = await r.json().catch(() => null);
  if (!datos) {
    return json({
      error: "TMDb respondio raro", codigo: "respuesta-invalida",
    }, 502);
  }
  return json({ ok: true, version: 41, datos });
}

// ---------- v14.8 error 5: salud de enlaces ----------
// Películas visibles cuyo servidor está caído no reproducen.
// El cron (solo cuando no hay trabajo de portadas) revisa los
// enlaces por tandas suaves: 120 cada 25 min como mucho, 4 a
// la vez, timeout 6 s, HEAD y solo si hace falta GET de 1 byte.
// Nada se oculta por un fallo temporal: un 404/410 necesita 2
// confirmaciones separadas y un fallo de red/servidor necesita
// 3; 401/403/429 no cuentan (puede ser anti-bot y en el
// celular sí reproducir). Lo confirmado muerto va a
// salud-enlaces.json en el repo del catálogo (hashes del
// enlace, sin credenciales) y la app oculta solo esa versión;
// si otra versión está viva la película se queda. Los muertos
// se re-revisan en cada tanda: si reviven, salen de la lista y
// reaparecen solos. El estado vive en la fila oculta id=7 (la
// lectura pública sigue solo id=1 e id=4); el catálogo y las
// correcciones manuales del panel no se tocan. Cuota: el
// catálogo se lee del CDN gratis, no de Supabase.
// SALUD PURA INICIO (sin tipos: las pruebas lo extraen tal cual)
function hashEnlaceSalud(link) {
  const t = String(link || "").trim();
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return h1.toString(16) + "-" + h2.toString(16) + "-" + t.length;
}
function hostEnlaceSalud(link) {
  const m = String(link || "").trim()
    .match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase() : "";
}
function clasificarSalud(status) {
  if (status >= 200 && status < 400) return "vivo";
  // v57: 456 = cuenta bloqueada/vencida en estos servidores
  // (muestra real 2027-01-01: un host entero 60/60 en 456 y
  // 2.631 fichas solo con ese host no reproducian). Es duro:
  // con confirmaciones separadas se oculta y revive solo.
  if (status === 404 || status === 410 || status === 456) return "duro";
  if (status === 401 || status === 403 || status === 429) {
    return "neutro";
  }
  return "blando"; // red, timeout o 5xx: puede ser temporal
}
const SALUD_SEPARACION_MS = 15 * 60 * 1000;
function registrarResultadoSalud(estado, hash, host, resultado, ahora) {
  estado.sospechosos = estado.sospechosos || {};
  estado.muertos = estado.muertos || {};
  if (resultado === "vivo") {
    let cambio = false;
    if (estado.muertos[hash]) { delete estado.muertos[hash]; cambio = true; }
    if (estado.sospechosos[hash]) delete estado.sospechosos[hash];
    return cambio;
  }
  if (resultado === "neutro" || estado.muertos[hash]) return false;
  const s = estado.sospechosos[hash]
    || { fallos: 0, duros: 0, ultimo: 0, host: host };
  // Confirmaciones separadas: dos fallos seguidos en la misma
  // tanda cuentan como uno (fallo temporal no oculta nada).
  if (s.ultimo && ahora - s.ultimo < SALUD_SEPARACION_MS) return false;
  s.fallos++;
  if (resultado === "duro") s.duros++;
  s.ultimo = ahora;
  s.host = host;
  estado.sospechosos[hash] = s;
  if (s.duros >= 2 || s.fallos >= 3) {
    estado.muertos[hash] = { desde: ahora, host: host };
    delete estado.sospechosos[hash];
    return true;
  }
  return false;
}
function registrarLoteHostSalud(estado, host, vivos, malos, total, ahora) {
  estado.hosts = estado.hosts || {};
  const h = estado.hosts[host]
    || { lotesMalos: 0, ultimo: 0, muertoDesde: 0 };
  if (vivos > 0) {
    // v61: host inestable (muestra real 2027-01-01: dos hosts
    // desconectaban 12/40 y 25/40 pero otros enlaces si
    // reproducian). No se oculta nada: se marca inestable y la
    // app pone esas versiones de ultimas, tras las de un host
    // bueno. Si una tanda sale limpia, la marca se quita sola.
    const inestable = total >= 5 && malos * 2 >= total;
    const cambio = !!h.muertoDesde ||
      (!!h.inestableDesde !== inestable);
    h.lotesMalos = 0;
    h.muertoDesde = 0;
    h.inestableDesde = inestable ? (h.inestableDesde || ahora) : 0;
    h.ultimo = ahora;
    estado.hosts[host] = h;
    return cambio;
  }
  if (total >= 5 && malos >= 5
      && (!h.ultimo || ahora - h.ultimo >= SALUD_SEPARACION_MS)) {
    h.lotesMalos++;
    h.ultimo = ahora;
    estado.hosts[host] = h;
    if (h.lotesMalos >= 2 && !h.muertoDesde) {
      h.muertoDesde = ahora;
      return true;
    }
    return false;
  }
  estado.hosts[host] = h;
  return false;
}
// SALUD PURA FIN
const ID_SALUD = 7;
const SALUD_TANDA = 120;
const SALUD_CONCURRENCIA = 4;
const SALUD_TIMEOUT_MS = 6000;
const SALUD_CADA_MS = 25 * 60 * 1000;
const SALUD_RECHEQUEO_MAX = 40;

async function probarEnlaceSalud(link: string): Promise<string> {
  const intentar = async (metodo: string): Promise<number> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SALUD_TIMEOUT_MS);
    try {
      const r = await fetch(link, {
        method: metodo,
        redirect: "follow",
        signal: ctrl.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Linux; Android 13) RazerMax/14.8",
          "Accept": "*/*",
          ...(metodo === "GET" ? { "Range": "bytes=0-0" } : {}),
        },
      });
      try { await r.body?.cancel(); } catch (_e) { /* ok */ }
      return r.status;
    } catch (_e) {
      return 0;
    } finally {
      clearTimeout(timer);
    }
  };
  let status = await intentar("HEAD");
  // HEAD no siempre vale (403/405/501) o la red falló: un GET
  // de 1 byte confirma sin bajar la película.
  if (status === 0 || status === 403 || status === 405
      || status === 501) {
    status = await intentar("GET");
  }
  return clasificarSalud(status);
}

async function enlacesDelCatalogoCdn(
  hashCatalogo: string,
): Promise<Map<string, { link: string; host: string }> | null> {
  try {
    const r = await fetchConTimeout(
      "https://precuenta44-glitch.github.io/reproductor-m3u/" +
        "catalogo.json.gz?v=" + encodeURIComponent(hashCatalogo || ""),
      {}, 30000);
    if (!r.ok || !r.body) return null;
    const DS = (globalThis as any).DecompressionStream;
    const texto = await new Response(
      r.body.pipeThrough(new DS("gzip"))).text();
    const catalogo = JSON.parse(texto);
    const mapa = new Map<string, { link: string; host: string }>();
    const agregar = (v: any) => {
      if (!v || !v.link) return;
      const link = String(v.link).trim();
      if (!/^https?:\/\//i.test(link)) return;
      const hash = hashEnlaceSalud(link);
      if (!mapa.has(hash)) {
        mapa.set(hash, { link, host: hostEnlaceSalud(link) });
      }
    };
    for (const f of catalogo.fichas || []) {
      for (const v of f.versiones || []) agregar(v);
      for (const t of f.temporadas || []) {
        for (const e of t.episodios || []) {
          for (const v of e.versiones || []) agregar(v);
        }
      }
    }
    return mapa.size ? mapa : null;
  } catch (_e) {
    return null;
  }
}

async function revisarSaludEnlaces(
  hashCatalogo: string,
): Promise<Record<string, unknown> | null> {
  const filas = await rest("catalogo?id=eq." + ID_SALUD + "&select=datos")
    .catch(() => null);
  const estado: any = (filas && filas[0] && filas[0].datos) || {};
  const ahora = Date.now();
  if (estado.ultima && ahora - estado.ultima < SALUD_CADA_MS) {
    return null; // tanda reciente: no martillar servidores
  }
  // Reclamo de la tanda antes de probar: si la función se corta,
  // la próxima espera igual y no se duplican chequeos.
  estado.ultima = ahora;
  estado.sospechosos = estado.sospechosos || {};
  estado.muertos = estado.muertos || {};
  estado.hosts = estado.hosts || {};
  estado.actualizado = new Date(ahora).toISOString();
  await guardarCatalogo(ID_SALUD, estado);

  const mapa = await enlacesDelCatalogoCdn(hashCatalogo);
  if (!mapa) return { salud: "sin-catalogo-cdn" };
  if (estado.catalogoHash !== hashCatalogo) {
    estado.catalogoHash = hashCatalogo;
    estado.cursor = 0;
    estado.cicloInicio = ahora;
    estado.revisadosCiclo = 0;
  }
  // Corrección manual en el panel = enlace nuevo: el hash viejo
  // ya no está en el catálogo y sale de sospechosos/muertos.
  let cambioPublicable = false;
  for (const hash of Object.keys(estado.muertos)) {
    if (!mapa.has(hash)) {
      delete estado.muertos[hash];
      cambioPublicable = true;
    }
  }
  for (const hash of Object.keys(estado.sospechosos)) {
    if (!mapa.has(hash)) delete estado.sospechosos[hash];
  }

  // v57: muestras por servidor para el chequeo liviano de
  // hosts mientras se completan portadas (sin parsear de nuevo
  // el catalogo entero: eso gastaba CPU y la salud nunca corria
  // con listas nuevas, justo cuando mas falta hacia).
  const muestras: Record<string, string[]> = {};
  for (const { link, host } of mapa.values()) {
    muestras[host] = muestras[host] || [];
    if (muestras[host].length < 6) muestras[host].push(link);
  }
  estado.muestrasHost = muestras;
  const hashes = [...mapa.keys()].sort();
  const elegidos: string[] = [];
  const yaElegido = new Set<string>();
  const elegir = (hash: string) => {
    if (!yaElegido.has(hash) && mapa.has(hash)
        && elegidos.length < SALUD_TANDA) {
      yaElegido.add(hash);
      elegidos.push(hash);
    }
  };
  // 1) Re-revisar muertos y sospechosos: reviven solos.
  for (const hash of Object.keys(estado.muertos)) {
    if (elegidos.length >= SALUD_RECHEQUEO_MAX) break;
    elegir(hash);
  }
  for (const hash of Object.keys(estado.sospechosos)) {
    if (elegidos.length >= SALUD_RECHEQUEO_MAX) break;
    elegir(hash);
  }
  // 2) Host caído entero: solo 3 muestras para ver si revivió.
  for (const [host, h] of Object.entries<any>(estado.hosts)) {
    if (!h.muertoDesde) continue;
    let muestras = 0;
    for (const hash of hashes) {
      if (muestras >= 3) break;
      if (mapa.get(hash)!.host === host) { elegir(hash); muestras++; }
    }
  }
  // 3) Cursor sobre el resto, en orden de hash (reparte hosts).
  let cursor = Number(estado.cursor) || 0;
  let vueltas = 0;
  while (elegidos.length < SALUD_TANDA && vueltas < hashes.length) {
    const hash = hashes[cursor % hashes.length];
    cursor++;
    vueltas++;
    elegir(hash);
  }
  estado.cursor = cursor % hashes.length;
  if (vueltas >= hashes.length) {
    estado.cicloInicio = ahora;
    estado.revisadosCiclo = 0;
  }

  const loteHost = new Map<string, { vivos: number; malos: number; total: number }>();
  let siguiente = 0;
  let vivos = 0;
  const hilo = async (): Promise<void> => {
    while (siguiente < elegidos.length) {
      const hash = elegidos[siguiente++];
      const { link, host } = mapa.get(hash)!;
      const resultado = await probarEnlaceSalud(link);
      if (resultado === "vivo") vivos++;
      const lote = loteHost.get(host)
        || { vivos: 0, malos: 0, total: 0 };
      lote.total++;
      if (resultado === "vivo") lote.vivos++;
      if (resultado === "blando" || resultado === "duro") lote.malos++;
      loteHost.set(host, lote);
      if (registrarResultadoSalud(estado, hash, host, resultado, ahora)) {
        cambioPublicable = true;
      }
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(SALUD_CONCURRENCIA, elegidos.length) },
    () => hilo()));
  for (const [host, lote] of loteHost) {
    if (registrarLoteHostSalud(
      estado, host, lote.vivos, lote.malos, lote.total, ahora)) {
      cambioPublicable = true;
    }
  }
  estado.revisadosCiclo = (Number(estado.revisadosCiclo) || 0)
    + elegidos.length;
  estado.totalEnlaces = hashes.length;

  const hostsMuertos = Object.entries<any>(estado.hosts)
    .filter(([_h, v]) => v.muertoDesde).map(([h]) => h);
  if (cambioPublicable || !estado.publicadoEn) {
    await publicarSalud(estado, ahora);
  }
  estado.actualizado = new Date().toISOString();
  await guardarCatalogo(ID_SALUD, estado);
  return {
    revisados: elegidos.length,
    vivos,
    muertos: Object.keys(estado.muertos).length,
    sospechosos: Object.keys(estado.sospechosos).length,
    hostsMuertos: hostsMuertos.length,
    totalEnlaces: hashes.length,
    revisadosCiclo: estado.revisadosCiclo,
  };
}


async function publicarSalud(estado: any, ahora: number): Promise<void> {
  const hostsMuertos = Object.entries<any>(estado.hosts || {})
    .filter(([_h, v]) => v.muertoDesde).map(([h]) => h);
  if (!GITHUB_TOKEN) return;
  const hostsInestables = Object.entries<any>(estado.hosts || {})
    .filter(([_h, v]) => v.inestableDesde && !v.muertoDesde)
    .map(([h]) => h);
  const archivo = {
    version: 1,
    actualizado: new Date(ahora).toISOString(),
    muertos: Object.keys(estado.muertos || {}).sort(),
    hostsMuertos: hostsMuertos.sort(),
    hostsInestables: hostsInestables.sort(),
  };
  const ok = await publicarGithub(
    "salud-enlaces.json",
    new TextEncoder().encode(JSON.stringify(archivo)));
  if (ok) estado.publicadoEn = ahora;
}

// v57: mientras el automatico completa portadas (puede tardar
// horas con una lista nueva), la salud completa no corria y un
// servidor entero bloqueado seguia saliendo en la app. Este
// chequeo liviano prueba solo las muestras guardadas por host
// (6 por servidor, cada 25 min): si un host entero esta caido
// se oculta con las mismas confirmaciones separadas, y si
// revive reaparece solo. Sin parsear el catalogo: CPU minima.
async function revisarSaludHostsGuardados(
): Promise<Record<string, unknown> | null> {
  const filas = await rest("catalogo?id=eq." + ID_SALUD + "&select=datos")
    .catch(() => null);
  const estado: any = (filas && filas[0] && filas[0].datos) || {};
  const muestras = estado.muestrasHost || {};
  const hosts = Object.keys(muestras);
  if (!hosts.length) return { sinMuestras: true };
  const ahora = Date.now();
  if (estado.ultimaHosts &&
      ahora - estado.ultimaHosts < SALUD_CADA_MS) return null;
  estado.ultimaHosts = ahora;
  estado.sospechosos = estado.sospechosos || {};
  estado.muertos = estado.muertos || {};
  estado.hosts = estado.hosts || {};
  await guardarCatalogo(ID_SALUD, estado);
  let cambio = false;
  let probados = 0;
  for (const host of hosts) {
    const links = (muestras[host] || []).slice(0, 6);
    let vivos = 0, malos = 0;
    for (const link of links) {
      const resultado = await probarEnlaceSalud(link);
      probados++;
      if (resultado === "vivo") vivos++;
      if (resultado === "blando" || resultado === "duro") malos++;
      if (registrarResultadoSalud(
        estado, hashEnlaceSalud(link), host, resultado, ahora)) {
        cambio = true;
      }
    }
    if (registrarLoteHostSalud(
      estado, host, vivos, malos, links.length, ahora)) {
      cambio = true;
    }
  }
  if (cambio) await publicarSalud(estado, ahora);
  estado.actualizado = new Date().toISOString();
  await guardarCatalogo(ID_SALUD, estado);
  return {
    hostsProbados: hosts.length,
    probados,
    hostsMuertos: Object.entries<any>(estado.hosts)
      .filter(([_h, v]) => v.muertoDesde).length,
  };
}

// ---------- v53 error 9: limpieza de partes abandonadas ----
// Publicar por partes y guardar el panel dejan filas temporales
// (publicación: id 10000..1609999; panel: id 2000000..3599999).
// Al finalizar, las de publicación se borran; si la subida se
// corta, quedan huérfanas ocupando la base gratis. Aquí se
// borran SOLO huérfanas viejas y con red de seguridad:
// - publicación: tipo parte-publicacion y >24 h (una publicación
//   en curso dura minutos y reintentar crea sesión nueva);
// - panel: tipo panel-estado-parte, >7 días y NO referenciada
//   por el estado vivo id=5 (esas son el panel guardado: jamás
//   se tocan, igual que catálogo/listas/memoria/clave id 1..7).
// Fecha ilegible = no se borra. Máx. 100 por rango y corrida:
// consulta chica por índice, sin cargar la tanda de extras.
function partesAbandonadas(
  filas: any[], tipo: string, corteMs: number,
  protegidos: Set<number>): number[] {
  const salida: number[] = [];
  for (const fila of filas || []) {
    const id = Number(fila && fila.id);
    if (!Number.isInteger(id) || protegidos.has(id)) continue;
    if (!fila || fila.tipo !== tipo) continue;
    const actualizado = new Date(fila.actualizado || "").getTime();
    if (!isFinite(actualizado) || actualizado >= corteMs) continue;
    salida.push(id);
  }
  return salida;
}
async function limpiarPartesAbandonadas(): Promise<any> {
  const ahora = Date.now();
  const estadoPanel = await leerPanelServidor().catch(() => null);
  const protegidos = new Set<number>(
    ((estadoPanel && estadoPanel.partes) || []).map(
      (r: any) => idPartePanel(String(r.sesion), Number(r.parte))));
  const rangos = [
    { desde: 10000, hasta: 1610000, tipo: "parte-publicacion",
      corte: ahora - 24 * 60 * 60 * 1000, protegidos: new Set<number>() },
    { desde: 2000000, hasta: 3600000, tipo: "panel-estado-parte",
      corte: ahora - 7 * 24 * 60 * 60 * 1000, protegidos },
  ];
  const resultado: any = { publicacion: 0, panel: 0 };
  for (const rango of rangos) {
    let consulta = "catalogo?id=gte." + rango.desde +
      "&id=lt." + rango.hasta +
      "&select=" + encodeURIComponent(
        "id,tipo:datos->>tipo,actualizado:datos->>actualizado") +
      "&order=id&limit=100";
    if (rango.protegidos.size) {
      consulta += "&id=not.in.(" +
        [...rango.protegidos].join(",") + ")";
    }
    const filas = await rest(consulta).catch(() => null);
    const ids = partesAbandonadas(
      filas || [], rango.tipo, rango.corte, rango.protegidos);
    if (!ids.length) continue;
    await rest("catalogo?id=in.(" + ids.join(",") + ")",
      { method: "DELETE" });
    if (rango.tipo === "parte-publicacion") {
      resultado.publicacion = ids.length;
    } else {
      resultado.panel = ids.length;
    }
  }
  return resultado;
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
      cuerpo.accion === "publicar-estado" ||
      cuerpo.accion === "memoria-obtener" ||
      cuerpo.accion === "panel-estado-obtener" ||
      cuerpo.accion === "panel-estado-parte" ||
      cuerpo.accion === "panel-estado-obtener-parte" ||
      cuerpo.accion === "panel-estado-finalizar" ||
      cuerpo.accion === "tmdb-clave-estado" ||
      cuerpo.accion === "tmdb-clave-guardar" ||
      cuerpo.accion === "tmdb-clave-borrar" ||
      cuerpo.accion === "tmdb-pedir" ||
      cuerpo.accion === "correccion-aplicar")) {
    if (!(await autorizarPanel(req))) {
      return json({ error: PUBLICAR_SOLO_EMAIL ? "solo-erick" : "no autorizado" }, 401);
    }
    try {
      if (cuerpo.accion === "publicar-estado") {
        return json({
          ok: true, version: 69, publicarPorPartes: true,
          correccionesSinEsperar: true,
          memoriaMetadatos: true, panelServidor: true,
          claveTmdbServidor: true, borradoListaServidor: true,
          subidaParalela: true, tanda: TANDA,
          publicado: await leerMetaPublicado().catch(() => null),
        });
      }
      if (cuerpo.accion === "tmdb-clave-estado") {
        return respuestaEstadoClaveTmdb(await estadoClaveTmdb());
      }
      if (cuerpo.accion === "tmdb-clave-guardar") {
        return await tmdbClaveGuardar(cuerpo);
      }
      if (cuerpo.accion === "tmdb-clave-borrar") {
        return await tmdbClaveBorrar();
      }
      if (cuerpo.accion === "tmdb-pedir") {
        return await tmdbPedir(cuerpo);
      }
      if (cuerpo.accion === "memoria-obtener") {
        return await memoriaObtener(cuerpo);
      }
      if (cuerpo.accion === "panel-estado-obtener") {
        return await panelEstadoObtener();
      }
      if (cuerpo.accion === "panel-estado-parte") {
        return await panelEstadoParte(cuerpo);
      }
      if (cuerpo.accion === "panel-estado-obtener-parte") {
        return await panelEstadoObtenerParte(cuerpo);
      }
      if (cuerpo.accion === "panel-estado-finalizar") {
        return await panelEstadoFinalizar(cuerpo);
      }
      if (cuerpo.accion === "correccion-aplicar") {
        return await correccionAplicar(cuerpo);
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

  // 1) Estado chico + hash publicado (KB, no el catálogo).
  const estados = await rest("completado_estado?id=eq.1&select=*");
  const estado = (estados && estados[0]) || {};
  const ahora = Date.now();
  const enCursoMs = estado.en_curso
    ? new Date(estado.en_curso).getTime() : NaN;
  if (isFinite(enCursoMs) && enCursoMs <= ahora + 2 * 60 * 1000 &&
      ahora - enCursoMs < BLOQUEO_MS) {
    return json({ ocupado: true });
  }
  // v58 watchdog: en_curso vencido sin estado final = la
  // tanda anterior murio a mitad (corte de plataforma, sin
  // catch). Se reinicia ya con tanda a la mitad y sin el
  // trabajo extra de este ciclo (CDN/salud/limpieza), para
  // darle todo el presupuesto a completar y guardar avance.
  const tandaMuerta = isFinite(enCursoMs);
  let capTanda = marcadorEstado(estado.mensaje, "tanda-actual");
  if (tandaMuerta) capTanda = tandaTrasMuerte(capTanda);
  const publicado = await leerMetaPublicado().catch(() => null);
  if (!publicado) {
    await guardarEstado({
      pendiente: false, faltan: 0, en_curso: null,
      mensaje: "Todavía no hay catálogo publicado." + MARCAS_ESTADO,
    }).catch(() => {});
    return json({ sinCatalogo: true });
  }
  // v69 anti-resurrección: si lo publicado es el catálogo
  // viejo de un dispositivo (muchísimo más grande que el
  // panel actual guardado), no se completa, no se promueve y
  // no se sube al CDN. Se alinea el estado a lo actual, se
  // limpia el borrador/checkpoint del viejo y se espera la
  // republicación del actual desde el panel. Listas y
  // memoria permanente no se tocan.
  const panelActualCron = await leerPanelServidor().catch(() => null);
  if (esCatalogoResucitado(Number(publicado.cantidad) || 0,
      panelActualCron)) {
    const cantPanel = Number(panelActualCron.cantidad) || 0;
    for (const idBorrador of [2, ID_CHECKPOINT]) {
      const filasB = await rest(
        "catalogo?id=eq." + idBorrador + "&select=datos")
        .catch(() => null);
      const borrB = filasB && filasB[0] && filasB[0].datos;
      if (borrB && borrB.baseHash === publicado.hash) {
        await rest("catalogo?id=eq." + idBorrador,
          { method: "DELETE" }).catch(() => {});
      }
    }
    await guardarEstado({
      // pendiente false: el panel debe poder republicar el
      // actual ya; si quedara pendiente, el panel no publica
      // encima y la restauración nunca sale.
      pendiente: false,
      faltan: cantPanel,
      hechas: 0,
      hechas_promovidas: 0,
      hash_visto: null,
      hash_funcion: null,
      en_curso: null,
      mensaje: "Un dispositivo viejo republicó el catálogo " +
        "anterior (" + (Number(publicado.cantidad) || 0) +
        " fichas): no lo completo ni lo promuevo. Tu catálogo " +
        "actual es de " + cantPanel + " fichas: republica " +
        "desde el panel (6 · Publicar) y sigo con ese." +
        MARCAS_ESTADO,
    }).catch(() => {});
    return json({
      resucitado: true,
      cantidadPublicada: Number(publicado.cantidad) || 0,
      cantidadPanel: cantPanel,
    });
  }
  // v56: espejo CDN al día aunque haya trabajo pendiente.
  const cdnEstado = tandaMuerta ? null
    : await asegurarCdn(publicado, estado, ahora).catch(() => null);
  // v57+v59: salud de hosts SIEMPRE, tambien con tanda muerta:
  // antes se saltaba en recuperacion y como cada ciclo era
  // recuperacion, el host bloqueado nunca se confirmaba ni se
  // ocultaba. Es liviana (muestras guardadas, CPU minima) y se
  // limita sola a cada 25 min.
  const saludHosts = await revisarSaludHostsGuardados()
    .catch(() => null);
  // v59: si este ciclo publico el espejo CDN (descargar+gzip+
  // base64+GitHub del catalogo entero), no se suma la tanda:
  // cada trabajo pesado va en su propio ciclo.
  if (cdnEstado && (cdnEstado as any).cdn) {
    return json({ cdn: cdnEstado, saludHosts });
  }
  // v55: detenido con backoff y mismo catálogo = no reintentar
  // cada 5 min. Si Erick publicó algo nuevo, se trabaja ya.
  const reintentarDespues = marcadorEstado(
    estado.mensaje, "reintentar-despues");
  if (String(estado.mensaje || "").includes("detenido-sin-bloquear") &&
      reintentarDespues > ahora &&
      publicado.hash === estado.hash_visto) {
    return json({ detenido: true, reintentarDespues });
  }

  // ¿El panel publicó algo nuevo desde la última vez? Entonces
  // hay trabajo. Si el hash es el que promovió esta función, no.
  let pendienteTrabajo = !!estado.pendiente;
  // v12.1: el estado quedó «sin trabajo» con 1.010 fichas rev=2
  // sin portada; sin esta marca el cron nunca reintentaría.
  if (!String(estado.mensaje || "").includes("búsqueda de extras v4") ||
      !String(estado.mensaje || "").includes("series reales v52")) {
    pendienteTrabajo = true;
  }
  if (publicado.hash !== estado.hash_visto &&
      publicado.hash !== estado.hash_funcion) {
    pendienteTrabajo = true;
  }
  if (pendienteTrabajo && saludHosts && saludHosts.sinMuestras && !tandaMuerta) {
    // Primera vez: tanda completa una sola vez para guardar las
    // muestras por host; ese ciclo no completa portadas (CPU).
    const salud = await revisarSaludEnlaces(publicado.hash)
      .catch(() => null);
    if (salud && salud.revisados) {
      return json({ salud, cdn: cdnEstado });
    }
  }
  // v59: fusionar la memoria permanente va en su propio ciclo
  // (leer+guardar la fila id=3 entera junto a promover era
  // parte del costo que mataba la tanda). Solo lee el borrador
  // delta chico id=2, no el catalogo.
  // v60: memoria de una publicacion del panel, en su propio
  // ciclo (antes iba en el finalizar y daba error 500).
  if (marcadorEstado(estado.mensaje, "memoria-publicar") > 0) {
    const filasP = await rest("catalogo?id=eq.1&select=datos")
      .catch(() => null);
    const pub = filasP && filasP[0] && filasP[0].datos;
    let entradasPub = 0;
    if (pub && Array.isArray(pub.fichas)) {
      entradasPub = await fusionarYGuardarMemoria([pub.fichas])
        .catch(() => 0);
    }
    await guardarEstado({
      pendiente: !!estado.pendiente,
      faltan: Number(estado.faltan || 0),
      hechas: Number(estado.hechas || 0),
      hash_visto: estado.hash_visto || null,
      hash_funcion: estado.hash_funcion || null,
      hechas_promovidas: Number(estado.hechas_promovidas || 0),
      en_curso: null,
      mensaje: String(estado.mensaje || "")
        .replace(/ \u00b7 memoria-publicar:\d+/g, ""),
    }).catch(() => {});
    return json({ memoriaPublicar: entradasPub, cdn: cdnEstado });
  }
  if (marcadorEstado(estado.mensaje, "memoria-siguiente") > 0) {
    const filasB = await rest("catalogo?id=eq.2&select=datos")
      .catch(() => null);
    const borr = filasB && filasB[0] && filasB[0].datos;
    const cambiadasMem = borr && borr.tipo === "borrador-delta-v59" &&
        borr.cambiadas && typeof borr.cambiadas === "object"
      ? Object.values(borr.cambiadas) : [];
    let entradasMem = 0;
    if (cambiadasMem.length) {
      entradasMem = await fusionarYGuardarMemoria([cambiadasMem])
        .catch(() => 0);
    }
    await guardarEstado({
      pendiente: !!estado.pendiente,
      faltan: Number(estado.faltan) || 0,
      hechas: Number(estado.hechas) || 0,
      en_curso: null,
      mensaje: String(estado.mensaje || "")
        .replace(/ \u00b7 memoria-siguiente:\d+/g, "") +
        (String(estado.mensaje || "").includes("extras v4")
          ? "" : MARCAS_ESTADO),
    }).catch(() => {});
    return json({ memoriaFusionada: true, entradasMem, saludHosts });
  }
  if (!pendienteTrabajo) {
    // v14.8 error 5: sin trabajo de portadas, tanda suave de
    // salud de enlaces (ella misma se limita a cada 25 min).
    const salud = await revisarSaludEnlaces(publicado.hash)
      .catch(() => null);
    const limpieza = await limpiarPartesAbandonadas()
      .catch(() => null);
    return json({ sinTrabajo: true, cdn: cdnEstado, salud, saludHosts, limpieza });
  }

  if (!(await claveTmdbEfectiva())) {
    await guardarEstado({
      pendiente: true, en_curso: null,
      hash_visto: publicado.hash,
      mensaje: mensajeDetenido(
        "Automático detenido: falta tu clave TMDb en la sección 4.",
        ahora + 60 * 60 * 1000),
    }).catch(() => {});
    return json({ sinClave: true, detenido: true });
  }
  const limpieza = tandaMuerta ? null
    : await limpiarPartesAbandonadas().catch(() => null);
  // v59: el tope de tanda se PERSISTE al empezar. En v58 solo
  // se guardaba al final: como la tanda moria antes, cada
  // reinicio volvia a 75 y moria igual, sin bajar nunca.
  const mensajeBase = String(estado.mensaje ||
      "Completando solo, sin el panel.")
    .replace(/ \u00b7 tanda-actual:\d+/g, "")
    .replace(/ \u00b7 promover-siguiente:\d+/g, "")
    .replace(/ \u00b7 memoria-siguiente:\d+/g, "");
  const soloPromover =
    marcadorEstado(estado.mensaje, "promover-siguiente") > 0;
  await guardarEstado({
    en_curso: new Date().toISOString(), pendiente: true,
    mensaje: mensajeBase + marcaTanda(capTanda) +
      (mensajeBase.includes("extras v4") ? "" : MARCAS_ESTADO),
  });
  let inicioTanda = Date.now();
  const latido = setInterval(() => {
    guardarEstado({ en_curso: new Date().toISOString() })
      .catch(() => {});
  }, LATIDO_MS);
  try {
    // 2) Borrador id=2 si sigue siendo del mismo catálogo base;
    //    si el panel publicó otro, se parte del publicado.
    let catalogo: any = null;
    let borradorValido = false;
    const borradores = await rest("catalogo?id=eq.2&select=datos");
    const borrador = borradores && borradores[0] && borradores[0].datos;
    if (borrador && borrador.baseHash === publicado.hash &&
        borrador.tipo === "borrador-delta-v59" &&
        borrador.cambiadas && typeof borrador.cambiadas === "object") {
      // v59 borrador delta: catalogo publicado + cambiadas.
      const filas = await rest("catalogo?id=eq.1&select=datos");
      catalogo = filas[0].datos;
      catalogo.baseHash = publicado.hash;
      const porId = new Map<string, number>();
      (catalogo.fichas || []).forEach((f: Ficha, i: number) => {
        if (f && f.id != null) porId.set(String(f.id), i);
      });
      for (const f of Object.values(borrador.cambiadas) as Ficha[]) {
        const i = f && f.id != null ? porId.get(String(f.id)) : undefined;
        if (i != null) catalogo.fichas[i] = f;
      }
      if (borrador.delta && typeof borrador.delta === "object") {
        catalogo._delta = {
          baseHash: borrador.delta.baseHash || publicado.hash,
          baseHashSinRev: borrador.delta.baseHashSinRev || null,
          cambiadas: borrador.cambiadas,
          incompleto: !!borrador.delta.incompleto,
        };
      }
      borradorValido = true;
    } else if (borrador && borrador.baseHash === publicado.hash &&
        Array.isArray(borrador.fichas)) {
      catalogo = borrador;
      borradorValido = true;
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
        baseHashSinRev: firmaCatalogo(fichas, true),
        cambiadas: {},
        incompleto: !!(borrador && borrador.baseHash === publicado.hash),
      };
    }
    const deltaAcum = catalogo._delta;
    const anotarCambio = (f: Ficha) => {
      if (f && f.id != null) deltaAcum.cambiadas[String(f.id)] = f;
    };
    // v59: fusionar el checkpoint de una tanda muerta (id=8):
    // su avance no se repite ni se pierde.
    const checkpointPrevias: Record<string, Ficha> = {};
    const filasCk = await rest(
      "catalogo?id=eq." + ID_CHECKPOINT + "&select=datos")
      .catch(() => null);
    const ck = filasCk && filasCk[0] && filasCk[0].datos;
    if (ck && ck.baseHash === publicado.hash && ck.cambiadas &&
        typeof ck.cambiadas === "object") {
      const porIdCk = new Map<string, number>();
      fichas.forEach((f, i) => {
        if (f && f.id != null) porIdCk.set(String(f.id), i);
      });
      for (const f of Object.values(ck.cambiadas) as Ficha[]) {
        const i = f && f.id != null ? porIdCk.get(String(f.id)) : undefined;
        if (i != null) {
          fichas[i] = f;
          checkpointPrevias[String(f.id)] = f;
          anotarCambio(f);
        }
      }
    }
    const seriesReclasificadas = reclasificarSeriesFalsas(fichas);
    for (const f of seriesReclasificadas) anotarCambio(f);
    const seriesQuedan = Number((seriesReclasificadas as any).quedan) || 0;
    // v51 CPU: a la memoria permanente solo van las cambiadas
    // acumuladas desde la última promoción, no las 14 mil
    // fichas en cada tanda (eso + re-leer la memoria era el
    // CPU Time exceeded). Si el delta venía incompleto (una
    // sola vez), se fusiona el catálogo entero como antes.
    const listaParaMemoria = (): Ficha[] => deltaAcum.incompleto
      ? fichas : Object.values(deltaAcum.cambiadas || {});

    // v37: heredar la memoria permanente ANTES de buscar en
    // TMDb. Un título que volvió en una lista nueva recupera
    // portada/fondo/logo/tráiler/tmdb_id al instante; uno que
    // no viene sigue oculto del catálogo y guardado aquí.
    // v59: la memoria permanente solo se lee/aplica cuando la
    // base es nueva (borrador invalido). Con borrador valido ya
    // se aplico al crearlo: re-leer id=3 entera y re-aplicarla
    // a las 19.650 fichas en cada tanda era costo fijo mortal.
    // Y solo sobre las pendientes, no todo el catalogo.
    let memoria: Memoria | null = null;
    let heredadas = 0;
    if (!borradorValido) {
      memoria = await leerMemoria();
      const heredadasLista = aplicarMemoria(
        fichas.filter(pendiente), memoria);
      for (const f of heredadasLista) anotarCambio(f);
      heredadas = heredadasLista.length;
    }

    // Las que ya están completas se marcan sin gastar TMDb.
    for (const f of fichas) {
      if (!pendiente(f) && !f.rev) { f.rev = 1; anotarCambio(f); }
      // v12.1: nunca bajar rev=3 (re-buscaría sin fin).
    }
    const cola = fichas.filter(pendiente);
    const primeraTanda = cola.slice(0, TANDA);
    const extrasEnTanda = primeraTanda.filter(
      (f) => faltaDatos(f) && (Number(f.rev) || 0) >= 1).length;
    const capNormal = extrasEnTanda > TANDA / 2
      ? TANDA_EXTRAS : TANDA;
    const tanda = soloPromover ? [] : primeraTanda.slice(
      0, tandaEfectiva(capNormal, capTanda));
    let errores = 0;
    let erroresClave = 0;
    let procesadas = 0;
    // v59: el presupuesto es para TMDb, no para cargar el
    // catalogo (antes la carga se lo comia y no procesaba).
    inicioTanda = Date.now();
    const cambiadasCheckpoint: Record<string, Ficha> = {
      ...checkpointPrevias,
    };
    let ultimoCheckpointFichas = 0;
    let ultimoCheckpointMs = Date.now();
    let checkpointEnCurso = false;
    const guardarCheckpoint = async (): Promise<void> => {
      if (checkpointEnCurso) return;
      checkpointEnCurso = true;
      ultimoCheckpointFichas = procesadas;
      ultimoCheckpointMs = Date.now();
      try {
        const faltanCk = cola.length -
          tanda.filter((f) => !pendiente(f)).length;
        await guardarCatalogo(ID_CHECKPOINT, {
          tipo: "checkpoint-completar-v59",
          baseHash: publicado.hash,
          cantidad: fichas.length,
          actualizado: new Date().toISOString(),
          completo: false,
          hash: publicado.hash,
          cambiadas: { ...cambiadasCheckpoint },
        });
        await guardarEstado({
          en_curso: new Date().toISOString(),
          pendiente: true,
          hechas: fichas.length - faltanCk,
          faltan: faltanCk,
          mensaje: "Completando solo, sin el panel: faltan " +
            faltanCk + " fichas." + marcaTanda(capTanda) +
            MARCAS_ESTADO,
        });
      } catch (_e) { /* el siguiente checkpoint reintenta */ }
      checkpointEnCurso = false;
    };
    // v41: hilos continuos (antes grupos de 8: una ficha lenta
    // frenaba a las otras 7 hasta terminar el grupo).
    let siguienteFicha = 0;
    const hiloTmdb = async (): Promise<void> => {
      while (siguienteFicha < tanda.length && !erroresClave &&
          Date.now() - inicioTanda < PRESUPUESTO_TANDA_MS) {
        const f = tanda[siguienteFicha++];
        procesadas++;
        try { await completarFicha(f); delete f._erroresCompletar; }
        catch (e) {
          errores++;
          if (registrarErrorCompletar(f, e) === "clave") {
            erroresClave++;
          }
        }
        if (f && f.id != null) {
          cambiadasCheckpoint[String(f.id)] = f;
          anotarCambio(f);
        }
        if (procesadas - ultimoCheckpointFichas >=
              CHECKPOINT_CADA_FICHAS ||
            Date.now() - ultimoCheckpointMs >= CHECKPOINT_CADA_MS) {
          await guardarCheckpoint();
        }
      }
    };
    // v59: en recuperacion (tope reducido) menos hilos: menos
    // respuestas /images enormes en memoria a la vez.
    await Promise.all(Array.from(
      { length: Math.min(capTanda ? 4 : CONCURRENCIA, tanda.length) },
      () => hiloTmdb()));
    // v68: duplicadas mismo tipo+tmdb_id heredan la Portada TV
    // recién completada, sin pisar manual ni portada celular.
    {
      const porTmdbTv = new Map<string, Ficha>();
      for (const f of tanda) {
        if (f && f.tmdb_id && f.portadaTv) {
          porTmdbTv.set((f.tipo === "serie" ? "serie" : "pelicula") +
            "|" + f.tmdb_id, f);
        }
      }
      if (porTmdbTv.size) {
        for (const f of fichas) {
          if (!f || !f.tmdb_id || !faltaPortadaTv(f)) continue;
          const origen = porTmdbTv.get(
            (f.tipo === "serie" ? "serie" : "pelicula") + "|" + f.tmdb_id);
          if (origen && origen !== f) {
            f.portadaTv = origen.portadaTv;
            if (!faltaDatos(f)) f.rev = Math.max(Number(f.rev) || 0, 6);
            anotarCambio(f);
          }
        }
      }
    }
    // v51: se anota la tanda entera (300) sin stringificarla;
    // el delta/memoria solo llevan cambiadas acumuladas.
    for (const f of tanda) anotarCambio(f);
    const faltan = cola.length -
      tanda.filter((f) => !pendiente(f)).length;
    const hechas = fichas.length - faltan;
    const desdePromocion = hechas - (Number(estado.hechas_promovidas) || 0);
    const ultimaPromocion = estado.promovido_en
      ? new Date(estado.promovido_en).getTime() : 0;
    // v59: heredadas/series ya NO fuerzan promocion inmediata:
    // promover (firmar+guardar 17 MB+CDN+memoria) en cada tanda
    // era el trabajo pesado que moria antes de guardar. El
    // avance vive en el borrador delta y se promueve cada
    // 2.000 fichas, a las 6 h, o al terminar, en ciclo propio.
    const promover = soloPromover ||
      (faltan === 0 && seriesQuedan === 0) ||
      desdePromocion >= PROMOVER_CADA ||
      (desdePromocion > 0 && ahora - ultimaPromocion >= PROMOVER_MS);

    catalogo.actualizado = new Date().toISOString();
    catalogo.cantidad = fichas.length;
    catalogo.completo = true;
    // v59: firmar las 19.650 fichas (~17 MB de texto) solo si
    // se promueve; en tanda normal el hash no se usa.
    catalogo.hash = promover && (soloPromover || procesadas === 0)
      ? firmaCatalogo(fichas) : publicado.hash;
    // v50 error 7: re-verificar la base ANTES de guardar/
    // promover. Si Erick corrigió, borró una lista o publicó
    // mientras esta tanda trabajaba, no se pisa nada: lo
    // completado entra a la memoria y la próxima tanda
    // re-parte del catálogo nuevo.
    const hashAhora = await leerHashPublicado().catch(() => "");
    if (hashAhora && hashAhora !== publicado.hash) {
      await fusionarYGuardarMemoria([listaParaMemoria()], memoria || undefined).catch(() => 0);
      await guardarEstado({
        pendiente: true,
        en_curso: null,
        hash_visto: null,
        mensaje: "La base cambió mientras completaba: no pisé " +
          "nada y re-parte del catálogo nuevo." +
          marcaTanda(capTanda) + MARCAS_ESTADO,
      }).catch(() => {});
      return json({
        baseCambio: true, hechas, faltan,
        tanda: tanda.length, errores, promovido: false,
      });
    }
    // v59: avance en borrador DELTA (solo cambiadas acumuladas),
    // no el catalogo entero. Guardar 17 MB por tanda moria.
    const guardarBorradorDelta = async (): Promise<void> => {
      await guardarCatalogo(2, {
        tipo: "borrador-delta-v59",
        version: 59,
        baseHash: publicado.hash,
        cantidad: fichas.length,
        actualizado: catalogo.actualizado,
        completo: false,
        hash: publicado.hash,
        cambiadas: deltaAcum.cambiadas,
        delta: {
          baseHash: deltaAcum.baseHash,
          baseHashSinRev: deltaAcum.baseHashSinRev || null,
          incompleto: !!deltaAcum.incompleto,
        },
      });
      await guardarCatalogo(ID_CHECKPOINT, {
        tipo: "checkpoint-completar-v59",
        baseHash: publicado.hash,
        cantidad: fichas.length,
        actualizado: new Date().toISOString(),
        completo: false,
        hash: publicado.hash,
        cambiadas: {},
      }).catch(() => {});
    };
    if (!promover) await guardarBorradorDelta();
    // v59: promocion en ciclo propio: si esta tanda proceso
    // fichas, se guarda el avance y el siguiente cron promueve
    // sin sumar TMDb. Asi ninguna tanda carga todo junto.
    if (promover && procesadas > 0 && !soloPromover) {
      await guardarBorradorDelta();
      const capSigPromo = procesadas >= tanda.length
        ? tandaTrasExito(capTanda, capNormal) : capTanda;
      await guardarEstado({
        pendiente: true,
        faltan,
        hechas,
        hash_visto: publicado.hash,
        en_curso: null,
        mensaje: "Completando solo, sin el panel: faltan " +
          faltan + " fichas. · promover-siguiente:1" +
          marcaTanda(capSigPromo) + MARCAS_ESTADO,
      }).catch(() => {});
      return json({
        hechas, faltan, tanda: tanda.length, errores,
        promovido: false, promoverSiguiente: true,
        watchdog: { tandaMuerta, capTanda, procesadas },
      });
    }

    let hashFuncion = estado.hash_funcion || null;
    let promovidoEn = estado.promovido_en || null;
    let hechasPromovidas = Number(estado.hechas_promovidas) || 0;
    let cdn: Record<string, boolean> | null = null;
    if (promover) {
      const limpio = { ...catalogo };
      delete limpio.baseHash;
      delete limpio._delta;
      // Promoción condicional: solo si id=1 sigue en la base.
      const promovidoOk = publicado.hash
        ? await guardarCatalogoSiHash(1, limpio, publicado.hash)
        : (await guardarCatalogo(1, limpio), true);
      if (!promovidoOk) {
        await fusionarYGuardarMemoria([listaParaMemoria()], memoria || undefined).catch(() => 0);
        await guardarEstado({
          pendiente: true,
          en_curso: null,
          hash_visto: null,
          mensaje: "La base cambió al promover: no pisé nada " +
            "y re-parte del catálogo nuevo." +
            marcaTanda(capTanda) + MARCAS_ESTADO,
        }).catch(() => {});
        return json({
          baseCambio: true, hechas, faltan,
          tanda: tanda.length, errores, promovido: false,
        });
      }
      await guardarMetaPublicado(limpio);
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
          hashSinRev: firmaCatalogo(fichas, true),
          cantidad: fichas.length,
          actualizado: catalogo.actualizado,
          completo: true,
          cambiadas,
          eliminadas: [],
        }).catch(() => {});
      }
      // v59: CDN en su propio ciclo (asegurarCdn al inicio del
      // siguiente cron): gzip+base64+GitHub de 17 MB junto a
      // promover moria antes de guardar estado.
      cdn = null;
      marcaCdnActual = " · cdn-atrasado · cdn-reintentar-despues:" +
        (Date.now() + 60 * 1000);
      await guardarCatalogo(ID_CHECKPOINT, {
        tipo: "checkpoint-completar-v59",
        baseHash: catalogo.hash,
        cantidad: fichas.length,
        actualizado: new Date().toISOString(),
        completo: false,
        hash: catalogo.hash,
        cambiadas: {},
      }).catch(() => {});
      // v51: no se re-guarda el borrador tras promover: su
      // baseHash viejo ya no calza con lo publicado y la
      // próxima tanda parte de id=1, que lleva todo el avance.
      hashFuncion = catalogo.hash;
      promovidoEn = new Date().toISOString();
      hechasPromovidas = hechas;
    }
    // v37+v51: lo completado entra a la memoria permanente al
    // promover (o si la base cambia, arriba). En tandas sin
    // promoción el avance vive en el borrador y las cambiadas
    // se acumulan en el delta: guardar la memoria entera en
    // cada tanda era el costo CPU que trababa extras v4.
    let memoriaEntradas = memoria
      ? Object.keys(memoria.entradas).length : 0;
    // v59: la memoria se fusiona en el ciclo siguiente
    // (marca memoria-siguiente), no junto a promover.
    // v58: tanda entera completada = el tope se recupera;
    // corte por presupuesto = se mantiene el tope actual.
    const capSiguiente = procesadas >= tanda.length
      ? tandaTrasExito(capTanda, capNormal) : capTanda;
    await guardarEstado({
      pendiente: faltan > 0 || seriesQuedan > 0,
      faltan,
      hechas,
      hash_visto: publicado.hash,
      hash_funcion: hashFuncion,
      promovido_en: promovidoEn,
      hechas_promovidas: hechasPromovidas,
      en_curso: null,
      mensaje: erroresClave
        ? mensajeDetenido(
            "Automático detenido: TMDb rechazó la clave. " +
            "Revísala en la sección 4 del panel.",
            Date.now() + 60 * 60 * 1000)
        : (faltan > 0 || seriesQuedan > 0
          ? "Completando solo, sin el panel: faltan " + faltan +
            " fichas" + (seriesQuedan
              ? " y " + seriesQuedan + " series por reclasificar" : "") + "."
          : "Listo: todo completado y publicado solo, sin el panel.") +
          (cdn && (GITHUB_TOKEN ? cdn.github : cdn.r2)
            ? "" : marcaCdnActual) +
          (promover ? " · memoria-siguiente:1" : "") +
          marcaTanda(capSiguiente) + MARCAS_ESTADO,
    });
    return json({
      hechas, faltan, tanda: tanda.length, errores,
      seriesReclasificadas: seriesReclasificadas.length,
      seriesQuedan,
      promovido: promover, cdn, limpieza,
      watchdog: { tandaMuerta, capTanda, capSiguiente, procesadas },
      detenidoClave: erroresClave > 0,
      memoria: { entradas: memoriaEntradas, heredadas },
    });
  } catch (e) {
    // v55: fallo global repetido no bloquea publicar ni reintenta
    // cada 5 min para siempre: backoff 5 min → 6 h con contador.
    const fallos = marcadorEstado(estado.mensaje, "fallos-seguidos") + 1;
    const espera = Math.min(
      5 * 60 * 1000 * Math.pow(2, fallos - 1), 6 * 60 * 60 * 1000);
    await guardarEstado({
      en_curso: null,
      pendiente: true,
      hash_visto: publicado.hash,
      mensaje: mensajeDetenido(
        "El automático falló (" + fallos + " vez seguida) y " +
        "reintentará solo: " + String(e).slice(0, 120),
        Date.now() + espera,
        " · fallos-seguidos:" + fallos + marcaTanda(capTanda)),
    }).catch(() => {});
    return json({ error: String(e).slice(0, 200), fallos }, 500);
  } finally {
    clearInterval(latido);
  }
});
