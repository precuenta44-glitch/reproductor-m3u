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
  function claveTitulo(titulo) {
    return sinAcentos(titulo)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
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

  function quitarPalabras(texto, palabras) {
    var resultado = ' ' + texto + ' ';
    palabras.forEach(function (palabra) {
      var escapada = palabra.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
      var re = new RegExp('[\\s._\\-|·:;,' + '"' + "'(\\[]" + escapada + '(?=[\\s._\\-|·:;,' + '"' + "')\\]]|$)", 'gi');
      resultado = resultado.replace(re, ' ');
    });
    return resultado;
  }

  /*
   * Analiza un título sucio de la lista y devuelve:
   * { titulo, anio, calidad, idioma, esSerie, temporada, episodio, tituloEpisodio }
   */
  function analizarTitulo(tituloOriginal) {
    var texto = String(tituloOriginal || '').trim();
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
    t = quitarPalabras(t, RUIDO_CALIDAD);
    t = quitarPalabras(t, RUIDO_IDIOMA);
    // Signos separadores sobrantes al inicio/final y espacios repetidos.
    t = t.replace(/\s+/g, ' ');
    t = t.replace(/^[\s\-–—|·:;,]+/, '').replace(/[\s\-–—|·:;,]+$/, '');
    return t.trim();
  }

  /* ------------------------------------------------------------------ */
  /* Categoría desde group-title                                         */
  /* ------------------------------------------------------------------ */

  function limpiarCategoria(grupo, tipo) {
    var g = String(grupo || '').trim();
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

  function leerAtributo(linea, nombre) {
    var re = new RegExp(nombre + '\\s*=\\s*"([^"]*)"', 'i');
    var m = linea.match(re);
    if (m) return m[1].trim();
    var re2 = new RegExp(nombre + "\\s*=\\s*'([^']*)'", 'i');
    var m2 = linea.match(re2);
    return m2 ? m2[1].trim() : '';
  }

  function tituloDesdeLink(link) {
    try {
      var ruta = decodeURIComponent(new URL(link).pathname);
      var archivo = ruta.split('/').filter(Boolean).pop() || '';
      archivo = archivo.replace(/\.[a-z0-9]{2,4}$/i, '');
      return archivo.replace(/[._-]+/g, ' ').trim();
    } catch (e) {
      return '';
    }
  }

  /*
   * parsearM3U(texto) -> [{ tituloOriginal, link, logo, grupo }]
   * Acepta .m3u, .m3u8 y .m3u8.cac: la extensión no importa.
   */
  function parsearM3U(texto) {
    var lineas = String(texto || '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    var entradas = [];
    var pendiente = null;

    for (var i = 0; i < lineas.length; i++) {
      var linea = lineas[i].trim();
      if (!linea) continue;

      if (/^#EXTINF/i.test(linea)) {
        // El título va después de la primera coma fuera de comillas.
        var enComillas = false;
        var indiceComa = -1;
        for (var j = 0; j < linea.length; j++) {
          if (linea[j] === '"') enComillas = !enComillas;
          if (linea[j] === ',' && !enComillas) { indiceComa = j; break; }
        }
        var titulo = indiceComa >= 0 ? linea.slice(indiceComa + 1).trim() : '';
        if (!titulo) titulo = leerAtributo(linea, 'tvg-name');
        pendiente = {
          tituloOriginal: titulo,
          logo: leerAtributo(linea, 'tvg-logo'),
          grupo: leerAtributo(linea, 'group-title')
        };
        continue;
      }

      if (linea.charAt(0) === '#') continue; // #EXTM3U, #EXTVLCOPT, etc.

      // Línea de link.
      var entrada = pendiente || { tituloOriginal: '', logo: '', grupo: '' };
      entrada.link = linea;
      if (!entrada.tituloOriginal) entrada.tituloOriginal = tituloDesdeLink(linea);
      if (entrada.tituloOriginal || entrada.link) entradas.push(entrada);
      pendiente = null;
    }
    return entradas;
  }

  // ¿El texto parece una lista M3U (y no una página HTML)?
  function pareceListaM3U(texto) {
    var t = String(texto || '');
    return /#EXTINF/i.test(t) || /^\s*#EXTM3U/i.test(t);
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

  /*
   * agrupar(entradas, { origen }) -> fichas[]
   * - Misma película + año = 1 ficha con N versiones.
   * - Un duplicado sin año se une a la ficha con año si el título
   *   normalizado coincide con una sola ficha (si hay dos años distintos
   *   con el mismo título, el sin-año queda como ficha aparte).
   * - Series agrupadas por temporada y episodio.
   * Si se pasa `origen`, cada versión lo lleva marcado (el panel lo usa
   * para poder eliminar una lista; al publicar se quita ese campo).
   */
  function agrupar(entradas, opciones) {
    opciones = opciones || {};
    var origen = opciones.origen || '';

    // Primera pasada: analizar todo.
    var analizados = (entradas || []).map(function (entrada) {
      var analisis = analizarTitulo(entrada.tituloOriginal);
      return { entrada: entrada, analisis: analisis };
    }).filter(function (item) { return item.entrada.link; });

    // Índice de títulos que tienen año, para unir los que no traen año.
    var aniosPorTitulo = {}; // tipo|clave -> { anio: true }
    analizados.forEach(function (item) {
      var a = item.analisis;
      if (a.anio) {
        var k = (a.esSerie ? 'serie' : 'pelicula') + '|' + claveTitulo(a.titulo);
        aniosPorTitulo[k] = aniosPorTitulo[k] || {};
        aniosPorTitulo[k][a.anio] = true;
      }
    });

    var fichasPorClave = {};
    var fichas = [];

    function obtenerFicha(tipo, titulo, anio, categoria, logo) {
      var clave = tipo + '|' + claveTitulo(titulo) + '|' + (anio || '');
      if (!fichasPorClave[clave]) {
        var ficha = nuevaFicha(tipo, titulo, anio, categoria, logo);
        fichasPorClave[clave] = ficha;
        fichas.push(ficha);
      }
      var f = fichasPorClave[clave];
      if (!f.portada && logo) f.portada = logo;
      return f;
    }

    analizados.forEach(function (item) {
      var entrada = item.entrada;
      var a = item.analisis;
      var tipo = a.esSerie ? 'serie' : 'pelicula';
      var anio = a.anio;

      if (!anio) {
        var k = tipo + '|' + claveTitulo(a.titulo);
        var anios = aniosPorTitulo[k] ? Object.keys(aniosPorTitulo[k]) : [];
        if (anios.length === 1) anio = parseInt(anios[0], 10);
      }

      var categoria = limpiarCategoria(entrada.grupo, tipo);
      var ficha = obtenerFicha(tipo, a.titulo, anio, categoria, entrada.logo);
      var version = nuevaVersion(a, entrada.link, origen);

      if (tipo === 'pelicula') {
        agregarVersion(ficha.versiones, version);
      } else {
        var temporada = null;
        for (var i = 0; i < ficha.temporadas.length; i++) {
          if (ficha.temporadas[i].numero === a.temporada) temporada = ficha.temporadas[i];
        }
        if (!temporada) {
          temporada = { numero: a.temporada, episodios: [] };
          ficha.temporadas.push(temporada);
        }
        var episodio = null;
        for (var j = 0; j < temporada.episodios.length; j++) {
          if (temporada.episodios[j].numero === a.episodio) episodio = temporada.episodios[j];
        }
        if (!episodio) {
          episodio = {
            numero: a.episodio,
            titulo: a.tituloEpisodio || ('Episodio ' + a.episodio),
            versiones: []
          };
          temporada.episodios.push(episodio);
        }
        if ((!episodio.titulo || /^Episodio \d+$/.test(episodio.titulo)) && a.tituloEpisodio) {
          episodio.titulo = a.tituloEpisodio;
        }
        agregarVersion(episodio.versiones, version);
      }
    });

    // Orden y etiquetas finales.
    fichas.forEach(function (ficha) {
      etiquetarVersiones(ficha.versiones);
      ficha.temporadas.sort(function (x, y) { return x.numero - y.numero; });
      ficha.temporadas.forEach(function (temporada) {
        temporada.episodios.sort(function (x, y) { return x.numero - y.numero; });
        temporada.episodios.forEach(function (episodio) {
          etiquetarVersiones(episodio.versiones);
        });
      });
    });

    fichas.sort(function (x, y) {
      return claveTitulo(x.titulo).localeCompare(claveTitulo(y.titulo));
    });
    return fichas;
  }

  /* ------------------------------------------------------------------ */
  /* Fusionar fichas nuevas sobre las existentes (segunda lista, etc.)   */
  /* ------------------------------------------------------------------ */

  function fusionarVersiones(destino, nuevas) {
    (nuevas || []).forEach(function (v) { agregarVersion(destino, v); });
    etiquetarVersiones(destino);
  }

  /*
   * fusionarFichas(existentes, nuevas) -> fichas[]
   * Conserva los datos ya corregidos (portada TMDb, sinopsis, destacada)
   * y solo suma versiones/episodios que no estén.
   */
  function fusionarFichas(existentes, nuevas) {
    var resultado = (existentes || []).slice();

    function buscarCoincidencia(nueva) {
      var claveNueva = claveTitulo(nueva.titulo);
      var candidatas = resultado.filter(function (f) {
        return f.tipo === nueva.tipo && claveTitulo(f.titulo) === claveNueva;
      });
      if (!candidatas.length) return null;
      var exacta = candidatas.filter(function (f) {
        return (f.anio || null) === (nueva.anio || null);
      });
      if (exacta.length) return exacta[0];
      // Sin año de un lado: unir solo si hay una sola candidata.
      if ((!nueva.anio || candidatas.every(function (f) { return !f.anio; })) &&
          candidatas.length === 1) {
        return candidatas[0];
      }
      return null;
    }

    (nuevas || []).forEach(function (nueva) {
      var destino = buscarCoincidencia(nueva);
      if (!destino) {
        resultado.push(nueva);
        return;
      }
      if (!destino.anio && nueva.anio) destino.anio = nueva.anio;
      if (!destino.portada && nueva.portada) destino.portada = nueva.portada;
      if (!destino.fondo && nueva.fondo) destino.fondo = nueva.fondo;
      if (!destino.sinopsis && nueva.sinopsis) destino.sinopsis = nueva.sinopsis;
      if ((!destino.generos || !destino.generos.length) && nueva.generos && nueva.generos.length) {
        destino.generos = nueva.generos.slice();
      }
      if (!destino.tmdb_id && nueva.tmdb_id) destino.tmdb_id = nueva.tmdb_id;

      fusionarVersiones(destino.versiones, nueva.versiones);
      (nueva.temporadas || []).forEach(function (temporadaNueva) {
        var temporada = null;
        destino.temporadas.forEach(function (t) {
          if (t.numero === temporadaNueva.numero) temporada = t;
        });
        if (!temporada) {
          temporada = { numero: temporadaNueva.numero, episodios: [] };
          destino.temporadas.push(temporada);
        }
        temporadaNueva.episodios.forEach(function (episodioNuevo) {
          var episodio = null;
          temporada.episodios.forEach(function (e) {
            if (e.numero === episodioNuevo.numero) episodio = e;
          });
          if (!episodio) {
            temporada.episodios.push(episodioNuevo);
          } else {
            fusionarVersiones(episodio.versiones, episodioNuevo.versiones);
          }
        });
        temporada.episodios.sort(function (x, y) { return x.numero - y.numero; });
      });
      destino.temporadas.sort(function (x, y) { return x.numero - y.numero; });
    });

    return resultado;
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
      sinCoincidencia: 0,
      destacadas: 0
    };
    fichas.forEach(function (f) {
      if (f.tipo === 'serie') r.series++; else r.peliculas++;
      r.versiones += contarVersiones(f);
      (f.temporadas || []).forEach(function (t) { r.episodios += t.episodios.length; });
      if (!f.portada) r.sinPortada++;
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

  // Convierte un resultado de TMDb en datos para la ficha.
  function datosDesdeTMDb(resultado) {
    if (!resultado) return null;
    return {
      tmdb_id: resultado.id || null,
      titulo: resultado.title || resultado.name || '',
      anio: anioDeResultado(resultado),
      portada: resultado.poster_path
        ? 'https://image.tmdb.org/t/p/w500' + resultado.poster_path : '',
      fondo: resultado.backdrop_path
        ? 'https://image.tmdb.org/t/p/w780' + resultado.backdrop_path : '',
      sinopsis: resultado.overview || '',
      generos: generosDesdeIds(resultado.genre_ids)
    };
  }

  /* ------------------------------------------------------------------ */

  var Agrupador = {
    parsearM3U: parsearM3U,
    pareceListaM3U: pareceListaM3U,
    agrupar: agrupar,
    fusionarFichas: fusionarFichas,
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
    datosDesdeTMDb: datosDesdeTMDb
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Agrupador;
  }
  global.Agrupador = Agrupador;
})(typeof window !== 'undefined' ? window : globalThis);
