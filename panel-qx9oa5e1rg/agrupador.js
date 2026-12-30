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
    { patron: /\bingl[eé]s\b|\benglish\b|\beng\b/i, nombre: 'Inglés' },
    { patron: /\baudio\b/i, nombre: '' } // "Audio Latino": el idioma real ya se detectó
  ];

  var RUIDO_IDIOMA = [
    'latino', 'lat', 'castellano', 'cast', 'espanol', 'español', 'esp',
    'subtitulado', 'subtitulada', 'subtitulados', 'sub', 'subs', 'subt',
    'dual', 'vose', 'vos', 'vo', 'ingles', 'inglés', 'english', 'eng',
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

  var PATRONES_EPISODIO = [
    // S01E02, S1E2, S01 E02, S01.E02
    /\bS(\d{1,2})[\s._-]?E(\d{1,3})\b/i,
    // Temporada 1 Episodio 2 / Temporada 1 Capitulo 2 / Temp 1 Ep 2
    /\b(?:temporada|temp|season|t)\s*\.?\s*(\d{1,2})\s*[-–—·:]?\s*(?:episodio|capitulo|capítulo|cap|episodio|ep|e)\s*\.?\s*(\d{1,3})\b/i,
    // T1 E2 / T01E02
    /\bT(\d{1,2})[\s._-]?E(\d{1,3})\b/i,
    // 1x02
    /\b(\d{1,2})x(\d{1,3})\b/i
  ];

  function detectarEpisodio(texto) {
    for (var i = 0; i < PATRONES_EPISODIO.length; i++) {
      var m = PATRONES_EPISODIO[i].exec(texto);
      if (m) {
        return {
          temporada: parseInt(m[1], 10),
          episodio: parseInt(m[2], 10),
          indice: m.index,
          largo: m[0].length
        };
      }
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
    // Prefijos tipo "Película:" / "Serie -" / "Movie |"
    t = t.replace(/^\s*(pel[ií]cula|movie|film|serie|series)\s*[:|\-–—]\s*/i, '');
    t = quitarPalabras(t);
    // Signos separadores sobrantes al inicio/final y espacios repetidos.
    t = t.replace(/\s+/g, ' ');
    t = t.replace(/^[\s\-–—|·:;,]+/, '').replace(/[\s\-–—|·:;,]+$/, '');
    return t.trim();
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
            grupo: leerAtributo(linea, 'group-title').slice(0, 300)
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
            episodios.set(episodio.numero, {
              episodio: episodio,
              links: new Set((episodio.versiones || []).map(function (v) { return v.link; }))
            });
          });
          indice.temporadas.set(temporada.numero, { temporada: temporada, episodios: episodios });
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
      obtenerEpisodio: function (ficha, nTemporada, nEpisodio, tituloEpisodio) {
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

    function obtenerFicha(tipo, titulo, clave, anio, categoria, logo) {
      var claveFicha = tipo + '|' + clave + '|' + (anio || '');
      var ficha = fichasPorClave.get(claveFicha);
      if (!ficha) {
        ficha = nuevaFicha(tipo, titulo, anio, categoria, logo);
        fichasPorClave.set(claveFicha, ficha);
        fichas.push(ficha);
      }
      if (!ficha.portada && logo) ficha.portada = logo;
      return ficha;
    }

    return {
      analizar: function (entradas) {
        (entradas || []).forEach(function (entrada) {
          if (!entrada.link) return;
          var analisis = analizarTitulo(entrada.tituloOriginal);
          analizados.push({
            entrada: entrada,
            analisis: analisis,
            tipo: analisis.esSerie ? 'serie' : 'pelicula',
            clave: claveTitulo(analisis.titulo)
          });
        });
      },
      preparar: function () {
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
          if (!anio) {
            var anios = aniosPorTitulo.get(item.tipo + '|' + item.clave);
            if (anios && anios.size === 1) anio = anios.values().next().value;
          }
          var categoria = limpiarCategoria(entrada.grupo, item.tipo);
          var ficha = obtenerFicha(item.tipo, a.titulo, item.clave, anio, categoria, entrada.logo);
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
   * Trabajo de fusión con índice por tipo+título normalizado.
   * Antes cada ficha nueva recorría TODO el catálogo recalculando
   * claveTitulo de cada ficha: con 6.100 fichas eran ~18 millones de
   * comparaciones (14 segundos en PC, crash en el celular).
   * Conserva los datos ya corregidos (portada TMDb, sinopsis, destacada)
   * y solo suma versiones/episodios que no estén.
   */
  function crearTrabajoFusion(existentes) {
    var resultado = (existentes || []).slice();
    var indicePorTitulo = new Map(); // tipo|clave -> [fichas]
    var indices = crearIndices();
    var listasSucias = new Set(); // listas de versiones por re-etiquetar
    var fichasSucias = new Set(); // fichas por re-ordenar temporadas

    function registrar(ficha) {
      var k = ficha.tipo + '|' + claveTitulo(ficha.titulo);
      var lista = indicePorTitulo.get(k);
      if (!lista) { lista = []; indicePorTitulo.set(k, lista); }
      lista.push(ficha);
    }
    resultado.forEach(registrar);

    function buscarCoincidencia(nueva) {
      var candidatas = indicePorTitulo.get(
        nueva.tipo + '|' + claveTitulo(nueva.titulo)) || [];
      if (!candidatas.length) return null;
      for (var i = 0; i < candidatas.length; i++) {
        if ((candidatas[i].anio || null) === (nueva.anio || null)) return candidatas[i];
      }
      // Sin año de un lado: unir solo si hay una sola candidata.
      var sinAnioAlguno = !nueva.anio ||
        candidatas.every(function (f) { return !f.anio; });
      if (sinAnioAlguno && candidatas.length === 1) return candidatas[0];
      return null;
    }

    function fusionarUna(nueva) {
      var destino = buscarCoincidencia(nueva);
      if (!destino) {
        resultado.push(nueva);
        registrar(nueva);
        return;
      }
      if (!destino.anio && nueva.anio) destino.anio = nueva.anio;
      if (!destino.portada && nueva.portada) {
        destino.portada = nueva.portada;
        if (nueva._portadaManual) destino._portadaManual = true;
      }
      if (!destino.fondo && nueva.fondo) {
        destino.fondo = nueva.fondo;
        if (nueva._fondoManual) destino._fondoManual = true;
        if (nueva._fondoSinTextoTmdb) destino._fondoSinTextoTmdb = true;
        if (nueva._sinFondoSinTextoTmdb) destino._sinFondoSinTextoTmdb = true;
      }
      if (!destino.logo && nueva.logo) {
        destino.logo = nueva.logo;
        if (nueva._logoManual) destino._logoManual = true;
      }
      if (!destino.trailer && nueva.trailer) {
        destino.trailer = nueva.trailer;
        if (nueva._trailerManual) destino._trailerManual = true;
      }
      if (!destino.sinopsis && nueva.sinopsis) destino.sinopsis = nueva.sinopsis;
      if ((!destino.generos || !destino.generos.length) && nueva.generos && nueva.generos.length) {
        destino.generos = nueva.generos.slice();
      }
      if (!destino.tmdb_id && nueva.tmdb_id) destino.tmdb_id = nueva.tmdb_id;

      var sumoAlgo = false;
      (nueva.versiones || []).forEach(function (v) {
        if (indices.agregarVersionPelicula(destino, v)) sumoAlgo = true;
      });
      if (sumoAlgo) listasSucias.add(destino.versiones);

      (nueva.temporadas || []).forEach(function (temporadaNueva) {
        temporadaNueva.episodios.forEach(function (episodioNuevo) {
          var entradaEpisodio = indices.obtenerEpisodio(
            destino, temporadaNueva.numero, episodioNuevo.numero, episodioNuevo.titulo);
          var episodio = entradaEpisodio.episodio;
          var esNuevo = episodio.versiones.length === 0 &&
            (!episodio.titulo || episodio.titulo === episodioNuevo.titulo);
          var sumo = false;
          (episodioNuevo.versiones || []).forEach(function (v) {
            if (indices.agregarVersionEpisodio(entradaEpisodio, v)) sumo = true;
          });
          if (sumo && !esNuevo) listasSucias.add(episodio.versiones);
          if (sumo) fichasSucias.add(destino);
        });
      });
    }

    return {
      fusionar: function (nuevas, desde, hasta) {
        for (var i = desde; i < hasta && i < nuevas.length; i++) fusionarUna(nuevas[i]);
      },
      terminar: function () {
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
      destacadas: 0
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
    });
    // Versiones "repetidas" que quedaron agrupadas dentro de una ficha/episodio.
    r.agrupadas = r.versiones - r.peliculas - r.episodios;
    if (r.agrupadas < 0) r.agrupadas = 0;
    return r;
  }

  function versionPublicable(v) {
    return {
      etiqueta: v.etiqueta || '',
      link: v.link || '',
      calidad: v.calidad || '',
      idioma: v.idioma || ''
    };
  }

  // Deja la ficha con EXACTAMENTE los campos del formato publicado
  // (fuera marcas internas como origen o _sinCoincidencia).
  function fichaPublicable(f) {
    return {
      id: f.id,
      tipo: f.tipo === 'serie' ? 'serie' : 'pelicula',
      titulo: f.titulo || '',
      anio: f.anio || null,
      portada: f.portada || '',
      fondo: f.fondo || '',
      logo: f.logo || '',
      trailer: f.trailer || '',
      sinopsis: f.sinopsis || '',
      generos: Array.isArray(f.generos) ? f.generos.slice() : [],
      categoria: f.categoria || '',
      tmdb_id: f.tmdb_id || null,
      destacada: !!f.destacada,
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
  }

  function crearCatalogo(fichas) {
    return {
      version: 1,
      actualizado: new Date().toISOString(),
      fichas: (fichas || []).map(fichaPublicable)
    };
  }

  /* ------------------------------------------------------------------ */
  /* TMDb: ayudas puras (la búsqueda con fetch vive en panel.js)         */
  /* ------------------------------------------------------------------ */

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

  function similitudTitulos(a, b) {
    var ka = claveTitulo(a);
    var kb = claveTitulo(b);
    if (!ka || !kb) return 0;
    if (ka === kb) return 100;
    if (ka.indexOf(kb) !== -1 || kb.indexOf(ka) !== -1) return 80;
    var palabrasA = ka.split(' ');
    var palabrasB = kb.split(' ');
    var comunes = palabrasA.filter(function (p) { return palabrasB.indexOf(p) !== -1; }).length;
    return Math.round((comunes / Math.max(palabrasA.length, palabrasB.length)) * 70);
  }

  /*
   * elegirMejorTMDb(resultados, titulo, anio) -> resultado o null.
   * Puntúa por parecido de título y cercanía de año; si nada se parece
   * lo suficiente, devuelve null (queda marcada sin coincidencia).
   */
  function elegirMejorTMDb(resultados, titulo, anio) {
    if (!resultados || !resultados.length) return null;
    var mejor = null;
    var mejorPuntaje = -1;
    resultados.forEach(function (r) {
      var tituloR = r.title || r.name || '';
      var originalR = r.original_title || r.original_name || '';
      var puntaje = Math.max(
        similitudTitulos(titulo, tituloR),
        similitudTitulos(titulo, originalR)
      );
      var anioR = anioDeResultado(r);
      if (anio && anioR) {
        var diferencia = Math.abs(anio - anioR);
        if (diferencia === 0) puntaje += 25;
        else if (diferencia === 1) puntaje += 10;
        else if (diferencia > 3) puntaje -= 30;
      }
      if (r.poster_path) puntaje += 5;
      puntaje += Math.min((r.popularity || 0) / 100, 5);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = r;
      }
    });
    return mejorPuntaje >= 60 ? mejor : null;
  }

  function puntajeIdioma(idioma) {
    if (idioma === 'es') return 30;
    if (idioma === 'en') return 20;
    if (!idioma) return 10;
    return 0;
  }

  /*
   * elegirFondoTMDb(images, backdropPath) -> { fondo, fondoSinTexto }.
   * Acepta el objeto images del detalle o directamente su lista
   * backdrops. Prefiere SIEMPRE un backdrop sin idioma (iso_639_1
   * null), porque esos no traen el nombre de la película escrito;
   * entre esos elige el de mejor votación y resolución. La URL va en
   * w1280 para que el hero se vea bien. Si TMDb no tiene backdrop sin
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
        Math.min(ancho, 1920) / 10 +
        (ancho >= 1280 ? 100 : 0) +
        (proporcion >= 1.6 && proporcion <= 1.9 ? 50 : 0);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = fondo;
      }
    });
    if (mejor && !mejor.iso_639_1) {
      return {
        fondo: 'https://image.tmdb.org/t/p/w1280' + mejor.file_path,
        fondoSinTexto: true
      };
    }
    if (backdropPath) {
      return {
        fondo: 'https://image.tmdb.org/t/p/w1280' + backdropPath,
        fondoSinTexto: false
      };
    }
    if (mejor) {
      return {
        fondo: 'https://image.tmdb.org/t/p/w1280' + mejor.file_path,
        fondoSinTexto: false
      };
    }
    return { fondo: '', fondoSinTexto: false };
  }

  /*
   * elegirLogoTMDb(images) -> URL w500 o ''.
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
    return mejor ? 'https://image.tmdb.org/t/p/w500' + mejor.file_path : '';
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
        (video.iso_639_1 === 'es' ? 15 : (video.iso_639_1 === 'en' ? 10 : 0)) +
        Math.min(video.size || 0, 2160) / 10000;
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        mejor = video;
      }
    });
    return mejor ? normalizarTrailerYoutube(mejor.key) : '';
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
    return {
      tmdb_id: resultado.id || null,
      titulo: resultado.title || resultado.name || '',
      anio: anioDeResultado(resultado),
      portada: resultado.poster_path
        ? 'https://image.tmdb.org/t/p/w500' + resultado.poster_path : '',
      fondo: fondoElegido.fondo,
      fondoSinTexto: fondoElegido.fondoSinTexto,
      logo: elegirLogoTMDb(resultado.images),
      trailer: elegirTrailerTMDb(resultado.videos),
      sinopsis: resultado.overview || '',
      generos: generos
    };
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
    fusionarFichasEnTandas: fusionarFichasEnTandas,
    analizarTitulo: analizarTitulo,
    limpiarCategoria: limpiarCategoria,
    claveTitulo: claveTitulo,
    hashId: hashId,
    hostnameDe: hostnameDe,
    contarVersiones: contarVersiones,
    resumen: resumen,
    fichaPublicable: fichaPublicable,
    crearCatalogo: crearCatalogo,
    etiquetarVersiones: etiquetarVersiones,
    GENEROS_TMDB: GENEROS_TMDB,
    generosDesdeIds: generosDesdeIds,
    claveCacheTMDb: claveCacheTMDb,
    elegirMejorTMDb: elegirMejorTMDb,
    elegirFondoTMDb: elegirFondoTMDb,
    elegirLogoTMDb: elegirLogoTMDb,
    elegirTrailerTMDb: elegirTrailerTMDb,
    normalizarTrailerYoutube: normalizarTrailerYoutube,
    datosDesdeTMDb: datosDesdeTMDb
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Agrupador;
  }
  global.Agrupador = Agrupador;
})(typeof window !== 'undefined' ? window : globalThis);
