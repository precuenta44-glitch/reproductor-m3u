/*
 * agrupador.js — Lógica pura del Panel Reproductor M3U.
 *
 * - Parsear listas M3U / M3U8 / M3U8.CAC (la extensión no importa, manda el contenido).
 * - Agrupar duplicados: UNA ficha por película, con N versiones adentro.
 * - Series: serie > temporada > episodio, con versiones por episodio.
 * - Ayudas puras para TMDb (elegir mejor coincidencia, géneros, clave de caché).
 *
 * Funciona en el navegador (window.Agrupador) y en Node (module.exports),
 * para poder probarlo con: node pruebas/agrupador.test.js
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Utilidades de texto                                                 */
  /* ------------------------------------------------------------------ */

  function sinAcentos(texto) {
    return String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  // Clave de comparación: minúsculas, sin acentos, solo letras/números/espacios.
  // Con caché: en una lista grande el mismo título se repite en cada versión
  // y recalcularla miles de veces congelaba el panel.
  var cacheClaves = new Map();
  function claveTitulo(titulo) {
    var texto = String(titulo || '');
    if (texto.length <= 300 && cacheClaves.has(texto)) return cacheClaves.get(texto);
    var clave = sinAcentos(texto)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
    if (texto.length <= 300) {
      if (cacheClaves.size > 60000) cacheClaves.clear();
      cacheClaves.set(texto, clave);
    }
    return clave;
  }

  // Clave de comparación TMDb/tendencias: además de claveTitulo,
  // iguala formas de secuela («Duna 3» = «Duna: parte tres»,
  // «Avengers Doomsday» = «Avengers: Doomsday») sin tocar la
  // agrupación del catálogo.
  var NUMEROS_PALABRA = {
    uno: '1', una: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5',
    seis: '6', siete: '7', ocho: '8', nueve: '9', diez: '10',
    one: '1', two: '2', three: '3', four: '4', five: '5',
    ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8'
  };
  function claveComparacion(titulo) {
    var palabras = claveTitulo(titulo).split(' ').filter(Boolean)
      .filter(function (w) {
        return ['parte', 'part', 'capitulo', 'chapter', 'episodio',
          'episode'].indexOf(w) === -1;
      })
      .map(function (w) { return NUMEROS_PALABRA[w] || w; });
    return palabras.join(' ');
  }

  function esLinkReproducible(link) {
    return /^https?:\/\/[^\s]+$/i.test(String(link || '').trim());
  }
  function esReproducible(ficha) {
    if (!ficha) return false;
    if ((ficha.versiones || []).some(function (v) {
      return esLinkReproducible(v && v.link);
    })) return true;
    return (ficha.temporadas || []).some(function (t) {
      return (t.episodios || []).some(function (e) {
        return (e.versiones || []).some(function (v) {
          return esLinkReproducible(v && v.link);
        });
      });
    });
  }

  // Cede el hilo para que el navegador pinte el progreso y no mate la pestaña.
  function cederHilo() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function avisarProgreso(progreso, fase, hechas, total) {
    if (!progreso) return;
    try { progreso(fase, hechas, total); } catch (e) { /* el progreso nunca rompe */ }
  }

  // ID estable: hash (FNV-1a) de tipo + título normalizado + año.
  function hashId(tipo, titulo, anio) {
    var base = tipo + '|' + claveTitulo(titulo) + '|' + (anio || '');
    var h = 0x811c9dc5;
    for (var i = 0; i < base.length; i++) {
      h ^= base.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    var hex = ('0000000' + h.toString(16)).slice(-8);
    return (tipo === 'serie' ? 's-' : 'p-') + hex;
  }

  function hostnameDe(link) {
    try {
      return new URL(link).hostname.replace(/^www\./, '');
    } catch (e) {
      var m = String(link || '').match(/^[a-z]+:\/\/([^\/:?#]+)/i);
      return m ? m[1].replace(/^www\./, '') : '';
    }
  }


  // v27 (Erick): números raros de catálogo al comienzo del nombre
  // («8656 Wonka», «10233 Sometimes…», «1968 Tacos al carbón»)
  // impedían encontrar la película y su logo en TMDb. Se quitan
  // solo esos prefijos; los números que SON el título se quedan
  // («1917», «2001 Una odisea…», «007…», «300», «10 razones…»).
  // Si el prefijo es un año (1968…) y la ficha no trae año, ese
  // año queda como año de la película.
  var TITULOS_NUMERO_PROTEGIDOS = { '1917': true, '2001': true, '2012': true };
  function quitarNumeroCatalogo(titulo, anioConocido) {
    var t = String(titulo || '').trim();
    var anioPrefix = null;
    for (var vuelta = 0; vuelta < 3; vuelta++) {
      var antes = t;
      // [123] Nombre / (123) Nombre / #123 Nombre
      t = t.replace(/^[\[\(#]\s*\d{1,6}\s*[\]\)]?\s*[-|·:.]?\s+(?=\S)/, '');
      if (t !== antes) continue;
      var m = t.match(/^(\d{1,6})(?:\s*[-|·:]\s+|\s+)(?=\S)/);
      if (!m) break;
      var digitos = m[1];
      var n = parseInt(digitos, 10);
      var conSeparador = /[-|·:]/.test(m[0]);
      var quitar = false;
      if (/^007\s/.test(t)) quitar = false; // James Bond
      else if (digitos.length >= 5) quitar = true; // 10233…
      else if (digitos.length === 4) {
        if (TITULOS_NUMERO_PROTEGIDOS[digitos]) quitar = false;
        else if (n >= 2100) quitar = true; // 8656 Wonka
        else if (anioConocido) quitar = true; // 1947 … (2023)
        else {
          quitar = true; // 1968 Tacos…: año de estreno delante
          if (n >= 1900 && n <= 2099 && !anioPrefix) anioPrefix = n;
        }
      } else if (conSeparador && /^0\d+$/.test(digitos)) quitar = true;
      else if (/^0\d{2,}\s/.test(t) && digitos !== '007') quitar = true;
      // «10000 HD Latino» es el título 10.000: si lo que sigue
      // es solo calidad/idioma, el número no se quita.
      var restoPalabras = t.slice(m[0].length).toLowerCase()
        .split(/[^a-z0-9]+/).filter(Boolean);
      var ruido = ['hd','sd','720p','1080p','2160p','480p','4k','latino',
        'castellano','espanol','español','ingles','inglés','ing','eng',
        'esp','lat','sub','subs','dual','vose','web','webdl','webrip',
        'bluray','cam','ts','audio'];
      if (restoPalabras.length &&
          restoPalabras.every(function (w) { return ruido.indexOf(w) !== -1; })) {
        quitar = false;
      }
      if (!quitar) break;
      t = t.slice(m[0].length).trim();
    }
    return { titulo: t.trim(), anioPrefix: anioPrefix };
  }
  // Limpia el título ya guardado de una ficha (catálogo viejo) y,
  // si cambió y sigue sin logo, borra las marcas de «ya revisado»
  // para que TMDb lo busque de nuevo con el nombre limpio.
  function limpiarTituloFicha(ficha) {
    if (!ficha) return false;
    var limpio = quitarNumeroCatalogo(ficha.titulo, ficha.anio);
    if (!limpio.titulo || limpio.titulo === ficha.titulo) return false;
    ficha.titulo = limpio.titulo;
    if (!ficha.anio && limpio.anioPrefix) ficha.anio = limpio.anioPrefix;
    if (!ficha.logo && !ficha._logoManual) {
      ficha._sinCoincidencia = false;
      ficha._sinLogoTmdb = false;
      ficha._busquedaAmpliaLogo = false;
      ficha._busquedaCompletaV27 = false;
      if (!ficha.tmdb_id) ficha._tmdbRevisado = false;
    }
    return true;
  }
  function limpiarTitulosCatalogo(fichas) {
    var cambiadas = 0;
    (fichas || []).forEach(function (f) {
      if (limpiarTituloFicha(f)) cambiadas++;
    });
    return cambiadas;
  }

  /* ------------------------------------------------------------------ */
  /* Detección de calidad e idioma                                       */
  /* ------------------------------------------------------------------ */

  // Orden = prioridad para elegir la calidad que se muestra en la etiqueta.
  var CALIDADES = [
    { patron: /\b(2160p|4k|uhd)\b/i, nombre: '4K' },
    { patron: /\b1080p\b/i, nombre: '1080p' },
    { patron: /\b720p\b/i, nombre: '720p' },
    { patron: /\b480p\b/i, nombre: '480p' },
    { patron: /\b360p\b/i, nombre: '360p' },
    { patron: /\bweb[\s._-]?dl\b/i, nombre: 'WEB-DL' },
    { patron: /\bweb[\s._-]?rip\b/i, nombre: 'WEBRip' },
    { patron: /\bblu[\s._-]?ray\b|\bbdrip\b|\bbrrip\b/i, nombre: 'BluRay' },
    { patron: /\bdvd[\s._-]?rip\b/i, nombre: 'DVDRip' },
    { patron: /\bhd[\s._-]?rip\b|\bhdtv\b/i, nombre: 'HDRip' },
    { patron: /\bremux\b/i, nombre: 'REMUX' },
    { patron: /\bcam\b|\bhdcam\b/i, nombre: 'CAM' },
    { patron: /\bts\b|\bhdts\b|\btelesync\b/i, nombre: 'TS' },
    { patron: /\bfull[\s._-]?hd\b|\bfhd\b/i, nombre: 'Full HD' },
    { patron: /\bhd\b/i, nombre: 'HD' },
    { patron: /\bsd\b/i, nombre: 'SD' }
  ];

  // Palabras que se quitan del título aunque no sean la calidad elegida.
  var RUIDO_CALIDAD = [
    'cam', 'hdcam', 'ts', 'hdts', 'telesync', 'hd', 'sd', 'fhd', 'uhd',
    '720p', '1080p', '2160p', '480p', '360p', '4k', '8k',
    'web-dl', 'webdl', 'webrip', 'web', 'bluray', 'blu-ray', 'bdrip',
    'brrip', 'dvdrip', 'hdrip', 'hdtv', 'remux', 'hdr', 'hdr10',
    'hevc', 'x264', 'x265', 'h264', 'h265', 'avc', '10bit',
    'mkv', 'mp4', 'avi', 'm3u8'
  ];

  var IDIOMAS = [
    { patron: /\bdual\b/i, nombre: 'Dual' },
    { patron: /\blatino\b|\blat\b/i, nombre: 'Latino' },
    { patron: /\bcastellano\b|\bcast\b/i, nombre: 'Castellano' },
    { patron: /\bespa[nñ]ol\b|\besp\b/i, nombre: 'Español' },
    { patron: /\bvose\b|\bvos\b/i, nombre: 'VOSE' },
    { patron: /\bsubtitulad[oa]s?\b|\bsubs?\b|\bsubt\b/i, nombre: 'Subtitulado' },
    { patron: /\bingl[eé]s\b|\benglish\b|\beng\b|\bing\b/i, nombre: 'Inglés' },
    { patron: /\baudio\b/i, nombre: '' } // "Audio Latino": el idioma real ya se detectó
  ];

  var RUIDO_IDIOMA = [
    'latino', 'lat', 'castellano', 'cast', 'espanol', 'español', 'esp',
    'subtitulado', 'subtitulada', 'subtitulados', 'sub', 'subs', 'subt',
    'dual', 'vose', 'vos', 'vo', 'ingles', 'inglés', 'english', 'eng', 'ing',
    'audio'
  ];

  function detectarCalidad(texto) {
    for (var i = 0; i < CALIDADES.length; i++) {
      if (CALIDADES[i].patron.test(texto)) return CALIDADES[i].nombre;
    }
    return '';
  }

  function detectarIdioma(texto) {
    // Gana el idioma que aparece primero en el título.
    var mejor = null;
    for (var i = 0; i < IDIOMAS.length; i++) {
      var m = IDIOMAS[i].patron.exec(texto);
      if (m && IDIOMAS[i].nombre) {
        if (!mejor || m.index < mejor.indice) {
          mejor = { indice: m.index, nombre: IDIOMAS[i].nombre };
        }
      }
    }
    return mejor ? mejor.nombre : '';
  }

  /* ------------------------------------------------------------------ */
  /* Detección de serie / temporada / episodio                           */
  /* ------------------------------------------------------------------ */

  // Cada patrón devuelve temporada/episodio; episodio puede ser null
  // cuando el título solo dice la temporada (se numera al agrupar).
  var PATRONES_EPISODIO = [
    // S01E02, S1E2, S01 E02, S01.E02, S01EP02, S01 Capitulo 2
    { regex: /\bS(\d{1,2})[\s._-]?(?:EPISODIO|CAPITULO|CAPÍTULO|CAP|EP|E)\s*\.?\s*(\d{1,3})\b/i },
    // Temporada 1 Episodio 2 / Temporada 1 - Capítulo 2 / Temp 1 Ep 2 /
    // Season 1 Episode 2 / T1 Cap 2
    { regex: /\b(?:temporada|temp|season|t)\s*\.?\s*(\d{1,2})\s*[-–—·:|]?\s*(?:episodio|episode|capitulo|capítulo|cap|ep|e|c)\s*\.?\s*(\d{1,3})\b/i },
    // Episodio 2 de la Temporada 1 / Capítulo 2 Temporada 1
    { regex: /\b(?:episodio|episode|capitulo|capítulo|cap|ep)\s*\.?\s*(\d{1,3})\s+(?:de\s+(?:la\s+)?)?(?:temporada|temp|season)\s*\.?\s*(\d{1,2})\b/i,
      episodioPrimero: true },
    // T1 E2 / T01E02 / T1 C2
    { regex: /\bT(\d{1,2})[\s._-]?(?:EP|E|C)(\d{1,3})\b/i },
    // 1x02 (sin comerse resoluciones tipo 1920x1080 ni títulos
    // como «4x4»: exige un título con letras antes del patrón)
    { regex: /\b(\d{1,2})x(\d{1,3})\b/i, exigeTituloAntes: true },
    // Solo episodio, temporada 1 por defecto:
    // Nombre Capitulo 5 / Nombre Episodio 5 / Nombre Cap. 05 / Nombre EP05
    { regex: /\b(?:episodio|episode|capitulo|capítulo|cap|ep)\s*\.?\s*(\d{1,3})\b/i,
      soloEpisodio: true },
    // Nombre E05 (con título antes; no confundir con una letra suelta)
    { regex: /\bE(\d{1,3})\b/i, soloEpisodio: true, exigeTituloAntes: true },
    // Solo temporada: Nombre Temporada 1 / Nombre Season 2.
    // El episodio se numera al agrupar según el orden de la lista.
    { regex: /\b(?:temporada|temp|season)\s*\.?\s*(\d{1,2})\b/i,
      soloTemporada: true }
  ];

  function detectarEpisodio(texto) {
    for (var i = 0; i < PATRONES_EPISODIO.length; i++) {
      var patron = PATRONES_EPISODIO[i];
      var m = patron.regex.exec(texto);
      if (!m) continue;
      if (patron.exigeTituloAntes &&
          !/[a-záéíóúñ]/i.test(texto.slice(0, m.index))) continue;
      if (patron.soloEpisodio) {
        return {
          temporada: 1,
          episodio: parseInt(m[1], 10),
          indice: m.index,
          largo: m[0].length
        };
      }
      if (patron.soloTemporada) {
        return {
          temporada: parseInt(m[1], 10),
          episodio: null,
          indice: m.index,
          largo: m[0].length
        };
      }
      if (patron.episodioPrimero) {
        return {
          temporada: parseInt(m[2], 10),
          episodio: parseInt(m[1], 10),
          indice: m.index,
          largo: m[0].length
        };
      }
      return {
        temporada: parseInt(m[1], 10),
        episodio: parseInt(m[2], 10),
        indice: m.index,
        largo: m[0].length
      };
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Limpieza de título                                                  */
  /* ------------------------------------------------------------------ */

  // Una sola regex precompilada con todas las palabras de ruido.
  // Antes se construían ~50 regex por título: con 20.000 entradas eso
  // solo ya tardaba segundos y en el celular parecía un crash.
  var RE_RUIDO_TITULO = (function () {
    var palabras = RUIDO_CALIDAD.concat(RUIDO_IDIOMA)
      .filter(function (p, i, todas) { return todas.indexOf(p) === i; })
      .sort(function (a, b) { return b.length - a.length; })
      .map(function (palabra) {
        return palabra.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
      });
    return new RegExp(
      '[\\s._\\-|·:;,' + '"' + "'(\\[](" + palabras.join('|') +
      ')(?=[\\s._\\-|·:;,' + '"' + "')\\]]|$)", 'gi');
  })();

  function quitarPalabras(texto) {
    RE_RUIDO_TITULO.lastIndex = 0;
    return (' ' + texto + ' ').replace(RE_RUIDO_TITULO, ' ');
  }

  /*
   * Analiza un título sucio de la lista y devuelve:
   * { titulo, anio, calidad, idioma, esSerie, temporada, episodio, tituloEpisodio }
   */
  function analizarTitulo(tituloOriginal) {
    var texto = String(tituloOriginal || '').slice(0, 1000).trim();
    // Puntos y guiones bajos separan palabras en listas sucias.
    texto = texto.replace(/[._]+/g, ' ');

    var calidad = detectarCalidad(texto);
    var idioma = detectarIdioma(texto);

    // Año entre paréntesis/corchetes en cualquier parte: (2019) [2019]
    var anio = null;
    var mAnioParentesis = texto.match(/[\(\[]\s*((?:19|20)\d{2})\s*[\)\]]/);
    if (mAnioParentesis) {
      anio = parseInt(mAnioParentesis[1], 10);
      texto = texto.replace(mAnioParentesis[0], ' ');
    }

    // v27: fuera el número raro de catálogo del comienzo, para
    // que el nombre limpio encuentre su logo en TMDb.
    var sinNumero = quitarNumeroCatalogo(texto, anio);
    texto = sinNumero.titulo;
    if (!anio && sinNumero.anioPrefix) anio = sinNumero.anioPrefix;

    // Serie: el título es lo que va antes del patrón de episodio.
    var ep = detectarEpisodio(texto);
    var tituloEpisodio = '';
    var parteTitulo = texto;
    if (ep) {
      parteTitulo = texto.slice(0, ep.indice);
      var resto = texto.slice(ep.indice + ep.largo);
      tituloEpisodio = limpiarTexto(resto);
      // El título del episodio no debe quedarse con calidad/idioma/año.
      if (tituloEpisodio && claveTitulo(tituloEpisodio).length < 2) tituloEpisodio = '';
    }

    // Año suelto al final del título. Primero se limpia calidad/idioma,
    // porque en listas sucias el año suele ir antes: "Duna 2021 720p Latino".
    // Se limita a 1900-2039 para no comerse títulos como "Blade Runner 2049".
    var titulo = limpiarTexto(parteTitulo);
    var mAnioFinal = titulo.match(/\b((?:19\d{2}|20[0-3]\d))\s*$/);
    if (mAnioFinal && titulo.slice(0, mAnioFinal.index).trim()) {
      if (!anio) anio = parseInt(mAnioFinal[1], 10);
      if (parseInt(mAnioFinal[1], 10) === anio) {
        titulo = titulo.slice(0, mAnioFinal.index).trim();
      }
    }
    if (!titulo) titulo = limpiarTexto(texto) || 'Sin título';

    return {
      titulo: titulo,
      anio: anio,
      calidad: calidad,
      idioma: idioma,
      esSerie: !!ep,
      temporada: ep ? ep.temporada : null,
      episodio: ep ? ep.episodio : null,
      tituloEpisodio: tituloEpisodio
    };
  }

  // Quita corchetes, calidad, idioma y signos sobrantes; deja el título limpio.
  function limpiarTexto(texto) {
    var t = String(texto || '');
    // Contenido entre corchetes/llaves suele ser etiqueta: [1080p] {Latino}
    t = t.replace(/\[[^\]]*\]/g, ' ');
    t = t.replace(/\{[^}]*\}/g, ' ');
    // Paréntesis: si adentro hay calidad/idioma/año, se va; si no, se conserva el texto.
    t = t.replace(/\(([^)]*)\)/g, function (todo, adentro) {
      if (detectarCalidad(adentro) || detectarIdioma(adentro) ||
          /^\s*(?:19|20)\d{2}\s*$/.test(adentro)) {
        return ' ';
      }
      return ' ' + adentro + ' ';
    });
    // Prefijos tipo "Película:" / "Serie -" / "Movie |" / "Series de TV -"
    t = t.replace(/^\s*(pel[ií]culas?|movies?|films?|series?(?:\s+de\s+tv)?|tv\s+shows?)\s*[:|\-–—]\s*/i, '');
    t = quitarPalabras(t);
    // Signos separadores sobrantes al inicio/final y espacios repetidos.
    t = t.replace(/\s+/g, ' ');
    t = t.replace(/^[\s\-–—|·:;,]+/, '').replace(/[\s\-–—|·:;,]+$/, '');
    return t.trim();
  }

  /* ------------------------------------------------------------------ */
  /* Tipo por grupo, atributo o link                                     */
  /* ------------------------------------------------------------------ */

  // Muchas listas no traen S01E02 en el título: la pista está en el
  // group-title ("SERIES | NETFLIX"), en un atributo type/tvg-type o
  // en la ruta del link estilo Xtream (/series/... contra /movie/...).
  // Devuelve 'serie', 'pelicula' o null si no hay pista clara. Un grupo
  // mixto ("Películas y Series") no decide: manda el título.
  // Tipo EXPLÍCITO de la lista (atributo type/tvg-type): manda sobre
  // la ruta del link (/series/), el grupo y hasta el patrón 1x02
  // del título. Sin atributo claro devuelve null.
  function detectarTipoExplicito(tipoLista) {
    var atributo = claveTitulo(tipoLista);
    if (/\b(series?|tv|shows?|telenovelas?)\b/.test(atributo)) return 'serie';
    if (/\b(peliculas?|movies?|films?|cine)\b/.test(atributo)) return 'pelicula';
    return null;
  }

  function detectarTipoPorPistas(grupo, link, tipoLista) {
    var explicito = detectarTipoExplicito(tipoLista);
    if (explicito) return explicito;

    var ruta = '';
    try { ruta = new URL(link || '').pathname; } catch (e) { ruta = String(link || ''); }
    try { ruta = decodeURIComponent(ruta); } catch (e) { /* ruta tal cual */ }
    var segmentos = claveTitulo(ruta).split(' ');
    if (segmentos.some(function (s) {
      return ['series', 'serie', 'tvshows', 'shows'].indexOf(s) !== -1;
    })) return 'serie';
    if (segmentos.some(function (s) {
      return ['movie', 'movies', 'peliculas', 'pelicula'].indexOf(s) !== -1;
    })) return 'pelicula';

    var g = ' ' + claveTitulo(grupo) + ' ';
    var diceSerie = /\b(series?|tv shows?|shows?|telenovelas?|novelas?|temporadas?|episodios?|capitulos?)\b/.test(g) ||
      (/\btv\b/.test(g) && !/\b(canales|live|en vivo)\b/.test(g));
    var dicePelicula = /\b(peliculas?|movies?|films?|cine)\b/.test(g);
    if (diceSerie && !dicePelicula) return 'serie';
    if (dicePelicula && !diceSerie) return 'pelicula';
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Categoría desde group-title                                         */
  /* ------------------------------------------------------------------ */

  var cacheCategorias = new Map();
  function limpiarCategoria(grupo, tipo) {
    var claveCache = tipo + '|' + String(grupo || '').slice(0, 300);
    if (cacheCategorias.has(claveCache)) return cacheCategorias.get(claveCache);
    var resultado = limpiarCategoriaSinCache(grupo, tipo);
    if (cacheCategorias.size > 5000) cacheCategorias.clear();
    cacheCategorias.set(claveCache, resultado);
    return resultado;
  }

  function limpiarCategoriaSinCache(grupo, tipo) {
    var g = String(grupo || '').slice(0, 300).trim();
    if (g) {
      // "Peliculas | Accion" -> "Accion"; "VOD - Series - Drama" -> "Drama"
      var partes = g.split(/\s*[|]\s*|\s+[-–—]\s+/).map(function (p) { return p.trim(); })
        .filter(Boolean);
      var genericas = ['peliculas', 'películas', 'pelicula', 'movies', 'movie',
        'series', 'serie', 'vod', 'cine', 'tv', 'canales', 'live'];
      while (partes.length > 1 && genericas.indexOf(claveTitulo(partes[0])) !== -1) {
        partes.shift();
      }
      g = partes.join(' · ');
      // "SERIES NETFLIX" / "Netflix Series" no es un género: queda la
      // categoría por defecto del tipo. Igual con películas.
      var sinTipo = g
        .replace(/^\s*(series?|pel[ií]culas?|movies?|tv\s+shows?)\b[\s|·\-–—:]*/i, '')
        .replace(/[\s|·\-–—:]*(series?|pel[ií]culas?|movies?|tv\s+shows?)\s*$/i, '')
        .trim();
      var plataformas = ['netflix', 'disney', 'disney+', 'hbo', 'hbo max', 'max',
        'prime video', 'amazon prime', 'apple tv', 'apple tv+', 'paramount',
        'paramount+', 'peacock', 'hulu', 'star+', 'vod'];
      if (!sinTipo || plataformas.indexOf(claveTitulo(sinTipo)) !== -1) {
        if (sinTipo !== g) g = '';
      } else {
        g = sinTipo;
      }
      if (genericas.indexOf(claveTitulo(g)) !== -1) g = '';
    }
    if (!g) g = tipo === 'serie' ? 'Series' : 'Películas';
    return g;
  }

  /* ------------------------------------------------------------------ */
  /* Parseo M3U                                                          */
  /* ------------------------------------------------------------------ */

  var regexAtributos = {};
  function leerAtributo(linea, nombre) {
    if (!regexAtributos[nombre]) {
      regexAtributos[nombre] = [
        new RegExp(nombre + '\\s*=\\s*"([^"]*)"', 'i'),
        new RegExp(nombre + "\\s*=\\s*'([^']*)'", 'i')
      ];
    }
    var m = linea.match(regexAtributos[nombre][0]) ||
      linea.match(regexAtributos[nombre][1]);
    return m ? m[1].trim() : '';
  }

  function tituloDesdeLink(link) {
    try {
      var ruta = decodeURIComponent(new URL(link).pathname);
      var archivo = ruta.split('/').filter(Boolean).pop() || '';
      archivo = archivo.replace(/\.[a-z0-9]{2,4}$/i, '');
      return archivo.replace(/[._-]+/g, ' ').trim().slice(0, 300);
    } catch (e) {
      return '';
    }
  }

  // Parser incremental: permite leer la lista por tandas de líneas
  // cediendo el hilo entre tanda y tanda.
  function crearParserM3U() {
    var entradas = [];
    var pendiente = null;
    return {
      entradas: entradas,
      agregarLinea: function (lineaCruda) {
        var linea = String(lineaCruda || '').trim();
        if (!linea) return;
        if (/^#EXTINF/i.test(linea)) {
          var enComillas = false;
          var indiceComa = -1;
          for (var j = 0; j < linea.length; j++) {
            if (linea[j] === '"') enComillas = !enComillas;
            if (linea[j] === ',' && !enComillas) { indiceComa = j; break; }
          }
          var titulo = indiceComa >= 0 ? linea.slice(indiceComa + 1).trim() : '';
          if (!titulo) titulo = leerAtributo(linea, 'tvg-name');
          pendiente = {
            tituloOriginal: titulo.slice(0, 1000),
            logo: leerAtributo(linea, 'tvg-logo').slice(0, 4000),
            grupo: leerAtributo(linea, 'group-title').slice(0, 300),
            tipoLista: (leerAtributo(linea, 'tvg-type') ||
              leerAtributo(linea, 'content-type') ||
              leerAtributo(linea, 'media-type') ||
              leerAtributo(linea, 'type')).slice(0, 100)
          };
          return;
        }
        if (linea.charAt(0) === '#') return; // #EXTM3U, #EXTVLCOPT, etc.
        var entrada = pendiente || { tituloOriginal: '', logo: '', grupo: '' };
        entrada.link = linea;
        if (!entrada.tituloOriginal) entrada.tituloOriginal = tituloDesdeLink(linea);
        if (entrada.tituloOriginal || entrada.link) entradas.push(entrada);
        pendiente = null;
      }
    };
  }

  /*
   * parsearM3U(texto) -> [{ tituloOriginal, link, logo, grupo }]
   * Acepta .m3u, .m3u8 y .m3u8.cac: la extensión no importa.
   */
  function parsearM3U(texto) {
    var parser = crearParserM3U();
    var lineas = String(texto || '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    for (var i = 0; i < lineas.length; i++) parser.agregarLinea(lineas[i]);
    return parser.entradas;
  }

  // Igual que parsearM3U, pero por tandas con progreso y cediendo el hilo.
  // progreso(fase, hechas, total) con fase 'leyendo'.
  function parsearM3UEnTandas(texto, progreso) {
    var parser = crearParserM3U();
    var lineas = String(texto || '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    var total = lineas.length;
    var indice = 0;
    var TAMANDA = 4000;
    function paso() {
      var fin = Math.min(indice + TAMANDA, total);
      for (; indice < fin; indice++) parser.agregarLinea(lineas[indice]);
      avisarProgreso(progreso, 'leyendo', indice, total);
      if (indice < total) return cederHilo().then(paso);
      lineas = null; // soltar la memoria de las líneas cuanto antes
      return parser.entradas;
    }
    return Promise.resolve().then(paso);
  }

  // ¿El texto parece una lista M3U (y no una página HTML)?
  function pareceListaM3U(texto) {
    var t = String(texto || '');
    return /#EXTINF/i.test(t) || /^\s*#EXTM3U/i.test(t);
  }

  // Un manifiesto HLS de UNA película (pedacitos .ts) no es una lista:
  // sin este aviso entraban miles de segmentos como fichas falsas.
  function esManifiestoHLS(texto) {
    var muestra = String(texto || '').slice(0, 500000);
    // Una lista de verdad trae títulos/atributos; un manifiesto HLS solo
    // trae cabeceras EXT-X y segmentos (#EXTINF:10, sin título).
    if (/group-title|tvg-/i.test(muestra)) return false;
    if (/#EXTINF:-1/i.test(muestra)) return false;
    return /#EXT-X-(TARGETDURATION|MEDIA-SEQUENCE|STREAM-INF|PLAYLIST-TYPE)/i.test(muestra);
  }

  // Archivo binario/encriptado subido por error: muchos caracteres raros.
  function pareceBinario(texto) {
    var muestra = String(texto || '').slice(0, 20000);
    if (!muestra) return false;
    var raros = 0;
    for (var i = 0; i < muestra.length; i++) {
      var codigo = muestra.charCodeAt(i);
      if (codigo === 0 || codigo === 0xFFFD) raros++;
    }
    return raros > muestra.length * 0.02;
  }

  /* ------------------------------------------------------------------ */
  /* Agrupación                                                          */
  /* ------------------------------------------------------------------ */

  function nuevaFicha(tipo, titulo, anio, categoria, logo) {
    return {
      id: hashId(tipo, titulo, anio),
      tipo: tipo,
      titulo: titulo,
      anio: anio || null,
      portada: logo || '',
      fondo: '',
      logo: '',
      trailer: '',
      sinopsis: '',
      generos: [],
      categoria: categoria,
      tmdb_id: null,
      destacada: false,
      _destacadaManual: false,
      _ordenDestacadaManual: null,
      tendencia: null,
      versiones: [],
      temporadas: []
    };
  }

  function nuevaVersion(analisis, link, origen) {
    var version = {
      etiqueta: '', // se completa al final (calidad/idioma o Versión N)
      link: link,
      calidad: analisis.calidad || '',
      idioma: analisis.idioma || ''
    };
    if (origen) version.origen = origen;
    return version;
  }

  function agregarVersion(lista, version) {
    for (var i = 0; i < lista.length; i++) {
      if (lista[i].link === version.link) return false; // mismo link: no duplicar
    }
    lista.push(version);
    return true;
  }

  // Índices por ficha para no recorrer versiones/episodios en cada entrada.
  // Viven solo durante una agrupación/fusión (WeakMap local), así nunca
  // quedan viejos si después el editor borra versiones.
  function numeroEntero(valor, defecto) {
    var n = parseInt(valor, 10);
    return isFinite(n) && n > 0 ? n : (defecto || 1);
  }

  // Junta temporadas/episodios duplicados (mismo número, aunque uno
  // venga como texto «1» y otro como 1) sin perder versiones:
  // antes el índice pisaba la primera temporada y sus episodios
  // quedaban duplicados o fuera al publicar.
  function consolidarTemporadas(ficha) {
    var porTemporada = new Map();
    (ficha.temporadas || []).forEach(function (temporada) {
      var nT = numeroEntero(temporada && temporada.numero, 1);
      var destinoT = porTemporada.get(nT);
      if (!destinoT) {
        destinoT = { numero: nT, episodios: [], _porEpisodio: new Map() };
        porTemporada.set(nT, destinoT);
      }
      ((temporada && temporada.episodios) || []).forEach(function (episodio) {
        var nE = numeroEntero(episodio && episodio.numero, 1);
        var destinoE = destinoT._porEpisodio.get(nE);
        if (!destinoE) {
          destinoE = {
            numero: nE,
            titulo: (episodio && episodio.titulo) || ('Episodio ' + nE),
            versiones: [], _links: new Set()
          };
          destinoT._porEpisodio.set(nE, destinoE);
          destinoT.episodios.push(destinoE);
        }
        if ((!destinoE.titulo || /^Episodio \d+$/.test(destinoE.titulo)) &&
            episodio && episodio.titulo &&
            !/^Episodio \d+$/.test(episodio.titulo)) {
          destinoE.titulo = episodio.titulo;
        }
        ((episodio && episodio.versiones) || []).forEach(function (v) {
          if (v && v.link && !destinoE._links.has(v.link)) {
            destinoE._links.add(v.link);
            destinoE.versiones.push(v);
          }
        });
      });
    });
    ficha.temporadas = Array.from(porTemporada.values())
      .sort(function (a, b) { return a.numero - b.numero; })
      .map(function (t) {
        t.episodios.sort(function (a, b) { return a.numero - b.numero; });
        t.episodios.forEach(function (e) { delete e._links; });
        delete t._porEpisodio;
        return t;
      });
    return ficha;
  }

  function crearIndices() {
    var porFicha = new WeakMap();
    function indiceDe(ficha) {
      var indice = porFicha.get(ficha);
      if (!indice) {
        indice = {
          linksPelicula: new Set((ficha.versiones || []).map(function (v) { return v.link; })),
          temporadas: new Map()
        };
        (ficha.temporadas || []).forEach(function (temporada) {
          var episodios = new Map();
          (temporada.episodios || []).forEach(function (episodio) {
            episodios.set(numeroEntero(episodio.numero, 1), {
              episodio: episodio,
              links: new Set((episodio.versiones || []).map(function (v) { return v.link; }))
            });
          });
          indice.temporadas.set(numeroEntero(temporada.numero, 1), { temporada: temporada, episodios: episodios });
        });
        porFicha.set(ficha, indice);
      }
      return indice;
    }
    return {
      agregarVersionPelicula: function (ficha, version) {
        var indice = indiceDe(ficha);
        if (indice.linksPelicula.has(version.link)) return false;
        indice.linksPelicula.add(version.link);
        ficha.versiones.push(version);
        return true;
      },
      reiniciar: function (ficha) { porFicha.delete(ficha); },
      obtenerEpisodio: function (ficha, nTemporada, nEpisodio, tituloEpisodio) {
        nTemporada = numeroEntero(nTemporada, 1);
        nEpisodio = numeroEntero(nEpisodio, 1);
        var indice = indiceDe(ficha);
        var entradaTemporada = indice.temporadas.get(nTemporada);
        if (!entradaTemporada) {
          var temporada = { numero: nTemporada, episodios: [] };
          ficha.temporadas.push(temporada);
          entradaTemporada = { temporada: temporada, episodios: new Map() };
          indice.temporadas.set(nTemporada, entradaTemporada);
        }
        var entradaEpisodio = entradaTemporada.episodios.get(nEpisodio);
        if (!entradaEpisodio) {
          var episodio = {
            numero: nEpisodio,
            titulo: tituloEpisodio || ('Episodio ' + nEpisodio),
            versiones: []
          };
          entradaTemporada.temporada.episodios.push(episodio);
          entradaEpisodio = { episodio: episodio, links: new Set() };
          entradaTemporada.episodios.set(nEpisodio, entradaEpisodio);
        }
        return entradaEpisodio;
      },
      agregarVersionEpisodio: function (entradaEpisodio, version) {
        if (entradaEpisodio.links.has(version.link)) return false;
        entradaEpisodio.links.add(version.link);
        entradaEpisodio.episodio.versiones.push(version);
        return true;
      }
    };
  }

  // Etiquetas finales: "1080p · Latino", o servidor, o "Versión N".
  function etiquetarVersiones(versiones) {
    var conteoServidor = {};
    versiones.forEach(function (v, indice) {
      var partes = [];
      if (v.calidad) partes.push(v.calidad);
      if (v.idioma) partes.push(v.idioma);
      if (partes.length) {
        v.etiqueta = partes.join(' · ');
      } else {
        var servidor = hostnameDe(v.link);
        if (servidor) {
          conteoServidor[servidor] = (conteoServidor[servidor] || 0) + 1;
          v.etiqueta = conteoServidor[servidor] > 1
            ? servidor + ' ' + conteoServidor[servidor]
            : servidor;
        } else {
          v.etiqueta = 'Versión ' + (indice + 1);
        }
      }
    });
  }

  function ordenarYEtiquetarFicha(ficha) {
    consolidarTemporadas(ficha);
    etiquetarVersiones(ficha.versiones || []);
    (ficha.temporadas || []).sort(function (x, y) { return x.numero - y.numero; });
    (ficha.temporadas || []).forEach(function (temporada) {
      temporada.episodios.sort(function (x, y) { return x.numero - y.numero; });
      temporada.episodios.forEach(function (episodio) {
        etiquetarVersiones(episodio.versiones);
      });
    });
  }

  function ordenarFichasPorTitulo(fichas) {
    // Clave calculada una vez por ficha, no en cada comparación del sort.
    var decoradas = fichas.map(function (ficha) {
      return { clave: claveTitulo(ficha.titulo), ficha: ficha };
    });
    decoradas.sort(function (x, y) { return x.clave.localeCompare(y.clave); });
    return decoradas.map(function (d) { return d.ficha; });
  }

  /*
   * Trabajo de agrupación por fases, para poder hacerlo por tandas:
   * analizar -> preparar índice de años -> insertar -> terminar.
   * - Misma película + año = 1 ficha con N versiones.
   * - Un duplicado sin año se une a la ficha con año si el título
   *   normalizado coincide con una sola ficha (si hay dos años distintos
   *   con el mismo título, el sin-año queda como ficha aparte).
   * - Series agrupadas por temporada y episodio.
   */
  function crearTrabajoAgrupacion(opciones) {
    opciones = opciones || {};
    var origen = opciones.origen || '';
    var analizados = [];
    var aniosPorTitulo = new Map(); // tipo|clave -> Set de años
    var fichasPorClave = new Map();
    var fichas = [];
    var indices = crearIndices();

    function obtenerFicha(tipo, titulo, clave, anio, categoria, logo, explicito) {
      // Película: mismo nombre y distinto año = fichas separadas.
      // Serie: las temporadas pueden traer años distintos y es la
      // misma serie; no se parte por año (queda el año más viejo).
      var claveFicha = tipo === 'serie'
        ? tipo + '|' + clave
        : tipo + '|' + clave + '|' + (anio || '');
      var ficha = fichasPorClave.get(claveFicha);
      if (!ficha) {
        ficha = nuevaFicha(tipo, titulo, anio, categoria, logo);
        fichasPorClave.set(claveFicha, ficha);
        fichas.push(ficha);
      }
      if (anio && (!ficha.anio || anio < ficha.anio)) ficha.anio = anio;
      if (explicito) ficha._tipoExplicito = true;
      if (!ficha.portada && logo) ficha.portada = logo;
      return ficha;
    }

    return {
      analizar: function (entradas) {
        (entradas || []).forEach(function (entrada) {
          if (!entrada.link) return;
          var analisis = analizarTitulo(entrada.tituloOriginal);
          var explicito = detectarTipoExplicito(entrada.tipoLista);
          var pista = detectarTipoPorPistas(
            entrada.grupo, entrada.link, entrada.tipoLista);
          // El tipo EXPLÍCITO manda sobre todo (ruta /series/,
          // grupo y patrón 1x02). Sin explícito, el patrón de
          // episodio manda; si no hay, la pista. Sin pista: película.
          var tipo = explicito || (analisis.esSerie ? 'serie' : (pista || 'pelicula'));
          analizados.push({
            entrada: entrada,
            analisis: analisis,
            tipo: tipo,
            explicito: !!explicito,
            seriePorPista: tipo === 'serie' && !analisis.esSerie,
            clave: claveTitulo(analisis.titulo)
          });
        });
      },
      preparar: function () {
        // Series detectadas solo por grupo/link, sin S01E02 en el
        // título: hay que sacar temporada/episodio de lo que haya.
        // 1) "Nombre - El regreso": en un grupo de series el
        //    prefijo es la serie y el sufijo el episodio, aunque
        //    venga una sola entrada así.
        analizados.forEach(function (item) {
          if (!item.seriePorPista) return;
          var partes = item.analisis.titulo.split(/\s+[-–—]\s+|\s*:\s+/);
          if (partes.length > 1 && partes[0].trim() && partes[1].trim()) {
            var sufijo = partes.slice(1).join(' - ').trim();
            // «Nombre - 02»: el sufijo numérico ES el episodio,
            // no depende del orden en que venga la lista.
            var mSufijo = sufijo.match(/^(?:episodio|capitulo|cap|ep|e)?\s*\.?\s*(\d{1,3})$/i);
            if (mSufijo) item.analisis.episodio = parseInt(mSufijo[1], 10);
            item.analisis.tituloEpisodio = sufijo;
            item.analisis.titulo = partes[0].trim();
            item.clave = claveTitulo(item.analisis.titulo);
          }
        });

        // 2) Número final = episodio ("Nombre 01", "Nombre - 02") y
        //    numeración secuencial para lo que quede sin episodio.
        //    Entradas idénticas en título se tratan como versiones
        //    del mismo episodio, no como episodios distintos.
        var contadores = new Map();
        var episodioPorTituloExacto = new Map();
        analizados.forEach(function (item) {
          var a = item.analisis;
          if (item.tipo !== 'serie') return;
          if (!a.temporada) a.temporada = 1;
          if (item.seriePorPista && !a.episodio) {
            var mNumero = a.titulo.match(/^(.*?)[\s\-–—]*(\d{1,3})\s*$/);
            if (mNumero && mNumero[1].trim() &&
                parseInt(mNumero[2], 10) > 0) {
              a.episodio = parseInt(mNumero[2], 10);
              if (!a.tituloEpisodio) a.tituloEpisodio = 'Episodio ' + a.episodio;
              a.titulo = mNumero[1].replace(/[\s\-–—]+$/, '').trim();
              item.clave = claveTitulo(a.titulo);
            }
          }
          if (!a.episodio) {
            var claveExacta = item.clave + '|' + a.temporada + '|' +
              claveTitulo(a.tituloEpisodio || a.titulo);
            if (episodioPorTituloExacto.has(claveExacta)) {
              a.episodio = episodioPorTituloExacto.get(claveExacta);
            } else {
              var claveContador = item.clave + '|' + a.temporada;
              var siguiente = (contadores.get(claveContador) || 0) + 1;
              contadores.set(claveContador, siguiente);
              a.episodio = siguiente;
              episodioPorTituloExacto.set(claveExacta, siguiente);
            }
          } else {
            var claveContador2 = item.clave + '|' + a.temporada;
            contadores.set(claveContador2,
              Math.max(contadores.get(claveContador2) || 0, a.episodio));
          }
        });

        analizados.forEach(function (item) {
          if (!item.analisis.anio) return;
          var k = item.tipo + '|' + item.clave;
          var anios = aniosPorTitulo.get(k);
          if (!anios) { anios = new Set(); aniosPorTitulo.set(k, anios); }
          anios.add(item.analisis.anio);
        });
      },
      totalAnalizados: function () { return analizados.length; },
      insertar: function (desde, hasta) {
        for (var i = desde; i < hasta && i < analizados.length; i++) {
          var item = analizados[i];
          var entrada = item.entrada;
          var a = item.analisis;
          var anio = a.anio;
          if (!anio && item.tipo !== 'serie') {
            var anios = aniosPorTitulo.get(item.tipo + '|' + item.clave);
            if (anios && anios.size === 1) anio = anios.values().next().value;
          }
          var categoria = limpiarCategoria(entrada.grupo, item.tipo);
          var ficha = obtenerFicha(item.tipo, a.titulo, item.clave, anio, categoria, entrada.logo, item.explicito);
          var version = nuevaVersion(a, entrada.link, origen);
          if (item.tipo === 'pelicula') {
            indices.agregarVersionPelicula(ficha, version);
          } else {
            var entradaEpisodio = indices.obtenerEpisodio(
              ficha, a.temporada, a.episodio, a.tituloEpisodio);
            var episodio = entradaEpisodio.episodio;
            if ((!episodio.titulo || /^Episodio \d+$/.test(episodio.titulo)) && a.tituloEpisodio) {
              episodio.titulo = a.tituloEpisodio;
            }
            indices.agregarVersionEpisodio(entradaEpisodio, version);
          }
        }
      },
      terminar: function () {
        fichas.forEach(ordenarYEtiquetarFicha);
        analizados = [];
        return ordenarFichasPorTitulo(fichas);
      },
      fichas: function () { return fichas; }
    };
  }

  function agrupar(entradas, opciones) {
    var trabajo = crearTrabajoAgrupacion(opciones);
    trabajo.analizar(entradas);
    trabajo.preparar();
    trabajo.insertar(0, trabajo.totalAnalizados());
    return trabajo.terminar();
  }

  // Igual que agrupar, pero por tandas con progreso y cediendo el hilo.
  // progreso(fase, hechas, total): fases 'agrupando' y 'ordenando'.
  function agruparEnTandas(entradas, opciones, progreso) {
    var trabajo = crearTrabajoAgrupacion(opciones);
    var lista = entradas || [];
    var total = lista.length;
    var indice = 0;
    var TAMANDA = 1000;
    function analizarPaso() {
      var fin = Math.min(indice + TAMANDA, total);
      trabajo.analizar(lista.slice(indice, fin));
      indice = fin;
      avisarProgreso(progreso, 'agrupando', indice, total);
      if (indice < total) return cederHilo().then(analizarPaso);
      trabajo.preparar();
      indice = 0;
      return cederHilo().then(insertarPaso);
    }
    function insertarPaso() {
      var totalAnalizados = trabajo.totalAnalizados();
      var fin = Math.min(indice + TAMANDA, totalAnalizados);
      trabajo.insertar(indice, fin);
      indice = fin;
      avisarProgreso(progreso, 'agrupando', total + indice, total + totalAnalizados);
      if (indice < totalAnalizados) return cederHilo().then(insertarPaso);
      avisarProgreso(progreso, 'ordenando', 1, 1);
      return cederHilo().then(function () { return trabajo.terminar(); });
    }
    return Promise.resolve().then(analizarPaso);
  }

  /* ------------------------------------------------------------------ */
  /* Fusionar fichas nuevas sobre las existentes (segunda lista, etc.)   */
  /* ------------------------------------------------------------------ */

  /*
   * Trabajo de fusión con índice por título normalizado.
   * Antes cada ficha nueva recorría TODO el catálogo recalculando
   * claveTitulo de cada ficha: con 6.100 fichas eran ~18 millones de
   * comparaciones (14 segundos en PC, crash en el celular).
   * Conserva los datos ya corregidos (portada TMDb, sinopsis, destacada)
   * y solo suma versiones/episodios que no estén.
   *
   * El índice ya NO separa por tipo: si una serie quedó mal guardada
   * como película (o al revés), al reimportar la misma lista la ficha
   * nueva coincide con la guardada y la corrige de tipo, conservando
   * portada/fondo/logo/tráiler y destacada. Si Erick corrigió el tipo
   * a mano en el editor (_tipoManual), esa corrección manda y no se
   * revierte. También consolida duplicados ya guardados del mismo
   * título (una como película y otra como serie).
   */
  function crearTrabajoFusion(existentes) {
    var resultado = [];
    var indicePorTitulo = new Map(); // clave -> [fichas]
    var indices = crearIndices();
    var listasSucias = new Set(); // listas de versiones por re-etiquetar
    var fichasSucias = new Set(); // fichas por re-ordenar temporadas

    function registrar(ficha) {
      var k = claveTitulo(ficha.titulo);
      var lista = indicePorTitulo.get(k);
      if (!lista) { lista = []; indicePorTitulo.set(k, lista); }
      lista.push(ficha);
    }

    function aniosCompatibles(a, b) {
      return !a || !b || a === b;
    }

    function buscarCoincidencia(nueva, esExistente) {
      var candidatas = (indicePorTitulo.get(claveTitulo(nueva.titulo)) || [])
        .filter(function (f) {
          // Serie con serie: el año puede cambiar por temporada.
          if (f.tipo === 'serie' && nueva.tipo === 'serie') return true;
          return aniosCompatibles(f.anio, nueva.anio);
        });
      if (!candidatas.length) return null;
      // Preferencia: año exacto y mismo tipo; luego año exacto aunque
      // el tipo difiera (ficha mal clasificada); luego tipo igual.
      var ordenadas = candidatas.slice().sort(function (x, y) {
        function puntaje(f) {
          return ((f.anio || null) === (nueva.anio || null) ? 2 : 0) +
            (f.tipo === nueva.tipo ? 1 : 0);
        }
        return puntaje(y) - puntaje(x);
      });
      var mejor = ordenadas[0];
      // Al consolidar lo ya guardado no se juntan fichas de años
      // distintos ni una sin año con otra con año: eso ya estaba
      // separado en el catálogo y puede ser otra película.
      if (esExistente && !(mejor.tipo === 'serie' && nueva.tipo === 'serie')) {
        var ambosAnios = mejor.anio && nueva.anio;
        // Años distintos presentes: son obras distintas.
        if (ambosAnios && mejor.anio !== nueva.anio) return null;
        // Mismo tipo y uno sin año: ya estaba separado, se respeta.
        // Tipo distinto (duplicado película+serie): se consolida.
        if (!ambosAnios && (mejor.anio || null) !== (nueva.anio || null) &&
            mejor.tipo === nueva.tipo) return null;
      }
      // Sin año y con varios años distintos en juego no se adivina:
      // la ficha sin año queda aparte, como en la agrupación.
      var aniosDistintos = new Set(candidatas.map(function (f) { return f.anio || null; }));
      if (!nueva.anio && nueva.tipo !== 'serie' && aniosDistintos.size > 1 &&
          (mejor.anio || null) !== null) return null;
      return mejor;
    }

    // Deja la ficha con la estructura de su tipo: serie lleva
    // temporadas/episodios y versiones []; película al revés.
    // Las versiones sueltas de una serie pasan a T1 E1 y los
    // episodios de una película se aplanan a versiones.
    function normalizarEstructura(ficha) {
      limpiarTituloFicha(ficha); // v27: sin números raros
      ficha.versiones = ficha.versiones || [];
      ficha.temporadas = ficha.temporadas || [];
      consolidarTemporadas(ficha);
      // Consolidar crea objetos nuevos: el índice viejo apuntaría
      // a temporadas huérfanas y los episodios nuevos se perderían.
      indices.reiniciar(ficha);
      if (ficha.tipo === 'serie') {
        if (ficha.versiones.length) {
          var sueltas = ficha.versiones;
          ficha.versiones = [];
          // Índice nuevo: si el viejo ya conocía estos links,
          // re-agregarlos devolvía «duplicado» y se PERDÍAN.
          indices.reiniciar(ficha);
          sueltas.forEach(function (v) {
            var entrada = indices.obtenerEpisodio(ficha, 1, 1, 'Episodio 1');
            indices.agregarVersionEpisodio(entrada, v);
          });
          fichasSucias.add(ficha);
        }
      } else {
        ficha.tipo = 'pelicula';
        if (ficha.temporadas.length) {
          var todas = ficha.versiones.slice();
          ficha.temporadas.forEach(function (t) {
            (t.episodios || []).forEach(function (e) {
              (e.versiones || []).forEach(function (v) { todas.push(v); });
            });
          });
          ficha.temporadas = [];
          ficha.versiones = [];
          indices.reiniciar(ficha); // idem: no perder versiones
          todas.forEach(function (v) {
            indices.agregarVersionPelicula(ficha, v);
          });
          listasSucias.add(ficha.versiones);
        }
      }
    }

    // Una ficha guardada puede traer el tipo mal puesto pero con
    // evidencia clara: temporadas con episodios, o categoría que
    // dice Series. Se corrige salvo corrección manual de tipo.
    function repararFichaGuardada(ficha) {
      // Tipo manual o explícito de la lista: manda, no se repara.
      if (!ficha || ficha._tipoManual || ficha._tipoExplicito) {
        if (ficha) normalizarEstructura(ficha);
        return ficha;
      }
      var tieneEpisodios = (ficha.temporadas || []).some(function (t) {
        return (t.episodios || []).length > 0;
      });
      var categoriaDiceSerie = detectarTipoPorPistas(ficha.categoria, '', '') === 'serie';
      var tituloDiceSerie = detectarEpisodio(
        String(ficha.titulo || '').replace(/[._]+/g, ' '));
      if (ficha.tipo !== 'serie' &&
          (tieneEpisodios || categoriaDiceSerie || tituloDiceSerie)) {
        cambiarTipo(ficha, 'serie');
      }
      normalizarEstructura(ficha);
      return ficha;
    }

    function cambiarTipo(ficha, tipoNuevo) {
      if (ficha.tipo === tipoNuevo) return;
      ficha.tipo = tipoNuevo;
      // El tmdb_id se buscó en el endpoint del tipo anterior
      // (movie contra tv): se suelta para rebuscar en el correcto,
      // conservando portada/fondo/logo/tráiler ya guardados.
      ficha.tmdb_id = null;
      ficha._sinCoincidencia = false;
      ficha._sinLogoTmdb = false;
      ficha._sinTrailerTmdb = false;
      ficha._sinFondoSinTextoTmdb = false;
      var categoriaClave = claveTitulo(ficha.categoria);
      if (!ficha.categoria || categoriaClave === 'series' ||
          categoriaClave === 'peliculas') {
        ficha.categoria = tipoNuevo === 'serie' ? 'Series' : 'Películas';
      }
      normalizarEstructura(ficha);
    }

    var idsUsados = new Set();
    function fusionarUna(nueva, esExistente) {
      repararFichaGuardada(nueva);
      var destino = buscarCoincidencia(nueva, esExistente);
      if (!destino) {
        normalizarEstructura(nueva);
        // ID repetido (importado manipulado o choque): se regenera
        // para que una ficha no tape a la otra en el panel.
        if (!nueva.id || idsUsados.has(nueva.id)) {
          var baseId = hashId(nueva.tipo, nueva.titulo, nueva.anio);
          var candidato = baseId;
          var n = 2;
          while (idsUsados.has(candidato)) candidato = baseId + '-' + (n++);
          nueva.id = candidato;
        }
        idsUsados.add(nueva.id);
        resultado.push(nueva);
        registrar(nueva);
        return;
      }
      if (destino.tipo !== nueva.tipo) {
        if ((destino._tipoManual || destino._tipoExplicito) &&
            !nueva._tipoManual && !nueva._tipoExplicito) {
          // Corrección manual guardada: manda el tipo de destino y
          // lo nuevo se suma en esa estructura.
          normalizarEstructura(destino);
        } else {
          // La clasificación nueva (o manual) corrige la guardada.
          cambiarTipo(destino, nueva.tipo);
          if (nueva._tipoManual) destino._tipoManual = true;
          if (nueva._tipoExplicito) destino._tipoExplicito = true;
        }
      }
      if (nueva.anio && (!destino.anio ||
          (destino.tipo === 'serie' && nueva.anio < destino.anio))) {
        destino.anio = nueva.anio;
      }
      if (nueva._tipoExplicito) destino._tipoExplicito = true;
      // TMDb por defecto; m3u oculto de respaldo.
      if (nueva.portada && !esImagenTMDb(nueva.portada) &&
          !nueva._portadaManual) destino._portadaM3u = nueva.portada;
      if (destino.portada && !esImagenTMDb(destino.portada) &&
          !destino._portadaManual) destino._portadaM3u = destino.portada;
      if (esImagenTMDb(nueva.portada) && !destino._portadaManual) {
        destino.portada = nueva.portada;
      } else if (!destino.portada && nueva.portada) {
        destino.portada = nueva.portada;
        if (nueva._portadaManual) destino._portadaManual = true;
      }
      if (nueva._portadaM3u) destino._portadaM3u = nueva._portadaM3u;
      if (nueva.fondo && !esImagenTMDb(nueva.fondo) &&
          !nueva._fondoManual) destino._fondoM3u = nueva.fondo;
      if (destino.fondo && !esImagenTMDb(destino.fondo) &&
          !destino._fondoManual) destino._fondoM3u = destino.fondo;
      if (esImagenTMDb(nueva.fondo) && !destino._fondoManual) {
        destino.fondo = nueva.fondo;
      } else if (!destino.fondo && nueva.fondo) {
        destino.fondo = nueva.fondo;
        if (nueva._fondoManual) destino._fondoManual = true;
      }
      if (nueva._fondoM3u) destino._fondoM3u = nueva._fondoM3u;
      // v48: fondos separados escogidos a mano (destacada y
      // Más información) mandan al fusionar duplicadas.
      ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
        var manual = '_' + campo + 'Manual';
        var sinTexto = '_' + campo + 'SinTexto';
        if (nueva[manual] && nueva[campo]) {
          destino[campo] = nueva[campo];
          destino[manual] = true;
          destino[sinTexto] = !!nueva[sinTexto];
        } else if (!destino[campo] && nueva[campo]) {
          destino[campo] = nueva[campo];
          if (nueva[manual]) destino[manual] = true;
          destino[sinTexto] = !!nueva[sinTexto];
        }
      });
      // v65: Portada TV al fusionar duplicadas, manual manda.
      if (nueva._portadaTvManual && nueva.portadaTv) {
        destino.portadaTv = nueva.portadaTv;
        destino._portadaTvManual = true;
      } else if (!destino.portadaTv && nueva.portadaTv &&
          !destino._portadaTvManual) {
        destino.portadaTv = nueva.portadaTv;
        if (nueva._portadaTvManual) destino._portadaTvManual = true;
      }
      if (nueva._fondoSinTextoTmdb) destino._fondoSinTextoTmdb = true;
      if (nueva._sinFondoSinTextoTmdb) destino._sinFondoSinTextoTmdb = true;
      if (esImagenTMDb(nueva.logo) && !destino._logoManual) {
        destino.logo = nueva.logo;
      } else if (!destino.logo && nueva.logo) {
        destino.logo = nueva.logo;
        if (nueva._logoManual) destino._logoManual = true;
      }
      // Marcas de ya revisado: no repetir completados al reimportar.
      ['_tmdbRevisado','_tmdbCompletoRevisado','_completarRevisadoEn',
       '_sinCoincidencia','_sinCoincidenciaEn','_sinLogoTmdb',
       '_sinTrailerTmdb'].forEach(function (k) {
        if (nueva[k] && !destino[k]) destino[k] = nueva[k];
      });
      if (!destino.trailer && nueva.trailer) {
        destino.trailer = nueva.trailer;
        if (nueva._trailerManual) destino._trailerManual = true;
      }
      // Sinopsis manual manda: no la pisa una importada/TMDb.
      if (nueva._sinopsisManual && !destino._sinopsisManual) {
        destino.sinopsis = nueva.sinopsis || '';
        destino._sinopsisManual = true;
      } else if (!destino.sinopsis && nueva.sinopsis &&
          !destino._sinopsisManual) {
        destino.sinopsis = nueva.sinopsis;
      }
      if ((!destino.generos || !destino.generos.length) && nueva.generos && nueva.generos.length) {
        destino.generos = nueva.generos.slice();
      }
      if (!destino.tmdb_id && nueva.tmdb_id &&
          destino.tipo === nueva.tipo) destino.tmdb_id = nueva.tmdb_id;
      if (nueva._destacadaManual || nueva.destacadaManual ||
          (nueva.destacada && !nueva.tendencia)) {
        if (!destino._destacadaManual) {
          destino._destacadaManual = true;
          var ordenNueva = ordenDestacadaManualDe(nueva);
          if (ordenNueva != null) {
            destino._ordenDestacadaManual = ordenNueva;
          }
        }
      }
      if (destino.tendencia == null && nueva.tendencia != null) {
        destino.tendencia = nueva.tendencia;
      }
      // Marca vieja sin puesto de tendencia: era destacada manual.
      if (destino.destacada && destino.tendencia == null) {
        destino._destacadaManual = true;
      }
      recalcularDestacada(destino);
      var categoriaDestino = claveTitulo(destino.categoria);
      if (nueva.categoria &&
          (!destino.categoria || categoriaDestino === 'series' ||
           categoriaDestino === 'peliculas')) {
        destino.categoria = nueva.categoria;
      }
      normalizarEstructura(destino);

      // Sumar según el tipo final de destino: si la corrección
      // manual lo dejó película, los episodios se aplanan; si quedó
      // serie, las versiones sueltas van a T1 E1.
      var versionesNuevas = (nueva.versiones || []).slice();
      var episodiosNuevos = [];
      (nueva.temporadas || []).forEach(function (temporadaNueva) {
        (temporadaNueva.episodios || []).forEach(function (episodioNuevo) {
          episodiosNuevos.push({
            temporada: temporadaNueva.numero,
            episodio: episodioNuevo.numero,
            titulo: episodioNuevo.titulo,
            versiones: episodioNuevo.versiones || []
          });
        });
      });
      if (destino.tipo === 'pelicula') {
        episodiosNuevos.forEach(function (ep) {
          ep.versiones.forEach(function (v) { versionesNuevas.push(v); });
        });
        episodiosNuevos = [];
      } else if (versionesNuevas.length) {
        episodiosNuevos.push({
          temporada: 1, episodio: 1, titulo: 'Episodio 1',
          versiones: versionesNuevas
        });
        versionesNuevas = [];
      }

      var sumoAlgo = false;
      versionesNuevas.forEach(function (v) {
        if (indices.agregarVersionPelicula(destino, v)) sumoAlgo = true;
      });
      if (sumoAlgo) listasSucias.add(destino.versiones);

      episodiosNuevos.forEach(function (ep) {
        var entradaEpisodio = indices.obtenerEpisodio(
          destino, ep.temporada, ep.episodio, ep.titulo);
        var episodio = entradaEpisodio.episodio;
        var esNuevo = episodio.versiones.length === 0 &&
          (!episodio.titulo || episodio.titulo === ep.titulo);
        if ((!episodio.titulo || /^Episodio \d+$/.test(episodio.titulo)) &&
            ep.titulo && !/^Episodio \d+$/.test(ep.titulo)) {
          episodio.titulo = ep.titulo;
        }
        var sumo = false;
        ep.versiones.forEach(function (v) {
          if (indices.agregarVersionEpisodio(entradaEpisodio, v)) sumo = true;
        });
        if (sumo && !esNuevo) listasSucias.add(episodio.versiones);
        if (sumo) fichasSucias.add(destino);
      });
    }

    // Consolidar lo ya guardado: duplicados del mismo título (uno
    // como película y otro como serie) quedan en una sola ficha.
    (existentes || []).forEach(function (ficha) { fusionarUna(ficha, true); });

    return {
      fusionar: function (nuevas, desde, hasta) {
        for (var i = desde; i < hasta && i < nuevas.length; i++) fusionarUna(nuevas[i]);
      },
      terminar: function () {
        resultado.forEach(function (ficha) { consolidarTemporadas(ficha); });
        listasSucias.forEach(function (lista) { etiquetarVersiones(lista); });
        fichasSucias.forEach(function (ficha) {
          (ficha.temporadas || []).sort(function (x, y) { return x.numero - y.numero; });
          (ficha.temporadas || []).forEach(function (temporada) {
            temporada.episodios.sort(function (x, y) { return x.numero - y.numero; });
          });
        });
        return resultado;
      }
    };
  }
  function fusionarFichas(existentes, nuevas) {
    var trabajo = crearTrabajoFusion(existentes);
    trabajo.fusionar(nuevas || [], 0, (nuevas || []).length);
    return trabajo.terminar();
  }

  // Igual que fusionarFichas, pero por tandas con progreso.
  // progreso(fase, hechas, total) con fase 'fusionando'.
  function fusionarFichasEnTandas(existentes, nuevas, progreso) {
    var trabajo = crearTrabajoFusion(existentes);
    var lista = nuevas || [];
    var total = lista.length;
    var indice = 0;
    var TAMANDA = 500;
    function paso() {
      var fin = Math.min(indice + TAMANDA, total);
      trabajo.fusionar(lista, indice, fin);
      indice = fin;
      avisarProgreso(progreso, 'fusionando', indice, total);
      if (indice < total) return cederHilo().then(paso);
      return trabajo.terminar();
    }
    return Promise.resolve().then(paso);
  }

  /* ------------------------------------------------------------------ */
  /* Resumen y catálogo publicable                                       */
  /* ------------------------------------------------------------------ */

  function contarVersiones(ficha) {
    var total = (ficha.versiones || []).length;
    (ficha.temporadas || []).forEach(function (t) {
      t.episodios.forEach(function (e) { total += e.versiones.length; });
    });
    return total;
  }

  function esImagenTMDb(url) {
    return /^https?:\/\/image\.tmdb\.org\//i.test(url || '');
  }
  // TMDb manda por defecto: la imagen m3u queda oculta de respaldo
  // y solo se publica si TMDb no tiene esa película/serie.
  function imagenVisibleTMDb(ficha, campo, respaldo) {
    if (ficha['_' + campo + 'Manual'] && ficha[campo]) return ficha[campo];
    if (esImagenTMDb(ficha[campo])) return ficha[campo];
    if (esImagenTMDb(ficha[respaldo])) return ficha[respaldo];
    return ficha[campo] || ficha[respaldo] || '';
  }
  function guardarRespaldoM3u(ficha, campo, respaldo, nuevaTMDb) {
    if (ficha[campo] && !esImagenTMDb(ficha[campo]) &&
        !ficha['_' + campo + 'Manual']) ficha[respaldo] = ficha[campo];
    if (nuevaTMDb) ficha[campo] = nuevaTMDb;
  }
  // Solo faltantes/nuevos: lo ya revisado en TMDb no se repite
  // cada vez que se abre el panel. Reintentar es manual.
  function pendienteTMDb(ficha, modo, reintentar) {
    if (!ficha) return false;
    if (reintentar) return modo === 'logo-trailer' ? !!ficha.tmdb_id : true;
    // v12.0 portada gris (http de lista muerta o sin portada):
    // se re-busca una vez aunque ya estuviera revisada.
    // v12.1: esa búsqueda rechazó títulos traducidos (similitud
    // baja) y frenó en fichas TMDb sin póster: las rev=2 sin
    // portada vuelven UNA vez con la búsqueda corregida (rev=3).
    if (modo !== 'logo-trailer' && sinPortadaVisible(ficha) &&
        (Number(ficha.rev) || 0) < 3) return true;
    if (modo !== 'logo-trailer' && Number(ficha.rev) >= 3) return false;
    if (modo === 'logo-trailer') {
      if (!ficha.tmdb_id) return false;
      // v27: búsqueda COMPLETA de logos, una vez por ficha sin
      // logo (todos los idiomas + re-buscar por nombre limpio),
      // aunque la búsqueda vieja ya la hubiera dado por revisada.
      if (!ficha.logo && !ficha._logoManual &&
          !ficha._busquedaCompletaV27) return true;
      // v26: lo revisado con la búsqueda vieja (solo es/en) vuelve
      // UNA vez si sigue sin logo o sin fondo sin nombre, para
      // buscar en todos los idiomas/fondos de TMDb. Con la marca
      // de búsqueda amplia ya no se repite.
      var faltaLogoAmplio = !ficha.logo && !ficha._logoManual &&
        !ficha._busquedaAmpliaLogo;
      var faltaFondoAmplio = !ficha._fondoSinTextoTmdb &&
        !ficha._fondoManual && !ficha._busquedaAmpliaFondo;
      if (faltaLogoAmplio || faltaFondoAmplio) return true;
      if (ficha._completarRevisadoEn || ficha._tmdbCompletoRevisado) return false;
      var faltaPortadaTMDb = !ficha._portadaManual &&
        !esImagenTMDb(ficha.portada);
      var faltaFondo = !ficha._fondoManual && !ficha._fondoSinTextoTmdb &&
        !ficha._sinFondoSinTextoTmdb;
      return faltaPortadaTMDb || faltaFondo ||
        (!ficha.logo && !ficha._sinLogoTmdb) ||
        (!ficha.trailer && !ficha._sinTrailerTmdb);
    }
    if (ficha.tmdb_id) {
      // Ya detectada: solo una pasada si su portada sigue siendo m3u.
      return !ficha._tmdbRevisado && !ficha._portadaManual &&
        !esImagenTMDb(ficha.portada);
    }
    // v27: sin logo y sin búsqueda completa, vuelve a buscar con
    // el nombre limpio aunque antes no hubiera coincidencia.
    if (!ficha.logo && !ficha._logoManual &&
        !ficha._busquedaCompletaV27) return true;
    return !ficha._sinCoincidencia && !ficha._tmdbRevisado;
  }
  // v31: ¿le falta algo que el automático de Supabase debe
  // buscar sin el panel abierto? Con rev=1 ya se buscó completo
  // (todos los idiomas) y no se repite, aunque no haya logo.
  // v12.0 igual que el servidor: portada http de la lista (servidor
  // que ya no resuelve) o sin portada = gris en la app; se re-busca
  // una vez aunque rev=1 (rev pasa a 2 al terminar en el servidor).
  function sinPortadaVisible(ficha) {
    // v50: portada quitada a mano = decisión, no falta.
    if (ficha && ficha._portadaManual && !ficha.portada) return false;
    var p = String((ficha && ficha.portada) || '');
    if (!p) return true;
    return /^http:\/\//i.test(p) && !esImagenTMDb(p) &&
      !ficha._portadaManual;
  }
  function pendienteCompletarServidor(ficha) {
    if (!ficha) return false;
    var rev = Number(ficha.rev) || 0;
    if (sinPortadaVisible(ficha) && rev < 3) return true;
    // v14.9 error 6: pasada rev=4 solo faltantes logo/fondo
    // sin texto/tráiler (manual no cuenta como falta).
    // v62 datos finos: pasada rev=5 que además mira año/género
    // faltantes y reintenta extras con búsqueda más fina.
    var faltaExtras = (!ficha.logo && !ficha._logoManual) ||
      (!ficha.trailer && !ficha._trailerManual) ||
      (!ficha.portadaTv && !ficha._portadaTvManual &&
       !ficha.portadaTvManual) ||
      (!ficha.fondoSinTexto && !ficha._fondoSinTextoTmdb &&
       !ficha._fondoManual) ||
      (!ficha.anio && !ficha._anioManual) ||
      ((!Array.isArray(ficha.generos) || !ficha.generos.length) &&
       !ficha._generosManual);
    if (faltaExtras && rev < 6) return true;
    if (ficha.rev) return false;
    return !ficha.tmdb_id ||
      (!esImagenTMDb(ficha.portada) && !ficha._portadaManual) ||
      (!ficha.logo && !ficha._logoManual) ||
      (!ficha.fondoSinTexto && !ficha._fondoManual) ||
      (!ficha.trailer && !ficha._trailerManual) ||
      (!ficha.portadaTv && !ficha._portadaTvManual);
  }

  // v32: mientras Supabase completa solo, el panel NO publica ni
  // arranca su automático local encima (eso chocaba y daba 500).
  // «Trabajando» = una tanda en curso reciente, o pendiente con
  // avance reciente (el cron corre cada 5 min). Si el estado
  // quedó viejo (>45 min sin actualizar), no bloquea para siempre.
  function automaticoServidorTrabajando(estadoServidor, ahoraMs) {
    if (!estadoServidor) return false;
    // v52 anti-atasco: automático detenido (clave mala, fallo
    // global con backoff) NUNCA bloquea publicar.
    if (String(estadoServidor.mensaje || '')
        .indexOf('detenido-sin-bloquear') !== -1) return false;
    var ahora = Number(ahoraMs) || Date.now();
    var enCurso = estadoServidor.en_curso
      ? new Date(estadoServidor.en_curso).getTime() : NaN;
    // Fecha futura lejana (reloj corrido) no bloquea para siempre.
    if (isFinite(enCurso) && enCurso <= ahora + 2 * 60 * 1000 &&
        ahora - enCurso < 10 * 60 * 1000) {
      return true;
    }
    if (!estadoServidor.pendiente) return false;
    if (!(Number(estadoServidor.faltan) > 0)) return false;
    var actualizado = estadoServidor.actualizado
      ? new Date(estadoServidor.actualizado).getTime() : NaN;
    if (!isFinite(actualizado)) return true;
    if (actualizado > ahora + 5 * 60 * 1000) return false;
    return ahora - actualizado < 20 * 60 * 1000;
  }

  // v33: barra de progreso en tiempo real del automático.
  // v53: el servidor hace tandas seguras de 300 fichas cada
  // 5 minutos (extras v4: 150) y
  // publica en la app cada 2.000 fichas completadas (o al
  // terminar). Con hechas/faltan se estima cuánto falta para
  // la próxima publicación y para terminar todo. Es aproximado:
  // depende de que el cron corra a su hora.
  function formatoDuracionAprox(minutos) {
    var m = Math.max(0, Math.round(Number(minutos) || 0));
    if (m < 1) return 'menos de 1 min';
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60);
    var resto = m % 60;
    return h + ' h' + (resto ? ' ' + resto + ' min' : '');
  }
  // v36: tiempo de subir/publicar en tiempo real. Con los bytes
  // ya subidos y el tiempo transcurrido se calcula la velocidad
  // y cuánto falta; se reserva un poco para verificar al final.
  // Si todavía no hay datos suficientes, devuelve null y el
  // panel dice «calculando» en vez de inventar un número.
  function formatoSegundosAprox(segundos) {
    var s = Math.max(0, Math.ceil(Number(segundos) || 0));
    if (s < 2) return 'menos de 2 s';
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60);
    var resto = s % 60;
    if (m < 60) return m + ' min' + (resto ? ' ' + resto + ' s' : '');
    var h = Math.floor(m / 60);
    return h + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  function estimarSubidaPublicacion(datos) {
    datos = datos || {};
    var subidos = Math.max(0, Number(datos.bytesSubidos) || 0);
    var totales = Math.max(0, Number(datos.bytesTotales) || 0);
    var ms = Math.max(0, Number(datos.msTranscurridos) || 0);
    var reserva = Math.max(0,
      Number(datos.segundosVerificacion) || 0);
    if (!totales) return null;
    var porcentaje = Math.min(100,
      Math.round((subidos / totales) * 1000) / 10);
    if (subidos >= totales) {
      return {
        porcentaje: 100, bytesSubidos: totales,
        bytesTotales: totales, bytesPorSegundo: null,
        segundosRestantes: reserva,
        segundosTotales: ms / 1000 + reserva
      };
    }
    // Con muy poco subido la velocidad engaña: esperar un poco.
    if (ms < 1200 || subidos < 65536) return null;
    var velocidad = subidos / (ms / 1000);
    if (!isFinite(velocidad) || velocidad <= 0) return null;
    var restantes = (totales - subidos) / velocidad + reserva;
    return {
      porcentaje: porcentaje, bytesSubidos: subidos,
      bytesTotales: totales, bytesPorSegundo: velocidad,
      segundosRestantes: restantes,
      segundosTotales: ms / 1000 + restantes
    };
  }
  function progresoAutomaticoServidor(estadoServidor, ahoraMs) {
    if (!estadoServidor) return null;
    var ahora = Number(ahoraMs) || Date.now();
    var hechas = Math.max(0, Number(estadoServidor.hechas) || 0);
    var faltan = Math.max(0, Number(estadoServidor.faltan) || 0);
    var total = hechas + faltan;
    var terminado = !estadoServidor.pendiente && faltan === 0;
    var porcentaje = total
      ? Math.min(100, Math.round((hechas / total) * 1000) / 10)
      : (terminado ? 100 : 0);
    if (terminado) porcentaje = 100;
    var actualizado = estadoServidor.actualizado
      ? new Date(estadoServidor.actualizado).getTime() : NaN;
    var base = isFinite(actualizado)
      ? Math.min(actualizado, ahora) : ahora;
    var enCurso = estadoServidor.en_curso
      ? new Date(estadoServidor.en_curso).getTime() : NaN;
    var tandaEnCurso = isFinite(enCurso) &&
      enCurso <= ahora + 2 * 60 * 1000 &&
      ahora - enCurso < 10 * 60 * 1000 &&
      String(estadoServidor.mensaje || '')
        .indexOf('detenido-sin-bloquear') === -1;
    var tamTanda = String(estadoServidor.mensaje || '')
      .includes('extras v4') ? 150 : 300;
    var tandasRestantes = Math.ceil(faltan / tamTanda);
    var finEstimado = base + tandasRestantes * 5 * 60 * 1000;
    var minutosRestantes = faltan
      ? Math.max(0, Math.ceil((finEstimado - ahora) / 60000)) : 0;
    // Próxima publicación: cada 2.000 hechas desde la última
    // promoción; si faltan menos que eso, publica al terminar.
    var promovidas = Number(estadoServidor.hechas_promovidas);
    if (!isFinite(promovidas) || promovidas < 0 || promovidas > hechas) {
      promovidas = hechas - (hechas % 2000);
    }
    var fichasParaPublicar = faltan
      ? Math.max(0, 2000 - (hechas - promovidas)) : 0;
    var tandasParaPublicar = Math.ceil(
      Math.min(fichasParaPublicar, faltan) / tamTanda);
    var publicacionEstimada = base +
      tandasParaPublicar * 5 * 60 * 1000;
    var minutosParaPublicar = faltan
      ? Math.max(0, Math.ceil((publicacionEstimada - ahora) / 60000))
      : 0;
    var segundosSiguienteTanda = (faltan && !tandaEnCurso)
      ? Math.max(0, Math.ceil((base + 5 * 60 * 1000 - ahora) / 1000))
      : 0;
    return {
      hechas: hechas, faltan: faltan, total: total,
      porcentaje: porcentaje, terminado: terminado,
      tandaEnCurso: tandaEnCurso,
      tandasRestantes: tandasRestantes,
      minutosRestantes: minutosRestantes,
      fichasParaPublicar: Math.min(fichasParaPublicar, faltan),
      minutosParaPublicar: minutosParaPublicar,
      publicaAlTerminar: faltan > 0 &&
        fichasParaPublicar >= faltan,
      segundosSiguienteTanda: segundosSiguienteTanda
    };
  }

  // v31: trae al panel lo que completó Supabase solo, sin pisar
  // nada local: solo rellena lo que falta o cambia la imagen de
  // la lista m3u por la de TMDb (la m3u queda de respaldo).
  // Devuelve cuántas fichas cambiaron.
  function fusionarCompletadoServidor(locales, publicadas) {
    var porId = new Map();
    var porClave = new Map();
    (publicadas || []).forEach(function (f) {
      if (!f) return;
      if (f.id) porId.set(f.id, f);
      porClave.set((f.tipo || 'pelicula') + '|' +
        claveTitulo(f.titulo) + '|' + (f.anio || ''), f);
    });
    var cambiadas = 0;
    (locales || []).forEach(function (f) {
      var s = (f.id && porId.get(f.id)) || porClave.get(
        (f.tipo || 'pelicula') + '|' + claveTitulo(f.titulo) +
        '|' + (f.anio || ''));
      if (!s) return;
      var antes = JSON.stringify([f.tmdb_id, f.portada, f.fondo,
        f.fondoDestacada, f.fondoDetalle,
        f.logo, f.trailer, f.sinopsis, f._fondoSinTextoTmdb,
        f.portadaTv]);
      if (!f.tmdb_id && s.tmdb_id) f.tmdb_id = s.tmdb_id;
      if (esImagenTMDb(s.portada) && !esImagenTMDb(f.portada) &&
          !f._portadaManual) guardarRespaldoM3u(f, 'portada', '_portadaM3u', s.portada);
      if (esImagenTMDb(s.fondo) && s.fondoSinTexto &&
          !f._fondoSinTextoTmdb && !f._fondoManual) {
        guardarRespaldoM3u(f, 'fondo', '_fondoM3u', s.fondo);
        f._fondoSinTextoTmdb = true;
      } else if (esImagenTMDb(s.fondo) && !esImagenTMDb(f.fondo) &&
          !f._fondoManual) {
        guardarRespaldoM3u(f, 'fondo', '_fondoM3u', s.fondo);
      }
      ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
        var manualPub = campo + 'Manual';
        var manual = '_' + campo + 'Manual';
        var sinTexto = '_' + campo + 'SinTexto';
        if (s[campo] && (s[manualPub] || s[manual]) && !f[manual]) {
          f[campo] = s[campo];
          f[manual] = true;
          f[sinTexto] = !!(s[campo + 'SinTexto'] || s[sinTexto]);
        }
      });
      if (s.portadaTv && !f._portadaTvManual &&
          (s.portadaTvManual || !f.portadaTv)) {
        f.portadaTv = s.portadaTv;
        if (s.portadaTvManual) f._portadaTvManual = true;
      }
      if (!f.logo && s.logo && !f._logoManual) f.logo = s.logo;
      if (!f.trailer && s.trailer) f.trailer = s.trailer;
      if (!f.sinopsis && s.sinopsis) f.sinopsis = s.sinopsis;
      if ((!f.generos || !f.generos.length) &&
          Array.isArray(s.generos) && s.generos.length) {
        f.generos = s.generos.slice();
      }
      if (s.rev) {
        f.rev = Math.max(Number(f.rev) || 0, Number(s.rev) >= 6 ? 6 : (Number(s.rev) >= 5 ? 5 : (Number(s.rev) >= 4 ? 4 : (Number(s.rev) >= 3 ? 3 : (Number(s.rev) >= 2 ? 2 : 1)))));
        f._tmdbRevisado = true;
        f._tmdbCompletoRevisado = true;
        f._busquedaCompletaV27 = true;
        f._busquedaAmpliaLogo = true;
        f._busquedaAmpliaFondo = true;
        if (!s.tmdb_id) f._sinCoincidencia = true;
      }
      if (JSON.stringify([f.tmdb_id, f.portada, f.fondo,
          f.fondoDestacada, f.fondoDetalle, f.logo,
          f.trailer, f.sinopsis, f._fondoSinTextoTmdb,
          f.portadaTv]) !== antes) {
        cambiadas++;
      }
    });
    return cambiadas;
  }

  /* ------------------------------------------------------------------ */
  /* v37: memoria permanente de metadatos, APARTE del catálogo          */
  /*                                                                    */
  /* Portada, fondo, logo, tráiler y tmdb_id ya completados se          */
  /* guardan en una memoria separada (panel: IndexedDB; Supabase:       */
  /* fila oculta id=3). Si una película no viene en la lista nueva,     */
  /* se oculta del catálogo/app pero su memoria NO se borra; si         */
  /* vuelve en cualquier lista, hereda todo sin volver a buscar en      */
  /* TMDb. Clave: tipo + título limpio normalizado + año, con alias     */
  /* por tmdb_id (tipo + tmdb_id) guardado dentro de cada entrada.      */
  /* ------------------------------------------------------------------ */

  function tipoMemoria(ficha) {
    return ficha && ficha.tipo === 'serie' ? 'serie' : 'pelicula';
  }
  function tituloMemoria(ficha) {
    var limpio = quitarNumeroCatalogo(
      ficha && ficha.titulo, ficha && ficha.anio);
    return limpio.titulo || String((ficha && ficha.titulo) || '').trim();
  }
  function anioMemoria(ficha) {
    var anio = Number(ficha && ficha.anio) || 0;
    if (!anio) {
      var limpio = quitarNumeroCatalogo(ficha && ficha.titulo, null);
      anio = Number(limpio.anioPrefix) || 0;
    }
    return anio > 0 ? anio : null;
  }
  // Clave exacta título+año+tipo. Sin título no hay clave.
  function claveMemoriaMetadatos(ficha) {
    if (!ficha) return '';
    var clave = claveTitulo(tituloMemoria(ficha));
    if (!clave) return '';
    return tipoMemoria(ficha) + '|' + clave + '|' +
      (anioMemoria(ficha) || '');
  }
  // Clave título+tipo (para buscar sin año: solo se hereda si
  // hay UNA sola entrada con ese título, nunca se adivina).
  function claveTituloMemoria(ficha) {
    if (!ficha) return '';
    var clave = claveTitulo(tituloMemoria(ficha));
    return clave ? tipoMemoria(ficha) + '|' + clave : '';
  }
  function claveTmdbMemoria(ficha) {
    var id = Number(ficha && ficha.tmdb_id) || 0;
    return id > 0 ? tipoMemoria(ficha) + '|tmdb|' + id : '';
  }

  var MARCAS_MEMORIA = ['_sinLogoTmdb', '_sinTrailerTmdb',
    '_sinFondoSinTextoTmdb', '_sinCoincidencia',
    '_busquedaCompletaV27', '_busquedaAmpliaLogo',
    '_busquedaAmpliaFondo', '_tmdbRevisado',
    '_tmdbCompletoRevisado'];
  var MANUALES_MEMORIA = ['_portadaManual', '_fondoManual',
    '_fondoDestacadaManual', '_fondoDetalleManual',
    '_logoManual', '_trailerManual', '_portadaTvManual'];

  // Entrada de memoria desde una ficha (del panel o publicada).
  // Solo metadatos: nada de versiones/links, eso es del catálogo.
  function entradaMemoriaMetadatos(ficha) {
    if (!ficha || !claveMemoriaMetadatos(ficha)) return null;
    var entrada = {
      tipo: tipoMemoria(ficha),
      titulo: tituloMemoria(ficha),
      anio: anioMemoria(ficha)
    };
    if (ficha.tmdb_id) entrada.tmdb_id = Number(ficha.tmdb_id) || ficha.tmdb_id;
    if (ficha.portada) entrada.portada = ficha.portada;
    if (ficha._portadaM3u) entrada._portadaM3u = ficha._portadaM3u;
    if (ficha.fondo) entrada.fondo = ficha.fondo;
    if (ficha._fondoM3u) entrada._fondoM3u = ficha._fondoM3u;
    if (ficha._fondoSinTextoTmdb || ficha.fondoSinTexto) {
      entrada.fondoSinTexto = true;
    }
    // v48: fondos separados escogidos a mano, en memoria.
    ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
      if (ficha[campo]) entrada[campo] = ficha[campo];
      if (ficha['_' + campo + 'Manual'] || ficha[campo + 'Manual']) {
        entrada['_' + campo + 'Manual'] = true;
      }
      if (ficha['_' + campo + 'SinTexto'] || ficha[campo + 'SinTexto']) {
        entrada['_' + campo + 'SinTexto'] = true;
      }
    });
    if (ficha.portadaTv) entrada.portadaTv = ficha.portadaTv;
    if (ficha.logo) entrada.logo = ficha.logo;
    if (ficha.trailer) entrada.trailer = ficha.trailer;
    if (Array.isArray(ficha.generos) && ficha.generos.length) entrada.generos = ficha.generos.slice();
    MANUALES_MEMORIA.forEach(function (k) {
      if (ficha[k]) entrada[k] = true;
    });
    MARCAS_MEMORIA.forEach(function (k) {
      if (ficha[k]) entrada[k] = true;
    });
    if (ficha.rev || ficha._busquedaCompletaV27 ||
        (ficha._tmdbCompletoRevisado && ficha._busquedaAmpliaLogo &&
         ficha._busquedaAmpliaFondo)) entrada.rev = Number(ficha.rev) >= 6 ? 6 : (Number(ficha.rev) >= 5 ? 5 : (Number(ficha.rev) >= 4 ? 4 : (Number(ficha.rev) >= 3 ? 3 : (Number(ficha.rev) >= 2 ? 2 : 1))));
    var vale = entrada.tmdb_id || entrada.portada || entrada.fondo ||
      entrada.fondoDestacada || entrada.fondoDetalle || entrada.portadaTv ||
      entrada.logo || entrada.trailer || entrada.rev ||
      MANUALES_MEMORIA.some(function (k) { return entrada[k]; });
    return vale ? entrada : null;
  }

  function memoriaVacia() {
    return { version: 1, actualizado: '', entradas: {} };
  }
  function normalizarMemoria(memoria) {
    if (!memoria || typeof memoria !== 'object' ||
        !memoria.entradas || typeof memoria.entradas !== 'object') {
      return memoriaVacia();
    }
    return {
      version: 1,
      actualizado: memoria.actualizado || '',
      entradas: memoria.entradas
    };
  }

  // Fusiona una entrada nueva sobre la guardada sin perder lo
  // bueno: manual manda, imagen TMDb manda sobre la de la lista,
  // y lo que falta se rellena. Si el tmdb_id cambió y la ficha
  // nueva viene revisada/manual (corrección), manda la nueva
  // entera: lo viejo era de otra película.
  function fusionarEntradaMemoria(vieja, nueva) {
    if (!vieja) return nueva;
    if (!nueva) return vieja;
    var correccion = vieja.tmdb_id && nueva.tmdb_id &&
      Number(vieja.tmdb_id) !== Number(nueva.tmdb_id) &&
      (nueva.rev || nueva._tmdbCompletoRevisado ||
       MANUALES_MEMORIA.some(function (k) { return nueva[k]; }));
    if (correccion) {
      var limpia = {
        tipo: nueva.tipo, titulo: nueva.titulo, anio: nueva.anio
      };
      ['tmdb_id', 'portada', '_portadaM3u', 'fondo', '_fondoM3u',
       'fondoSinTexto', 'fondoDestacada', '_fondoDestacadaSinTexto',
       'fondoDetalle', '_fondoDetalleSinTexto', 'portadaTv',
       'logo', 'trailer', 'generos'].forEach(function (k) {
        if (nueva[k]) limpia[k] = nueva[k];
      });
      MANUALES_MEMORIA.concat(MARCAS_MEMORIA).forEach(function (k) {
        if (nueva[k]) limpia[k] = true;
      });
      if (nueva.rev) limpia.rev = Number(nueva.rev) >= 6 ? 6 : (Number(nueva.rev) >= 5 ? 5 : (Number(nueva.rev) >= 4 ? 4 : (Number(nueva.rev) >= 3 ? 3 : (Number(nueva.rev) >= 2 ? 2 : 1))));
      return limpia;
    }
    var salida = {};
    Object.keys(vieja).forEach(function (k) { salida[k] = vieja[k]; });
    salida.tipo = nueva.tipo || salida.tipo;
    salida.titulo = nueva.titulo || salida.titulo;
    if (!salida.anio && nueva.anio) salida.anio = nueva.anio;
    if ((!Array.isArray(salida.generos) || !salida.generos.length) && Array.isArray(nueva.generos) && nueva.generos.length) salida.generos = nueva.generos.slice();
    if (!salida.tmdb_id && nueva.tmdb_id) {
      salida.tmdb_id = nueva.tmdb_id;
    }
    ['portada', 'fondo'].forEach(function (campo) {
      var manual = '_' + campo + 'Manual';
      var respaldo = '_' + campo + 'M3u';
      if (nueva[respaldo] && !salida[respaldo]) {
        salida[respaldo] = nueva[respaldo];
      }
      if (nueva[campo] && !esImagenTMDb(nueva[campo]) &&
          !nueva[manual] && !salida[respaldo]) {
        salida[respaldo] = nueva[campo];
      }
      if (nueva[manual] && !nueva[campo]) {
        // v50: quitado a mano manda, no resucita al reimportar.
        delete salida[campo];
        if (campo === 'fondo') delete salida.fondoSinTexto;
        salida[manual] = true;
      } else if (nueva[manual] && nueva[campo]) {
        salida[campo] = nueva[campo];
        salida[manual] = true;
      } else if (esImagenTMDb(nueva[campo]) && !salida[manual]) {
        salida[campo] = nueva[campo];
      } else if (!salida[campo] && nueva[campo]) {
        salida[campo] = nueva[campo];
        if (nueva[manual]) salida[manual] = true;
      }
    });
    if (nueva.fondoSinTexto && esImagenTMDb(nueva.fondo) &&
        !salida._fondoManual && !nueva._fondoManual) {
      salida.fondo = nueva.fondo;
      salida.fondoSinTexto = true;
    }
    ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
      var manual = '_' + campo + 'Manual';
      var sinTexto = '_' + campo + 'SinTexto';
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
    });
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
    } else if (!salida.logo && nueva.logo) {
      salida.logo = nueva.logo;
    }
    if (nueva._trailerManual && !nueva.trailer) {
      delete salida.trailer;
      salida._trailerManual = true;
    } else if (nueva._trailerManual && nueva.trailer) {
      salida.trailer = nueva.trailer;
      salida._trailerManual = true;
    } else if (!salida.trailer && nueva.trailer) {
      salida.trailer = nueva.trailer;
    }
    MANUALES_MEMORIA.concat(MARCAS_MEMORIA).forEach(function (k) {
      if (nueva[k]) salida[k] = true;
    });
    if (nueva.rev) salida.rev = Math.max(Number(salida.rev) || 0, Number(nueva.rev) >= 6 ? 6 : (Number(nueva.rev) >= 5 ? 5 : (Number(nueva.rev) >= 4 ? 4 : (Number(nueva.rev) >= 3 ? 3 : (Number(nueva.rev) >= 2 ? 2 : 1)))));
    return salida;
  }

  // Suma fichas a la memoria. NUNCA borra entradas de títulos
  // que no vienen: quedan ocultos del catálogo, no de la memoria.
  // Devuelve cuántas entradas cambiaron.
  function actualizarMemoriaMetadatos(memoria, fichas) {
    var m = normalizarMemoria(memoria);
    if (memoria && typeof memoria === 'object') {
      memoria.version = 1;
      memoria.entradas = m.entradas;
      m = memoria;
    }
    var cambiadas = 0;
    (fichas || []).forEach(function (ficha) {
      var entrada = entradaMemoriaMetadatos(ficha);
      if (!entrada) return;
      var clave = claveMemoriaMetadatos(ficha);
      var fusionada = fusionarEntradaMemoria(m.entradas[clave], entrada);
      if (JSON.stringify(m.entradas[clave] || null) !==
          JSON.stringify(fusionada)) {
        m.entradas[clave] = fusionada;
        cambiadas++;
      }
    });
    if (cambiadas) m.actualizado = new Date().toISOString();
    return cambiadas;
  }

  // Suma entradas ya hechas (las que trae el servidor) a la
  // memoria local, con la misma fusión sin perder lo bueno.
  function fusionarEntradasMemoria(memoria, entradas) {
    var m = normalizarMemoria(memoria);
    if (memoria && typeof memoria === 'object') {
      memoria.version = 1;
      memoria.entradas = m.entradas;
      m = memoria;
    }
    var cambiadas = 0;
    Object.keys(entradas || {}).forEach(function (clave) {
      var entrada = entradas[clave];
      if (!entrada || typeof entrada !== 'object') return;
      var fusionada = fusionarEntradaMemoria(m.entradas[clave], entrada);
      if (JSON.stringify(m.entradas[clave] || null) !==
          JSON.stringify(fusionada)) {
        m.entradas[clave] = fusionada;
        cambiadas++;
      }
    });
    if (cambiadas) m.actualizado = new Date().toISOString();
    return cambiadas;
  }

  function indiceMemoria(memoria) {
    var entradas = normalizarMemoria(memoria).entradas;
    var porTmdb = {};
    var porTitulo = {};
    Object.keys(entradas).forEach(function (clave) {
      var e = entradas[clave];
      if (!e) return;
      var ct = claveTmdbMemoria(e);
      if (ct && !porTmdb[ct]) porTmdb[ct] = e;
      var base = claveTituloMemoria(e);
      if (base) {
        if (!porTitulo[base]) porTitulo[base] = [];
        porTitulo[base].push(e);
      }
    });
    return { entradas: entradas, porTmdb: porTmdb, porTitulo: porTitulo };
  }

  // Entrada que le toca a una ficha: primero tmdb_id exacto,
  // luego título+año+tipo exacto, y sin año solo si hay una
  // sola entrada con ese título+tipo (no se adivina entre años).
  function buscarEntradaMemoria(indice, ficha) {
    if (!indice || !ficha) return null;
    var porTmdb = indice.porTmdb[claveTmdbMemoria(ficha)];
    if (porTmdb) return porTmdb;
    var exacta = indice.entradas[claveMemoriaMetadatos(ficha)];
    if (exacta) {
      // Otro tmdb_id conocido: es otra obra, no se hereda.
      if (ficha.tmdb_id && exacta.tmdb_id &&
          Number(ficha.tmdb_id) !== Number(exacta.tmdb_id)) return null;
      return exacta;
    }
    var candidatas = indice.porTitulo[claveTituloMemoria(ficha)] || [];
    candidatas = candidatas.filter(function (e) {
      if (ficha.tmdb_id && e.tmdb_id &&
          Number(ficha.tmdb_id) !== Number(e.tmdb_id)) return false;
      // Con año en la ficha, una entrada de otro año no entra;
      // solo vale la que no trae año.
      if (anioMemoria(ficha) && e.anio &&
          Number(e.anio) !== anioMemoria(ficha)) return false;
      return true;
    });
    return candidatas.length === 1 ? candidatas[0] : null;
  }

  // Hereda la memoria en fichas de cualquier lista: rellena lo
  // que falta y pone la imagen TMDb sobre la de la lista (la de
  // la lista queda de respaldo oculto). Nunca pisa correcciones
  // manuales de la ficha. Devuelve cuántas fichas cambiaron.
  function aplicarMemoriaMetadatos(fichas, memoria) {
    var indice = indiceMemoria(memoria);
    var cambiadas = 0;
    (fichas || []).forEach(function (ficha) {
      if (!ficha) return;
      var e = buscarEntradaMemoria(indice, ficha);
      if (!e) return;
      var antes = JSON.stringify([ficha.tmdb_id, ficha.anio,
        ficha.portada, ficha._portadaM3u, ficha.fondo,
        ficha.fondoDestacada, ficha.fondoDetalle,
        ficha._fondoM3u, ficha._fondoSinTextoTmdb, ficha.logo,
        ficha.trailer, ficha.rev, ficha.portadaTv]);
      if (!ficha.tmdb_id && e.tmdb_id) ficha.tmdb_id = e.tmdb_id;
      if (!ficha.anio && e.anio) ficha.anio = e.anio;
      if ((!Array.isArray(ficha.generos) || !ficha.generos.length) && Array.isArray(e.generos) && e.generos.length && !ficha._generosManual) ficha.generos = e.generos.slice();
      ['portada', 'fondo'].forEach(function (campo) {
        var manual = '_' + campo + 'Manual';
        var respaldo = '_' + campo + 'M3u';
        if (ficha[manual]) return;
        if (e[manual] && !e[campo]) {
          if (ficha[campo] && !esImagenTMDb(ficha[campo])) {
            ficha[respaldo] = ficha[campo];
          }
          delete ficha[campo];
          if (campo === 'fondo') {
            ficha._fondoSinTextoTmdb = false;
            delete ficha.fondoSinTexto;
          }
          ficha[manual] = true;
          return;
        }
        if (e[respaldo] && !ficha[respaldo]) {
          ficha[respaldo] = e[respaldo];
        }
        if (e[manual] && e[campo]) {
          guardarRespaldoM3u(ficha, campo, respaldo, e[campo]);
          ficha[manual] = true;
        } else if (esImagenTMDb(e[campo]) &&
            !esImagenTMDb(ficha[campo])) {
          guardarRespaldoM3u(ficha, campo, respaldo, e[campo]);
        } else if (!ficha[campo] && e[campo]) {
          ficha[campo] = e[campo];
        }
      });
      ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
        var manual = '_' + campo + 'Manual';
        var sinTexto = '_' + campo + 'SinTexto';
        if (ficha[manual]) return;
        if (e[manual] && !e[campo]) {
          delete ficha[campo];
          ficha[manual] = true;
          return;
        }
        if (e[manual] && e[campo]) {
          ficha[campo] = e[campo];
          ficha[manual] = true;
          ficha[sinTexto] = !!e[sinTexto];
        } else if (!ficha[campo] && e[campo]) {
          ficha[campo] = e[campo];
          ficha[sinTexto] = !!e[sinTexto];
        }
      });
      if (e.fondoSinTexto && esImagenTMDb(e.fondo) &&
          !ficha._fondoManual) {
        if (!ficha._fondoSinTextoTmdb) {
          guardarRespaldoM3u(ficha, 'fondo', '_fondoM3u', e.fondo);
        }
        ficha._fondoSinTextoTmdb = true;
        ficha._sinFondoSinTextoTmdb = false;
      }
      if (e._portadaTvManual && !e.portadaTv && !ficha._portadaTvManual) {
        delete ficha.portadaTv;
        ficha._portadaTvManual = true;
      } else if (e._portadaTvManual && e.portadaTv && !ficha._portadaTvManual) {
        ficha.portadaTv = e.portadaTv;
        ficha._portadaTvManual = true;
      } else if (!ficha.portadaTv && e.portadaTv && !ficha._portadaTvManual) {
        ficha.portadaTv = e.portadaTv;
      }
      if (e._logoManual && !e.logo && !ficha._logoManual) {
        delete ficha.logo;
        ficha._logoManual = true;
      } else if (e._logoManual && e.logo && !ficha._logoManual) {
        ficha.logo = e.logo;
        ficha._logoManual = true;
      } else if (!ficha.logo && e.logo && !ficha._logoManual) {
        ficha.logo = e.logo;
      }
      if (e._trailerManual && !e.trailer && !ficha._trailerManual) {
        delete ficha.trailer;
        ficha._trailerManual = true;
      } else if (e._trailerManual && e.trailer &&
          !ficha._trailerManual) {
        ficha.trailer = e.trailer;
        ficha._trailerManual = true;
      } else if (!ficha.trailer && e.trailer &&
          !ficha._trailerManual) {
        ficha.trailer = e.trailer;
      }
      MARCAS_MEMORIA.forEach(function (k) {
        if (e[k] && !ficha[k]) ficha[k] = true;
      });
      if (e.rev) {
        ficha.rev = Math.max(Number(ficha.rev) || 0, Number(e.rev) >= 6 ? 6 : (Number(e.rev) >= 5 ? 5 : (Number(e.rev) >= 4 ? 4 : (Number(e.rev) >= 3 ? 3 : (Number(e.rev) >= 2 ? 2 : 1)))));
        ficha._tmdbRevisado = true;
        ficha._tmdbCompletoRevisado = true;
        ficha._busquedaCompletaV27 = true;
        ficha._busquedaAmpliaLogo = true;
        ficha._busquedaAmpliaFondo = true;
        if (!e.tmdb_id) ficha._sinCoincidencia = true;
      }
      if (JSON.stringify([ficha.tmdb_id, ficha.anio, ficha.portada,
          ficha._portadaM3u, ficha.fondo, ficha.fondoDestacada,
          ficha.fondoDetalle, ficha._fondoM3u,
          ficha._fondoSinTextoTmdb, ficha.logo, ficha.trailer, ficha.portadaTv,
          ficha.rev]) !== antes) cambiadas++;
    });
    return cambiadas;
  }

  // Claves que el panel le pide al servidor al importar una
  // lista: exactas título+año+tipo y bases título+tipo (para
  // heredar aunque la lista nueva no traiga el año).
  function clavesMemoriaParaPedir(fichas) {
    var claves = {};
    var titulos = {};
    (fichas || []).forEach(function (ficha) {
      var exacta = claveMemoriaMetadatos(ficha);
      if (exacta) claves[exacta] = true;
      var base = claveTituloMemoria(ficha);
      if (base) titulos[base] = true;
      var tmdb = claveTmdbMemoria(ficha);
      if (tmdb) claves[tmdb] = true;
    });
    return {
      claves: Object.keys(claves),
      titulos: Object.keys(titulos)
    };
  }

  function resumen(fichas) {
    var r = {
      fichas: fichas.length,
      peliculas: 0,
      series: 0,
      versiones: 0,
      episodios: 0,
      sinPortada: 0,
      conLogo: 0,
      sinLogo: 0,
      conTrailer: 0,
      sinTrailer: 0,
      sinCoincidencia: 0,
      destacadas: 0,
      destacadasManuales: 0,
      destacadasTendencia: 0,
      destacadasTendenciaPeliculas: 0,
      destacadasTendenciaSeries: 0
    };
    fichas.forEach(function (f) {
      if (f.tipo === 'serie') r.series++; else r.peliculas++;
      r.versiones += contarVersiones(f);
      (f.temporadas || []).forEach(function (t) { r.episodios += t.episodios.length; });
      if (!f.portada) r.sinPortada++;
      if (f.logo) r.conLogo++; else r.sinLogo++;
      if (f.trailer) r.conTrailer++; else r.sinTrailer++;
      if (f._sinCoincidencia) r.sinCoincidencia++;
      if (f.destacada) r.destacadas++;
      if (f._destacadaManual || f.destacadaManual) r.destacadasManuales++;
      if (f.tendencia != null) {
        r.destacadasTendencia++;
        if (f.tipo === 'serie') r.destacadasTendenciaSeries++;
        else r.destacadasTendenciaPeliculas++;
      }
    });
    // Versiones "repetidas" que quedaron agrupadas dentro de una ficha/episodio.
    r.agrupadas = r.versiones - r.peliculas - r.episodios;
    if (r.agrupadas < 0) r.agrupadas = 0;
    return r;
  }

  function versionPublicable(v) {
    // Compacto: sin campos vacíos. Cada byte cuenta: el catálogo
    // completo se sube a Supabase y la app lo baja entero.
    var salida = { link: v.link || '' };
    if (v.etiqueta) salida.etiqueta = v.etiqueta;
    if (v.calidad) salida.calidad = v.calidad;
    if (v.idioma) salida.idioma = v.idioma;
    return salida;
  }

  // Deja la ficha con EXACTAMENTE los campos del formato publicado
  // (fuera marcas internas como origen o _sinCoincidencia).
  function fichaPublicable(f) {
    var limpioPub = quitarNumeroCatalogo(f.titulo, f.anio);
    var ficha = {
      id: f.id,
      tipo: f.tipo === 'serie' ? 'serie' : 'pelicula',
      titulo: limpioPub.titulo || f.titulo || '',
      anio: f.anio || limpioPub.anioPrefix || null,
      portada: imagenVisibleTMDb(f, 'portada', '_portadaM3u'),
      fondo: imagenVisibleTMDb(f, 'fondo', '_fondoM3u'),
      logo: f.logo || '',
      trailer: f.trailer || '',
      sinopsis: f.sinopsis || '',
      generos: Array.isArray(f.generos) ? f.generos.slice() : [],
      categoria: f.categoria || '',
      tmdb_id: f.tmdb_id || null,
      destacada: !!f.destacada || !!f._destacadaManual ||
        !!f.destacadaManual,
      destacadaManual: !!f._destacadaManual || !!f.destacadaManual,
      // Orden elegido por Erick dentro de su tipo (1 a 3). La app
      // pone las manuales primero, en este orden, sobre tendencia.
      // Se publica con los dos nombres: ordenDestacadaManual y
      // ordenDestacada (el que lee la app v5.9).
      ordenDestacadaManual: (f._destacadaManual || f.destacadaManual)
        ? ordenDestacadaManualDe(f) : null,
      ordenDestacada: (f._destacadaManual || f.destacadaManual)
        ? ordenDestacadaManualDe(f) : null,
      tendencia: (typeof f.tendencia === 'number' && f.tendencia > 0)
        ? f.tendencia : null,
      fondoSinTexto: !!f._fondoSinTextoTmdb,
      // v47: la app necesita saber que la portada fue escogida
      // a mano para que mande al fusionar duplicadas.
      portadaManual: !!f._portadaManual,
      tipoManual: !!f._tipoManual,
      // v48: fondos separados escogidos a mano. Solo salen si
      // Erick los escogió; si no, la app usa el fondo de siempre.
      // El logo con nombre no se toca: va encima igual.
      // Portada TV: solo la usa la app de televisor.
      portadaTv: f.portadaTv || '',
      portadaTvManual: !!f._portadaTvManual,
      fondoDestacada: f._fondoDestacadaManual
        ? (f.fondoDestacada || '') : '',
      fondoDestacadaManual: !!f._fondoDestacadaManual &&
        !!f.fondoDestacada,
      fondoDestacadaSinTexto: !!f._fondoDestacadaManual &&
        !!f._fondoDestacadaSinTexto,
      fondoDetalle: f._fondoDetalleManual
        ? (f.fondoDetalle || '') : '',
      fondoDetalleManual: !!f._fondoDetalleManual &&
        !!f.fondoDetalle,
      fondoDetalleSinTexto: !!f._fondoDetalleManual &&
        !!f._fondoDetalleSinTexto,
      // v31: marca compacta de búsqueda TMDb completa. El
      // automático de Supabase la usa para no repetir fichas
      // ya revisadas (aunque TMDb no tenga logo/tráiler).
      rev: Number(f.rev) >= 6 ? 6 : (Number(f.rev) >= 5 ? 5 : (Number(f.rev) >= 4 ? 4 : (Number(f.rev) >= 3 ? 3 : (Number(f.rev) >= 2 ? 2 :
        ((f.rev || f._busquedaCompletaV27 ||
        (f._tmdbCompletaRevisado && f._busquedaAmpliaLogo &&
         f._busquedaAmpliaFondo)) ? 1 : null))))),
      versiones: (f.versiones || []).map(versionPublicable),
      temporadas: (f.temporadas || []).map(function (t) {
        return {
          numero: t.numero,
          episodios: (t.episodios || []).map(function (e) {
            return {
              numero: e.numero,
              titulo: e.titulo || '',
              versiones: (e.versiones || []).map(versionPublicable)
            };
          })
        };
      })
    };
    // Compacto (cuota Supabase): fuera vacíos/nulos/falsos.
    // La app pone los valores por defecto al leer.
    Object.keys(ficha).forEach(function (clave) {
      var v = ficha[clave];
      if (clave !== 'temporadas' && clave !== 'versiones' &&
          (v === '' || v === null || v === false ||
           (Array.isArray(v) && !v.length))) delete ficha[clave];
    });
    return ficha;
  }

  // v51 error 8: serie falsa = 1 solo episodio y TODOS sus
  // enlaces son /movie/ (auditoría 2026-12-31: 769 de 770).
  // Pasa a película con esas versiones. Tipo manual de Erick
  // manda; serie con 2+ episodios o enlaces /series/ no se toca.
  function esSerieFalsa(f) {
    if (!f || f.tipo !== 'serie' || f._tipoManual || f.tipoManual) return false;
    var episodios = [];
    (f.temporadas || []).forEach(function (t) {
      (t.episodios || []).forEach(function (e) { episodios.push(e); });
    });
    if (episodios.length !== 1) return false;
    var links = (episodios[0].versiones || [])
      .map(function (v) { return v && v.link; }).filter(Boolean);
    return links.length > 0 && links.every(function (l) {
      return /\/movie\//.test(l);
    });
  }
  function reclasificarSeriesFalsas(fichas) {
    var cambiadas = [];
    (fichas || []).forEach(function (f) {
      if (!esSerieFalsa(f)) return;
      var ep = f.temporadas[0].episodios[0];
      f.versiones = (f.versiones || []).concat(ep.versiones || []);
      f.temporadas = [];
      f.tipo = 'pelicula';
      cambiadas.push(f);
    });
    return cambiadas;
  }

  // Solo fichas reproducibles (link http/https): una ficha sin
  // link no se publica como si se pudiera ver. Las versiones sin
  // link válido y los episodios que queden vacíos tampoco salen.
  function crearCatalogo(fichas, opciones) {
    // Al publicar manda la regla de Erick: manuales solo del año
    // en curso, máximo 3 películas + 3 series, con su orden.
    normalizarDestacadasManuales(fichas || [],
      opciones && opciones.anioActual);
    reclasificarSeriesFalsas(fichas || []);
    var publicables = (fichas || []).filter(esReproducible)
      .map(function (f) {
        var copia = fichaPublicable(f);
        copia.versiones = copia.versiones.filter(function (v) {
          return esLinkReproducible(v.link);
        });
        copia.temporadas = copia.temporadas.map(function (t) {
          return {
            numero: numeroEntero(t.numero, 1),
            episodios: t.episodios.map(function (e) {
              return {
                numero: numeroEntero(e.numero, 1),
                titulo: e.titulo,
                versiones: e.versiones.filter(function (v) {
                  return esLinkReproducible(v.link);
                })
              };
            }).filter(function (e) { return e.versiones.length; })
          };
        }).filter(function (t) { return t.episodios.length; });
        return copia;
      });
    return {
      version: 1,
      actualizado: new Date().toISOString(),
      // Completo: van TODAS las fichas reproducibles, aunque a
      // algunas todavía les falte portada/logo de TMDb (esas salen
      // con su imagen de la lista y se completan por tandas).
      completo: true,
      // Firma del contenido: si no cambió nada, el panel no vuelve
      // a subir las 11 mil fichas y la app no las vuelve a bajar.
      hash: firmaCatalogo(publicables),
      // Cantidad arriba: el panel verifica lo publicado leyendo
      // solo hash/cantidad/fecha, sin bajar las 11 mil fichas.
      cantidad: publicables.length,
      fichas: publicables
    };
  }

  // Firma corta y estable de las fichas publicables (sin fecha):
  // cambia solo si cambia algún dato que ve la app.
  // v36: firma estable. Supabase (jsonb) reordena las claves al
  // guardar; con JSON.stringify directo la firma del panel no
  // calzaba con la del servidor y salía error 409 al finalizar.
  // Se firma el contenido con claves ordenadas siempre igual.
  function textoEstable(valor) {
    if (valor === null || typeof valor !== 'object') {
      return JSON.stringify(valor === undefined ? null : valor);
    }
    if (Array.isArray(valor)) {
      return '[' + valor.map(textoEstable).join(',') + ']';
    }
    return '{' + Object.keys(valor).sort()
      .filter(function (k) { return valor[k] !== undefined; })
      .map(function (k) {
        return JSON.stringify(k) + ':' + textoEstable(valor[k]);
      }).join(',') + '}';
  }
  function firmaCatalogo(fichas) {
    // v41: misma firma de siempre, pero sin armar un texto de
    // ~12 MB en memoria (eso congelaba el panel con 14.599
    // fichas): se firma pedazo a pedazo al recorrer.
    var h1 = 0x811c9dc5;
    var h2 = 0x01000193;
    var largo = 0;
    function alimentar(texto) {
      largo += texto.length;
      for (var i = 0; i < texto.length; i++) {
        var c = texto.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = (Math.imul(h2, 33) ^ c) >>> 0;
      }
    }
    function recorrer(valor) {
      if (valor === null || typeof valor !== 'object') {
        alimentar(JSON.stringify(valor === undefined ? null : valor));
        return;
      }
      if (Array.isArray(valor)) {
        alimentar('[');
        valor.forEach(function (v, i) {
          if (i) alimentar(',');
          recorrer(v);
        });
        alimentar(']');
        return;
      }
      alimentar('{');
      var primero = true;
      // v41: casi todas las fichas tienen la misma forma; el
      // orden de claves se cachea y no se ordena 14.599 veces.
      var claves = Object.keys(valor);
      var forma = claves.join('\u0001');
      var ordenadas = firmaCatalogo._formas &&
        firmaCatalogo._formas.get(forma);
      if (!ordenadas) {
        ordenadas = claves.slice().sort();
        if (!firmaCatalogo._formas) firmaCatalogo._formas = new Map();
        if (firmaCatalogo._formas.size > 200) {
          firmaCatalogo._formas.clear();
        }
        firmaCatalogo._formas.set(forma, ordenadas);
      }
      ordenadas.forEach(function (k) {
        if (valor[k] === undefined) return;
        if (!primero) alimentar(',');
        primero = false;
        alimentar(JSON.stringify(k) + ':');
        recorrer(valor[k]);
      });
      alimentar('}');
    }
    recorrer(fichas || []);
    return h1.toString(16) + '-' + h2.toString(16) + '-' + largo;
  }

  /*
   * v34 cuota con 100 amigos: cambios pequeños (delta) + CDN gratis.
   * El catálogo completo pesa ~8 MB; si 100 apps lo bajan de
   * Supabase en cada publicación son ~800 MB contra los 5 GB
   * gratis. Por eso:
   *  - delta (fila id=4): solo las fichas que cambiaron desde el
   *    hash que la app ya tiene; la app lo aplica y verifica el
   *    hash nuevo, y si no calza baja el completo (respaldo);
   *  - copia CDN (GitHub Pages, gratis): catalogo.json.gz +
   *    catalogo-meta.json que publica el automático de Supabase;
   *    la app la baja de ahí y Supabase no gasta nada.
   * Si el delta sería casi todo el catálogo, no vale: se devuelve
   * null y la app usa CDN o el completo de Supabase.
   */
  var MAX_FICHAS_DELTA = 4000;
  function crearDeltaCatalogo(fichasAntes, catalogoNuevo) {
    if (!Array.isArray(fichasAntes) || !catalogoNuevo ||
        !Array.isArray(catalogoNuevo.fichas)) return null;
    var antes = {};
    fichasAntes.forEach(function (f) {
      if (f && f.id != null) antes[String(f.id)] = JSON.stringify(f);
    });
    var cambiadas = [];
    var vistos = {};
    catalogoNuevo.fichas.forEach(function (f) {
      if (!f || f.id == null) return;
      vistos[String(f.id)] = true;
      if (antes[String(f.id)] !== JSON.stringify(f)) cambiadas.push(f);
    });
    var eliminadas = Object.keys(antes).filter(function (id) {
      return !vistos[id];
    });
    if (cambiadas.length > MAX_FICHAS_DELTA) return null;
    var sinRev = function (fichas) {
      return fichas.map(function (f) {
        var copia = {};
        Object.keys(f || {}).forEach(function (clave) {
          if (clave !== 'rev') copia[clave] = f[clave];
        });
        return copia;
      });
    };
    return {
      version: 1,
      tipo: 'delta',
      baseHash: firmaCatalogo(fichasAntes),
      baseHashSinRev: firmaCatalogo(sinRev(fichasAntes)),
      hashSinRev: firmaCatalogo(sinRev(catalogoNuevo.fichas)),
      hash: catalogoNuevo.hash || firmaCatalogo(catalogoNuevo.fichas),
      cantidad: catalogoNuevo.fichas.length,
      actualizado: catalogoNuevo.actualizado || '',
      completo: true,
      cambiadas: cambiadas,
      eliminadas: eliminadas
    };
  }

  // v36: publicar por partes chicas. Subir los ~9,9 MB de una
  // sola vez con la clave anon pasaba el tiempo límite de
  // Supabase y salía error 500 (el automático sí puede porque
  // usa service_role). Cada parte pesa poco, se reintenta sola
  // si falla y el catálogo se publica completo o nada al final.
  function partesPublicacionCatalogo(catalogo, maxFichas, maxBytes) {
    var fichas = (catalogo && catalogo.fichas) || [];
    var limiteFichas = Math.max(1, Number(maxFichas) || 500);
    var limiteBytes = Math.max(65536, Number(maxBytes) || 700000);
    var partes = [];
    var actual = [];
    var bytes = 2;
    fichas.forEach(function (f) {
      var peso = JSON.stringify(f).length + 1;
      if (actual.length &&
          (actual.length >= limiteFichas ||
           bytes + peso > limiteBytes)) {
        partes.push(actual);
        actual = [];
        bytes = 2;
      }
      actual.push(f);
      bytes += peso;
    });
    if (actual.length || !partes.length) partes.push(actual);
    return partes;
  }

  // v41: plan de subida con bytes por parte ya calculados una
  // sola vez; el panel sube 4 partes a la vez y arma cada cuerpo
  // recién cuando le toca (no 59 textos guardados en memoria).
  function planPublicacionCatalogo(catalogo) {
    var partes = partesPublicacionCatalogo(catalogo);
    var bytesPartes = partes.map(function (parte) {
      return JSON.stringify(parte).length + 512;
    });
    return {
      partes: partes,
      bytesPartes: bytesPartes,
      bytesTotales: bytesPartes.reduce(function (a, b) { return a + b; }, 0),
      concurrencia: 4
    };
  }

  // Copia para el CDN gratis: sin «rev» (marca interna del
  // automático que la app no usa) para que pese menos. El hash
  // sigue siendo el del catálogo publicado en Supabase.
  function catalogoParaCdn(catalogo) {
    if (!catalogo || !Array.isArray(catalogo.fichas)) return null;
    return {
      version: 1,
      actualizado: catalogo.actualizado || '',
      completo: true,
      hash: catalogo.hash || firmaCatalogo(catalogo.fichas),
      cantidad: catalogo.fichas.length,
      fichas: catalogo.fichas.map(function (f) {
        var copia = {};
        Object.keys(f || {}).forEach(function (clave) {
          if (clave !== 'rev') copia[clave] = f[clave];
        });
        return copia;
      })
    };
  }
  function metaCdnCatalogo(catalogo) {
    if (!catalogo || !Array.isArray(catalogo.fichas)) return null;
    return {
      hash: catalogo.hash || firmaCatalogo(catalogo.fichas),
      cantidad: catalogo.fichas.length,
      actualizado: catalogo.actualizado || '',
      archivo: 'catalogo.json.gz'
    };
  }

  /*
   * Publicación por tandas mientras se completa lo que falta.
   * OJO cuota: cada tanda sube el catálogo COMPLETO (~10 MB con
   * 11 mil fichas) y cada app lo baja entero; publicar cada 200
   * fichas quemaba los 5 GB gratis y Supabase devolvía 500 por
   * la carga. Ahora: mínimo 10 minutos entre tandas y avance de
   * 1.000 fichas (o 30 minutos con avance chico). Al terminar
   * siempre va la publicación final.
   */
  function debePublicarIncremental(o) {
    o = o || {};
    if (o.publicando) return false;
    var avance = (Number(o.completadas) || 0) -
      (Number(o.completadasAlPublicar) || 0);
    if (avance <= 0) return false;
    var desde = Number(o.msDesdeUltimaPublicacion) || 0;
    if (desde < 600000) return false;
    if (avance >= 1000) return true;
    return avance >= 20 && desde >= 1800000;
  }

  /* ------------------------------------------------------------------ */
  /* Destacadas por tendencia TMDb                                       */
  /* ------------------------------------------------------------------ */

  // Una destacada automática solo entra si se verá como Netflix:
  // logo del título + fondo confirmado sin nombre.
  function elegibleDestacadaTendencia(ficha) {
    return !!(ficha && ficha.logo && ficha.fondo &&
      (ficha._fondoSinTextoTmdb || ficha.fondoSinTexto));
  }

  /* Destacadas a mano (Erick elige en el panel): máximo 3
   * películas + 3 series, SOLO del año en curso (las viejas no
   * se pueden elegir), con orden 1 a 3 dentro de cada tipo.
   * Mandan sobre la tendencia: la tendencia completa los
   * puestos que falten. Se publican como destacadaManual +
   * ordenDestacadaManual y la app las muestra primero. */
  var MAX_MANUALES_POR_TIPO = 3;

  function anioEnCurso(anio) {
    var n = parseInt(anio, 10);
    return n > 0 ? n : new Date().getFullYear();
  }

  function tipoFicha(ficha) {
    return ficha && ficha.tipo === 'serie' ? 'serie' : 'pelicula';
  }

  // Orden guardado de una manual (acepta los nombres publicados
  // e importados); null si no trae orden válido de 1 a 3.
  function ordenDestacadaManualDe(ficha) {
    if (!ficha) return null;
    var n = parseInt(
      ficha._ordenDestacadaManual != null
        ? ficha._ordenDestacadaManual
        : (ficha.ordenDestacadaManual != null
          ? ficha.ordenDestacadaManual
          : (ficha.ordenDestacada != null
            ? ficha.ordenDestacada
            : ficha.destacadaManualOrden)), 10);
    return (n >= 1 && n <= MAX_MANUALES_POR_TIPO) ? n : null;
  }

  function esManual(ficha) {
    return !!(ficha && (ficha._destacadaManual || ficha.destacadaManual));
  }

  // Solo año en curso, película o serie. Sin año no se puede
  // saber si es nueva: tampoco entra (sin películas viejas).
  function puedeSerDestacadaManual(ficha, anioActual) {
    return !!(ficha && Number(ficha.anio) === anioEnCurso(anioActual));
  }

  // Manuales vigentes por tipo, en el orden de Erick.
  function destacadasManuales(fichas, anioActual) {
    var salida = { pelicula: [], serie: [] };
    (fichas || []).forEach(function (f, indice) {
      if (!esManual(f) || !puedeSerDestacadaManual(f, anioActual)) return;
      salida[tipoFicha(f)].push({ ficha: f, indice: indice });
    });
    ['pelicula', 'serie'].forEach(function (tipo) {
      salida[tipo] = salida[tipo].sort(function (a, b) {
        var oa = ordenDestacadaManualDe(a.ficha);
        var ob = ordenDestacadaManualDe(b.ficha);
        return ((oa == null ? 99 : oa) - (ob == null ? 99 : ob)) ||
          (a.indice - b.indice);
      }).slice(0, MAX_MANUALES_POR_TIPO)
        .map(function (x) { return x.ficha; });
    });
    return salida;
  }

  // Deja las manuales según la regla: fuera las de otro año o
  // sin año, máximo 3 por tipo y orden 1..n sin huecos. Las
  // marcas manuales viejas (de antes de esta sección) que no
  // cumplan se quitan solas. Devuelve cuántas quedaron.
  function normalizarDestacadasManuales(fichas, anioActual) {
    var vigentes = destacadasManuales(fichas, anioActual);
    var quedan = new Set();
    ['pelicula', 'serie'].forEach(function (tipo) {
      vigentes[tipo].forEach(function (f, i) {
        quedan.add(f);
        f._destacadaManual = true;
        f._ordenDestacadaManual = i + 1;
        // Manual manda: no lleva puesto de tendencia encima.
        f.tendencia = null;
      });
    });
    (fichas || []).forEach(function (f) {
      if (esManual(f) && !quedan.has(f)) {
        f._destacadaManual = false;
        f.destacadaManual = false;
        f._ordenDestacadaManual = null;
      }
      recalcularDestacada(f);
    });
    return vigentes.pelicula.length + vigentes.serie.length;
  }

  function buscarPorId(fichas, id) {
    var lista = fichas || [];
    for (var i = 0; i < lista.length; i++) {
      if (lista[i] && lista[i].id === id) return lista[i];
    }
    return null;
  }

  // Elegir una a mano. Motivos: ok, ya-estaba, no-existe,
  // otro-anio (vieja o sin año) y lleno (ya hay 3 de su tipo).
  function elegirDestacadaManual(fichas, id, anioActual) {
    var anio = anioEnCurso(anioActual);
    normalizarDestacadasManuales(fichas, anio);
    var ficha = buscarPorId(fichas, id);
    if (!ficha) return { ok: false, motivo: 'no-existe', anio: anio };
    if (esManual(ficha)) {
      return { ok: true, motivo: 'ya-estaba', ficha: ficha, anio: anio };
    }
    if (!puedeSerDestacadaManual(ficha, anio)) {
      return { ok: false, motivo: 'otro-anio', ficha: ficha, anio: anio };
    }
    var tipo = tipoFicha(ficha);
    var actuales = destacadasManuales(fichas, anio)[tipo];
    if (actuales.length >= MAX_MANUALES_POR_TIPO) {
      return { ok: false, motivo: 'lleno', ficha: ficha, anio: anio };
    }
    ficha._destacadaManual = true;
    ficha._ordenDestacadaManual = actuales.length + 1;
    ficha.tendencia = null;
    recalcularDestacada(ficha);
    return { ok: true, motivo: 'ok', ficha: ficha, anio: anio };
  }

  function quitarDestacadaManual(fichas, id, anioActual) {
    var ficha = buscarPorId(fichas, id);
    if (!ficha || !esManual(ficha)) {
      return { ok: false, motivo: 'no-estaba', ficha: ficha || null };
    }
    ficha._destacadaManual = false;
    ficha.destacadaManual = false;
    ficha._ordenDestacadaManual = null;
    recalcularDestacada(ficha);
    normalizarDestacadasManuales(fichas, anioActual);
    return { ok: true, motivo: 'ok', ficha: ficha };
  }

  // Subir (-1) o bajar (+1) dentro de su tipo.
  function moverDestacadaManual(fichas, id, direccion, anioActual) {
    normalizarDestacadasManuales(fichas, anioActual);
    var ficha = buscarPorId(fichas, id);
    if (!ficha || !esManual(ficha)) {
      return { ok: false, motivo: 'no-estaba', ficha: ficha || null };
    }
    var lista = destacadasManuales(fichas, anioActual)[tipoFicha(ficha)];
    var i = lista.indexOf(ficha);
    var j = i + (direccion < 0 ? -1 : 1);
    if (i === -1 || j < 0 || j >= lista.length) {
      return { ok: false, motivo: 'borde', ficha: ficha };
    }
    var otra = lista[j];
    var orden = ficha._ordenDestacadaManual;
    ficha._ordenDestacadaManual = otra._ordenDestacadaManual;
    otra._ordenDestacadaManual = orden;
    normalizarDestacadasManuales(fichas, anioActual);
    return { ok: true, motivo: 'ok', ficha: ficha };
  }

  // Buscar para elegir: con texto salen también las viejas (el
  // panel las muestra sin poder elegirlas, con aviso simple);
  // sin texto salen las del año en curso para escoger directo.
  function buscarParaDestacadaManual(fichas, texto, anioActual, limite) {
    var anio = anioEnCurso(anioActual);
    var clave = claveTitulo(texto || '');
    var tope = limite > 0 ? limite : 30;
    var salida = [];
    var lista = fichas || [];
    for (var i = 0; i < lista.length && salida.length < tope; i++) {
      var f = lista[i];
      if (!f) continue;
      if (clave) {
        if (claveTitulo(f.titulo).indexOf(clave) === -1) continue;
      } else if (!puedeSerDestacadaManual(f, anio)) {
        continue;
      }
      salida.push(f);
    }
    // Sin texto: películas y series del año, por título.
    if (!clave) {
      salida.sort(function (a, b) {
        return (tipoFicha(a) === tipoFicha(b)
          ? String(a.titulo).localeCompare(String(b.titulo))
          : (tipoFicha(a) === 'pelicula' ? -1 : 1));
      });
    }
    return salida;
  }

  function recalcularDestacada(ficha) {
    if (!ficha) return ficha;
    if (ficha._destacadaManual === undefined) {
      // Catálogos anteriores: la marca vieja era manual, salvo que
      // ya trajera puesto de tendencia.
      ficha._destacadaManual = !!ficha.destacada && ficha.tendencia == null;
    }
    if (ficha.destacadaManual && !ficha._destacadaManual) {
      ficha._destacadaManual = true;
    }
    if (!ficha._destacadaManual) ficha._ordenDestacadaManual = null;
    if (!elegibleDestacadaTendencia(ficha)) ficha.tendencia = null;
    ficha.destacada = !!ficha._destacadaManual || ficha.tendencia != null;
    return ficha;
  }

  // Elegible para destacada automática: logo + fondo sin nombre
  // Y reproducible (sin link no se destaca nada).
  function elegibleDestacada(ficha) {
    return elegibleDestacadaTendencia(ficha) && esReproducible(ficha);
  }

  function hashTexto(texto) {
    var h = 0x811c9dc5;
    var t = String(texto || '');
    for (var i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  // Bolsa de respaldo 3+3: ya elegibles y reproducibles, más
  // recientes primero, rotando según la semana (fijas esa semana,
  // distintas la siguiente).
  function bolsaRespaldo(fichas, tipo, semana, excluir) {
    var bolsa = (fichas || []).filter(function (f) {
      return (f.tipo === 'serie' ? 'serie' : 'pelicula') === tipo &&
        !esManual(f) &&
        elegibleDestacada(f) && !(excluir && excluir.has(f));
    }).sort(function (a, b) {
      return ((b.anio || 0) - (a.anio || 0)) ||
        String(a.titulo).localeCompare(String(b.titulo));
    }).slice(0, 12);
    if (!bolsa.length) return bolsa;
    var desde = (hashTexto(semana || claveSemana(new Date()) || '') * 3) %
      bolsa.length;
    return bolsa.slice(desde).concat(bolsa.slice(0, desde));
  }

  /*
   * Cruce tendencias <-> catálogo (sin tocar las fichas):
   * por tmdb_id y tipo, o por título normalizado de comparación
   * («Duna 3» = «Duna: parte tres») con año compatible (±1).
   * Si la ficha ya tiene otro tmdb_id, NO cruza por título.
   * Devuelve candidatos reproducibles ordenados por puesto.
   */
  function cruzarTendencias(fichas, tendencias) {
    var porId = { pelicula: new Map(), serie: new Map() };
    var porTitulo = { pelicula: new Map(), serie: new Map() };
    ['pelicula', 'serie'].forEach(function (tipo) {
      ((tendencias && tendencias[tipo]) || []).forEach(function (item, i) {
        var id = (item && typeof item === 'object') ? item.id : item;
        var puesto = (item && typeof item === 'object' && item.puesto)
          ? item.puesto : i + 1;
        var entrada = {
          id: id != null ? Number(id) : null, puesto: puesto,
          anio: (item && item.anio) || null
        };
        if (entrada.id != null && !porId[tipo].has(entrada.id)) {
          porId[tipo].set(entrada.id, entrada);
        }
        if (item && typeof item === 'object') {
          [item.titulo, item.tituloOriginal].forEach(function (t) {
            var clave = claveComparacion(t);
            if (clave && !porTitulo[tipo].has(clave)) {
              porTitulo[tipo].set(clave, entrada);
            }
          });
        }
      });
    });
    var candidatos = { pelicula: [], serie: [] };
    var coincidencias = 0;
    (fichas || []).forEach(function (ficha) {
      var tipo = ficha.tipo === 'serie' ? 'serie' : 'pelicula';
      var entrada = null;
      if (ficha.tmdb_id != null) {
        entrada = porId[tipo].get(Number(ficha.tmdb_id)) || null;
      } else {
        var porT = porTitulo[tipo].get(claveComparacion(ficha.titulo));
        if (porT && (!porT.anio || !ficha.anio ||
            Math.abs(Number(porT.anio) - Number(ficha.anio)) <= 1)) {
          entrada = porT;
        }
      }
      if (!entrada) return;
      coincidencias++;
      if (!esReproducible(ficha)) return;
      candidatos[tipo].push({
        ficha: ficha, puesto: entrada.puesto,
        idTendencia: entrada.id, anioTendencia: entrada.anio,
        respaldo: false
      });
    });
    ['pelicula', 'serie'].forEach(function (tipo) {
      candidatos[tipo].sort(function (a, b) {
        return (a.puesto - b.puesto) ||
          ((elegibleDestacada(b.ficha) ? 1 : 0) -
           (elegibleDestacada(a.ficha) ? 1 : 0)) ||
          String(a.ficha.titulo).localeCompare(String(b.ficha.titulo));
      });
    });
    return { candidatos: candidatos, coincidencias: coincidencias };
  }

  /*
   * VÍA RÁPIDA: elige SOLO las 3 películas + 3 series a completar
   * (las de mejor puesto en tendencia que estén en el catálogo y
   * sean reproducibles; si faltan, respaldo ya elegible rotando
   * por semana). El panel completa solo esas 6 y publica el
   * catálogo COMPLETO; el resto sigue en segundo plano.
   * Sin duplicar: una ficha y un tmdb_id de tendencia, una vez.
   */
  function seleccionarCandidatasTendencia(fichas, tendencias, opciones) {
    opciones = opciones || {};
    var limite = opciones.limitePorTipo || 3;
    normalizarDestacadasManuales(fichas || [], opciones.anioActual);
    var manuales = destacadasManuales(fichas || [], opciones.anioActual);
    var cruce = cruzarTendencias(fichas, tendencias);
    var elegidas = { pelicula: [], serie: [] };
    var fichasUsadas = new Set();
    var idsUsados = { pelicula: new Set(), serie: new Set() };
    ['pelicula', 'serie'].forEach(function (tipo) {
      // Primero las de Erick (a completar logo/fondo si les
      // falta); la tendencia solo llena los puestos libres.
      manuales[tipo].forEach(function (ficha) {
        if (elegidas[tipo].length >= limite) return;
        if (!esReproducible(ficha)) return;
        fichasUsadas.add(ficha);
        if (ficha.tmdb_id != null) idsUsados[tipo].add(Number(ficha.tmdb_id));
        elegidas[tipo].push({
          ficha: ficha,
          puesto: ordenDestacadaManualDe(ficha) || elegidas[tipo].length + 1,
          idTendencia: ficha.tmdb_id != null ? Number(ficha.tmdb_id) : null,
          manual: true, respaldo: false
        });
      });
      cruce.candidatos[tipo].forEach(function (c) {
        if (elegidas[tipo].length >= limite) return;
        if (esManual(c.ficha)) return;
        if (fichasUsadas.has(c.ficha)) return;
        if (c.idTendencia != null && idsUsados[tipo].has(c.idTendencia)) return;
        fichasUsadas.add(c.ficha);
        if (c.idTendencia != null) idsUsados[tipo].add(c.idTendencia);
        elegidas[tipo].push(c);
      });
      if (elegidas[tipo].length < limite) {
        bolsaRespaldo(fichas, tipo, opciones.semana, fichasUsadas)
          .forEach(function (ficha) {
            if (elegidas[tipo].length >= limite) return;
            if (fichasUsadas.has(ficha)) return;
            fichasUsadas.add(ficha);
            elegidas[tipo].push({
              ficha: ficha,
              puesto: 50 + elegidas[tipo].length + 1,
              idTendencia: ficha.tmdb_id != null ? Number(ficha.tmdb_id) : null,
              respaldo: true
            });
          });
      }
    });
    return {
      pelicula: elegidas.pelicula,
      serie: elegidas.serie,
      coincidencias: cruce.coincidencias,
      total: elegidas.pelicula.length + elegidas.serie.length
    };
  }

  /*
   * aplicarTendenciasTMDb(fichas, tendencias, opciones?)
   * Marca tendencia=puesto solo en las 3+3 elegibles (logo, fondo
   * sin nombre, reproducible), en orden de puesto: si una película
   * nueva llega al puesto 1 y está en el catálogo, queda primera.
   * Las que salieron pierden la marca; la manual no se toca.
   * Si no cruzan 3+3, respaldo rotando por semana (opciones.semana).
   */
  function aplicarTendenciasTMDb(fichas, tendencias, opciones) {
    opciones = opciones || {};
    normalizarDestacadasManuales(fichas || [], opciones.anioActual);
    var manuales = destacadasManuales(fichas || [], opciones.anioActual);
    var cruce = cruzarTendencias(fichas, tendencias);
    var r = {
      coincidencias: cruce.coincidencias, destacadas: 0,
      peliculas: 0, series: 0, sinLogoOFondo: 0, quitadas: 0,
      fueraDeTop: 0, respaldo: 0, tendenciaReal: 0, manuales: 0,
      titulos: []
    };
    var antes = new Map();
    (fichas || []).forEach(function (f) {
      antes.set(f, f.tendencia != null);
      f.tendencia = null;
    });
    var fichasUsadas = new Set();
    var idsUsados = { pelicula: new Set(), serie: new Set() };
    ['pelicula', 'serie'].forEach(function (tipo) {
      // Las manuales ocupan sus puestos primero; tendencia
      // completa solo hasta 3 por tipo.
      var puestas = 0;
      manuales[tipo].forEach(function (ficha) {
        if (!esReproducible(ficha)) return;
        fichasUsadas.add(ficha);
        if (ficha.tmdb_id != null) idsUsados[tipo].add(Number(ficha.tmdb_id));
        puestas++;
        r.destacadas++; r.manuales++;
        if (tipo === 'serie') r.series++; else r.peliculas++;
        r.titulos.push({ titulo: ficha.titulo, tipo: tipo,
          puesto: ordenDestacadaManualDe(ficha) || puestas,
          manual: true, respaldo: false });
      });
      cruce.candidatos[tipo].forEach(function (c) {
        if (esManual(c.ficha)) return;
        if (fichasUsadas.has(c.ficha)) return;
        if (c.idTendencia != null && idsUsados[tipo].has(c.idTendencia)) {
          r.fueraDeTop++;
          return;
        }
        if (!elegibleDestacada(c.ficha)) { r.sinLogoOFondo++; return; }
        if (puestas >= 3) { r.fueraDeTop++; return; }
        fichasUsadas.add(c.ficha);
        if (c.idTendencia != null) idsUsados[tipo].add(c.idTendencia);
        if (c.ficha.tmdb_id == null && c.idTendencia != null) {
          c.ficha.tmdb_id = c.idTendencia;
        }
        c.ficha.tendencia = c.puesto;
        puestas++;
        r.destacadas++; r.tendenciaReal++;
        if (tipo === 'serie') r.series++; else r.peliculas++;
        r.titulos.push({ titulo: c.ficha.titulo, tipo: tipo,
          puesto: c.puesto, respaldo: false });
      });
      if (puestas < 3) {
        bolsaRespaldo(fichas, tipo, opciones.semana, fichasUsadas)
          .slice(0, 3 - puestas).forEach(function (ficha, i) {
            fichasUsadas.add(ficha);
            ficha.tendencia = 50 + puestas + i + 1;
            r.destacadas++; r.respaldo++;
            if (tipo === 'serie') r.series++; else r.peliculas++;
            r.titulos.push({ titulo: ficha.titulo, tipo: tipo,
              puesto: ficha.tendencia, respaldo: true });
          });
      }
    });
    r.titulos.sort(function (a, b) {
      if (a.tipo !== b.tipo) return a.tipo === 'pelicula' ? -1 : 1;
      return ((b.manual ? 1 : 0) - (a.manual ? 1 : 0)) ||
        (a.puesto - b.puesto);
    });
    (fichas || []).forEach(function (ficha) {
      // La manual sigue destacada aunque pierda el puesto de
      // tendencia: no cuenta como quitada.
      if (antes.get(ficha) && ficha.tendencia == null &&
          !esManual(ficha)) r.quitadas++;
      recalcularDestacada(ficha);
    });
    return r;
  }

  /*
   * tendencias.json: destacadas de la semana SIN abrir el panel.
   * Formato exacto documentado en README; la app lo lee y pone
   * las destacadas en orden de puesto (puesto 1 primero).
   */
  function crearTendenciasJson(fichas, semana, fecha) {
    var fechaUso = fecha instanceof Date ? fecha : new Date();
    var anioUso = fechaUso.getFullYear();
    var mesUso = anioUso + '-' +
      String(fechaUso.getMonth() + 1).padStart(2, '0');
    normalizarDestacadasManuales(fichas || [], anioUso);
    function lista(tipo) {
      var vistas = new Set();
      return (fichas || [])
        .filter(function (f) {
          // Solo este año (películas y series); las manuales de
          // Erick van primero y la tendencia completa hasta 3.
          if (f.anio && Number(f.anio) !== anioUso) return false;
          if (esManual(f) && Number(f.anio) !== anioUso) return false;
          return (f.tipo === 'serie' ? 'serie' : 'pelicula') === tipo &&
            (esManual(f) || f.tendencia != null) && esReproducible(f);
        })
        .sort(function (a, b) {
          return ((esManual(b) ? 1 : 0) - (esManual(a) ? 1 : 0)) ||
            ((esManual(a)
              ? (ordenDestacadaManualDe(a) || 99)
              : a.tendencia) -
             (esManual(b)
              ? (ordenDestacadaManualDe(b) || 99)
              : b.tendencia));
        })
        .filter(function (f) {
          var clave = f.tmdb_id != null ? 'id|' + f.tmdb_id
            : 't|' + claveComparacion(f.titulo) + '|' + (f.anio || '');
          if (vistas.has(clave)) return false;
          vistas.add(clave);
          return true;
        })
        .slice(0, 3)
        .map(function (f, i) {
          return {
            puesto: esManual(f)
              ? (ordenDestacadaManualDe(f) || i + 1) : f.tendencia,
            destacadaManual: esManual(f),
            ordenDestacadaManual: esManual(f)
              ? ordenDestacadaManualDe(f) : null,
            ordenDestacada: esManual(f)
              ? ordenDestacadaManualDe(f) : null,
            titulo: f.titulo || '',
            anio: f.anio || null,
            tmdb_id: f.tmdb_id != null ? Number(f.tmdb_id) : null,
            logo: f.logo || '',
            // Solo fondo sin nombre; el nombre logo queda igual.
            fondo: (f._fondoSinTextoTmdb || f.fondoSinTexto)
              ? (f.fondo || '') : '',
            fondoSinTexto: !!(f._fondoSinTextoTmdb || f.fondoSinTexto),
            trailer: f.trailer || '',
            portada: f.portada || '',
            mes: tipo === 'serie' ? mesUso : undefined,
            id: f.id || ''
          };
        });
    }
    return {
      semana: semana || claveSemana(fechaUso),
      mes: mesUso,
      actualizado: fechaUso.toISOString(),
      peliculas: lista('pelicula'),
      series: lista('serie')
    };
  }

  /*
   * Publicar: catálogo COMPLETO o nada (v21). Nunca un subconjunto,
   * nunca mientras TMDb/tendencias/importación siguen trabajando,
   * nunca si el catálogo cambió, nunca un catálogo mucho más chico
   * que el ya publicado y nunca sin sesión cuando la seguridad
   * «publicar solo Erick» está activada. El panel pasa los conteos
   * REALES (fichas en el panel contra fichas que saldrían).
   */
  function decisionPublicacion(o) {
    o = o || {};
    if (o.otraPestana) return { puede: false, motivo: 'otra-pestana' };
    // Por tandas (incremental) sí se publica mientras TMDb sigue
    // completando SOLO lo que falta: la foto que se sube es el
    // catálogo COMPLETO con lo ya listo; lo que se complete
    // después entra en la siguiente tanda. Tendencias e
    // importación siguen bloqueando: mueven el catálogo entero.
    if ((o.tmdbTrabajando && !o.incremental) ||
        o.tendenciasTrabajando || o.importando ||
        o.secuenciaTrabajando) {
      return { puede: false, motivo: 'trabajando' };
    }
    if (o.errores) return { puede: false, motivo: 'errores' };
    if (!o.cantidadFichas && !o.borradoConfirmado)
      return { puede: false, motivo: 'sin-catalogo' };
    if (o.cantidadPublicar !== o.cantidadFichas) {
      return { puede: false, motivo: 'incompleto' };
    }
    if (o.catalogoCambio ||
        (o.cantidadAlEmpezar != null &&
         o.cantidadAlEmpezar !== o.cantidadFichas)) {
      return { puede: false, motivo: 'cambio' };
    }
    var yaPublicado = Math.max(
      Number(o.cantidadUltimoPublicado) || 0,
      Number(o.cantidadPublicadaActual) || 0);
    // v66 anti-resurrección: si lo publicado es el catálogo
    // viejo de un dispositivo y este panel ya trajo el actual
    // del servidor, republicar el actual (menor) restaura.
    if (!o.borradoConfirmado && !o.restaurarActual &&
        yaPublicado >= 100 &&
        o.cantidadPublicar < yaPublicado * 0.5) {
      return { puede: false, motivo: 'menor-que-publicado',
               yaPublicado: yaPublicado };
    }
    if (o.authRequerida && !o.tieneSesion) {
      return { puede: false, motivo: 'sin-sesion' };
    }
    return { puede: true, motivo: 'completo' };
  }

  // Compatibilidad: la vía rápida usa la misma decisión.
  function puedePublicarAutomatico(o) {
    return decisionPublicacion(o);
  }

  /*
   * Conexión Supabase segura: solo https (http solo en localhost
   * para pruebas), sin credenciales en la URL y jamás la clave
   * secreta/service_role en el panel: solo la anon pública.
   * Las claves nuevas sb_publishable_… sí valen; sb_secret_… no.
   */
  function rolDeClaveJwt(clave) {
    var partes = String(clave || '').split('.');
    if (partes.length !== 3) return '';
    try {
      var b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var texto = typeof atob === 'function'
        ? atob(b64)
        : Buffer.from(b64, 'base64').toString('utf8');
      var datos = JSON.parse(texto);
      return String(datos.role || '');
    } catch (e) { return ''; }
  }
  function validarConexionSupabase(url, anon) {
    var u = String(url || '').trim().replace(/\/+$/, '');
    var clave = String(anon || '').trim();
    if (!u || !clave) return { ok: false, motivo: 'faltan-datos' };
    var parsed;
    try { parsed = new URL(u); } catch (e) {
      return { ok: false, motivo: 'url-invalida' };
    }
    var local = parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
      return { ok: false, motivo: 'url-no-segura' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, motivo: 'url-con-clave' };
    }
    if (/^sb_secret_/i.test(clave) ||
        rolDeClaveJwt(clave) === 'service_role') {
      return { ok: false, motivo: 'clave-secreta' };
    }
    return { ok: true, motivo: 'ok', url: u };
  }

  // Semana ISO (lunes a domingo) de una fecha 'YYYY-MM-DD' o Date.
  function claveSemana(fecha) {
    var d;
    if (fecha instanceof Date) d = new Date(fecha.getTime());
    else {
      var m = String(fecha || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (!m) return null;
      d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    }
    var dia = (d.getUTCDay() + 6) % 7; // lunes = 0
    d.setUTCDate(d.getUTCDate() - dia + 3); // jueves de esta semana
    var anio = d.getUTCFullYear();
    var primerJueves = new Date(Date.UTC(anio, 0, 4));
    var diaPJ = (primerJueves.getUTCDay() + 6) % 7;
    primerJueves.setUTCDate(primerJueves.getUTCDate() - diaPJ + 3);
    var semana = 1 + Math.round((d - primerJueves) / (7 * 86400000));
    return anio + '-S' + (semana < 10 ? '0' : '') + semana;
  }

  /*
   * decisionAutoTendencia({ activa, tieneClave, cantidadFichas,
   *   pendientes, ultimaSemana, semanaActual, ultimaFecha, hoy })
   * Al abrir: si falta completar algo, se completa y publica; si ya
   * está completo, las tendencias se renuevan una vez por semana.
   */
  function decisionAutoTendencia(opciones) {
    opciones = opciones || {};
    if (opciones.activa === false) return { hacer: false, motivo: 'apagado' };
    if (!opciones.cantidadFichas) return { hacer: false, motivo: 'sin-catalogo' };
    // Lo ya completado en el panel se guarda en la app DE UNA VEZ,
    // sin esperar a que termine todo ni a la próxima semana, y
    // aunque falte la clave TMDb (publicar no la necesita).
    if (opciones.sinPublicar) return { hacer: true, motivo: 'sin-publicar' };
    if (!opciones.tieneClave) return { hacer: false, motivo: 'sin-clave' };
    if (opciones.pendientes > 0) return { hacer: true, motivo: 'pendientes' };
    var ultima = opciones.ultimaSemana ||
      (opciones.ultimaFecha ? claveSemana(opciones.ultimaFecha) : null);
    var actual = opciones.semanaActual ||
      (opciones.hoy ? claveSemana(opciones.hoy) : null);
    if (ultima && actual && ultima === actual) {
      return { hacer: false, motivo: 'ya-semana' };
    }
    return { hacer: true, motivo: 'toca' };
  }

  /*
   * Orden del automático (guardar DE UNA VEZ primero):
   * 1) publicar-ya: todo lo que ya está guardado en el panel se
   *    publica COMPLETO al instante, sin esperar a TMDb. Si la
   *    firma no cambió, no se sube nada.
   * 2) tendencias de la semana (si tocan): completar SOLO las 6
   *    destacadas y publicar completo otra vez.
   * 3) portadas/completar SOLO lo que falta, en segundo plano,
   *    publicando por tandas lo que se va completando.
   * 4) publicar-final al terminar, aunque alguna ficha haya
   *    fallado: lo completado no se queda esperando.
   * Sin clave TMDb solo se publica lo guardado.
   */
  function planAutomatico(o) {
    o = o || {};
    if (o.sinClave) return ['publicar-ya'];
    // Cuota: si van tendencias, una sola publicación después de
    // ellas (no publicar-ya + publicar = 2 subidas completas).
    var pasos = o.tendenciasHechas
      ? ['publicar-ya']
      : ['tendencias-rapidas', 'publicar'];
    if (o.pendientesPortadas > 0) pasos.push('portadas');
    if (o.pendientesCompletar > 0 || o.pendientesPortadas > 0) {
      pasos.push('completar');
    }
    if (pasos.indexOf('portadas') !== -1 ||
        pasos.indexOf('completar') !== -1) {
      pasos.push('publicar-final');
    }
    return pasos;
  }

  // Reintento solo ante fallos pasajeros: sin internet, límite
  // (429) o servidor caído (5xx). Clave mala o 4xx no se reintentan.
  function debeReintentar(codigo, intento) {
    if (intento >= 3) return false;
    // Error 500 subiendo el catálogo completo: reintentar rápido
    // solo carga más a Supabase. Máximo 2 intentos y con espera.
    if (codigo === 'servidor' && intento >= 1) return false;
    return codigo === 'red' || codigo === 'timeout' ||
      codigo === 'limite' || codigo === 'servidor' ||
      codigo === 'respuesta-invalida';
  }
  function esperaReintentoMs(intento) {
    return [15000, 60000, 180000][Math.min(intento, 2)] || 180000;
  }

  // Reintento automático general: nunca se rinde dejando un aviso
  // viejo pegado. Sube la espera hasta 5 minutos y sigue mientras
  // el automático esté prendido y el panel abierto.
  function esperaReintentoAutoMs(intento) {
    var esperas = [15000, 30000, 60000, 120000, 300000];
    var indice = Math.max(0, Math.min(Number(intento) || 0,
      esperas.length - 1));
    return esperas[indice];
  }

  function esErrorReintentable(codigo) {
    return ['red', 'timeout', 'limite', 'servidor',
      'respuesta-invalida', 'verificacion', 'lectura', 'trabajando',
      'cambio']
      .indexOf(codigo || '') !== -1;
  }

  /*
   * Error real, en simple: no todo fallo es «sin internet».
   * Un 403/404 es respuesta del servicio; un TypeError de fetch
   * con internet puede ser Brave/red bloqueando ese dominio.
   * Devuelve mensaje listo para Erick y si vale reintentar solo.
   */
  function detalleErrorReal(error, servicioPorDefecto) {
    error = error || {};
    var codigo = error.codigo || 'desconocido';
    var servicio = error.servicio || servicioPorDefecto || 'el servicio';
    var estado = Number(error.estado) || 0;
    var sufijoEstado = estado ? ' (error ' + estado + ')' : '';
    var mensaje;
    if (codigo === 'red' && error.sinInternet) {
      mensaje = 'No hay internet ahora. Cuando vuelva, sigo solo.';
    } else if (codigo === 'red') {
      mensaje = 'No pude conectar con ' + servicio + '. Tu internet ' +
        'puede estar bien: Brave o tu red está bloqueando esa conexión.';
    } else if (codigo === 'timeout') {
      mensaje = servicio + ' tardó demasiado en responder' +
        sufijoEstado + '. No es que no tengas internet.';
    } else if (codigo === 'limite') {
      mensaje = servicio + ' pidió esperar un poco por muchos pedidos' +
        sufijoEstado + '.';
    } else if (codigo === 'servidor') {
      mensaje = servicio + ' está fallando ahora' + sufijoEstado +
        '. No es tu internet.';
    } else if (codigo === 'http') {
      mensaje = servicio + ' rechazó el pedido' + sufijoEstado +
        '. No es tu internet.';
    } else if (codigo === 'respuesta-invalida') {
      mensaje = servicio + ' respondió algo que no pude leer' +
        sufijoEstado + '.';
    } else if (codigo === 'clave-mala') {
      mensaje = 'TMDb rechazó la clave' + sufijoEstado +
        '. Revísala en la sección 4.';
    } else if (codigo === 'sin-clave') {
      mensaje = 'Falta tu clave TMDb. Guárdala una vez en la sección 4.';
    } else if (codigo === 'sin-permiso') {
      mensaje = 'Supabase no dejó publicar' + sufijoEstado +
        '. Inicia sesión con tu cuenta en la sección 6.';
    } else if (codigo === 'sin-sesion' || codigo === 'sesion') {
      mensaje = 'No publiqué: inicia sesión con tu cuenta en la sección 6.';
    } else if (codigo === 'verificacion') {
      mensaje = 'Subí el catálogo, pero no pude verificar que quedó ' +
        'completo en Supabase.';
    } else if (codigo === 'lectura') {
      mensaje = 'No pude leer lo publicado en Supabase' +
        sufijoEstado + ' para verificarlo.';
    } else if (codigo === 'cambio') {
      mensaje = 'El catálogo cambió mientras trabajaba. No publiqué a medias.';
    } else if (codigo === 'base-cambio') {
      mensaje = 'El servidor publicó algo nuevo mientras subía ' +
        'lo tuyo. No pisé nada: se reintenta solo.';
    } else if (codigo === 'menor-que-publicado') {
      mensaje = 'No publiqué un catálogo más chico que el que ya está en tu app.';
    } else if (codigo === 'cancelado' || codigo === 'detenido') {
      mensaje = 'Automático apagado. No se publicó nada a medias.';
    } else if (codigo === 'otra-pestana') {
      mensaje = 'Otra pestaña del panel guardó cambios. Recarga esta pestaña.';
    } else if (codigo === 'trabajando') {
      mensaje = 'Todavía hay un trabajo en curso. No publico a medias.';
    } else if (codigo === 'incompleto') {
      mensaje = 'No publiqué un catálogo incompleto: hay fichas sin link.';
    } else if (codigo === 'sin-catalogo') {
      mensaje = 'No hay fichas con link para publicar. Importa tu lista en la sección 1.';
    } else if (codigo === 'faltan-partes' ||
        codigo === 'parte-no-calza' ||
        codigo === 'catalogo-no-calza') {
      mensaje = 'Supabase no armó el catálogo completo' +
        sufijoEstado + '. No publiqué incompleto: tu app sigue ' +
        'con lo anterior. Toca Publicar otra vez.';
    } else if (codigo === 'funcion-vieja') {
      mensaje = 'Falta actualizar la función de Supabase a la v41 ' +
        'para publicar por partes, guardar la memoria permanente y usar tu clave TMDb oculta en el servidor. No publiqué incompleto.';
    } else if (codigo === 'conexion-invalida') {
      mensaje = 'La conexión de Supabase no está bien puesta en la sección 6.';
    } else {
      mensaje = 'Algo falló en ' + servicio + sufijoEstado +
        '. No lo llamo falta de internet porque no fue eso.';
    }
    return {
      codigo: codigo,
      servicio: servicio,
      estado: estado || null,
      reintentable: esErrorReintentable(codigo),
      mensaje: mensaje
    };
  }

  /* ------------------------------------------------------------------ */
  /* TMDb: ayudas puras (la búsqueda con fetch vive en panel.js)         */
  /* ------------------------------------------------------------------ */


  /* v39: clave TMDb guardada OCULTA en el servidor. El panel
   * nunca la recibe de vuelta: solo sabe si está guardada y
   * pide a la función las rutas TMDb permitidas. Estas ayudas
   * puras son la misma lista blanca que aplica el backend. */
  function rutaTmdbPermitida(ruta) {
    ruta = String(ruta || '');
    return /^(search\/(movie|tv)|trending\/(movie|tv)\/week)$/.test(ruta) ||
      /^(movie|tv)\/[0-9]{1,12}(\/images)?$/.test(ruta);
  }
  function parametrosTmdbSeguros(parametros) {
    var permitidos = {
      query: 200, language: 12, include_adult: 5, year: 4,
      first_air_date_year: 4, page: 3,
      append_to_response: 30, include_image_language: 500,
      include_video_language: 30
    };
    var salida = {};
    if (!parametros || typeof parametros !== 'object') return salida;
    Object.keys(permitidos).forEach(function (clave) {
      var valor = parametros[clave];
      if (valor == null || valor === '') return;
      valor = String(valor).slice(0, permitidos[clave]);
      if (clave === 'page') {
        var pagina = parseInt(valor, 10);
        if (!(pagina >= 1 && pagina <= 10)) return;
        valor = String(pagina);
      }
      if ((clave === 'year' || clave === 'first_air_date_year') &&
          !/^[0-9]{4}$/.test(valor)) return;
      if (clave === 'append_to_response' &&
          !/^(videos|images|videos,images|images,videos)$/.test(valor)) return;
      salida[clave] = valor;
    });
    return salida;
  }
  function estadoClaveTmdbServidor(respuesta) {
    if (!respuesta || respuesta.claveTmdbServidor !== true) return null;
    return {
      guardada: respuesta.guardada === true,
      borrada: respuesta.borrada === true,
      origen: respuesta.origen === 'panel' ||
        respuesta.origen === 'secreto' ? respuesta.origen : '',
      actualizada: typeof respuesta.actualizada === 'string'
        ? respuesta.actualizada.slice(0, 60) : ''
    };
  }

  var GENEROS_TMDB = {
    28: 'Acción', 12: 'Aventura', 16: 'Animación', 35: 'Comedia',
    80: 'Crimen', 99: 'Documental', 18: 'Drama', 10751: 'Familia',
    14: 'Fantasía', 36: 'Historia', 27: 'Terror', 10402: 'Música',
    9648: 'Misterio', 10749: 'Romance', 878: 'Ciencia ficción',
    10770: 'Película de TV', 53: 'Suspense', 10752: 'Bélica', 37: 'Western',
    10759: 'Acción y aventura', 10762: 'Infantil', 10763: 'Noticias',
    10764: 'Reality', 10765: 'Ciencia ficción y fantasía',
    10766: 'Telenovela', 10767: 'Talk show', 10768: 'Guerra y política'
  };

  function generosDesdeIds(ids) {
    return (ids || []).map(function (id) { return GENEROS_TMDB[id]; })
      .filter(Boolean);
  }

  function claveCacheTMDb(tipo, titulo, anio) {
    return tipo + '|' + claveTitulo(titulo) + '|' + (anio || '');
  }

  function anioDeResultado(resultado) {
    var fecha = resultado.release_date || resultado.first_air_date || '';
    var m = String(fecha).match(/^(\d{4})/);
    return m ? parseInt(m[1], 10) : null;
  }

  // Similitud por PALABRAS completas, no por pedazos de texto:
  // «Up» ya no se parece a «Superman» (antes «up» estaba dentro
  // de «superman» y puntuaba 80).
  function similitudTitulos(a, b) {
    var ka = claveComparacion(a);
    var kb = claveComparacion(b);
    if (!ka || !kb) return 0;
    if (ka === kb) return 100;
    var palabrasA = ka.split(' ');
    var palabrasB = kb.split(' ');
    var setA = new Set(palabrasA);
    var setB = new Set(palabrasB);
    var comunes = palabrasA.filter(function (p) { return setB.has(p); }).length;
    if (!comunes) return 0;
    var union = new Set(palabrasA.concat(palabrasB)).size;
    var jaccard = comunes / union;
    // Un título dentro del otro («Duna» en «Duna 2») se parece,
    // pero no es el mismo: puntaje medio, nunca de exacto.
    var subconjunto = comunes === Math.min(setA.size, setB.size);
    if (subconjunto) {
      return Math.round(45 + 30 * (Math.min(setA.size, setB.size) /
        Math.max(setA.size, setB.size)));
    }
    return Math.round(jaccard * 90);
  }

  /*
   * elegirMejorTMDb(resultados, titulo, anio) -> resultado o null.
   * Puntúa por parecido de título y cercanía de año; si nada se parece
   * lo suficiente, devuelve null (queda marcada sin coincidencia).
   */
  function elegirMejorTMDb(resultados, titulo, anio, opciones) {
    if (!resultados || !resultados.length) return null;
    var mejor = null;
    var mejorPuntaje = -1;
    resultados.forEach(function (r, indice) {
      var tituloR = r.title || r.name || '';
      var originalR = r.original_title || r.original_name || '';
      var sim = Math.max(
        similitudTitulos(titulo, tituloR),
        similitudTitulos(titulo, originalR)
      );
      var anioR = anioDeResultado(r);
      // Año incompatible = otra película (Duna 2021 no es la
      // parte 2 de 2024, ni el remake de otro año): se descarta.
      if (anio && anioR && Math.abs(anio - anioR) > 1) return;
      if (anio && anioR && Math.abs(anio - anioR) === 1 && sim < 90) return;
      // Sin año que confirme, se exige título casi exacto: si es
      // dudoso, mejor sin coincidencia que con la portada ajena.
      if ((!anio || !anioR) && sim < 90) return;
      // v12.1 título traducido: la lista trae «27 bodas» /
      // «Avengers 2: Era de Ultrón» / «¡Ayuda!» y TMDb en es-ES
      // los muestra «27 vestidos» / «Vengadores: La era de
      // Ultrón» / «SEND HELP»: similitud baja pero es la misma
      // película. TMDb ya la puso PRIMERA buscando ese título
      // (indexa títulos alternativos): se acepta solo si es la
      // primera, trae póster, el año calza exacto y comparte
      // algo del título (sim >= 25). Sin eso, sigue el rechazo.
      var traduccion = indice === 0 && !!r.poster_path &&
        !!anio && anioR === anio && sim >= 25;
      if (sim < ((opciones && opciones.minSim) || 70) &&
          !traduccion) return;
      var puntaje = sim;
      if (anio && anioR) puntaje += Math.abs(anio - anioR) === 0 ? 25 : 8;
      if (r.poster_path) puntaje += 5;
      puntaje += Math.min((r.popularity || 0) / 100, 5);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = r;
      }
    });
    return mejor;
  }

  // v26 (Erick: buscar los logos que faltan): es > en > sin idioma
  // > otros idiomas de alfabeto latino (pt/fr/it/de...) > resto.
  // Antes solo se pedían es/en/null y un logo en portugués o
  // francés nunca llegaba aunque TMDb sí lo tuviera.
  var IDIOMAS_LATINOS_TMDB = ['pt', 'fr', 'it', 'de', 'nl', 'ca', 'gl', 'eu', 'pl', 'cs', 'sk', 'hu', 'ro', 'tr', 'id', 'vi', 'ms', 'tl', 'sv', 'da', 'no', 'fi', 'hr', 'sl', 'lt', 'lv', 'et', 'sq', 'bs', 'af', 'sw', 'la', 'eo'];
  var IDIOMAS_IMAGENES_TMDB = 'es,en,null,pt,fr,it,de,nl,ca,gl,eu,pl,cs,sk,hu,ro,tr,id,vi,ms,tl,sv,da,no,fi,hr,sl,lt,lv,et,sq,bs,af,sw,hi,ja,ko,zh,ru,uk,ar,fa,he,th,el,bg,sr,mk,be,ka,hy,az,kk,uz,mn,ps,ku,am,ha,yo,ig,zu,xh,ur,bn,ta,te,ml,kn,mr,pa,gu,ne,si,km,my,lo,la,eo';
  function puntajeIdioma(idioma) {
    if (idioma === 'es') return 30;
    if (idioma === 'en') return 20;
    if (!idioma) return 10;
    if (IDIOMAS_LATINOS_TMDB.indexOf(idioma) >= 0) return 5;
    return 2;
  }

  /*
   * elegirFondoTMDb(images, backdropPath) -> { fondo, fondoSinTexto }.
   * Acepta el objeto images del detalle o directamente su lista
   * backdrops. Prefiere SIEMPRE un backdrop sin idioma (iso_639_1
   * null), porque esos no traen el nombre de la película escrito;
   * entre esos elige el de mejor votación y resolución. La URL va en
   * original (máxima calidad) para que la destacada se vea bien. Si TMDb no tiene backdrop sin
   * texto, cae al backdrop_path principal (también w1280) y lo marca
   * fondoSinTexto=false, para que el botón de completar pueda
   * refrescarlo si algún día aparece uno limpio.
   */
  function elegirFondoTMDb(images, backdropPath) {
    var backdrops = Array.isArray(images) ? images
      : ((images && images.backdrops) || []);
    var mejor = null;
    var mejorPuntaje = -Infinity;
    backdrops.forEach(function (fondo) {
      if (!fondo || !fondo.file_path) return;
      var sinTexto = !fondo.iso_639_1;
      var ancho = fondo.width || 0;
      var alto = fondo.height || 0;
      var proporcion = alto ? ancho / alto : 0;
      var puntaje = (sinTexto ? 100000 : 0) +
        (fondo.vote_average || 0) * 100 +
        Math.min(fondo.vote_count || 0, 200) +
        Math.min(ancho, 3840) / 5 +
        (ancho >= 1920 ? 200 : (ancho >= 1280 ? 100 : 0)) +
        (proporcion >= 1.6 && proporcion <= 1.9 ? 50 : 0);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = fondo;
      }
    });
    if (mejor && !mejor.iso_639_1) {
      return {
        fondo: 'https://image.tmdb.org/t/p/original' + mejor.file_path,
        fondoSinTexto: true
      };
    }
    if (backdropPath) {
      return {
        fondo: 'https://image.tmdb.org/t/p/original' + backdropPath,
        fondoSinTexto: false
      };
    }
    if (mejor) {
      return {
        fondo: 'https://image.tmdb.org/t/p/original' + mejor.file_path,
        fondoSinTexto: false
      };
    }
    return { fondo: '', fondoSinTexto: false };
  }

  /*
   * elegirLogoTMDb(images) -> URL original (máxima calidad) o ''.
   * Acepta el objeto images del detalle o directamente su lista logos.
   * Prefiere español, luego inglés, luego sin idioma; dentro de cada
   * idioma, PNG y mejor votación. Así la app pone el logo del nombre
   * sobre el fondo sin nombre, como Netflix.
   */
  function elegirLogoTMDb(images) {
    var logos = Array.isArray(images) ? images
      : ((images && images.logos) || []);
    var mejor = null;
    var mejorPuntaje = -Infinity;
    logos.forEach(function (logo) {
      if (!logo || !logo.file_path) return;
      var puntaje = puntajeIdioma(logo.iso_639_1) * 1000 +
        (/\.png$/i.test(logo.file_path) ? 500 : 0) +
        (logo.vote_average || 0) * 10 +
        Math.min(logo.vote_count || 0, 50) +
        Math.min((logo.width || 0) / 1000, 5);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = logo;
      }
    });
    return mejor ? 'https://image.tmdb.org/t/p/original' + mejor.file_path : '';
  }

  /*
   * v46: TODAS las portadas de una película/serie para elegir a
   * mano en Corregir (como la galería de carteles de TMDb: una
   * película puede tener 100+). Sin duplicados y ordenadas para
   * Erick: primero la que ya tiene puesta, luego español, inglés,
   * sin idioma y demás; dentro de cada idioma, mejor votación y
   * resolución. La miniatura va en w342 y la elegida en w500,
   * el tamaño de portada que ya usa la app.
   */
  function ordenarPortadasTMDb(images, portadaActual) {
    var posters = Array.isArray(images) ? images
      : ((images && images.posters) || []);
    var actual = String(portadaActual || '')
      .match(/image\.tmdb\.org\/t\/p\/[^/]+(\/.+)$/i);
    var rutaActual = actual ? actual[1] : '';
    var vistas = {};
    var lista = [];
    posters.forEach(function (poster) {
      if (!poster || !poster.file_path || vistas[poster.file_path]) return;
      vistas[poster.file_path] = true;
      lista.push({
        file_path: poster.file_path,
        url: 'https://image.tmdb.org/t/p/w500' + poster.file_path,
        miniatura: 'https://image.tmdb.org/t/p/w342' + poster.file_path,
        idioma: poster.iso_639_1 || '',
        ancho: poster.width || 0,
        alto: poster.height || 0,
        voto: poster.vote_average || 0,
        votos: poster.vote_count || 0,
        actual: !!rutaActual && poster.file_path === rutaActual
      });
    });
    lista.sort(function (a, b) {
      if (a.actual !== b.actual) return a.actual ? -1 : 1;
      var idioma = puntajeIdioma(b.idioma) - puntajeIdioma(a.idioma);
      if (idioma) return idioma;
      if (b.voto !== a.voto) return b.voto - a.voto;
      if (b.votos !== a.votos) return b.votos - a.votos;
      return (b.ancho * b.alto) - (a.ancho * a.alto);
    });
    return lista;
  }

  /*
   * v48: TODOS los fondos (backdrops) de una película/serie para
   * elegir a mano el de la destacada y el de Más información,
   * separados de la portada normal. Sin duplicados: primero el
   * que ya se ve, luego sin idioma (sin nombre impreso, para
   * que el logo con nombre se vea encima igual), español,
   * inglés y demás; dentro de cada idioma, mejor votación y
   * resolución. Miniatura w500 y elegido w1280 (la app sube a
   * original en destacada, como siempre).
   */
  function ordenarFondosTMDb(images, fondoActual) {
    var backdrops = Array.isArray(images) ? images
      : ((images && images.backdrops) || []);
    var actual = String(fondoActual || '')
      .match(/image\.tmdb\.org\/t\/p\/[^/]+(\/.+)$/i);
    var rutaActual = actual ? actual[1] : '';
    var vistas = {};
    var lista = [];
    backdrops.forEach(function (fondo) {
      if (!fondo || !fondo.file_path || vistas[fondo.file_path]) return;
      vistas[fondo.file_path] = true;
      lista.push({
        file_path: fondo.file_path,
        url: 'https://image.tmdb.org/t/p/w1280' + fondo.file_path,
        miniatura: 'https://image.tmdb.org/t/p/w500' + fondo.file_path,
        idioma: fondo.iso_639_1 || '',
        ancho: fondo.width || 0,
        alto: fondo.height || 0,
        voto: fondo.vote_average || 0,
        votos: fondo.vote_count || 0,
        actual: !!rutaActual && fondo.file_path === rutaActual
      });
    });
    function puntajeFondo(idioma) {
      if (!idioma) return 40;
      if (idioma === 'es') return 30;
      if (idioma === 'en') return 20;
      return puntajeIdioma(idioma);
    }
    lista.sort(function (a, b) {
      if (a.actual !== b.actual) return a.actual ? -1 : 1;
      var idioma = puntajeFondo(b.idioma) - puntajeFondo(a.idioma);
      if (idioma) return idioma;
      if (b.voto !== a.voto) return b.voto - a.voto;
      if (b.votos !== a.votos) return b.votos - a.votos;
      return (b.ancho * b.alto) - (a.ancho * a.alto);
    });
    return lista;
  }

  // Deja cualquier link de YouTube como https://www.youtube.com/watch?v=ID.
  // Devuelve '' si no se reconoce (para avisar en el editor manual).
  function normalizarTrailerYoutube(valor) {
    var texto = String(valor || '').trim();
    if (!texto) return '';
    var id = '';
    var m = texto.match(/^[A-Za-z0-9_-]{6,20}$/);
    if (m) id = texto;
    if (!id) {
      m = texto.match(/(?:youtube\.com\/(?:watch\?[^#]*\bv=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/i);
      if (m) id = m[1];
    }
    return id ? 'https://www.youtube.com/watch?v=' + id : '';
  }

  /*
   * elegirTrailerTMDb(videos) -> URL YouTube o ''.
   * Acepta el objeto videos del detalle o directamente results.
   * Prefiere Trailer oficial en español, luego inglés y luego Teaser.
   */
  function elegirTrailerTMDb(videos) {
    var lista = Array.isArray(videos) ? videos
      : ((videos && videos.results) || []);
    var mejor = null;
    var mejorPuntaje = -Infinity;
    lista.forEach(function (video) {
      if (!video || video.site !== 'YouTube' || !video.key) return;
      if (video.type !== 'Trailer' && video.type !== 'Teaser') return;
      var puntaje = (video.type === 'Trailer' ? 100 : 50) +
        (video.official ? 20 : 0) +
        (video.iso_639_1 === 'es' ? 15 : (video.iso_639_1 === 'en' ? 10 : (!video.iso_639_1 ? 5 : 2))) +
        Math.min(video.size || 0, 2160) / 10000;
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = video;
      }
    });
    return mejor ? normalizarTrailerYoutube(mejor.key) : '';
  }


  // v27: consultas para buscar COMPLETO en TMDb, en orden. Solo
  // se pasa a la siguiente si la anterior no encontró nada:
  // nombre limpio con año -> sin año (año de la lista equivocado)
  // -> sin artículo -> sin subtítulo (exigiendo parecido alto)
  // -> en inglés. Así «8656 Wonka» busca «Wonka» y encuentra logo.
  function consultasTMDb(titulo, anio) {
    var limpio = quitarNumeroCatalogo(titulo, anio).titulo ||
      String(titulo || '').trim();
    // v12.1: prefijo de idioma/calidad de la lista («ES - Del
    // revés Inside Out») hacía que TMDb no devolviera nada.
    limpio = limpio
      .replace(/^(es|lat|cast|sub|hd|4k)\s*[-|:]\s*/i, '')
      .replace(/\[[^\]]*(hd|4k|1080p|720p|latino|castellano|subtitulado|dual)[^\]]*\]/gi, ' ')
      .replace(/\b(p|pt|parte|part)\s*\d+\s*$/i, '')
      .replace(/[\s\-–—\\(]+$/, '').trim();
    var lista = [];
    var vistas = {};
    function agregar(query, anioConsulta, idioma, minSim) {
      query = String(query || '').replace(/\s+/g, ' ').trim();
      if (query.length < 2) return;
      var clave = claveTitulo(query) + '|' + (anioConsulta || '') +
        '|' + (idioma || 'es-ES');
      if (vistas[clave]) return;
      vistas[clave] = true;
      lista.push({ query: query, anio: anioConsulta || null,
        idioma: idioma || 'es-ES', minSim: minSim || 70 });
    }
    agregar(limpio, anio || null);
    if (anio) agregar(limpio, null);
    var sinArticulo = limpio.replace(
      /^(el|la|los|las|un|una|unos|unas|the|a|an)\s+/i, '');
    if (sinArticulo !== limpio) agregar(sinArticulo, null);
    var corte = limpio.split(/\s*[:\-–—]\s+/)[0];
    // v12.1: corte de una palabra también («Backrooms: Sin
    // salida» -> «Backrooms»); antes exigía 2 palabras y nunca
    // se buscaba. Sigue exigiendo parecido alto (90).
    if (corte && corte !== limpio &&
        (corte.split(' ').length >= 2 || corte.length >= 4)) {
      agregar(corte, null, 'es-ES', 90);
    }
    agregar(limpio, null, 'en-US');
    // v62 consultas finas (espejo del servidor): secuela
    // numerada, lado derecho del guion, año incrustado y
    // título bilingüe pegado, con parecido alto 90/95.
    var secuela = limpio.match(/^(.+?)\s+\d+\s*[-–—:]\s*(.+)$/);
    if (secuela) agregar(secuela[1] + ' ' + secuela[2], null, 'es-ES', 90);
    var lados = limpio.split(/\s*[-–—]\s+/);
    if (lados.length > 1) {
      var derecho = lados.slice(1).join(' ')
        .replace(/^\d+\s+/, '').trim();
      if (derecho.length >= 4) agregar(derecho, null, 'es-ES', 90);
    }
    var anioIncrustado = limpio.match(/^(.+?)\s+(?:19|20)\d{2}\s+.+$/);
    if (anioIncrustado && anioIncrustado[1].trim().length >= 4) {
      agregar(anioIncrustado[1], null, 'es-ES', 90);
    }
    var palabras = limpio.split(' ').filter(Boolean);
    if (palabras.length >= 4) {
      [1, 2].forEach(function (corteN) {
        agregar(palabras.slice(0, -corteN).join(' '), null, 'es-ES', 95);
        agregar(palabras.slice(corteN).join(' '), null, 'es-ES', 95);
      });
    }
    return lista;
  }

  // Convierte un resultado o detalle de TMDb en datos para la ficha.
  // El detalle trae append_to_response=videos,images: de ahí salen el
  // fondo sin nombre (backdrop iso_639_1 null, w1280), el logo del
  // título y el tráiler. Sin detalle el fondo cae al backdrop_path
  // principal y logo/tráiler quedan '' (la app usa el título en
  // texto, sin romper nada).
  function datosDesdeTMDb(resultado) {
    if (!resultado) return null;
    var generos = generosDesdeIds(resultado.genre_ids);
    if (!generos.length && Array.isArray(resultado.genres)) {
      generos = resultado.genres.map(function (g) { return g && g.name; })
        .filter(Boolean);
    }
    var fondoElegido = elegirFondoTMDb(resultado.images, resultado.backdrop_path);
    // v12.1: ficha TMDb sin poster_path pero con pósters en
    // images (pasa en estrenos): se usa el mejor póster.
    var posterPath = resultado.poster_path || '';
    if (!posterPath && resultado.images &&
        Array.isArray(resultado.images.posters)) {
      var mejorPoster = null;
      var mejorPuntajePoster = -Infinity;
      resultado.images.posters.forEach(function (p) {
        if (!p || !p.file_path) return;
        var puntaje = puntajeIdioma(p.iso_639_1) * 1000 +
          (p.vote_average || 0) * 10 +
          Math.min(p.vote_count || 0, 50);
        if (puntaje > mejorPuntajePoster) {
          mejorPuntajePoster = puntaje;
          mejorPoster = p;
        }
      });
      if (mejorPoster) posterPath = mejorPoster.file_path;
    }
    return {
      // Para no mezclar: una ficha serie solo acepta datos de TV y
      // una película solo de movie, aunque venga de una caché vieja.
      tipo: (resultado.media_type === 'tv' || resultado.name ||
        resultado.first_air_date) ? 'serie' : 'pelicula',
      tmdb_id: resultado.id || null,
      titulo: resultado.title || resultado.name || '',
      anio: anioDeResultado(resultado),
      portada: posterPath
        ? 'https://image.tmdb.org/t/p/w500' + posterPath : '',
      fondo: fondoElegido.fondo,
      fondoSinTexto: fondoElegido.fondoSinTexto,
      logo: elegirLogoTMDb(resultado.images),
      trailer: elegirTrailerTMDb(resultado.videos),
      sinopsis: resultado.overview || '',
      generos: generos
    };
  }

  /* ------------------------------------------------------------------ */


  /* ------------------------------------------------------------------ */
  /* Validación y sanitización de importaciones                          */
  /* ------------------------------------------------------------------ */

  // ¿El texto pegado/archivo es de verdad una lista? No fichas
  // basura: exige #EXTINF, o #EXTM3U con links, o casi todas las
  // líneas como links http/https.
  function validarTextoLista(texto) {
    var t = String(texto || '');
    if (!t.trim()) return { ok: false, motivo: 'vacio' };
    if (t.length > 100 * 1024 * 1024) return { ok: false, motivo: 'muy-grande' };
    if (pareceBinario(t)) return { ok: false, motivo: 'binario' };
    if (esManifiestoHLS(t)) return { ok: false, motivo: 'manifiesto' };
    var lineas = t.split(/\r\n|\r|\n/).map(function (l) { return l.trim(); })
      .filter(Boolean);
    var links = lineas.filter(function (l) {
      return /^https?:\/\/\S+$/i.test(l);
    }).length;
    var conExtinf = /#EXTINF/i.test(t);
    if (conExtinf && links > 0) return { ok: true, motivo: 'lista', links: links };
    if (/^\s*#EXTM3U/i.test(t) && links > 0) {
      return { ok: true, motivo: 'lista', links: links };
    }
    if (lineas.length >= 3 && links / lineas.length >= 0.8) {
      return { ok: true, motivo: 'links', links: links };
    }
    return { ok: false, motivo: 'no-es-lista', links: links };
  }

  function sanitizarTexto(valor, maximo) {
    return String(valor == null ? '' : valor)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maximo || 300);
  }

  // Solo http/https, sin credenciales en la URL y con tope de
  // largo: nada de javascript:, data: ni trucos importados.
  // Un link «//servidor/…» (sin protocolo) se completa a https.
  function sanitizarUrl(valor) {
    if (valor && typeof valor === 'object') {
      valor = primerValor(valor,
        ['url', 'link', 'src', 'href', 'path', 'file']);
    }
    var texto = String(valor == null ? '' : valor).trim()
      .replace(/^["']|["']$/g, '').slice(0, 4000);
    if (texto.indexOf('//') === 0) texto = 'https:' + texto;
    if (!/^https?:\/\//i.test(texto)) return '';
    if (/[\u0000-\u001f\u007f]/.test(texto)) return '';
    try {
      var url = new URL(texto);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      if (url.username || url.password) return '';
      if (!url.hostname) return '';
      return url.href;
    } catch (e) {
      return '';
    }
  }

  var CAMPOS_LINK = ['link', 'url', 'stream_url', 'streamUrl',
    'video_url', 'videoUrl', 'playback_url', 'playbackUrl',
    'source', 'src', 'href', 'file', 'video', 'stream', 'm3u8',
    'mp4', 'enlace', 'archivo', 'url_stream'];

  function sanitizarVersionImportada(v, origen) {
    if (typeof v === 'string') v = { link: v };
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    var link = sanitizarUrl(primerValor(v, CAMPOS_LINK));
    if (!link) return null;
    return {
      etiqueta: sanitizarTexto(primerValor(v,
        ['etiqueta', 'label', 'nombre', 'name', 'servidor', 'server']), 80),
      link: link,
      calidad: sanitizarTexto(primerValor(v,
        ['calidad', 'quality', 'resolucion', 'resolution']), 30),
      idioma: sanitizarTexto(primerValor(v,
        ['idioma', 'language', 'audio', 'lang']), 30),
      origen: origen
    };
  }

  /*
   * catalogo.json importado: lista blanca de campos y tipos.
   * Nada de código, nada de claves (un campo claveTmdb o similar
   * en el archivo se ignora), URLs solo http/https, topes de
   * tamaño en todo. Devuelve null si la ficha no sirve.
   */
  function sanitizarFichaImportada(f, origen) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
    var tipo = f.tipo === 'serie' ? 'serie' : 'pelicula';
    var titulo = sanitizarTexto(f.titulo, 300) || 'Sin título';
    var anioTexto = String(f.anio == null ? '' : f.anio);
    var anio = parseInt(anioTexto, 10);
    if (!(anio >= 1900 && anio <= 2039)) {
      var mAnio = anioTexto.match(/(19|20)\d{2}/);
      anio = mAnio ? parseInt(mAnio[0], 10) : null;
    }
    var limpioImp = quitarNumeroCatalogo(titulo, anio);
    if (limpioImp.titulo) titulo = limpioImp.titulo;
    if (!anio && limpioImp.anioPrefix) anio = limpioImp.anioPrefix;
    var id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(String(f.id || ''))
      ? String(f.id) : hashId(tipo, titulo, anio);
    function versiones(lista) {
      var vistas = new Set();
      return versionesDeValor(lista, 5000)
        .map(function (v) { return sanitizarVersionImportada(v, origen); })
        .filter(function (v) {
          if (!v || vistas.has(v.link)) return false;
          vistas.add(v.link);
          return true;
        });
    }
    // Temporadas/episodios en cualquiera de sus formas comunes
    // (lista, objeto por número, campos en inglés, links sueltos):
    // se normalizan y después se sanitiza cada link.
    var temporadas = temporadasDesdeJson(f).slice(0, 100)
      .map(function (t) {
        return {
          numero: numeroEntero(t.numero, 1),
          episodios: (t.episodios || []).slice(0, 2000)
            .map(function (e) {
              return {
                numero: numeroEntero(e.numero, 1),
                titulo: sanitizarTexto(e.titulo, 300),
                versiones: versiones(e.versiones)
              };
            })
            .filter(function (e) { return e.versiones.length; })
        };
      })
      .filter(function (t) { return t.episodios.length; });
    var tmdbId = parseInt(f.tmdb_id, 10);
    var tendencia = parseInt(f.tendencia, 10);
    var ficha = {
      id: id,
      tipo: tipo,
      titulo: titulo,
      anio: anio,
      portada: sanitizarUrl(f.portada),
      fondo: sanitizarUrl(f.fondo),
      logo: sanitizarUrl(f.logo),
      trailer: normalizarTrailerYoutube(f.trailer || ''),
      sinopsis: sanitizarTexto(f.sinopsis, 5000),
      _sinopsisManual: !!f._sinopsisManual,
      generos: (typeof f.generos === 'string'
          ? f.generos.split(/[,/|]/) : listaDe(f.generos, 20))
        .map(function (g) {
          return sanitizarTexto(g && typeof g === 'object'
            ? primerValor(g, ['nombre', 'name', 'titulo', 'title']) : g, 50);
        })
        .filter(Boolean),
      categoria: sanitizarTexto(f.categoria && typeof f.categoria === 'object'
        ? primerValor(f.categoria, ['nombre', 'name', 'titulo', 'title'])
        : f.categoria, 100),
      tmdb_id: tmdbId > 0 ? tmdbId : null,
      destacada: !!f.destacada,
      _destacadaManual: !!(f._destacadaManual || f.destacadaManual) ||
        (!!f.destacada && f.tendencia == null),
      _ordenDestacadaManual: ordenDestacadaManualDe(f),
      tendencia: tendencia > 0 && tendencia <= 999 ? tendencia : null,
      _tipoManual: !!f._tipoManual,
      _tipoExplicito: !!f._tipoExplicito,
      _portadaManual: !!(f._portadaManual || f.portadaManual),
      _fondoManual: !!f._fondoManual,
      // Portada solo para TV: campo aparte, no se cruza
      // con la portada del celular.
      portadaTv: sanitizarUrl(f.portadaTv || f.portada_tv),
      _portadaTvManual: !!(f._portadaTvManual || f.portadaTvManual),
      fondoDestacada: sanitizarUrl(f.fondoDestacada),
      _fondoDestacadaManual: !!(f._fondoDestacadaManual ||
        f.fondoDestacadaManual),
      _fondoDestacadaSinTexto: !!(f._fondoDestacadaSinTexto ||
        f.fondoDestacadaSinTexto),
      fondoDetalle: sanitizarUrl(f.fondoDetalle),
      _fondoDetalleManual: !!(f._fondoDetalleManual ||
        f.fondoDetalleManual),
      _fondoDetalleSinTexto: !!(f._fondoDetalleSinTexto ||
        f.fondoDetalleSinTexto),
      _logoManual: !!f._logoManual || !!sanitizarUrl(f.logo),
      _trailerManual: !!f._trailerManual || !!normalizarTrailerYoutube(f.trailer || ''),
      _fondoSinTextoTmdb: !!(f._fondoSinTextoTmdb || f.fondoSinTexto),
      _portadaM3u: sanitizarUrl(f._portadaM3u || f.portadaM3u),
      _fondoM3u: sanitizarUrl(f._fondoM3u || f.fondoM3u),
      _tmdbRevisado: !!f._tmdbRevisado,
      _tmdbCompletoRevisado: !!f._tmdbCompletoRevisado,
      _completarRevisadoEn: Number(f._completarRevisadoEn) || null,
      _sinCoincidencia: !!f._sinCoincidencia,
      _sinCoincidenciaEn: Number(f._sinCoincidenciaEn) || null,
      _sinLogoTmdb: !!f._sinLogoTmdb,
      _sinTrailerTmdb: !!f._sinTrailerTmdb,
      _sinFondoSinTextoTmdb: !!f._sinFondoSinTextoTmdb,
      _busquedaCompletaV27: !!f._busquedaCompletaV27,
      versiones: tipo === 'serie' ? [] : versiones(versionesDesdeJson(f)),
      temporadas: tipo === 'serie' ? temporadas : []
    };
    // Serie con versiones sueltas importadas: van a T1 E1, no se pierden.
    if (tipo === 'serie' && !ficha.temporadas.length) {
      var sueltas = versiones(versionesDesdeJson(f));
      if (sueltas.length) {
        ficha.temporadas = [{ numero: 1, episodios: [
          { numero: 1, titulo: 'Episodio 1', versiones: sueltas }] }];
      }
    }
    if (tipo === 'pelicula' && !ficha.versiones.length && temporadas.length) {
      temporadas.forEach(function (t) {
        t.episodios.forEach(function (e) {
          e.versiones.forEach(function (v) { ficha.versiones.push(v); });
        });
      });
    }
    consolidarTemporadas(ficha);
    return recalcularDestacada(ficha);
  }

  /*
   * JSON de series/catálogo (v21): el m3u8 de Erick trae las
   * películas y las series vienen en un JSON aparte. Se aceptan
   * las formas comunes y sus variantes sin pedirle convertir nada:
   *  - {fichas:[...]} o {fichas:{...}} (catalogo.json)
   *  - [...] de series/películas, o episodios planos con su serie
   *  - {series|peliculas|movies|tv|shows|animes: [...] u objeto}
   *  - envoltorios anidados {data|items|results|catalogo|catalog|
   *    contenido|content|payload|response|result: ...}
   *  - mapa por título/id {"Mi Serie": {seasons: ...}}
   *  - título en titulo|title|name|nombre|show_name|original_title…,
   *    portada en portada|poster|cover|image|imagen o images{…},
   *    temporadas en temporadas|seasons (lista u objeto por número,
   *    «season2», «T2»), episodios en episodios|episodes|capitulos|
   *    chapters (lista, objeto por número o links sueltos), número
   *    en numero|episode_number|ep|index… o en el título S01E02,
   *    y links en link|url|stream_url|video_url|source|file… o
   *    versiones|versions|sources|streams|servers|links|qualities
   *    (texto, objetos, objeto por calidad/idioma o anidados).
   * Todo pasa por sanitizarFichaImportada: lista blanca, solo
   * http/https sin credenciales, sin campos raros ni claves, con
   * topes y sin claves peligrosas (__proto__ y compañía).
   */
  var CLAVES_PELIGROSAS = { '__proto__': 1, 'constructor': 1, 'prototype': 1 };
  function primerValor(obj, claves) {
    for (var i = 0; i < claves.length; i++) {
      var v = obj && obj[claves[i]];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  }
  // Número escondido en una clave: "2", "season2", "temporada_2", "T2".
  function numeroDeClave(clave) {
    var m = String(clave == null ? '' : clave).match(/(\d{1,3})\s*$/);
    return m ? parseInt(m[1], 10) : null;
  }
  function copiaSegura(obj) {
    var salida = {};
    Object.keys(obj || {}).forEach(function (k) {
      if (!CLAVES_PELIGROSAS[k]) salida[k] = obj[k];
    });
    return salida;
  }
  // Lista u objeto-mapa -> lista. En el mapa, la clave aporta el
  // número si el valor no lo trae; claves peligrosas fuera.
  function listaDe(valor, tope) {
    var limite = tope || 30000;
    if (Array.isArray(valor)) return valor.slice(0, limite);
    if (valor && typeof valor === 'object') {
      return Object.keys(valor)
        .filter(function (k) { return !CLAVES_PELIGROSAS[k]; })
        .sort(function (a, b) {
          var na = numeroDeClave(a), nb = numeroDeClave(b);
          if (na != null && nb != null) return na - nb;
          return a < b ? -1 : (a > b ? 1 : 0);
        })
        .slice(0, limite)
        .map(function (k) {
          var v = valor[k];
          if (v && typeof v === 'object' && !Array.isArray(v) &&
              v.numero === undefined && v.number === undefined) {
            var n = numeroDeClave(k);
            v = copiaSegura(v);
            if (n != null) v.numero = n;
            v._claveMapa = k;
          } else if (Array.isArray(v)) {
            // {"2": [episodios]}: la clave es el número de temporada.
            v = v.slice();
            v._numeroMapa = numeroDeClave(k);
          }
          return v;
        });
    }
    return [];
  }
  // Versiones desde cualquier valor: texto, lista, objeto-mapa por
  // calidad/idioma/servidor u objetos con sources anidados.
  function versionesDeValor(valor, tope, profundidad) {
    var salida = [];
    var nivel = profundidad || 0;
    if (nivel > 3 || valor == null) return salida;
    if (typeof valor === 'string') {
      if (valor.trim()) salida.push({ link: valor.trim() });
      return salida;
    }
    if (Array.isArray(valor)) {
      valor.slice(0, tope || 5000).forEach(function (v) {
        salida = salida.concat(versionesDeValor(v, tope, nivel + 1));
      });
      return salida.slice(0, tope || 5000);
    }
    if (typeof valor === 'object') {
      var link = primerValor(valor, CAMPOS_LINK);
      if (typeof link === 'string' && link.trim()) {
        salida.push({
          link: link.trim(),
          etiqueta: primerValor(valor,
            ['etiqueta', 'label', 'nombre', 'name', 'servidor', 'server']),
          calidad: primerValor(valor,
            ['calidad', 'quality', 'resolucion', 'resolution']),
          idioma: primerValor(valor,
            ['idioma', 'language', 'audio', 'lang'])
        });
      }
      // Anidados: {sources:[...]}, {streams:{HD:url}} dentro de uno.
      ['versiones', 'versions', 'sources', 'fuentes', 'streams',
       'servers', 'servidores', 'links', 'urls', 'qualities',
       'calidades', 'opciones'].forEach(function (campo) {
        if (valor[campo] != null) {
          salida = salida.concat(
            versionesDeValor(valor[campo], tope, nivel + 1));
        }
      });
      if (!salida.length) {
        // Objeto-mapa: {"HD": "https://…", "Latino": {url: "…"}}.
        Object.keys(valor).forEach(function (k) {
          if (CLAVES_PELIGROSAS[k]) return;
          var v = valor[k];
          if (typeof v === 'string' && /^(https?:)?\/\//i.test(v.trim())) {
            salida.push({ link: v.trim(), etiqueta: k });
          } else if (v && typeof v === 'object') {
            versionesDeValor(v, tope, nivel + 1).forEach(function (x) {
              if (!x.etiqueta) x.etiqueta = k;
              salida.push(x);
            });
          }
        });
      }
    }
    // Sin duplicar el mismo link dentro de la misma ficha/episodio.
    var vistas = new Set();
    return salida.filter(function (v) {
      if (!v.link || vistas.has(v.link)) return false;
      vistas.add(v.link);
      return true;
    }).slice(0, tope || 5000);
  }
  function versionesDesdeJson(obj) {
    if (!obj || typeof obj !== 'object') return [];
    var salida = [];
    ['versiones', 'versions', 'sources', 'fuentes', 'streams',
     'servers', 'servidores', 'links', 'urls', 'qualities',
     'calidades', 'opciones'].forEach(function (campo) {
      if (obj[campo] != null) {
        salida = salida.concat(versionesDeValor(obj[campo], 5000));
      }
    });
    var unico = primerValor(obj, CAMPOS_LINK);
    if (typeof unico === 'string' && unico.trim()) {
      salida.push({
        link: unico.trim(),
        calidad: primerValor(obj, ['calidad', 'quality']),
        idioma: primerValor(obj, ['idioma', 'language', 'audio'])
      });
    } else if (unico && typeof unico === 'object') {
      salida = salida.concat(versionesDeValor(unico, 5000));
    }
    var vistas = new Set();
    return salida.filter(function (v) {
      if (!v.link || vistas.has(v.link)) return false;
      vistas.add(v.link);
      return true;
    });
  }
  var CAMPOS_NUMERO_EPISODIO = ['numero', 'number', 'episodio',
    'episode', 'episode_number', 'episodeNumber', 'ep_number',
    'capitulo', 'capitulo_numero', 'chapter', 'ep', 'num', 'index',
    'order', 'position', 'orden'];
  var CAMPOS_TITULO_EPISODIO = ['titulo', 'title', 'nombre', 'name',
    'episode_title', 'titulo_episodio', 'nombre_episodio'];
  function numeroEpisodioDe(valor, titulo) {
    if (typeof valor === 'string') {
      var det = detectarEpisodio(valor);
      if (det && det.episodio) return det;
      var m = valor.match(/(\d{1,3})\s*$/);
      if (m) return { temporada: null, episodio: parseInt(m[1], 10) };
    }
    var n = parseInt(valor, 10);
    if (n > 0) return { temporada: null, episodio: n };
    if (titulo) {
      var d = detectarEpisodio(String(titulo));
      if (d && d.episodio) return d;
    }
    return { temporada: null, episodio: null };
  }
  function episodioDesdeJson(e, indice) {
    if (typeof e === 'string') {
      return e.trim()
        ? { numero: indice + 1, titulo: '',
            versiones: [{ link: e.trim() }] }
        : null;
    }
    if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
    var titulo = primerValor(e, CAMPOS_TITULO_EPISODIO) || '';
    var det = numeroEpisodioDe(primerValor(e, CAMPOS_NUMERO_EPISODIO), titulo);
    var temporada = parseInt(primerValor(e,
      ['temporada', 'season', 'season_number', 'seasonNumber',
       'temporada_numero', '_temporada']), 10);
    return {
      numero: det.episodio > 0 ? det.episodio : indice + 1,
      titulo: String(titulo),
      _temporada: temporada > 0 ? temporada
        : (det.temporada > 0 ? det.temporada : null),
      versiones: versionesDesdeJson(e)
    };
  }
  var CAMPOS_EPISODIOS = ['episodios', 'episodes', 'capitulos',
    'chapters', 'caps', 'items', 'data'];
  function episodiosDeValor(valor) {
    return listaDe(valor, 2000).map(episodioDesdeJson).filter(Boolean);
  }
  function temporadasDesdeJson(obj) {
    if (!obj || typeof obj !== 'object') return [];
    var crudas = primerValor(obj,
      ['temporadas', 'seasons', 'temporada', 'season', 'series_seasons']);
    var salida = [];
    listaDe(crudas, 100).forEach(function (t, i) {
      if (typeof t === 'string') return;
      if (!t || typeof t !== 'object') return;
      var numero = parseInt(primerValor(t,
        ['numero', 'number', 'temporada', 'season', 'season_number',
         'seasonNumber', 'num']), 10);
      if (!(numero > 0) && t._numeroMapa) numero = t._numeroMapa;
      var episodios = [];
      if (Array.isArray(t)) {
        episodios = episodiosDeValor(t);
      } else {
        episodios = episodiosDeValor(primerValor(t, CAMPOS_EPISODIOS));
        if (!episodios.length) {
          // Temporada con un solo link o mapa de episodios suelto.
          var directas = versionesDesdeJson(t);
          if (directas.length) {
            episodios = [{ numero: 1, titulo: '', versiones: directas }];
          }
        }
      }
      episodios = episodios.filter(function (e) {
        return e.versiones && e.versiones.length;
      });
      if (episodios.length) {
        salida.push({ numero: numero > 0 ? numero : i + 1,
                      episodios: episodios });
      }
    });
    if (!salida.length) {
      var lista = episodiosDeValor(primerValor(obj, CAMPOS_EPISODIOS));
      if (lista.length) {
        var porTemporada = new Map();
        lista.forEach(function (ep) {
          if (!ep.versiones.length) return;
          var temp = ep._temporada > 0 ? ep._temporada : 1;
          if (!porTemporada.has(temp)) porTemporada.set(temp, []);
          porTemporada.get(temp).push(ep);
        });
        Array.from(porTemporada.keys()).sort(function (a, b) {
          return a - b;
        }).forEach(function (temp) {
          salida.push({ numero: temp,
                        episodios: porTemporada.get(temp) });
        });
      }
    }
    // Fuera la marca interna antes de sanitizar/publicar.
    salida.forEach(function (t) {
      t.episodios.forEach(function (e) { delete e._temporada; });
    });
    return salida;
  }
  function textoDeValor(v) {
    if (v && typeof v === 'object') {
      return primerValor(v, ['nombre', 'name', 'titulo', 'title',
        'url', 'link', 'src', 'path']);
    }
    return v;
  }
  function fichaDesdeJson(obj, tipoSugerido) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    // Anidado {info|data|details:{...}, episodes:[...]}: se junta
    // sin pisar lo de afuera.
    var anidado = primerValor(obj, ['info', 'details', 'detalle']);
    if (!anidado && obj.data && typeof obj.data === 'object' &&
        !Array.isArray(obj.data) &&
        (obj.data.title || obj.data.name || obj.data.titulo ||
         obj.data.seasons || obj.data.temporadas)) {
      anidado = obj.data;
    }
    if (anidado && typeof anidado === 'object' && !Array.isArray(anidado)) {
      var junto = copiaSegura(anidado);
      Object.keys(copiaSegura(obj)).forEach(function (k) {
        if (k !== 'info' && k !== 'details' && k !== 'detalle' &&
            k !== 'data') junto[k] = obj[k];
      });
      obj = junto;
    }
    var titulo = textoDeValor(primerValor(obj,
      ['titulo', 'title', 'nombre', 'name', 'titulo_es', 'name_es',
       'show_name', 'series_name', 'movie_title', 'original_title',
       'original_name', 'serie', 'pelicula', '_claveMapa']));
    if (!titulo || typeof titulo !== 'string' && typeof titulo !== 'number') {
      return null;
    }
    var temporadas = temporadasDesdeJson(obj);
    var tipoCrudo = sinAcentos(String(textoDeValor(primerValor(obj,
      ['tipo', 'type', 'categoria_tipo', 'media_type'])) || '')).toLowerCase();
    var tipo = /serie|tv|show|anime|dorama|novela|telenovela/.test(tipoCrudo)
      ? 'serie'
      : /pelicula|movie|film/.test(tipoCrudo) ? 'pelicula'
      : (temporadas.length ? 'serie' : (tipoSugerido || 'pelicula'));
    var anioCrudo = primerValor(obj,
      ['anio', 'year', 'ano', 'release_year', 'release_date',
       'first_air_date', 'fecha', 'estreno', 'date']);
    var mAnio = String(anioCrudo == null ? '' : anioCrudo)
      .match(/(19|20)\d{2}/);
    var anio = mAnio ? parseInt(mAnio[0], 10) : null;
    var generos = primerValor(obj, ['generos', 'genres', 'genero', 'genre']);
    if (typeof generos === 'string') {
      generos = generos.split(/[,/|]/).map(function (g) { return g.trim(); });
    } else {
      generos = listaDe(generos, 20).map(textoDeValor);
    }
    var imagenes = (obj.images && typeof obj.images === 'object')
      ? obj.images : {};
    return {
      id: obj.id && typeof obj.id === 'string' ? obj.id : undefined,
      tipo: tipo,
      titulo: String(titulo),
      anio: anio,
      portada: textoDeValor(primerValor(obj, ['portada', 'poster',
        'cover', 'image', 'imagen', 'poster_path', 'stream_icon',
        'caratula', 'thumbnail']) ||
        primerValor(imagenes, ['poster', 'portada', 'cover', 'image'])),
      fondo: textoDeValor(primerValor(obj, ['fondo', 'backdrop',
        'backdrop_path', 'background', 'fanart']) ||
        primerValor(imagenes, ['backdrop', 'fondo', 'background', 'fanart'])),
      logo: textoDeValor(primerValor(obj,
        ['logo', 'logoTitulo', 'logo_titulo']) ||
        primerValor(imagenes, ['logo'])),
      trailer: textoDeValor(primerValor(obj,
        ['trailer', 'trailer_url', 'youtube'])),
      sinopsis: textoDeValor(primerValor(obj, ['sinopsis', 'overview',
        'descripcion', 'description', 'plot', 'resumen'])),
      generos: Array.isArray(generos) ? generos : [],
      categoria: textoDeValor(primerValor(obj, ['categoria', 'category',
        'grupo', 'group', 'category_name'])) ||
        (tipo === 'serie' ? 'Series' : ''),
      tmdb_id: primerValor(obj, ['tmdb_id', 'tmdbId', 'id_tmdb']),
      destacada: !!obj.destacada,
      tendencia: obj.tendencia,
      versiones: versionesDesdeJson(obj),
      temporadas: temporadas
    };
  }
  // ¿Es un episodio plano? {serie:"X", temporada:1, episodio:2, url}
  function esEpisodioPlano(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (primerValor(obj, ['temporadas', 'seasons'])) return false;
    var tieneSerie = !!primerValor(obj,
      ['serie', 'series_name', 'show_name', 'nombre_serie', 'show']);
    var tieneTemp = primerValor(obj,
      ['temporada', 'season', 'season_number']) != null;
    var tieneEp = primerValor(obj, CAMPOS_NUMERO_EPISODIO) != null;
    return tieneSerie || (tieneTemp && tieneEp);
  }
  function fichasDesdeEpisodiosPlanos(lista, origen) {
    var porSerie = new Map();
    var omitidas = 0;
    lista.forEach(function (obj, i) {
      var tituloSerie = textoDeValor(primerValor(obj,
        ['serie', 'series_name', 'show_name', 'nombre_serie', 'show',
         'titulo', 'title', 'name', 'nombre']));
      var ep = episodioDesdeJson(obj, i);
      if (!tituloSerie || !ep || !ep.versiones.length) {
        omitidas++;
        return;
      }
      var anioCrudo = primerValor(obj, ['anio', 'year', 'ano']);
      var mAnio = String(anioCrudo == null ? '' : anioCrudo)
        .match(/(19|20)\d{2}/);
      var clave = claveTitulo(String(tituloSerie)) + '|' +
        (mAnio ? mAnio[0] : '');
      if (!porSerie.has(clave)) {
        porSerie.set(clave, {
          titulo: String(tituloSerie),
          anio: mAnio ? parseInt(mAnio[0], 10) : null,
          portada: textoDeValor(primerValor(obj,
            ['portada', 'poster', 'cover', 'image', 'imagen'])),
          episodios: []
        });
      }
      // El título del episodio no es el de la serie.
      if (ep.titulo && claveTitulo(ep.titulo) === claveTitulo(String(tituloSerie))) {
        ep.titulo = 'Episodio ' + ep.numero;
      }
      porSerie.get(clave).episodios.push(ep);
    });
    var fichas = [];
    porSerie.forEach(function (grupo) {
      var cruda = {
        tipo: 'serie', titulo: grupo.titulo, anio: grupo.anio,
        portada: grupo.portada, categoria: 'Series',
        episodios: grupo.episodios, versiones: []
      };
      cruda.temporadas = temporadasDesdeJson(cruda);
      delete cruda.episodios;
      var limpia = sanitizarFichaImportada(cruda, origen);
      if (limpia && esReproducible(limpia)) fichas.push(limpia);
      else omitidas++;
    });
    return { fichas: fichas, omitidas: omitidas };
  }
  function convertirJsonCatalogo(datos, origen, profundidad) {
    var nivel = profundidad || 0;
    if (!datos || typeof datos !== 'object' || nivel > 6) {
      return { ok: false, motivo: 'sin-fichas', fichas: [], omitidas: 0 };
    }
    if (!Array.isArray(datos) && datos.fichas != null &&
        typeof datos.fichas === 'object') {
      return validarCatalogoImportado(datos, origen);
    }
    var grupos = [];
    if (Array.isArray(datos)) {
      grupos.push({ lista: datos, tipo: null });
    } else {
      [['series', 'serie'], ['peliculas', 'pelicula'],
       ['movies', 'pelicula'], ['tv', 'serie'], ['shows', 'serie'],
       ['animes', 'serie'], ['doramas', 'serie'], ['novelas', 'serie'],
       ['telenovelas', 'serie']
      ].forEach(function (par) {
        var lista = listaDe(datos[par[0]], 30000);
        if (lista.length) grupos.push({ lista: lista, tipo: par[1] });
      });
      if (!grupos.length) {
        var planos = listaDe(primerValor(datos,
          ['episodios', 'episodes', 'capitulos', 'chapters']), 30000);
        if (planos.length && planos.some(esEpisodioPlano)) {
          grupos.push({ lista: planos, tipo: 'serie', planos: true });
        }
      }
      if (!grupos.length) {
        ['data', 'items', 'results', 'catalogo', 'catalog',
         'contenido', 'content', 'lista', 'list', 'payload',
         'response', 'result', 'body'].forEach(function (clave) {
          if (grupos.length || datos[clave] == null ||
              typeof datos[clave] !== 'object') return;
          var dentro = convertirJsonCatalogo(datos[clave], origen, nivel + 1);
          if (dentro.ok) {
            grupos.push({ fichasListas: dentro.fichas,
                          omitidas: dentro.omitidas });
          } else if (Array.isArray(datos[clave]) && datos[clave].length) {
            grupos.push({ lista: datos[clave], tipo: null });
          }
        });
      }
      if (!grupos.length &&
          (datos.titulo || datos.title || datos.name || datos.nombre)) {
        grupos.push({ lista: [datos], tipo: null });
      }
      if (!grupos.length) {
        // Mapa por título/id: {"Mi Serie": {seasons: [...]}, ...}
        var valores = listaDe(datos, 30000).filter(function (v) {
          return v && typeof v === 'object';
        });
        if (valores.length && valores.some(function (v) {
          return v.titulo || v.title || v.name || v.nombre ||
            v._claveMapa || v.temporadas || v.seasons ||
            versionesDesdeJson(v).length;
        })) {
          grupos.push({ lista: valores, tipo: null });
        }
      }
    }
    var total = grupos.reduce(function (n, g) {
      return n + (g.lista ? g.lista.length : g.fichasListas.length);
    }, 0);
    if (!total) {
      return { ok: false, motivo: 'sin-fichas', fichas: [], omitidas: 0 };
    }
    if (total > 30000) {
      return { ok: false, motivo: 'muy-grande', fichas: [], omitidas: 0 };
    }
    var fichas = [];
    var omitidas = 0;
    grupos.forEach(function (g) {
      if (g.fichasListas) {
        fichas = fichas.concat(g.fichasListas);
        omitidas += g.omitidas || 0;
        return;
      }
      if (g.planos || (g.lista.length && g.lista.every(esEpisodioPlano))) {
        var planos = fichasDesdeEpisodiosPlanos(g.lista, origen);
        fichas = fichas.concat(planos.fichas);
        omitidas += planos.omitidas;
        return;
      }
      g.lista.forEach(function (obj) {
        var cruda = fichaDesdeJson(obj, g.tipo);
        var limpia = cruda && sanitizarFichaImportada(cruda, origen);
        if (limpia && esReproducible(limpia)) fichas.push(limpia);
        else omitidas++;
      });
    });
    return { ok: fichas.length > 0,
      motivo: fichas.length ? 'ok' : 'sin-fichas-validas',
      fichas: fichas, omitidas: omitidas };
  }
  function pareceTextoJson(texto) {
    var t = String(texto || '').trim();
    return t.charAt(0) === '{' || t.charAt(0) === '[';
  }
  function parsearJsonCatalogo(texto, origen) {
    var datos;
    try { datos = JSON.parse(String(texto || '')); }
    catch (e) {
      return { ok: false, motivo: 'json-invalido', fichas: [], omitidas: 0 };
    }
    return convertirJsonCatalogo(datos, origen);
  }

  function validarCatalogoImportado(datos, origen) {
    if (!datos || typeof datos !== 'object' || datos.fichas == null ||
        typeof datos.fichas !== 'object') {
      return { ok: false, motivo: 'sin-fichas', fichas: [], omitidas: 0 };
    }
    var lista = listaDe(datos.fichas, 30001);
    if (lista.length > 30000) {
      return { ok: false, motivo: 'muy-grande', fichas: [], omitidas: 0 };
    }
    var fichas = [];
    var omitidas = 0;
    lista.forEach(function (f) {
      // Forma canónica y variantes: se queda la que traiga más
      // versiones, conservando las marcas manuales del respaldo.
      var limpia = sanitizarFichaImportada(f, origen);
      var cruda = fichaDesdeJson(f, f && f.tipo);
      var variante = cruda && sanitizarFichaImportada(cruda, origen);
      if (variante && (!limpia ||
          contarVersiones(variante) > contarVersiones(limpia) ||
          (variante.temporadas.length && !limpia.temporadas.length) ||
          (limpia.titulo === 'Sin título' &&
           variante.titulo !== 'Sin título'))) {
        if (limpia) {
          ['_sinopsisManual', '_destacadaManual',
           '_ordenDestacadaManual', '_tipoManual', '_tipoExplicito',
           '_portadaManual', '_fondoManual', '_fondoDestacadaManual',
           '_fondoDestacadaSinTexto', '_fondoDetalleManual',
           '_fondoDetalleSinTexto', '_logoManual',
           '_trailerManual', '_fondoSinTextoTmdb',
           '_portadaTvManual'].forEach(function (k) {
            if (limpia[k]) variante[k] = limpia[k];
          });
          if (limpia.sinopsis && !variante.sinopsis) {
            variante.sinopsis = limpia.sinopsis;
          }
          if (limpia.portadaTv && !variante.portadaTv) {
            variante.portadaTv = limpia.portadaTv;
          }
          ['fondoDestacada', 'fondoDetalle'].forEach(function (campo) {
            if (limpia[campo] && !variante[campo]) {
              variante[campo] = limpia[campo];
            }
          });
        }
        limpia = variante;
      }
      if (limpia && esReproducible(limpia)) fichas.push(limpia);
      else omitidas++;
    });
    return {
      ok: fichas.length > 0,
      motivo: fichas.length ? 'ok' : 'sin-fichas-validas',
      fichas: fichas,
      omitidas: omitidas
    };
  }


  /*
   * Caché TMDb con vencimiento: lo que no se encontró se vuelve
   * a buscar a los 14 días y lo encontrado se refresca a los 90.
   * Con «reintentar» marcado, la caché no se usa: reintenta de verdad.
   */
  var CACHE_TMDB_MS = {
    sinDatos: 14 * 24 * 60 * 60 * 1000,
    conDatos: 90 * 24 * 60 * 60 * 1000
  };
  function cacheTmdbVigente(entrada, ahora, reintentar) {
    if (reintentar || entrada === undefined) return false;
    if (!entrada || typeof entrada !== 'object' ||
        typeof entrada.guardado !== 'number') {
      return false; // formato viejo: se refresca una vez
    }
    return true; // ya revisado no se repite; reintentar es manual
  }

  /* ------------------------------------------------------------------ */
  /* v38: panel guardado en el servidor, igual en cualquier           */
  /* dispositivo. El estado completo del panel (fichas con sus        */
  /* marcas internas, listas y ajustes seguros) vive aparte del      */
  /* catálogo publicado, en la fila oculta catalogo id=5 + partes.   */
  /* Abrir el panel en otro celular/computadora baja ese estado y    */
  /* se ve igual que en el primero: mismas películas, series,        */
  /* listas, logos y tráilers. La clave TMDb, la contraseña y la     */
  /* sesión NUNCA se sincronizan.                                    */
  /* ------------------------------------------------------------------ */

  // Ficha tal como la guarda el panel, sin campos pasajeros de
  // búsqueda que solo sirven en esta pestaña.
  function fichaPanelGuardada(ficha) {
    var copia = {};
    Object.keys(ficha || {}).forEach(function (k) {
      if (k === '_claveBusqueda' || k === '_claveTitulo') return;
      copia[k] = ficha[k];
    });
    return JSON.parse(JSON.stringify(copia));
  }
  function listasPanelGuardadas(listas) {
    return (Array.isArray(listas) ? listas : []).slice(0, 200)
      .map(function (l) {
        return {
          id: String((l && l.id) || ''),
          nombre: String((l && l.nombre) || 'Lista'),
          fecha: String((l && l.fecha) || ''),
          entradas: Number(l && l.entradas) || 0
        };
      }).filter(function (l) { return l.id; });
  }
  // Ajustes seguros que sí viajan entre dispositivos. Nada de
  // claves: ni TMDb, ni contraseña, ni sesión, ni anon.
  function ajustesPanelGuardados(ajustes) {
    ajustes = ajustes || {};
    var ultimo = ajustes.ultimoPublicado || null;
    return {
      autoTendencia: ajustes.autoTendencia !== false,
      authRequerida: !!ajustes.authRequerida,
      ultimoPublicado: ultimo && ultimo.hash ? {
        cantidad: Number(ultimo.cantidad) || 0,
        fecha: String(ultimo.fecha || ''),
        hash: String(ultimo.hash),
        semana: String(ultimo.semana || '')
      } : null
    };
  }
  // Foto completa del panel lista para guardar en el servidor:
  // fichas en partes chicas (solo suben las partes que cambiaron)
  // y firmas para verificar que llegó completo o nada.
  function crearEstadoPanel(fichas, listas, ajustes, actualizado) {
    // Primero el hash publicado: crearCatalogo normaliza las
    // destacadas en las fichas; clonando después, la foto ya
    // queda estable y la próxima vez solo cambia lo tocado.
    var hashPublicado = crearCatalogo(fichas || []).hash;
    var guardadas = (fichas || []).map(fichaPanelGuardada);
    var listasOk = listasPanelGuardadas(listas);
    var ajustesOk = ajustesPanelGuardados(ajustes);
    // Partes de tamaño fijo: corregir una ficha cambia UNA
    // parte, no corre los bordes de todas las demás.
    var partes = partesPublicacionCatalogo(
      { fichas: guardadas }, 250, Number.MAX_SAFE_INTEGER)
      .map(function (parte) {
        return {
          fichas: parte,
          cantidad: parte.length,
          hash: firmaCatalogo(parte)
        };
      });
    return {
      version: 1,
      actualizado: actualizado || new Date().toISOString(),
      cantidad: guardadas.length,
      hashFichas: firmaCatalogo(guardadas),
      hashPublicado: hashPublicado,
      hash: firmaCatalogo([{
        fichas: guardadas, listas: listasOk, ajustes: ajustesOk
      }]),
      listas: listasOk,
      ajustes: ajustesOk,
      partes: partes
    };
  }
  // Lo publicado en la app, de vuelta a fichas del panel: para
  // sembrar el panel de un dispositivo nuevo cuando todavía no
  // hay estado guardado en el servidor (se ve lo importado).
  function fichasPanelDesdePublicado(fichas) {
    return (fichas || []).map(function (f) {
      var copia = JSON.parse(JSON.stringify(f || {}));
      if (copia.destacadaManual) {
        copia._destacadaManual = true;
        var orden = copia.ordenDestacadaManual ||
          copia.ordenDestacada;
        if (orden) copia._ordenDestacadaManual = orden;
      }
      if (copia.fondoSinTexto) copia._fondoSinTextoTmdb = true;
      if (copia.rev) {
        copia._tmdbRevisado = true;
        copia._tmdbCompletoRevisado = true;
        copia._busquedaCompletaV27 = true;
        copia._busquedaAmpliaLogo = true;
        copia._busquedaAmpliaFondo = true;
        if (!copia.tmdb_id) copia._sinCoincidencia = true;
      }
      if (!Array.isArray(copia.versiones)) copia.versiones = [];
      if (!Array.isArray(copia.temporadas)) copia.temporadas = [];
      if (!Array.isArray(copia.generos)) copia.generos = [];
      return copia;
    });
  }
  function listasGenericasServidor(listas) {
    var ok = listasPanelGuardadas(listas);
    return ok.length === 1 && ok[0].id === 'servidor';
  }
  /*
   * Qué hacer al abrir el panel: bajar lo del servidor, subir lo
   * de este dispositivo, nada (ya igual), sembrar desde lo
   * publicado en la app, o conflicto (los dos cambiaron desde la
   * misma base: no se pisa ninguno sin que Erick elija).
   * local: { cantidad, revision, hash, hashPublicado, hashBase,
   *          hashPublicadoBase, listasGenericas }
   * servidor: meta guardada o null. publicado: { hash } o null.
   */
  function decisionSincronizacionPanel(local, servidor, publicado) {
    local = local || {};
    var cantidadLocal = Number(local.cantidad) || 0;
    if (!servidor) {
      if (cantidadLocal > 0) return { accion: 'subir', motivo: 'sembrar-servidor' };
      if (publicado && publicado.hash) {
        return { accion: 'sembrar-publicado', motivo: 'dispositivo-nuevo' };
      }
      return { accion: 'nada', motivo: 'vacio' };
    }
    var revisionServidor = Number(servidor.revision) || 0;
    var revisionLocal = Number(local.revision) || 0;
    if (!cantidadLocal) {
      // v63: vacío NO siempre es dispositivo nuevo. Si Erick
      // borró listas/catálogo y el guardado/publicación falló
      // (p. ej. Supabase cortó la conexión), este vacío manda:
      // se sube, nunca se descarga lo viejo encima (eso hacía
      // reaparecer las 4 listas tras borrar todo).
      var borradoLocal = !!local.borradoPendiente || !!local.sucio ||
        (revisionLocal > 0 && local.hash && local.hashBase &&
         local.hash !== local.hashBase);
      return borradoLocal
        ? { accion: 'subir', motivo: 'borrado-pendiente' }
        : { accion: 'descargar', motivo: 'dispositivo-nuevo' };
    }
    if (local.hash && servidor.hash && local.hash === servidor.hash) {
      return { accion: 'igual', motivo: 'mismo-estado' };
    }
    var sucioLocal = !local.hashBase || local.hash !== local.hashBase;
    if (revisionLocal === revisionServidor) {
      // Misma base: si este dispositivo cambió, sube; si no, baja.
      return sucioLocal
        ? { accion: 'subir', motivo: 'cambios-locales' }
        : { accion: 'descargar', motivo: 'servidor-nuevo' };
    }
    if (revisionLocal > revisionServidor) {
      return { accion: 'subir', motivo: 'local-nuevo' };
    }
    // El servidor va adelante. Si aquí no se tocó nada desde la
    // base guardada, baja sin preguntar.
    if (!sucioLocal) return { accion: 'descargar', motivo: 'servidor-nuevo' };
    // Migración v37 (sin revisión local): se reconoce por el
    // hash publicado en la app.
    if (!revisionLocal && local.hashPublicado &&
        servidor.hashPublicado &&
        local.hashPublicado === servidor.hashPublicado) {
      // Mismo catálogo en la app: si las listas de aquí son las
      // de verdad y las del servidor son la genérica sembrada,
      // sube lo de aquí para no perder los nombres.
      return listasGenericasServidor(servidor.listas) &&
          !local.listasGenericas
        ? { accion: 'subir', motivo: 'listas-locales' }
        : { accion: 'descargar', motivo: 'mismo-publicado' };
    }
    if (!revisionLocal && local.hashPublicadoBase &&
        servidor.hashPublicado &&
        local.hashPublicadoBase === servidor.hashPublicado) {
      return { accion: 'subir', motivo: 'cambios-sin-publicar' };
    }
    if (!revisionLocal && servidor.ajustes &&
        servidor.ajustes.ultimoPublicado &&
        servidor.ajustes.ultimoPublicado.hash &&
        local.hashPublicado &&
        servidor.ajustes.ultimoPublicado.hash ===
          local.hashPublicado) {
      return { accion: 'descargar', motivo: 'servidor-adelante' };
    }
    return { accion: 'conflicto', motivo: 'ambos-cambiaron' };
  }

  /* ------------------------------------------------------------------ */
  var Agrupador = {
    parsearM3U: parsearM3U,
    parsearM3UEnTandas: parsearM3UEnTandas,
    pareceListaM3U: pareceListaM3U,
    esManifiestoHLS: esManifiestoHLS,
    pareceBinario: pareceBinario,
    agrupar: agrupar,
    agruparEnTandas: agruparEnTandas,
    fusionarFichas: fusionarFichas,
    reclasificarSeriesFalsas: reclasificarSeriesFalsas,
    esSerieFalsa: esSerieFalsa,
    fusionarFichasEnTandas: fusionarFichasEnTandas,
    analizarTitulo: analizarTitulo,
    quitarNumeroCatalogo: quitarNumeroCatalogo,
    limpiarTituloFicha: limpiarTituloFicha,
    limpiarTitulosCatalogo: limpiarTitulosCatalogo,
    consultasTMDb: consultasTMDb,
    detectarTipoPorPistas: detectarTipoPorPistas,
    limpiarCategoria: limpiarCategoria,
    claveTitulo: claveTitulo,
    claveComparacion: claveComparacion,
    esReproducible: esReproducible,
    esLinkReproducible: esLinkReproducible,
    detectarTipoExplicito: detectarTipoExplicito,
    consolidarTemporadas: consolidarTemporadas,
    hashId: hashId,
    hostnameDe: hostnameDe,
    contarVersiones: contarVersiones,
    resumen: resumen,
    fichaPublicable: fichaPublicable,
    crearCatalogo: crearCatalogo,
    etiquetarVersiones: etiquetarVersiones,
    GENEROS_TMDB: GENEROS_TMDB,
    generosDesdeIds: generosDesdeIds,
    anioDeResultado: anioDeResultado,
    claveCacheTMDb: claveCacheTMDb,
    elegirMejorTMDb: elegirMejorTMDb,
    elegirFondoTMDb: elegirFondoTMDb,
    elegirLogoTMDb: elegirLogoTMDb,
    ordenarPortadasTMDb: ordenarPortadasTMDb,
    ordenarFondosTMDb: ordenarFondosTMDb,
    IDIOMAS_IMAGENES_TMDB: IDIOMAS_IMAGENES_TMDB,
    elegirTrailerTMDb: elegirTrailerTMDb,
    normalizarTrailerYoutube: normalizarTrailerYoutube,
    datosDesdeTMDb: datosDesdeTMDb,
    elegibleDestacadaTendencia: elegibleDestacadaTendencia,
    recalcularDestacada: recalcularDestacada,
    MAX_MANUALES_POR_TIPO: MAX_MANUALES_POR_TIPO,
    puedeSerDestacadaManual: puedeSerDestacadaManual,
    destacadasManuales: destacadasManuales,
    normalizarDestacadasManuales: normalizarDestacadasManuales,
    elegirDestacadaManual: elegirDestacadaManual,
    quitarDestacadaManual: quitarDestacadaManual,
    moverDestacadaManual: moverDestacadaManual,
    buscarParaDestacadaManual: buscarParaDestacadaManual,
    ordenDestacadaManualDe: ordenDestacadaManualDe,
    aplicarTendenciasTMDb: aplicarTendenciasTMDb,
    cruzarTendencias: cruzarTendencias,
    seleccionarCandidatasTendencia: seleccionarCandidatasTendencia,
    crearTendenciasJson: crearTendenciasJson,
    elegibleDestacada: elegibleDestacada,
    decisionAutoTendencia: decisionAutoTendencia,
    claveSemana: claveSemana,
    planAutomatico: planAutomatico,
    firmaCatalogo: firmaCatalogo,
    crearDeltaCatalogo: crearDeltaCatalogo,
    partesPublicacionCatalogo: partesPublicacionCatalogo,
    planPublicacionCatalogo: planPublicacionCatalogo,
    catalogoParaCdn: catalogoParaCdn,
    metaCdnCatalogo: metaCdnCatalogo,
    debePublicarIncremental: debePublicarIncremental,
    debeReintentar: debeReintentar,
    esperaReintentoMs: esperaReintentoMs,
    esperaReintentoAutoMs: esperaReintentoAutoMs,
    esErrorReintentable: esErrorReintentable,
    detalleErrorReal: detalleErrorReal,
    puedePublicarAutomatico: puedePublicarAutomatico,
    decisionPublicacion: decisionPublicacion,
    validarConexionSupabase: validarConexionSupabase,
    validarTextoLista: validarTextoLista,
    sanitizarTexto: sanitizarTexto,
    sanitizarUrl: sanitizarUrl,
    sanitizarFichaImportada: sanitizarFichaImportada,
    validarCatalogoImportado: validarCatalogoImportado,
    convertirJsonCatalogo: convertirJsonCatalogo,
    pareceTextoJson: pareceTextoJson,
    parsearJsonCatalogo: parsearJsonCatalogo,
    cacheTmdbVigente: cacheTmdbVigente,
    esImagenTMDb: esImagenTMDb,
    imagenVisibleTMDb: imagenVisibleTMDb,
    guardarRespaldoM3u: guardarRespaldoM3u,
    pendienteTMDb: pendienteTMDb,
    pendienteCompletarServidor: pendienteCompletarServidor,
    sinPortadaVisible: sinPortadaVisible,
    automaticoServidorTrabajando: automaticoServidorTrabajando,
    progresoAutomaticoServidor: progresoAutomaticoServidor,
    formatoDuracionAprox: formatoDuracionAprox,
    formatoSegundosAprox: formatoSegundosAprox,
    estimarSubidaPublicacion: estimarSubidaPublicacion,
    fusionarCompletadoServidor: fusionarCompletadoServidor,
    claveMemoriaMetadatos: claveMemoriaMetadatos,
    claveTituloMemoria: claveTituloMemoria,
    claveTmdbMemoria: claveTmdbMemoria,
    entradaMemoriaMetadatos: entradaMemoriaMetadatos,
    actualizarMemoriaMetadatos: actualizarMemoriaMetadatos,
    fusionarEntradasMemoria: fusionarEntradasMemoria,
    aplicarMemoriaMetadatos: aplicarMemoriaMetadatos,
    clavesMemoriaParaPedir: clavesMemoriaParaPedir,
    fichaPanelGuardada: fichaPanelGuardada,
    listasPanelGuardadas: listasPanelGuardadas,
    ajustesPanelGuardados: ajustesPanelGuardados,
    crearEstadoPanel: crearEstadoPanel,
    fichasPanelDesdePublicado: fichasPanelDesdePublicado,
    listasGenericasServidor: listasGenericasServidor,
    decisionSincronizacionPanel: decisionSincronizacionPanel,
    rutaTmdbPermitida: rutaTmdbPermitida,
    parametrosTmdbSeguros: parametrosTmdbSeguros,
    estadoClaveTmdbServidor: estadoClaveTmdbServidor,
    similitudTitulos: similitudTitulos
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Agrupador;
  }
  global.Agrupador = Agrupador;
})(typeof window !== 'undefined' ? window : globalThis);
