/*
 * panel.js — Panel web del Reproductor M3U (vanilla, sin frameworks).
 *
 * - Importa listas .m3u / .m3u8 / .m3u8.cac (link, archivo o texto pegado).
 * - Agrupa con agrupador.js: una portada por película, versiones adentro.
 * - Portadas TMDb con la clave de Erick guardada SOLO en localStorage.
 * - Estado guardado en IndexedDB para no perder el trabajo al cerrar.
 * - Publica catalogo.json o sube el catálogo a Supabase (tabla catalogo).
 */
(function () {
  'use strict';

  var A = window.Agrupador;

  /* ---------------- Estado ---------------- */

  var estado = {
    fichas: [],
    listas: [] // { id, nombre, fecha, entradas }
  };
  var mostradas = 50;
  var editorId = null;
  var importando = false;
  var indiceFichas = new Map(); // id -> ficha, para no recorrer miles

  function reconstruirIndice() {
    indiceFichas = new Map();
    estado.fichas.forEach(function (f) { indiceFichas.set(f.id, f); });
  }
  var resultadosManuales = [];

  var CLAVES = {
    tmdb: 'panel-m3u.clave-tmdb',
    supabaseUrl: 'panel-m3u.supabase-url',
    supabaseAnon: 'panel-m3u.supabase-anon',
    cacheTmdb: 'panel-m3u.cache-tmdb',
    seccion: 'panel-m3u.seccion',
    autoTendencia: 'panel-m3u.auto-tendencia',
    ultimaAutoTendencia: 'panel-m3u.ultima-auto-tendencia',
    ultimaSemanaAuto: 'panel-m3u.ultima-semana-auto'
  };

  function $(id) { return document.getElementById(id); }

  function esc(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function icono(nombre) {
    return '<svg class="icono" aria-hidden="true"><use href="#i-' + nombre + '"/></svg>';
  }

  function aviso(id, mensaje, tipo) {
    var caja = $(id);
    caja.textContent = mensaje || '';
    caja.className = 'aviso';
    if (mensaje) {
      void caja.offsetWidth; // reinicia la animación de entrada
      caja.className = 'aviso ' + (tipo || 'info');
    }
  }

  function dormir(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* ---------------- IndexedDB (guardado del catálogo) ---------------- */

  var promesaDB = null;
  function abrirDB() {
    if (promesaDB) return promesaDB;
    promesaDB = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('sin IndexedDB')); return; }
      var pedido = indexedDB.open('reproductor-m3u-panel', 1);
      pedido.onupgradeneeded = function () {
        pedido.result.createObjectStore('estado');
      };
      pedido.onsuccess = function () { resolve(pedido.result); };
      pedido.onerror = function () { reject(pedido.error); };
      pedido.onblocked = function () { reject(new Error('IndexedDB bloqueado')); };
    });
    // Si falló, permitir reintentar en el próximo guardado.
    promesaDB.catch(function () { promesaDB = null; });
    return promesaDB;
  }

  function idbLeer() {
    return abrirDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('estado', 'readonly');
        var pedido = tx.objectStore('estado').get('principal');
        pedido.onsuccess = function () { resolve(pedido.result || null); };
        pedido.onerror = function () { reject(pedido.error); };
      });
    });
  }

  function idbGuardar(datos) {
    return abrirDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('estado', 'readwrite');
        tx.objectStore('estado').put(datos, 'principal');
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  var guardando = null;
  var guardadoPendiente = false;
  // Guarda sin copiar todo el estado a mano: IndexedDB clona al guardar.
  // Si se pide guardar mientras ya se está guardando (pasa buscando
  // portadas), se coalesce en un solo guardado final con lo último.
  // Devuelve Promise<true|false>, nunca rechaza.
  function guardarEstado() {
    if (guardando) {
      guardadoPendiente = true;
      return guardando;
    }
    guardando = idbGuardar({ fichas: estado.fichas, listas: estado.listas })
      .then(function () {
        var hora = new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
        $('estado-guardado').innerHTML =
          icono('check') + '<span>Guardado en este navegador · ' + hora + '</span>';
        return true;
      }).catch(function (error) {
        var sinEspacio = error && (error.name === 'QuotaExceededError' ||
          /quota|espacio/i.test(String(error.message || '')));
        $('estado-guardado').innerHTML = icono('alerta') + '<span>' + (sinEspacio
          ? 'Sin espacio para guardar aquí. Publica o descarga un respaldo.'
          : 'No se pudo guardar aquí. Publica o descarga un respaldo.') + '</span>';
        return false;
      }).then(function (ok) {
        guardando = null;
        if (guardadoPendiente) {
          guardadoPendiente = false;
          return guardarEstado();
        }
        return ok;
      });
    return guardando;
  }

  /* ---------------- Secciones: una a la vez ---------------- */

  var SECCIONES = ['importar', 'fichas', 'corregir', 'tmdb', 'listas', 'publicar'];

  function mostrarSeccion(nombre, desplazar) {
    if (SECCIONES.indexOf(nombre) === -1) nombre = 'importar';
    SECCIONES.forEach(function (n) {
      var seccion = document.querySelector('[data-panel="' + n + '"]');
      if (seccion) {
        seccion.hidden = n !== nombre;
        seccion.classList.toggle('activa', n === nombre);
      }
    });
    document.querySelectorAll('.pasos button[data-seccion]').forEach(function (boton) {
      var activo = boton.getAttribute('data-seccion') === nombre;
      boton.classList.toggle('activo', activo);
      boton.setAttribute('aria-current', activo ? 'step' : 'false');
    });
    try { localStorage.setItem(CLAVES.seccion, nombre); } catch (e) { /* sin guardar */ }
    if (desplazar !== false) {
      var barra = document.querySelector('.barra-fija');
      if (barra) barra.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return nombre;
  }

  /* ---------------- Resumen y lista de fichas ---------------- */

  function renderResumen() {
    var r = A.resumen(estado.fichas);
    var datos = [
      ['pelicula', r.peliculas, 'Películas'],
      ['tv', r.series, 'Series'],
      ['etiqueta', r.conLogo, 'Con logo'],
      ['play', r.conTrailer, 'Con tráiler']
    ];
    $('resumen-general').innerHTML = datos.map(function (d) {
      return '<div class="dato">' + icono(d[0]) +
        '<span><strong>' + d[1].toLocaleString('es-PE') + '</strong>' +
        '<small>' + d[2] + '</small></span></div>';
    }).join('');

    var tarjetas = [
      [r.versiones, 'Versiones'],
      [r.episodios, 'Episodios'],
      [r.agrupadas, 'Repetidas agrupadas'],
      [r.sinPortada, 'Sin portada'],
      [r.sinCoincidencia, 'Sin coincidencia'],
      [r.destacadas, 'Destacadas'],
      [r.destacadasTendencia, 'En tendencia TMDb']
    ];
    $('resumen-fichas').innerHTML = tarjetas.map(function (t) {
      return '<div class="tarjeta-resumen"><span class="cifra">' + t[0] +
        '</span><span class="etiqueta">' + t[1] + '</span></div>';
    }).join('');
  }

  function claveBusqueda(ficha) {
    if (ficha._claveBusqueda === undefined ||
        ficha._claveTitulo !== ficha.titulo) {
      ficha._claveBusqueda = A.claveTitulo(ficha.titulo);
      ficha._claveTitulo = ficha.titulo;
    }
    return ficha._claveBusqueda;
  }

  function fichasFiltradas() {
    var texto = A.claveTitulo($('buscador').value);
    var tipo = $('filtro-tipo').value;
    var filtro = $('filtro-estado').value;
    if (!texto && !tipo && !filtro) return estado.fichas;
    return estado.fichas.filter(function (f) {
      if (tipo && f.tipo !== tipo) return false;
      if (filtro === 'sin-portada' && f.portada) return false;
      if (filtro === 'sin-coincidencia' && !f._sinCoincidencia) return false;
      if (filtro === 'sin-logo' && f.logo) return false;
      if (filtro === 'sin-trailer' && f.trailer) return false;
      if (filtro === 'destacadas' && !f.destacada) return false;
      if (texto && claveBusqueda(f).indexOf(texto) === -1) return false;
      return true;
    });
  }

  function detalleFicha(f) {
    if (f.tipo === 'serie') {
      var episodios = 0;
      (f.temporadas || []).forEach(function (t) { episodios += t.episodios.length; });
      return (f.temporadas || []).length + ' temporada(s) · ' + episodios +
        ' episodio(s) · ' + A.contarVersiones(f) + ' versión(es)';
    }
    return A.contarVersiones(f) + ' versión(es) adentro';
  }

  function renderFichas() {
    var filtradas = fichasFiltradas();
    var visibles = filtradas.slice(0, mostradas);
    $('conteo-fichas').textContent = estado.fichas.length === 0
      ? 'Todavía no hay fichas. Importa tu lista en la sección 1.'
      : 'Mostrando ' + visibles.length + ' de ' + filtradas.length + ' fichas' +
        (filtradas.length !== estado.fichas.length
          ? ' (hay ' + estado.fichas.length + ' en total)' : '') + '.';

    // Filas compactas de texto: sin paredes de portadas. La portada
    // solo se ve chica en Corregir, en la ficha elegida.
    $('lista-fichas').innerHTML = visibles.map(function (f) {
      var insignias =
        '<span class="insignia">' + icono(f.tipo === 'serie' ? 'tv' : 'pelicula') +
          (f.tipo === 'serie' ? 'Serie' : 'Película') + '</span>' +
        '<span class="insignia">' + icono('capas') + detalleFicha(f) + '</span>' +
        (f.tendencia != null ? '<span class="insignia destacada">' + icono('estrella') + 'Tendencia #' + f.tendencia + '</span>' : '') +
        (f._destacadaManual ? '<span class="insignia destacada">' + icono('estrella') + 'Destacada manual</span>' : '') +
        (f._sinCoincidencia ? '<span class="insignia alerta">Sin coincidencia</span>' : '') +
        (!f.portada ? '<span class="insignia alerta">Sin portada</span>' : '') +
        (f.logo ? '<span class="insignia ok">' + icono('etiqueta') + 'Logo sí</span>'
          : '<span class="insignia alerta">Logo no</span>') +
        (f.trailer ? '<span class="insignia ok">' + icono('play') + 'Tráiler sí</span>'
          : '<span class="insignia alerta">Tráiler no</span>');
      return '<article class="ficha"><div class="datos">' +
          '<p class="titulo">' + esc(f.titulo) + (f.anio ? ' (' + f.anio + ')' : '') + '</p>' +
          '<p class="meta">' + esc(f.categoria || '') + '</p>' +
          '<div class="insignias">' + insignias + '</div>' +
          '<div class="acciones">' +
            '<button type="button" class="boton chico" data-accion="corregir" data-id="' + esc(f.id) + '">' + icono('editar') + 'Corregir</button>' +
            '<button type="button" class="boton chico" data-accion="destacar" data-id="' + esc(f.id) + '">' + icono('estrella') +
              (f._destacadaManual ? 'Quitar' : 'Destacar') + '</button>' +
            '<button type="button" class="boton chico peligro" data-accion="eliminar" data-id="' + esc(f.id) + '">' + icono('basura') + 'Eliminar</button>' +
          '</div>' +
        '</div></article>';
    }).join('');

    $('btn-ver-mas').hidden = filtradas.length <= mostradas;
    if (!$('btn-ver-mas').hidden) {
      $('btn-ver-mas').textContent =
        'Ver más fichas (' + (filtradas.length - mostradas) + ' restantes)';
    }
  }

  function renderListas() {
    var caja = $('lista-origenes');
    if (!estado.listas.length) {
      caja.innerHTML = '<p class="conteo">Todavía no importaste ninguna lista.</p>';
      return;
    }
    caja.innerHTML = estado.listas.map(function (lista) {
      var fecha = new Date(lista.fecha).toLocaleString('es-PE', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
      return '<div class="origen-fila"><div class="info">' +
        '<strong>' + esc(lista.nombre) + '</strong>' +
        '<span class="meta">' + lista.entradas + ' entradas · importada el ' + fecha + '</span>' +
        '</div>' +
        '<button type="button" class="boton chico peligro" data-eliminar-lista="' + esc(lista.id) + '">Eliminar esta lista</button>' +
        '</div>';
    }).join('');
  }

  function renderTodo() {
    renderResumen();
    renderFichas();
    renderListas();
  }

  function buscarFicha(id) {
    var ficha = indiceFichas.get(id);
    if (ficha) return ficha;
    // Respaldo por si el índice quedó viejo tras algún cambio.
    for (var i = 0; i < estado.fichas.length; i++) {
      if (estado.fichas[i].id === id) {
        indiceFichas.set(id, estado.fichas[i]);
        return estado.fichas[i];
      }
    }
    return null;
  }

  /* ---------------- 1. Importar ---------------- */

  function nombreLimpio(nombre) {
    return String(nombre || '')
      .replace(/\.(m3u8\.cac|m3u8|m3u|cac|txt)$/i, '')
      .trim();
  }

  var BOTONES_IMPORTAR = ['btn-importar-link', 'btn-importar-archivo', 'btn-importar-texto'];

  function pintarProgresoImportar(texto, hechas, total) {
    var caja = $('importar-progreso-caja');
    if (!caja) return;
    caja.hidden = false;
    var porcentaje = total ? Math.min(100, Math.round((hechas / total) * 100)) : 0;
    $('importar-progreso-relleno').style.width = porcentaje + '%';
    $('importar-progreso-texto').textContent =
      texto + (total ? ' ' + hechas.toLocaleString('es-PE') + ' de ' +
        total.toLocaleString('es-PE') + ' (' + porcentaje + '%)' : '');
  }

  function ocultarProgresoImportar() {
    var caja = $('importar-progreso-caja');
    if (caja) caja.hidden = true;
  }

  function bloquearImportar(bloquear) {
    BOTONES_IMPORTAR.forEach(function (id) {
      var boton = $(id);
      if (boton) boton.disabled = bloquear;
    });
  }

  // Importación por tandas: leer, agrupar, fusionar y guardar cediendo
  // el hilo entre tandas, con progreso visible. Antes todo corría de
  // golpe y con una lista grande el navegador congelaba/mata la pestaña.
  function procesarTextoLista(texto, nombreSugerido) {
    if (importando) return Promise.resolve(false);
    importando = true;
    bloquearImportar(true);
    aviso('aviso-importar', '');

    var entradas = null;
    var nuevas = null;
    var resumenNuevas = null;

    function progreso(fase, hechas, total) {
      if (fase === 'leyendo') pintarProgresoImportar('Leyendo tu lista…', hechas, total);
      else if (fase === 'agrupando') pintarProgresoImportar('Agrupando películas y versiones…', hechas, total);
      else if (fase === 'ordenando') pintarProgresoImportar('Ordenando el catálogo…', 1, 1);
      else if (fase === 'fusionando') pintarProgresoImportar('Sumando a tu catálogo…', hechas, total);
    }

    return Promise.resolve().then(function () {
      if (A.pareceBinario(texto)) {
        aviso('aviso-importar',
          'Ese archivo no parece una lista. Sube el .m3u, .m3u8 o .m3u8.cac original, o pega su link.', 'error');
        return false;
      }
      if (A.esManifiestoHLS(texto)) {
        aviso('aviso-importar',
          'Eso es una sola película en pedacitos, no la lista completa. Sube la lista con títulos o pega su link.', 'error');
        return false;
      }
      pintarProgresoImportar('Leyendo tu lista…', 0, 1);
      return A.parsearM3UEnTandas(texto, progreso).then(function (leidas) {
        entradas = leidas;
        texto = null; // soltar el texto gigante cuanto antes
        if (!entradas.length) {
          aviso('aviso-importar',
            'No encontré películas ni series. Revisa que sea la lista completa, con títulos y links.', 'error');
          return false;
        }
        var origen = 'lista-' + Date.now().toString(36) + '-' +
          Math.random().toString(36).slice(2, 7);
        pintarProgresoImportar('Agrupando películas y versiones…', 0, entradas.length);
        return A.agruparEnTandas(entradas, { origen: origen }, progreso)
          .then(function (agrupadas) {
            nuevas = agrupadas;
            resumenNuevas = A.resumen(nuevas);
            pintarProgresoImportar('Sumando a tu catálogo…', 0, nuevas.length);
            return A.fusionarFichasEnTandas(estado.fichas, nuevas, progreso);
          })
          .then(function (fusionadas) {
            estado.fichas = fusionadas;
            reconstruirIndice();
            var nombre = $('nombre-lista').value.trim() || nombreSugerido ||
              ('Lista del ' + new Date().toLocaleDateString('es-PE'));
            estado.listas.push({
              id: origen,
              nombre: nombre,
              fecha: new Date().toISOString(),
              entradas: entradas.length
            });
            $('nombre-lista').value = '';
            mostradas = 50;
            renderTodo();
            pintarProgresoImportar('Guardando tu catálogo en este navegador…', 1, 1);
            return guardarEstado();
          })
          .then(function (guardado) {
            // TMDb junto con la lista: si la clave ya está guardada,
            // portadas/fondos/logo/tráiler arrancan solos apenas se agrupa.
            cantidadAutoAlEmpezar = estado.fichas.length;
            var tmdbAutomatico = guardado && (!!trabajoTmdb || arrancarTmdbAutomatico());
            var total = A.resumen(estado.fichas);
            aviso('aviso-importar',
              'Lista importada: ' + resumenNuevas.peliculas.toLocaleString('es-PE') +
              ' películas y ' + resumenNuevas.series.toLocaleString('es-PE') + ' series.\n' +
              'Catálogo total: ' + total.peliculas.toLocaleString('es-PE') + ' películas · ' +
              total.series.toLocaleString('es-PE') + ' series · ' +
              total.versiones.toLocaleString('es-PE') + ' versiones.\n' +
              (guardado
                ? (tmdbAutomatico
                  ? 'TMDb ya está buscando portadas, fondos sin nombre, logos y tráilers solo. Puedes seguir en el panel.'
                  : (claveTmdb()
                    ? 'Portadas, fondos, logos y tráilers ya están completos.'
                    : 'Guarda tu clave TMDb en la sección 4 y la próxima vez busca solo al importar.'))
                : 'No se pudo guardar aquí. Publica o descarga un respaldo antes de cerrar.'),
              guardado ? 'ok' : 'error');
            return true;
          });
      });
    }).catch(function (error) {
      if (window.console) console.error('Error importando la lista:', error);
      aviso('aviso-importar',
        'No se pudo importar. Tu catálogo anterior sigue intacto. Inténtalo otra vez.', 'error');
      return false;
    }).then(function (ok) {
      importando = false;
      bloquearImportar(false);
      ocultarProgresoImportar();
      entradas = null;
      nuevas = null;
      return ok;
    });
  }

  function importarDesdeLink() {
    if (importando) return;
    var link = $('link-lista').value.trim();
    if (!/^https?:\/\//i.test(link)) {
      aviso('aviso-importar', 'Pega un link que empiece con http:// o https://', 'error');
      return;
    }
    var boton = $('btn-importar-link');
    boton.disabled = true;
    boton.textContent = 'Descargando la lista…';
    aviso('aviso-importar', 'Descargando tu lista, espera un momento…', 'info');
    pintarProgresoImportar('Descargando tu lista…', 0, 1);

    fetch(link).then(function (respuesta) {
      if (!respuesta.ok) throw new Error('HTTP ' + respuesta.status);
      return respuesta.text();
    }).then(function (texto) {
      if (!A.pareceListaM3U(texto)) {
        ocultarProgresoImportar();
        aviso('aviso-importar',
          'Ese link no devolvió una lista M3U (parece una página web). ' +
          'Descarga el archivo de la lista y súbelo aquí, o pega su texto.', 'error');
        return null;
      }
      return procesarTextoLista(texto, 'Lista de ' + (A.hostnameDe(link) || 'link'));
    }).catch(function () {
      ocultarProgresoImportar();
      aviso('aviso-importar',
        'No pude descargar esa lista. Súbela como archivo o pega su texto.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Importar link';
    });
  }

  function leerArchivo(archivo) {
    if (archivo.text) return archivo.text();
    return new Promise(function (resolve, reject) {
      var lector = new FileReader();
      lector.onload = function () { resolve(lector.result); };
      lector.onerror = reject;
      lector.readAsText(archivo);
    });
  }

  function importarDesdeArchivo() {
    if (importando) return;
    var archivo = $('archivo-lista').files[0];
    if (!archivo) {
      aviso('aviso-importar', 'Primero elige el archivo de tu lista (.m3u, .m3u8 o .m3u8.cac).', 'error');
      return;
    }
    if (archivo.size > 150 * 1024 * 1024) {
      aviso('aviso-importar',
        'Ese archivo pesa más de 150 MB y no parece una lista de películas. ' +
        'Revisa que elegiste el archivo correcto (.m3u, .m3u8 o .m3u8.cac).', 'error');
      return;
    }
    var boton = $('btn-importar-archivo');
    boton.disabled = true;
    boton.textContent = 'Leyendo el archivo…';
    pintarProgresoImportar('Leyendo tu archivo…', 0, 1);
    leerArchivo(archivo).then(function (texto) {
      return procesarTextoLista(texto, nombreLimpio(archivo.name));
    }).catch(function () {
      ocultarProgresoImportar();
      aviso('aviso-importar', 'No pude leer ese archivo. Inténtalo otra vez o pega el texto.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Importar archivo';
    });
  }

  function importarDesdeTexto() {
    if (importando) return;
    var texto = $('texto-lista').value;
    if (!texto.trim()) {
      aviso('aviso-importar', 'Pega primero el texto completo de tu lista.', 'error');
      return;
    }
    procesarTextoLista(texto, 'Lista pegada').then(function (ok) {
      if (ok) $('texto-lista').value = '';
    });
  }

  /* ---------------- 3. Corregir una ficha ---------------- */

  function abrirEditor(id) {
    var ficha = buscarFicha(id);
    if (!ficha) return;
    editorId = id;
    limiteVersionesEditor = 300;
    $('editor-vacio').hidden = true;
    $('editor-contenido').hidden = false;
    $('editor-titulo').value = ficha.titulo || '';
    $('editor-anio').value = ficha.anio || '';
    $('editor-tipo').value = ficha.tipo;
    $('editor-categoria').value = ficha.categoria || '';
    $('editor-portada').value = ficha.portada || '';
    $('editor-fondo').value = ficha.fondo || '';
    $('editor-logo').value = ficha.logo || '';
    $('editor-trailer').value = ficha.trailer || '';
    $('editor-sinopsis').value = ficha.sinopsis || '';
    $('editor-destacada').checked = !!ficha._destacadaManual ||
      (!!ficha.destacada && ficha.tendencia == null);
    $('resultados-tmdb').innerHTML = '';
    aviso('aviso-editor', '');
    pintarPortadaEditor(ficha.portada);
    pintarLogoEditor(ficha.logo);
    renderVersionesEditor(ficha);
    mostrarSeccion('corregir');
  }

  function cerrarEditor() {
    editorId = null;
    $('editor-contenido').hidden = true;
    $('editor-vacio').hidden = false;
  }

  function pintarPortadaEditor(portada) {
    var img = $('editor-img');
    if (portada) {
      img.src = portada;
      img.hidden = false;
      $('editor-sin-portada').hidden = true;
      img.onerror = function () {
        img.hidden = true;
        $('editor-sin-portada').hidden = false;
        $('editor-sin-portada').textContent = 'La portada no cargó';
      };
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      $('editor-sin-portada').hidden = false;
      $('editor-sin-portada').textContent = 'Sin portada';
    }
  }

  function pintarLogoEditor(logo) {
    var img = $('editor-logo-img');
    if (!img) return;
    if (logo) {
      img.src = logo;
      img.hidden = false;
      $('editor-sin-logo').hidden = true;
      img.onerror = function () {
        img.hidden = true;
        $('editor-sin-logo').hidden = false;
        $('editor-sin-logo').textContent = 'El logo no cargó. Revisa el link.';
      };
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      $('editor-sin-logo').hidden = false;
      $('editor-sin-logo').textContent = 'Sin logo: saldrá el nombre en texto.';
    }
  }

  function filaVersion(v, atributos) {
    return '<div class="version-fila"><div class="info">' +
      '<strong>' + esc(v.etiqueta || 'Versión') + '</strong>' +
      '<span class="link">' + esc(v.link) + '</span></div>' +
      '<button type="button" class="boton chico peligro" data-eliminar-version ' + atributos +
      '>Eliminar versión</button></div>';
  }

  var limiteVersionesEditor = 300;
  function renderVersionesEditor(ficha) {
    var caja = $('editor-versiones');
    var filas = 0;
    var totalFilas = A.contarVersiones(ficha);
    function cabe() { return filas < limiteVersionesEditor; }
    var html = '';
    if (ficha.tipo === 'serie') {
      if (!(ficha.temporadas || []).length) {
        caja.innerHTML = '<p class="conteo">Esta serie no tiene episodios.</p>';
        return;
      }
      ficha.temporadas.forEach(function (t) {
        if (!cabe()) return;
        html += '<h4 class="temporada">Temporada ' + t.numero + '</h4>';
        t.episodios.forEach(function (e) {
          if (!cabe()) return;
          html += '<p class="conteo">Episodio ' + e.numero + ' — ' + esc(e.titulo) + '</p>';
          e.versiones.forEach(function (v, i) {
            if (!cabe()) return;
            filas++;
            html += filaVersion(v, 'data-temporada="' + t.numero +
              '" data-episodio="' + e.numero + '" data-indice="' + i + '"');
          });
        });
      });
    } else {
      if (!(ficha.versiones || []).length) {
        caja.innerHTML = '<p class="conteo">Esta película no tiene versiones.</p>';
        return;
      }
      ficha.versiones.forEach(function (v, i) {
        if (!cabe()) return;
        filas++;
        html += filaVersion(v, 'data-indice="' + i + '"');
      });
    }
    if (totalFilas > filas) {
      html += '<p class="conteo">Mostrando ' + filas + ' de ' + totalFilas +
        ' versiones para que el panel no se trabe.</p>' +
        '<button type="button" class="boton" data-ver-mas-versiones>' +
        'Ver más versiones</button>';
    }
    caja.innerHTML = html;
  }

  function guardarFichaEditor() {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    var tituloNuevo = $('editor-titulo').value.trim();
    if (!tituloNuevo) {
      aviso('aviso-editor', 'El título no puede quedar vacío.', 'error');
      return;
    }
    var tipoNuevo = $('editor-tipo').value;
    if (tipoNuevo !== ficha.tipo) {
      var mensaje = tipoNuevo === 'serie'
        ? 'Vas a pasar esta película a serie: sus versiones quedan como Temporada 1, Episodio 1. ¿Seguir?'
        : 'Vas a pasar esta serie a película: todas las versiones de sus episodios quedan juntas como versiones de la película. ¿Seguir?';
      if (!window.confirm(mensaje)) return;
      if (tipoNuevo === 'serie') {
        ficha.temporadas = [{
          numero: 1,
          episodios: [{ numero: 1, titulo: 'Episodio 1', versiones: ficha.versiones || [] }]
        }];
        ficha.versiones = [];
      } else {
        var todas = [];
        var linksVistos = new Set();
        (ficha.temporadas || []).forEach(function (t) {
          t.episodios.forEach(function (e) {
            e.versiones.forEach(function (v) {
              if (!linksVistos.has(v.link)) { linksVistos.add(v.link); todas.push(v); }
            });
          });
        });
        ficha.versiones = todas;
        A.etiquetarVersiones(ficha.versiones);
        ficha.temporadas = [];
      }
      ficha.tipo = tipoNuevo;
      ficha._tipoManual = true;
      // Cambió de tipo: el tmdb_id era del endpoint anterior
      // (movie contra tv). Se suelta para rebuscar en el correcto,
      // conservando portada/fondo/logo/tráiler.
      ficha.tmdb_id = null;
      ficha._sinCoincidencia = false;
    }

    var anioTexto = $('editor-anio').value.trim();
    var anioNuevo = anioTexto ? parseInt(anioTexto, 10) : null;
    if (tituloNuevo !== ficha.titulo || anioNuevo !== ficha.anio) {
      ficha._sinCoincidencia = false; // cambió: vale reintentar en TMDb
    }
    ficha.titulo = tituloNuevo;
    ficha.anio = anioNuevo;
    ficha.categoria = $('editor-categoria').value.trim() ||
      (ficha.tipo === 'serie' ? 'Series' : 'Películas');
    var portadaNueva = $('editor-portada').value.trim();
    if (portadaNueva && !/^https?:\/\//i.test(portadaNueva)) {
      aviso('aviso-editor', 'El link de la portada debe empezar con http:// o https://', 'error');
      return;
    }
    var fondoNuevo = $('editor-fondo').value.trim();
    if (fondoNuevo && !/^https?:\/\//i.test(fondoNuevo)) {
      aviso('aviso-editor', 'El link del fondo debe empezar con http:// o https://', 'error');
      return;
    }
    var logoNuevo = $('editor-logo').value.trim();
    if (logoNuevo && !/^https?:\/\//i.test(logoNuevo)) {
      aviso('aviso-editor', 'El link del logo debe empezar con http:// o https://', 'error');
      return;
    }
    var trailerTexto = $('editor-trailer').value.trim();
    var trailerNuevo = trailerTexto ? A.normalizarTrailerYoutube(trailerTexto) : '';
    if (trailerTexto && !trailerNuevo) {
      aviso('aviso-editor',
        'Ese link de tráiler no se reconoce como YouTube. Pega un link tipo https://www.youtube.com/watch?v=… o déjalo vacío.', 'error');
      return;
    }
    if (portadaNueva !== (ficha.portada || '')) {
      ficha.portada = portadaNueva;
      ficha._portadaManual = !!portadaNueva;
    }
    if (fondoNuevo !== (ficha.fondo || '')) {
      ficha.fondo = fondoNuevo;
      ficha._fondoManual = !!fondoNuevo;
      // Fondo puesto a mano: TMDb no lo refresca. Si lo borra, vuelve
      // a quedar pendiente para el botón de completar.
      ficha._fondoSinTextoTmdb = false;
      ficha._sinFondoSinTextoTmdb = false;
    }
    if (logoNuevo !== (ficha.logo || '')) {
      ficha.logo = logoNuevo;
      ficha._logoManual = !!logoNuevo;
      ficha._sinLogoTmdb = false;
    }
    if (trailerNuevo !== (ficha.trailer || '')) {
      ficha.trailer = trailerNuevo;
      ficha._trailerManual = !!trailerNuevo;
      ficha._sinTrailerTmdb = false;
    }
    $('editor-trailer').value = ficha.trailer || '';
    ficha.sinopsis = $('editor-sinopsis').value.trim();
    ficha._destacadaManual = $('editor-destacada').checked;
    A.recalcularDestacada(ficha);

    guardarEstado();
    renderTodo();
    pintarPortadaEditor(ficha.portada);
    pintarLogoEditor(ficha.logo);
    renderVersionesEditor(ficha);
    aviso('aviso-editor', 'Cambios guardados.', 'ok');
  }

  function eliminarVersionEditor(boton) {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    if (!window.confirm('¿Eliminar esta versión? La ficha se queda con las demás.')) return;
    var indice = parseInt(boton.getAttribute('data-indice'), 10);
    if (ficha.tipo === 'serie') {
      var nTemporada = parseInt(boton.getAttribute('data-temporada'), 10);
      var nEpisodio = parseInt(boton.getAttribute('data-episodio'), 10);
      ficha.temporadas = ficha.temporadas.map(function (t) {
        if (t.numero !== nTemporada) return t;
        t.episodios = t.episodios.map(function (e) {
          if (e.numero === nEpisodio) {
            e.versiones.splice(indice, 1);
            A.etiquetarVersiones(e.versiones);
          }
          return e;
        }).filter(function (e) { return e.versiones.length; });
        return t;
      }).filter(function (t) { return t.episodios.length; });
    } else {
      ficha.versiones.splice(indice, 1);
      A.etiquetarVersiones(ficha.versiones);
    }
    guardarEstado();
    renderTodo();
    renderVersionesEditor(ficha);
    aviso('aviso-editor', 'Versión eliminada.', 'ok');
  }

  function eliminarFicha(id) {
    var ficha = buscarFicha(id);
    if (!ficha) return;
    if (!window.confirm('¿Eliminar la ficha «' + ficha.titulo + '» con todas sus versiones?')) return;
    estado.fichas = estado.fichas.filter(function (f) { return f.id !== id; });
    indiceFichas.delete(id);
    if (editorId === id) cerrarEditor();
    guardarEstado();
    renderTodo();
  }

  /* ---------------- 4. TMDb ---------------- */

  function claveTmdb() {
    return localStorage.getItem(CLAVES.tmdb) || '';
  }

  function pintarEstadoClave() {
    $('estado-clave').textContent = claveTmdb()
      ? 'Clave guardada en este navegador. Ya puedes buscar portadas.'
      : 'Todavía no hay clave guardada en este navegador.';
  }

  function leerCacheTmdb() {
    try {
      return JSON.parse(localStorage.getItem(CLAVES.cacheTmdb) || '{}');
    } catch (e) {
      return {};
    }
  }

  function guardarCacheTmdb(cache) {
    try {
      localStorage.setItem(CLAVES.cacheTmdb, JSON.stringify(cache));
    } catch (e) {
      // Si el navegador se llena, se sigue sin caché: no se pierde el catálogo.
    }
  }

  // Pide algo a TMDb. La clave va solo en este pedido, desde tu navegador.
  function pedirTmdb(ruta, parametros) {
    var clave = claveTmdb();
    if (!clave) {
      var sinClave = new Error('sin-clave');
      sinClave.codigo = 'sin-clave';
      return Promise.reject(sinClave);
    }
    var cabeceras = { accept: 'application/json' };
    if (clave.indexOf('eyJ') === 0) {
      cabeceras.Authorization = 'Bearer ' + clave; // token de lectura v4
    } else {
      parametros.set('api_key', clave); // clave API v3
    }
    return fetch('https://api.themoviedb.org/3/' + ruta + '?' + parametros.toString(), {
      headers: cabeceras
    }).catch(function () {
      var eRed = new Error('red'); eRed.codigo = 'red'; throw eRed;
    }).then(function (respuesta) {
      if (respuesta.status === 401) {
        var e401 = new Error('clave-mala'); e401.codigo = 'clave-mala'; throw e401;
      }
      if (respuesta.status === 429) {
        var e429 = new Error('limite'); e429.codigo = 'limite'; throw e429;
      }
      if (!respuesta.ok) {
        var eHttp = new Error('TMDb respondió ' + respuesta.status);
        eHttp.codigo = respuesta.status >= 500 ? 'servidor' : 'http';
        throw eHttp;
      }
      return respuesta.json();
    });
  }

  function pedirResultadosTmdb(ficha) {
    var ruta = ficha.tipo === 'serie' ? 'search/tv' : 'search/movie';
    var parametros = new URLSearchParams({
      query: ficha.titulo,
      language: 'es-ES',
      include_adult: 'false'
    });
    if (ficha.anio) {
      parametros.set(ficha.tipo === 'serie' ? 'first_air_date_year' : 'year', ficha.anio);
    }
    return pedirTmdb(ruta, parametros).then(function (datos) {
      return datos.results || [];
    });
  }

  // Detalle con videos e imágenes: de ahí salen el fondo sin nombre
  // (backdrop iso_639_1 null en w1280), el logo del título
  // (es > en > sin idioma) y el tráiler de YouTube. El
  // include_image_language trae es/en para el logo y null para
  // poder elegir el backdrop limpio.
  function pedirDetalleTmdb(tipo, tmdbId) {
    var ruta = (tipo === 'serie' ? 'tv/' : 'movie/') + encodeURIComponent(tmdbId);
    var parametros = new URLSearchParams({
      language: 'es-ES',
      append_to_response: 'videos,images',
      include_image_language: 'es,en,null',
      include_video_language: 'es,en'
    });
    return pedirTmdb(ruta, parametros).then(function (detalle) {
      return A.datosDesdeTMDb(detalle);
    });
  }

  function fusionarDatosTmdb(base, detalle) {
    if (!base) return detalle;
    if (!detalle) return base;
    var datos = Object.assign({}, base);
    ['tmdb_id', 'titulo', 'anio', 'portada', 'sinopsis'].forEach(function (campo) {
      if (detalle[campo]) datos[campo] = detalle[campo];
    });
    // Fondo: el detalle manda porque ahí se eligió el backdrop sin
    // texto. Si el detalle no trae fondo, se queda el de la búsqueda.
    if (detalle.fondo) {
      datos.fondo = detalle.fondo;
      datos.fondoSinTexto = !!detalle.fondoSinTexto;
    } else if (datos.fondoSinTexto === undefined) {
      datos.fondoSinTexto = false;
    }
    if (detalle.generos && detalle.generos.length) datos.generos = detalle.generos;
    // Logo y tráiler: el detalle manda, incluso si viene vacío
    // (significa que TMDb no tiene y queda el título en texto).
    datos.logo = detalle.logo || '';
    datos.trailer = detalle.trailer || '';
    return datos;
  }

  // Si los datos vienen de una caché vieja sin logo/tráiler o sin la
  // marca de fondo sin texto, se completa con el detalle. Si ya
  // traen los campos (aunque vacíos), no se repite el pedido.
  function enriquecerDatosTmdb(ficha, datos) {
    if (!datos || !datos.tmdb_id) return Promise.resolve(datos);
    if (datos.logo !== undefined && datos.trailer !== undefined &&
        datos.fondoSinTexto !== undefined) {
      return Promise.resolve(datos);
    }
    return pedirDetalleTmdb(ficha.tipo, datos.tmdb_id).then(function (detalle) {
      return fusionarDatosTmdb(datos, detalle);
    });
  }

  function esImagenTmdb(url) {
    return /^https?:\/\/image\.tmdb\.org\//i.test(url || '');
  }

  // Misma imagen de TMDb aunque cambie el tamaño de la URL
  // (w780 -> w1280, w185 -> w500): sirve para normalizar sin pisar
  // una imagen distinta elegida a mano.
  function mismaImagenTmdb(urlA, urlB) {
    function ruta(url) {
      var m = String(url || '').match(/image\.tmdb\.org\/t\/p\/[^/]+(\/.+)$/i);
      return m ? m[1] : '';
    }
    var a = ruta(urlA);
    return !!a && a === ruta(urlB);
  }

  // ¿Esta ficha todavía puede recibir el fondo sin texto de TMDb?
  // No si el fondo es manual o si ya se confirmó uno limpio. Un fondo
  // externo que no es de TMDb se respeta como corrección manual,
  // aunque venga de un respaldo viejo sin marcas internas.
  function fondoPendienteTmdb(ficha, reintentar) {
    if (ficha._fondoManual || ficha._fondoSinTextoTmdb) return false;
    if (!reintentar && ficha._sinFondoSinTextoTmdb) return false;
    return !ficha.fondo || esImagenTmdb(ficha.fondo);
  }

  // Completa fondo sin texto, logo y tráiler sin pisar lo manual.
  // Devuelve true si el fondo quedó refrescado a uno sin nombre.
  function aplicarCompletarTmdb(ficha, datos) {
    if (!datos || (datos.tipo && datos.tipo !== ficha.tipo)) return false;
    var fondoRefrescado = false;
    // Portada: solo se rellena si falta o se normaliza a w500 si es
    // la misma imagen. Una portada distinta/manual no se toca.
    if (datos.portada && !ficha._portadaManual &&
        (!ficha.portada || mismaImagenTmdb(ficha.portada, datos.portada))) {
      ficha.portada = datos.portada;
    }
    if (!ficha._fondoManual && (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      if (datos.fondoSinTexto && datos.fondo) {
        fondoRefrescado = ficha.fondo !== datos.fondo;
        ficha.fondo = datos.fondo;
        ficha._fondoSinTextoTmdb = true;
        ficha._sinFondoSinTextoTmdb = false;
      } else if (typeof datos.fondoSinTexto === 'boolean') {
        // Ya se revisó el detalle y TMDb no tiene fondo limpio: se
        // conserva el fondo actual y no se repite hasta reintentar.
        ficha._fondoSinTextoTmdb = false;
        ficha._sinFondoSinTextoTmdb = true;
        if (datos.fondo && (!ficha.fondo ||
            mismaImagenTmdb(ficha.fondo, datos.fondo))) {
          ficha.fondo = datos.fondo; // misma imagen, queda en w1280
        }
      }
    }
    if (!ficha._logoManual) {
      if (datos.logo || !ficha.logo) ficha.logo = datos.logo || '';
      ficha._sinLogoTmdb = !ficha.logo;
    }
    if (!ficha._trailerManual) {
      if (datos.trailer || !ficha.trailer) ficha.trailer = datos.trailer || '';
      ficha._sinTrailerTmdb = !ficha.trailer;
    }
    return fondoRefrescado;
  }

  function aplicarDatosTmdb(ficha, datos) {
    if (!datos) {
      ficha._sinCoincidencia = true;
      return false;
    }
    if (datos.tipo && datos.tipo !== ficha.tipo) {
      // Datos de movie para una serie (o al revés): no se aplican.
      ficha._sinCoincidencia = false;
      return false;
    }
    ficha.tmdb_id = datos.tmdb_id;
    if (datos.portada && !ficha._portadaManual) ficha.portada = datos.portada;
    if (datos.fondo && !ficha._fondoManual &&
        (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      ficha.fondo = datos.fondo;
    }
    if (!ficha._fondoManual && typeof datos.fondoSinTexto === 'boolean' &&
        (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      ficha._fondoSinTextoTmdb = !!datos.fondoSinTexto;
      ficha._sinFondoSinTextoTmdb = !datos.fondoSinTexto;
    }
    aplicarCompletarTmdb(ficha, datos);
    if (datos.sinopsis) ficha.sinopsis = datos.sinopsis;
    if (datos.generos && datos.generos.length) ficha.generos = datos.generos;
    if (!ficha.anio && datos.anio) ficha.anio = datos.anio;
    ficha._sinCoincidencia = false;
    return true;
  }

  var trabajoTmdb = null;
  // Varias fichas a la vez, con límite prudente: rápido sin saturar
  // TMDb. Ante un 429 todos esperan y se reintenta la misma ficha.
  var CONCURRENCIA_TMDB = 3;

  function pintarProgresoTmdb(textoExtra) {
    if (!trabajoTmdb) return;
    var total = trabajoTmdb.cola.length;
    var hechas = trabajoTmdb.completadas;
    var porcentaje = total ? Math.round((hechas / total) * 100) : 100;
    $('tmdb-progreso-caja').hidden = false;
    $('tmdb-progreso-relleno').style.width = porcentaje + '%';
    $('tmdb-progreso-texto').textContent =
      hechas + ' de ' + total + ' fichas (' + porcentaje + '%) · ' +
      (trabajoTmdb.modo === 'logo-trailer'
        ? trabajoTmdb.encontradas + ' revisadas'
        : trabajoTmdb.encontradas + ' con portada · ' +
          trabajoTmdb.sinCoincidencia + ' sin coincidencia') +
      ' · ' + trabajoTmdb.conFondoSinTexto + ' con fondo sin nombre · ' +
      trabajoTmdb.conLogo + ' con logo · ' +
      trabajoTmdb.conTrailer + ' con tráiler · ' +
      trabajoTmdb.errores + ' con error' +
      (trabajoTmdb.pausado ? ' · PAUSADO' : '') +
      (textoExtra ? ' · ' + textoExtra : '');
    // Progreso discreto siempre visible en la barra fija.
    var mini = $('tmdb-mini');
    if (mini) {
      mini.hidden = false;
      $('tmdb-mini-texto').textContent = 'Buscando portadas… ' + hechas.toLocaleString('es-PE') + ' de ' + total.toLocaleString('es-PE') + '. No hagas nada, espera.' + (trabajoTmdb.pausado ? ' (pausado)' : '');
      $('tmdb-mini-relleno').style.width = porcentaje + '%';
      $('btn-tmdb-pausa-mini').textContent = trabajoTmdb.pausado ? 'Reanudar' : 'Pausar';
    }
  }

  function ocultarProgresoMiniTmdb() {
    var mini = $('tmdb-mini');
    if (mini) mini.hidden = true;
  }

  function botonesTmdbTrabajando(modo) {
    $('btn-tmdb-buscar').disabled = true;
    $('btn-tmdb-logo-trailer').disabled = true;
    $('btn-tmdb-tendencias').disabled = true;
    $('btn-tmdb-buscar').textContent = modo === 'portadas'
      ? 'Buscando portadas, fondos, logos y tráilers…' : 'Buscar portadas';
    $('btn-tmdb-logo-trailer').textContent = modo === 'logo-trailer'
      ? 'Buscando fondo, logo y tráiler…' : 'Buscar fondo, logo y tráiler que faltan';
    $('btn-tmdb-pausa').hidden = false;
    $('btn-tmdb-pausa').textContent = 'Pausar';
  }

  function botonesTmdbLibres() {
    $('btn-tmdb-buscar').disabled = false;
    $('btn-tmdb-logo-trailer').disabled = false;
    $('btn-tmdb-tendencias').disabled = false;
    $('btn-tmdb-buscar').textContent = 'Buscar portadas';
    $('btn-tmdb-logo-trailer').textContent = 'Buscar fondo, logo y tráiler que faltan';
    $('btn-tmdb-tendencias').textContent = 'Actualizar destacadas con lo más visto en TMDb';
    $('btn-tmdb-pausa').hidden = true;
    ocultarProgresoMiniTmdb();
  }

  function alternarPausaTmdb() {
    if (!trabajoTmdb) return;
    trabajoTmdb.pausado = !trabajoTmdb.pausado;
    if (!trabajoTmdb.pausado) trabajoTmdb.yaGuardoPausa = false;
    $('btn-tmdb-pausa').textContent = trabajoTmdb.pausado ? 'Reanudar' : 'Pausar';
    if (trabajoTmdb.pausado) {
      $('btn-tmdb-buscar').disabled = false;
      $('btn-tmdb-logo-trailer').disabled = false;
      $('btn-tmdb-tendencias').disabled = false;
      $('btn-tmdb-buscar').textContent = trabajoTmdb.modo === 'portadas'
        ? 'Buscar portadas (reanudar)' : 'Buscar portadas';
      $('btn-tmdb-logo-trailer').textContent = trabajoTmdb.modo === 'logo-trailer'
        ? 'Buscar fondo, logo y tráiler (reanudar)' : 'Buscar fondo, logo y tráiler que faltan';
    } else {
      botonesTmdbTrabajando(trabajoTmdb.modo);
    }
    pintarProgresoTmdb();
  }

  function reanudarTmdbSiPausado() {
    if (!trabajoTmdb) return false;
    if (trabajoTmdb.pausado) alternarPausaTmdb();
    return true;
  }

  function buscarPortadas() {
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('portadas', false);
  }

  function buscarLogoTrailer() {
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('logo-trailer', false);
  }

  function colaPendienteTmdb(modo, reintentar) {
    if (modo === 'logo-trailer') {
      // Botón de completar: además de logo/tráiler que falten, entra
      // toda ficha ya identificada cuyo fondo todavía no se confirmó
      // sin texto (por ejemplo, fondos viejos con el nombre escrito).
      return estado.fichas.filter(function (f) {
        return f.tmdb_id && (
          fondoPendienteTmdb(f, reintentar) ||
          (!f.logo && (reintentar || !f._sinLogoTmdb)) ||
          (!f.trailer && (reintentar || !f._sinTrailerTmdb)));
      });
    }
    return estado.fichas.filter(function (f) {
      return !f.tmdb_id && (reintentar || !f._sinCoincidencia);
    });
  }

  // Arranque solo tras importar (o al guardar la clave): primero las
  // fichas sin TMDb; si ya tienen, completa fondo sin texto,
  // logo y tráiler que falten. Al terminar, destacadas de tendencia
  // y publicación solas si el interruptor está encendido.
  var reintentosAuto = 0;
  var temporizadorReintentoAuto = null;

  function programarReintentoAuto() {
    if (temporizadorReintentoAuto || reintentosAuto >= 5) return;
    reintentosAuto++;
    avisoAutomatico('Falló internet. Reintento solo en un minuto.', 'error');
    temporizadorReintentoAuto = setTimeout(function () {
      temporizadorReintentoAuto = null;
      intentarAutoTendenciaAlAbrir(true);
    }, 60000);
  }

  // Todo solo y en orden: portadas que falten, luego fondo/logo/
  // tráiler que falten, luego 3+3 en tendencia y publicar completo.
  function arrancarTmdbAutomatico() {
    if (trabajoTmdb || trabajoTendencias || !claveTmdb() || !estado.fichas.length) return false;
    if (!autoTendenciaActiva()) return false;
    cantidadAutoAlEmpezar = estado.fichas.length;
    autoPublicarAlTerminarTmdb = true;
    var plan = A.planAutomatico({
      pendientesPortadas: colaPendienteTmdb('portadas', false).length,
      pendientesCompletar: colaPendienteTmdb('logo-trailer', false).length
    });
    function paso(indice) {
      if (indice >= plan.length) return;
      var nombre = plan[indice];
      if (nombre === 'portadas' || nombre === 'completar') {
        var modo = nombre === 'portadas' ? 'portadas' : 'logo-trailer';
        if (!colaPendienteTmdb(modo, false).length) { paso(indice + 1); return; }
        avisoAutomatico(nombre === 'portadas'
          ? 'Buscando portadas solas. No hagas nada, espera.'
          : 'Completando fondos, logos y tráilers solos. Espera.', 'info');
        iniciarTrabajoTmdb(modo, true, function (ok) {
          if (ok) paso(indice + 1);
        });
        return;
      }
      // tendencias + publicar (publicar va dentro, completo o nada)
      actualizarDestacadasTendencia({ automatico: true, publicar: true });
    }
    paso(0);
    return true;
  }

  function iniciarTrabajoTmdb(modo, automatico, alTerminar) {
    if (trabajoTmdb) return false;
    if (!claveTmdb()) {
      if (!automatico) {
        aviso('aviso-tmdb', 'Pega tu clave TMDb y toca «Guardar clave».', 'error');
        mostrarSeccion('tmdb');
        $('clave-tmdb').focus();
      }
      return false;
    }
    var reintentar = $('tmdb-reintentar').checked;
    var cola = colaPendienteTmdb(modo, reintentar);
    if (!cola.length) {
      if (!automatico) {
        var r = A.resumen(estado.fichas);
        aviso('aviso-tmdb',
          estado.fichas.length
            ? (modo === 'logo-trailer'
              ? 'No queda fondo, logo ni tráiler por buscar: ' + r.conLogo + ' con logo y ' +
                r.conTrailer + ' con tráiler. Si quieres volver a revisar los fondos, ' +
                'marca reintentar.'
              : 'No queda ninguna ficha por buscar. Para fondos, logos o tráilers, usa el otro botón.')
            : 'Todavía no hay fichas. Importa tu lista en la sección 1.', 'info');
      }
      return false;
    }

    var trabajo = {
      modo: modo, cola: cola, indice: 0, completadas: 0, pausado: false,
      encontradas: 0, sinCoincidencia: 0, errores: 0,
      conFondoSinTexto: 0, fondosRefrescados: 0,
      conLogo: 0, conTrailer: 0, sinLogo: 0, sinTrailer: 0,
      esperaLimiteHasta: 0, detenido: false, terminado: false,
      promesasCache: {}
    };
    trabajoTmdb = trabajo;
    botonesTmdbTrabajando(modo);
    aviso('aviso-tmdb', '');
    pintarProgresoTmdb(automatico ? 'buscando solo…' : 'empezando…');

    var cache = leerCacheTmdb();

    function terminar(mensaje, tipo) {
      if (trabajo.terminado) return;
      trabajo.terminado = true;
      guardarCacheTmdb(cache);
      guardarEstado();
      renderTodo();
      aviso('aviso-tmdb', mensaje, tipo);
      if (trabajoTmdb === trabajo) trabajoTmdb = null;
      botonesTmdbLibres();
    }

    function contarLogoTrailer(ficha) {
      if (ficha._fondoSinTextoTmdb) trabajo.conFondoSinTexto++;
      if (ficha.logo) trabajo.conLogo++; else trabajo.sinLogo++;
      if (ficha.trailer) trabajo.conTrailer++; else trabajo.sinTrailer++;
    }

    function guardarCadaTanto() {
      if (trabajo.completadas % 50 === 0) {
        guardarCacheTmdb(cache);
        guardarEstado();
        renderTodo();
      }
    }

    // Espera si está pausado o si TMDb pidió bajar el ritmo (429).
    function esperarTurno() {
      if (trabajo.detenido || trabajo.terminado) return Promise.resolve(false);
      var faltaLimite = trabajo.esperaLimiteHasta - Date.now();
      if (!trabajo.pausado && faltaLimite <= 0) return Promise.resolve(true);
      if (trabajo.pausado && !trabajo.yaGuardoPausa) {
        trabajo.yaGuardoPausa = true;
        guardarCacheTmdb(cache);
        guardarEstado();
        renderTodo();
        pintarProgresoTmdb();
      }
      return dormir(Math.max(250, Math.min(1000, faltaLimite))).then(esperarTurno);
    }

    // Reintento solo ante fallos pasajeros (internet, 429, 5xx).
    function pedirConReintento(hacerPedido, intento) {
      intento = intento || 0;
      return esperarTurno().then(function (sigue) {
        if (!sigue) {
          var e = new Error('detenido'); e.codigo = 'detenido'; throw e;
        }
        return hacerPedido();
      }).catch(function (error) {
        if (error.codigo === 'limite') {
          trabajo.esperaLimiteHasta = Date.now() + 5000;
          pintarProgresoTmdb('TMDb pidió esperar un poco…');
          return pedirConReintento(hacerPedido, intento);
        }
        if (A.debeReintentar(error.codigo, intento)) {
          pintarProgresoTmdb('Falló internet, reintentando solo…');
          return dormir(A.esperaReintentoMs(intento)).then(function () {
            return pedirConReintento(hacerPedido, intento + 1);
          });
        }
        throw error;
      });
    }

    function datosDeFicha(ficha) {
      var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
      var enCache = Object.prototype.hasOwnProperty.call(cache, claveCache);
      if (enCache && (!cache[claveCache] ||
          (cache[claveCache].logo !== undefined &&
           cache[claveCache].trailer !== undefined &&
           cache[claveCache].fondoSinTexto !== undefined))) {
        return Promise.resolve(cache[claveCache]); // sin gastar pedidos
      }
      // Títulos repetidos comparten el mismo pedido en curso.
      if (trabajo.promesasCache[claveCache]) return trabajo.promesasCache[claveCache];
      var promesa = pedirConReintento(function () {
        if (enCache) return enriquecerDatosTmdb(ficha, cache[claveCache]);
        return pedirResultadosTmdb(ficha).then(function (resultados) {
          var elegido = A.elegirMejorTMDb(resultados, ficha.titulo, ficha.anio);
          var datos = elegido ? A.datosDesdeTMDb(elegido) : null;
          return datos
            ? pedirDetalleTmdb(ficha.tipo, datos.tmdb_id).then(function (detalle) {
                return fusionarDatosTmdb(datos, detalle);
              })
            : null;
        });
      }).then(function (datos) {
        cache[claveCache] = datos;
        delete trabajo.promesasCache[claveCache];
        return datos;
      }).catch(function (error) {
        delete trabajo.promesasCache[claveCache];
        throw error;
      });
      trabajo.promesasCache[claveCache] = promesa;
      return promesa;
    }

    function procesarFicha(ficha) {
      if (!buscarFicha(ficha.id)) return Promise.resolve(); // la eliminaron
      if (trabajo.modo === 'logo-trailer') {
        return pedirConReintento(function () {
          return pedirDetalleTmdb(ficha.tipo, ficha.tmdb_id);
        }).then(function (datos) {
          if (aplicarCompletarTmdb(ficha, datos)) trabajo.fondosRefrescados++;
          trabajo.encontradas++;
          contarLogoTrailer(ficha);
          var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
          if (cache[claveCache]) cache[claveCache] = fusionarDatosTmdb(cache[claveCache], datos);
        });
      }
      return datosDeFicha(ficha).then(function (datos) {
        if (aplicarDatosTmdb(ficha, datos)) {
          trabajo.encontradas++;
          contarLogoTrailer(ficha);
        } else {
          trabajo.sinCoincidencia++;
        }
      });
    }

    function trabajador() {
      if (trabajo.detenido || trabajo.terminado) return Promise.resolve();
      if (trabajo.indice >= trabajo.cola.length) return Promise.resolve();
      var ficha = trabajo.cola[trabajo.indice++];
      return esperarTurno().then(function (sigue) {
        if (!sigue) return null;
        pintarProgresoTmdb('buscando «' + ficha.titulo + '»');
        return procesarFicha(ficha);
      }).then(function () {
        trabajo.completadas++;
        guardarCadaTanto();
        pintarProgresoTmdb();
        return dormir(100); // ritmo prudente entre fichas de cada hilo
      }).catch(function (error) {
        if (error.codigo === 'clave-mala') {
          trabajo.detenido = true;
          autoPublicarAlTerminarTmdb = false;
          terminar('TMDb rechazó la clave. Revísala en la sección 4.', 'error');
          if (alTerminar) alTerminar(false);
          return null;
        }
        if (error.codigo === 'detenido') return null;
        trabajo.errores++;
        trabajo.completadas++;
        pintarProgresoTmdb();
        return dormir(100);
      }).then(function () {
        return trabajador();
      });
    }

    var hilos = [];
    for (var i = 0; i < Math.min(CONCURRENCIA_TMDB, cola.length); i++) {
      hilos.push(trabajador());
    }
    Promise.all(hilos).then(function () {
      if (trabajo.detenido || trabajo.terminado) return;
      pintarProgresoTmdb('terminado');
      if (trabajo.errores > 0) {
        // Con errores no se sigue ni se publica a medias.
        terminar('Algunas fichas fallaron por internet. No publiqué a medias.', 'error');
        if (automatico) programarReintentoAuto();
        if (alTerminar) alTerminar(false);
        return;
      }
      reintentosAuto = 0;
      terminar('TMDb terminó.', 'ok');
      if (alTerminar) { alTerminar(true); return; }
      actualizarDestacadasTendencia({ automatico: true, publicar: false });
    });
    return true;
  }

  /* -------- Destacadas: lo más visto ahora en TMDb -------- */

  var trabajoTendencias = false;
  var autoPublicarAlTerminarTmdb = false;
  var cantidadAutoAlEmpezar = null;

  function autoTendenciaActiva() {
    try { return localStorage.getItem(CLAVES.autoTendencia) !== '0'; }
    catch (e) { return true; }
  }

  function pintarInterruptorAuto() {
    var interruptor = $('auto-tendencia');
    if (interruptor) interruptor.checked = autoTendenciaActiva();
  }

  function hoyLocal() {
    var d = new Date();
    function dos(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate());
  }

  function avisoAutomatico(mensaje, tipo) {
    aviso('aviso-automatico', mensaje, tipo);
    if (mensaje) aviso('aviso-tmdb', mensaje, tipo);
  }

  /*
   * Al abrir el panel: si el interruptor está encendido, la clave
   * TMDb ya está guardada y hay catálogo, las destacadas en
   * tendencia (logo + portada/fondo sin nombre) se actualizan y
   * el catálogo completo se publica solo; tendencias cada semana.
   */
  function intentarAutoTendenciaAlAbrir(forzado) {
    if (trabajoTmdb || trabajoTendencias || publicando) return false;
    var ultimaSemana = null;
    try {
      ultimaSemana = localStorage.getItem(CLAVES.ultimaSemanaAuto) ||
        A.claveSemana(localStorage.getItem(CLAVES.ultimaAutoTendencia) || '');
    } catch (e) { /* sin guardar */ }
    var pendientes = claveTmdb() && estado.fichas.length
      ? colaPendienteTmdb('portadas', false).length +
        colaPendienteTmdb('logo-trailer', false).length
      : 0;
    var decision = forzado
      ? { hacer: autoTendenciaActiva() && !!claveTmdb() && !!estado.fichas.length, motivo: 'reintento' }
      : A.decisionAutoTendencia({
          activa: autoTendenciaActiva(),
          tieneClave: !!claveTmdb(),
          cantidadFichas: estado.fichas.length,
          pendientes: pendientes,
          ultimaSemana: ultimaSemana,
          semanaActual: A.claveSemana(hoyLocal())
        });
    if (!decision.hacer) {
      var mensajes = {
        'apagado': 'Automático apagado (sección 4).',
        'sin-clave': 'Guarda tu clave TMDb una vez en la sección 4.',
        'sin-catalogo': 'Importa tu lista una vez en la sección 1.',
        'ya-semana': 'Todo listo. Las destacadas se renuevan la próxima semana.'
      };
      if (mensajes[decision.motivo]) avisoAutomatico(mensajes[decision.motivo], 'info');
      return false;
    }
    avisoAutomatico('Actualizando todo solo. No hagas nada, espera.', 'info');
    return arrancarTmdbAutomatico();
  }

  // trending de la semana, 3 páginas por tipo (60 películas y 60
  // series): más chance de que algo de su catálogo esté adentro.
  // El puesto es el lugar en su tipo; la app ordena por ese número.
  function conReintentos(hacer, intento) {
    intento = intento || 0;
    return hacer().catch(function (error) {
      if (A.debeReintentar(error.codigo, intento)) {
        return dormir(A.esperaReintentoMs(intento)).then(function () {
          return conReintentos(hacer, intento + 1);
        });
      }
      throw error;
    });
  }

  function pedirTendenciasTmdb() {
    function pagina(ruta, numero) {
      return conReintentos(function () { return pedirTmdb(ruta, new URLSearchParams({
        language: 'es-ES', page: String(numero)
      })); }).then(function (datos) { return datos.results || []; })
        .catch(function (error) {
          if (error.codigo === 'limite') {
            return dormir(5000).then(function () { return pagina(ruta, numero); });
          }
          throw error;
        });
    }
    function tipo(ruta) {
      return Promise.all([1, 2, 3].map(function (n) { return pagina(ruta, n); }))
        .then(function (paginas) {
          var salida = [];
          paginas.forEach(function (resultados, i) {
            resultados.forEach(function (r, j) {
              if (r && r.id != null) {
                salida.push({ id: r.id, puesto: i * 20 + j + 1,
                  titulo: r.title || r.name || '',
                  tituloOriginal: r.original_title || r.original_name || '',
                  anio: A.anioDeResultado ? A.anioDeResultado(r)
                    : (parseInt(String(r.release_date || r.first_air_date || '').slice(0, 4), 10) || null) });
              }
            });
          });
          return salida;
        });
    }
    return Promise.all([tipo('trending/movie/week'), tipo('trending/tv/week')])
      .then(function (ambas) {
        return { pelicula: ambas[0], serie: ambas[1] };
      });
  }

  /*
   * Cruza lo más visto en TMDb con su catálogo por tmdb_id.
   * A las que están en tendencia les completa fondo sin nombre y
   * logo si les falta; solo esas quedan destacadas automáticas.
   * Las que salieron de tendencia pierden la marca; la manual no
   * se toca. Corre solo tras buscar fondo/logo y con su botón.
   */
  function actualizarDestacadasTendencia(opciones) {
    opciones = opciones || {};
    if (trabajoTendencias || trabajoTmdb) return Promise.resolve(false);
    if (!claveTmdb()) {
      if (!opciones.automatico) {
        aviso('aviso-tmdb', 'Pega tu clave TMDb y toca «Guardar clave».', 'error');
        mostrarSeccion('tmdb');
        $('clave-tmdb').focus();
      }
      return Promise.resolve(false);
    }
    if (!estado.fichas.length) {
      if (!opciones.automatico) {
        aviso('aviso-tmdb', 'Todavía no hay fichas. Importa tu lista en la sección 1.', 'info');
      }
      return Promise.resolve(false);
    }
    trabajoTendencias = true;
    var boton = $('btn-tmdb-tendencias');
    boton.disabled = true;
    boton.textContent = 'Buscando lo más visto en TMDb…';
    if (!opciones.automatico) {
      aviso('aviso-tmdb', 'Buscando lo más visto en TMDb y cruzándolo con tu catálogo…', 'info');
    }
    var errores = 0;
    return pedirTendenciasTmdb().then(function (tendencias) {
      var ids = { pelicula: new Set(), serie: new Set() };
      ['pelicula', 'serie'].forEach(function (tipo) {
        tendencias[tipo].forEach(function (t) { ids[tipo].add(Number(t.id)); });
      });
      var tendenciaPorTitulo = { pelicula: new Map(), serie: new Map() };
      ['pelicula', 'serie'].forEach(function (tipo) {
        tendencias[tipo].forEach(function (t) {
          [t.titulo, t.tituloOriginal].forEach(function (tit) {
            var clave = A.claveTitulo(tit);
            if (clave && !tendenciaPorTitulo[tipo].has(clave)) {
              tendenciaPorTitulo[tipo].set(clave, t);
            }
          });
        });
      });
      var porCompletar = [];
      estado.fichas.forEach(function (f) {
        var tipo = f.tipo === 'serie' ? 'serie' : 'pelicula';
        var idTendencia = null;
        if (f.tmdb_id != null && ids[tipo].has(Number(f.tmdb_id))) {
          idTendencia = Number(f.tmdb_id);
        } else if (f.tmdb_id == null) {
          var t = tendenciaPorTitulo[tipo].get(A.claveTitulo(f.titulo));
          if (t && (!t.anio || !f.anio || Number(t.anio) === Number(f.anio))) {
            idTendencia = Number(t.id);
          }
        }
        if (idTendencia != null && !A.elegibleDestacadaTendencia(f)) {
          porCompletar.push({ ficha: f, idTendencia: idTendencia });
        }
      });
      var indice = 0;
      function trabajador() {
        if (indice >= porCompletar.length) return Promise.resolve();
        var item = porCompletar[indice++];
        var ficha = item.ficha;
        return conReintentos(function () { return pedirDetalleTmdb(ficha.tipo, item.idTendencia); })
          .then(function (datos) {
            if (ficha.tmdb_id == null) aplicarDatosTmdb(ficha, datos);
            else aplicarCompletarTmdb(ficha, datos);
          })
          .catch(function (error) {
            if (error.codigo === 'clave-mala') throw error;
            if (error.codigo === 'limite') {
              return dormir(5000).then(function () {
                indice--; return trabajador();
              });
            }
            errores++;
          })
          .then(trabajador);
      }
      var hilos = [];
      for (var i = 0; i < Math.min(CONCURRENCIA_TMDB, porCompletar.length); i++) {
        hilos.push(trabajador());
      }
      return Promise.all(hilos).then(function () { return tendencias; });
    }).then(function (tendencias) {
      var r = A.aplicarTendenciasTMDb(estado.fichas, tendencias);
      guardarEstado();
      renderTodo();
      var mensaje;
      if (!r.coincidencias) {
        mensaje = 'Hoy ninguna de tu catálogo está en tendencia. Destacadas como estaban.';
      } else if (!r.destacadas) {
        mensaje = r.coincidencias + ' en tendencia, aún sin logo. Se completa solo.';
      } else {
        mensaje = 'Destacadas en tendencia: ' + r.destacadas +
          ' (' + r.peliculas + ' películas · ' + r.series + ' series), con logo y portada.';
      }
      aviso('aviso-tmdb', mensaje, r.destacadas ? 'ok' : 'info');
      if (errores > 0 && opciones.publicar) {
        avisoAutomatico('Falló internet. No publiqué a medias; reintento solo.', 'error');
        programarReintentoAuto();
        return false;
      }
      if (!opciones.publicar) {
        if (opciones.automatico) aviso('aviso-automatico', mensaje, r.destacadas ? 'ok' : 'info');
        return true;
      }
      // Arranque automático: publicar solo y marcar el día solo si
      // la publicación salió bien (si falla, reintenta al reabrir).
      return publicarSupabase({ automatico: true, mensajePrevio: mensaje })
        .then(function (publicado) {
          if (publicado) {
            reintentosAuto = 0;
            try {
              localStorage.setItem(CLAVES.ultimaAutoTendencia, hoyLocal());
              localStorage.setItem(CLAVES.ultimaSemanaAuto, A.claveSemana(hoyLocal()));
            } catch (e) { /* sin guardar */ }
          } else {
            programarReintentoAuto();
          }
          return publicado;
        });
    }).catch(function (error) {
      var mensajeError = error.codigo === 'clave-mala'
        ? 'TMDb rechazó la clave. Revisa que la pegaste completa, sin espacios, y vuelve a guardarla.'
        : 'Falló internet. Tus destacadas quedaron como estaban; reintento solo.';
      if (opciones.publicar) {
        avisoAutomatico(mensajeError, 'error');
        if (error.codigo !== 'clave-mala') programarReintentoAuto();
      }
      else aviso('aviso-tmdb', mensajeError, 'error');
      return false;
    }).then(function (ok) {
      trabajoTendencias = false;
      boton.disabled = false;
      boton.textContent = 'Actualizar destacadas con lo más visto en TMDb';
      return ok;
    });
  }

  function buscarTmdbManual() {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    if (!claveTmdb()) {
      aviso('aviso-editor', 'Primero guarda tu clave TMDb en la sección 4.', 'error');
      mostrarSeccion('tmdb');
      return;
    }
    var boton = $('btn-buscar-tmdb-ficha');
    boton.disabled = true;
    boton.textContent = 'Buscando en TMDb…';
    // Para la búsqueda manual se usa el título tal como está en el editor.
    var copia = Object.assign({}, ficha, {
      titulo: $('editor-titulo').value.trim() || ficha.titulo,
      anio: $('editor-anio').value.trim() ? parseInt($('editor-anio').value, 10) : ficha.anio,
      tipo: $('editor-tipo').value
    });
    pedirResultadosTmdb(copia).then(function (resultados) {
      resultadosManuales = resultados.slice(0, 10);
      if (!resultadosManuales.length) {
        $('resultados-tmdb').innerHTML =
          '<p class="conteo">TMDb no encontró nada con ese título. Revisa el nombre o pon la portada manual por link.</p>';
        return;
      }
      $('resultados-tmdb').innerHTML = resultadosManuales.map(function (r, i) {
        var titulo = r.title || r.name || '';
        var fecha = r.release_date || r.first_air_date || '';
        var anio = fecha ? fecha.slice(0, 4) : 'sin año';
        var img = r.poster_path
          ? '<img src="https://image.tmdb.org/t/p/w185' + esc(r.poster_path) + '" alt="" loading="lazy">'
          : '<img alt="">';
        return '<button type="button" class="resultado-tmdb" data-resultado="' + i + '">' + img +
          '<span><span class="titulo">' + esc(titulo) + ' (' + anio + ')</span>' +
          '<span class="meta">' + esc((r.overview || 'Sin sinopsis.').slice(0, 140)) + '</span></span></button>';
      }).join('');
      aviso('aviso-editor', 'Toca el resultado correcto para aplicar su portada, fondo sin nombre, logo, tráiler y datos.', 'info');
    }).catch(function (error) {
      aviso('aviso-editor',
        error.codigo === 'clave-mala'
          ? 'TMDb rechazó la clave. Revisa la clave en la sección 4.'
          : 'No pude buscar en TMDb (revisa tu internet) e intenta de nuevo.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.innerHTML = icono('buscar') + 'Buscar';
    });
  }

  function aplicarResultadoManual(indice) {
    var ficha = buscarFicha(editorId);
    var resultado = resultadosManuales[indice];
    if (!ficha || !resultado) return;
    var datos = A.datosDesdeTMDb(resultado);
    aviso('aviso-editor', 'Buscando también el fondo sin nombre, el logo del título y el tráiler…', 'info');
    pedirDetalleTmdb($('editor-tipo').value, datos.tmdb_id).then(function (detalle) {
      return fusionarDatosTmdb(datos, detalle);
    }).catch(function (error) {
      if (error.codigo === 'clave-mala' || error.codigo === 'limite') throw error;
      // Si el detalle falla, igual se aplica la portada encontrada.
      // El fondo queda sin revisar para el botón de completar.
      datos.fondoSinTexto = undefined;
      datos.logo = '';
      datos.trailer = '';
      return datos;
    }).then(function (datosCompletos) {
      aplicarDatosTmdb(ficha, datosCompletos);
      // Reflejar en el editor sin pisar el título que Erick escribió.
      $('editor-portada').value = ficha.portada || '';
      $('editor-fondo').value = ficha.fondo || '';
      $('editor-logo').value = ficha.logo || '';
      $('editor-trailer').value = ficha.trailer || '';
      $('editor-sinopsis').value = ficha.sinopsis || '';
      if (ficha.anio) $('editor-anio').value = ficha.anio;
      pintarPortadaEditor(ficha.portada);
      pintarLogoEditor(ficha.logo);
      guardarEstado();
      renderTodo();
      aviso('aviso-editor',
        'Datos de TMDb aplicados: ' +
        (ficha._fondoSinTextoTmdb ? 'fondo sin nombre, ' : '') +
        (ficha.logo ? 'con logo' : 'sin logo') + ' y ' +
        (ficha.trailer ? 'con tráiler.' : 'sin tráiler.') +
        ' Toca Guardar cambios para confirmar.', 'ok');
    }).catch(function (error) {
      aviso('aviso-editor',
        error.codigo === 'clave-mala'
          ? 'TMDb rechazó la clave. Revisa la clave en la sección 4.'
          : 'TMDb pidió esperar un poco. Espera unos segundos y toca el resultado otra vez.', 'error');
    });
  }

  /* ---------------- 5. Listas guardadas ---------------- */

  function eliminarLista(id) {
    var lista = estado.listas.filter(function (l) { return l.id === id; })[0];
    if (!lista) return;
    if (!window.confirm(
      '¿Eliminar la lista «' + lista.nombre + '»?\n' +
      'Se quitan las versiones que solo venían de esa lista. ' +
      'Si una película también está en otra lista, se queda con las versiones de la otra.')) return;

    estado.fichas = estado.fichas.map(function (ficha) {
      var antes = (ficha.versiones || []).length;
      ficha.versiones = (ficha.versiones || []).filter(function (v) {
        return v.origen !== id;
      });
      if (ficha.versiones.length !== antes) A.etiquetarVersiones(ficha.versiones);
      ficha.temporadas = (ficha.temporadas || []).map(function (t) {
        t.episodios = t.episodios.map(function (e) {
          var antesEp = e.versiones.length;
          e.versiones = e.versiones.filter(function (v) { return v.origen !== id; });
          if (e.versiones.length !== antesEp) A.etiquetarVersiones(e.versiones);
          return e;
        }).filter(function (e) { return e.versiones.length; });
        return t;
      }).filter(function (t) { return t.episodios.length; });
      return ficha;
    }).filter(function (ficha) {
      return A.contarVersiones(ficha) > 0;
    });
    reconstruirIndice();

    estado.listas = estado.listas.filter(function (l) { return l.id !== id; });
    if (editorId && !buscarFicha(editorId)) cerrarEditor();
    guardarEstado();
    renderTodo();
    aviso('aviso-listas', 'Lista «' + lista.nombre + '» eliminada.', 'ok');
  }

  function borrarTodo() {
    if (!estado.fichas.length && !estado.listas.length) {
      aviso('aviso-listas', 'Ya está todo vacío.', 'info');
      return;
    }
    if (!window.confirm(
      '¿Borrar TODO el catálogo de este navegador?\n' +
      'Se pierden las fichas y tus correcciones guardadas aquí. ' +
      'Lo publicado en Supabase no se toca.')) return;
    estado.fichas = [];
    estado.listas = [];
    indiceFichas = new Map();
    cerrarEditor();
    guardarEstado();
    renderTodo();
    aviso('aviso-listas', 'Catálogo borrado de este navegador.', 'ok');
  }

  /* ---------------- 6. Publicar ---------------- */

  function descargarCatalogo() {
    if (!estado.fichas.length) {
      aviso('aviso-publicar', 'Todavía no hay fichas para descargar. Importa tu lista en la sección 1.', 'error');
      return;
    }
    aviso('aviso-publicar', 'Armando el archivo catalogo.json…', 'info');
    var catalogo = A.crearCatalogo(estado.fichas);
    if (catalogo.fichas.length !== estado.fichas.length) {
      publicando = false;
      avisoAutomatico('No publiqué: salía incompleto. Tu app queda como estaba.', 'error');
      return Promise.resolve(false);
    }
    var blob = new Blob([JSON.stringify(catalogo, null, 2)], { type: 'application/json' });
    var enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(blob);
    enlace.download = 'catalogo.json';
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(function () { URL.revokeObjectURL(enlace.href); }, 4000);
    aviso('aviso-publicar',
      'catalogo.json descargado con ' + catalogo.fichas.length + ' fichas.', 'ok');
  }

  function normalizarFichaImportada(f, origen) {
    function versiones(lista) {
      return (lista || []).map(function (v) {
        return {
          etiqueta: v.etiqueta || '', link: v.link || '',
          calidad: v.calidad || '', idioma: v.idioma || '', origen: origen
        };
      });
    }
    var ficha = {
      id: f.id || A.hashId(f.tipo === 'serie' ? 'serie' : 'pelicula', f.titulo || '', f.anio),
      tipo: f.tipo === 'serie' ? 'serie' : 'pelicula',
      titulo: f.titulo || 'Sin título',
      anio: f.anio || null,
      portada: f.portada || '',
      fondo: f.fondo || '',
      logo: f.logo || '',
      trailer: A.normalizarTrailerYoutube(f.trailer || '') || f.trailer || '',
      _tipoManual: !!f._tipoManual,
      _portadaManual: !!f._portadaManual,
      _fondoManual: !!f._fondoManual,
      _logoManual: !!f._logoManual || !!f.logo,
      _trailerManual: !!f._trailerManual || !!f.trailer,
      sinopsis: f.sinopsis || '',
      generos: Array.isArray(f.generos) ? f.generos : [],
      categoria: f.categoria || '',
      tmdb_id: f.tmdb_id || null,
      destacada: !!f.destacada,
      _destacadaManual: !!(f._destacadaManual || f.destacadaManual) ||
        (!!f.destacada && f.tendencia == null),
      tendencia: (typeof f.tendencia === 'number' && f.tendencia > 0)
        ? f.tendencia : null,
      _fondoSinTextoTmdb: !!(f._fondoSinTextoTmdb || f.fondoSinTexto),
      versiones: versiones(f.versiones),
      temporadas: (f.temporadas || []).map(function (t) {
        return {
          numero: t.numero,
          episodios: (t.episodios || []).map(function (e) {
            return { numero: e.numero, titulo: e.titulo || '', versiones: versiones(e.versiones) };
          })
        };
      })
    };
    return A.recalcularDestacada(ficha);
  }

  function importarCatalogo() {
    var archivo = $('archivo-catalogo').files[0];
    if (!archivo) {
      aviso('aviso-publicar', 'Primero elige el archivo catalogo.json.', 'error');
      return;
    }
    leerArchivo(archivo).then(function (texto) {
      var datos;
      try {
        datos = JSON.parse(texto);
      } catch (e) {
        aviso('aviso-publicar', 'Ese archivo no es un catalogo.json válido.', 'error');
        return;
      }
      if (!datos || !Array.isArray(datos.fichas)) {
        aviso('aviso-publicar', 'Ese archivo no trae la lista de fichas del catálogo.', 'error');
        return;
      }
      if (estado.fichas.length && !window.confirm(
        'Importar este catalogo.json reemplaza el catálogo actual (' +
        estado.fichas.length + ' fichas) por el del archivo (' +
        datos.fichas.length + ' fichas). ¿Seguir?')) return;

      var origen = 'catalogo-' + Date.now().toString(36);
      estado.fichas = A.fusionarFichas(datos.fichas.map(function (f) {
        return normalizarFichaImportada(f, origen);
      }), []);
      var entradas = 0;
      estado.fichas.forEach(function (f) { entradas += A.contarVersiones(f); });
      estado.listas = [{
        id: origen,
        nombre: 'catalogo.json importado',
        fecha: new Date().toISOString(),
        entradas: entradas
      }];
      cerrarEditor();
      mostradas = 50;
      reconstruirIndice();
      renderTodo();
      guardarEstado().then(function (guardado) {
        aviso('aviso-publicar',
          'Catálogo importado: ' + estado.fichas.length.toLocaleString('es-PE') + ' fichas.' +
          (guardado ? '' : ' No se pudo guardar en este navegador; publícalo o descarga el respaldo antes de cerrar.'),
          guardado ? 'ok' : 'error');
      });
    }).catch(function () {
      aviso('aviso-publicar', 'No pude leer ese archivo.', 'error');
    });
  }

  function datosSupabase() {
    return {
      url: $('supabase-url').value.trim().replace(/\/+$/, ''),
      anon: $('supabase-anon').value.trim()
    };
  }

  function guardarDatosSupabase() {
    var datos = datosSupabase();
    localStorage.setItem(CLAVES.supabaseUrl, datos.url);
    localStorage.setItem(CLAVES.supabaseAnon, datos.anon);
    mostrarDatosApp();
    aviso('aviso-publicar', 'Datos de Supabase guardados en este navegador.', 'ok');
  }

  function mostrarDatosApp() {
    var datos = datosSupabase();
    if (!datos.url || !datos.anon) {
      $('datos-app').hidden = true;
      return;
    }
    $('datos-app').hidden = false;
    $('datos-app-texto').value =
      'URL del proyecto: ' + datos.url + '\n' +
      'Clave anon (pública, va en la app): ' + datos.anon + '\n' +
      'Tabla: catalogo · Fila: id = 1 · Campo: datos\n' +
      'Lectura: GET ' + datos.url + '/rest/v1/catalogo?id=eq.1&select=datos\n' +
      'Cabeceras: apikey: <clave anon> · Authorization: Bearer <clave anon>';
  }

  var publicando = false;

  function publicarSupabase(opciones) {
    opciones = (opciones && typeof opciones === 'object' && !opciones.type)
      ? opciones : {};
    if (publicando) return Promise.resolve(false);
    var datos = datosSupabase();
    if (!/^https?:\/\//i.test(datos.url) || !datos.anon) {
      var faltaConexion = 'Faltan la URL o la clave anon de Supabase.';
      if (opciones.automatico) avisoAutomatico(faltaConexion, 'error');
      aviso('aviso-publicar', faltaConexion, 'error');
      return Promise.resolve(false);
    }
    if (!estado.fichas.length) {
      var sinFichas = 'Todavía no hay fichas para publicar. Importa tu lista en la sección 1.';
      if (opciones.automatico) avisoAutomatico(sinFichas, 'info');
      aviso('aviso-publicar', sinFichas, 'error');
      return Promise.resolve(false);
    }
    if (opciones.automatico) {
      var permiso = A.puedePublicarAutomatico({
        cantidadFichas: estado.fichas.length,
        cantidadPublicar: estado.fichas.length,
        cantidadAlEmpezar: cantidadAutoAlEmpezar,
        tmdbTrabajando: !!trabajoTmdb,
        importando: importando
      });
      if (!permiso.puede) {
        cantidadAutoAlEmpezar = null;
        avisoAutomatico(permiso.motivo === 'trabajando'
          ? 'TMDb sigue trabajando. No publico a medias; al terminar se publica solo.'
          : 'No publiqué: el catálogo cambió. Se publica completo al terminar TMDb.', 'info');
        return Promise.resolve(false);
      }
    }
    publicando = true;
    try {
      localStorage.setItem(CLAVES.supabaseUrl, datos.url);
      localStorage.setItem(CLAVES.supabaseAnon, datos.anon);
    } catch (e) { /* sin guardar */ }

    var catalogo = A.crearCatalogo(estado.fichas);
    if (catalogo.fichas.length !== estado.fichas.length) {
      avisoAutomatico('No publiqué: salía incompleto. Tu app queda como estaba.', 'error');
      return Promise.resolve(false);
    }
    var boton = $('btn-publicar');
    boton.disabled = true;
    boton.textContent = 'Publicando…';
    aviso('aviso-publicar', 'Subiendo el catálogo a Supabase…', 'info');

    function subir(intento) {
      return fetch(datos.url + '/rest/v1/catalogo?on_conflict=id', {
      method: 'POST',
      headers: {
        'apikey': datos.anon,
        'Authorization': 'Bearer ' + datos.anon,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=representation'
      },
      body: JSON.stringify({
        id: 1,
        datos: catalogo,
        actualizado: catalogo.actualizado
      })
      }).catch(function () {
        var eRed = new Error('red'); eRed.codigo = 'red'; throw eRed;
      }).then(function (respuesta) {
        if (!respuesta.ok) {
          return respuesta.text().then(function (detalle) {
            var eHttp = new Error('Supabase respondió ' + respuesta.status + ': ' +
              detalle.slice(0, 300));
            eHttp.codigo = respuesta.status >= 500 ? 'servidor' : 'http';
            throw eHttp;
          });
        }
        return respuesta;
      }).catch(function (error) {
        if (A.debeReintentar(error.codigo, intento)) {
          aviso('aviso-publicar', 'Falló internet, reintentando solo…', 'info');
          return dormir(A.esperaReintentoMs(intento)).then(function () {
            return subir(intento + 1);
          });
        }
        throw error;
      });
    }
    return subir(0).then(function () {
      mostrarDatosApp();
      var mensaje = 'Listo: catálogo completo publicado (' +
        catalogo.fichas.length.toLocaleString('es-PE') + ' fichas). Tu app lo baja sola.';
      aviso('aviso-publicar', mensaje, 'ok');
      if (opciones.automatico) avisoAutomatico(mensaje, 'ok');
      return true;
    }).catch(function (error) {
      var mensaje = 'No se pudo publicar. Revisa tu internet e inténtalo otra vez.\nDetalle: ' + error.message;
      aviso('aviso-publicar', mensaje, 'error');
      if (opciones.automatico) {
        avisoAutomatico('No pude publicar. Reintento solo en un minuto.', 'error');
      }
      return false;
    }).then(function (ok) {
      publicando = false;
      boton.disabled = false;
      boton.innerHTML = icono('publicar') + 'Publicar catálogo ahora';
      return ok;
    });
  }

  /* ---------------- Eventos ---------------- */

  function conectarEventos() {
    document.querySelectorAll('.pasos button[data-seccion]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        mostrarSeccion(boton.getAttribute('data-seccion'));
      });
    });
    $('btn-importar-link').addEventListener('click', importarDesdeLink);
    $('btn-importar-archivo').addEventListener('click', importarDesdeArchivo);
    $('btn-importar-texto').addEventListener('click', importarDesdeTexto);

    var temporizadorBuscador = null;
    ['buscador', 'filtro-tipo', 'filtro-estado'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        // Esperar a que deje de escribir: con miles de fichas no se
        // filtra en cada tecla.
        clearTimeout(temporizadorBuscador);
        temporizadorBuscador = setTimeout(function () {
          mostradas = 50;
          renderFichas();
        }, 180);
      });
      $(id).addEventListener('change', function () {
        clearTimeout(temporizadorBuscador);
        mostradas = 50;
        renderFichas();
      });
    });
    $('btn-ver-mas').addEventListener('click', function () {
      mostradas += 50;
      renderFichas();
    });

    $('lista-fichas').addEventListener('click', function (evento) {
      var boton = evento.target.closest('button[data-accion]');
      if (!boton) return;
      var id = boton.getAttribute('data-id');
      var accion = boton.getAttribute('data-accion');
      if (accion === 'corregir') abrirEditor(id);
      if (accion === 'eliminar') eliminarFicha(id);
      if (accion === 'destacar') {
        var ficha = buscarFicha(id);
        if (ficha) {
          ficha._destacadaManual = !ficha._destacadaManual;
          A.recalcularDestacada(ficha);
          guardarEstado();
          renderTodo();
        }
      }
    });

    $('btn-guardar-ficha').addEventListener('click', guardarFichaEditor);
    $('btn-cerrar-editor').addEventListener('click', cerrarEditor);
    $('btn-eliminar-ficha').addEventListener('click', function () {
      if (editorId) eliminarFicha(editorId);
    });
    $('editor-portada').addEventListener('input', function () {
      pintarPortadaEditor($('editor-portada').value.trim());
    });
    $('editor-logo').addEventListener('input', function () {
      pintarLogoEditor($('editor-logo').value.trim());
    });
    $('editor-versiones').addEventListener('click', function (evento) {
      if (evento.target.closest('button[data-ver-mas-versiones]')) {
        limiteVersionesEditor += 300;
        var ficha = buscarFicha(editorId);
        if (ficha) renderVersionesEditor(ficha);
        return;
      }
      var boton = evento.target.closest('button[data-eliminar-version]');
      if (boton) eliminarVersionEditor(boton);
    });
    $('btn-buscar-tmdb-ficha').addEventListener('click', buscarTmdbManual);
    $('resultados-tmdb').addEventListener('click', function (evento) {
      var boton = evento.target.closest('button[data-resultado]');
      if (boton) aplicarResultadoManual(parseInt(boton.getAttribute('data-resultado'), 10));
    });

    $('btn-guardar-clave').addEventListener('click', function () {
      var clave = $('clave-tmdb').value.trim();
      if (!clave) {
        aviso('aviso-tmdb', 'Pega primero tu clave API de TMDb.', 'error');
        return;
      }
      localStorage.setItem(CLAVES.tmdb, clave);
      $('clave-tmdb').value = '';
      pintarEstadoClave();
      var arranco = arrancarTmdbAutomatico();
      aviso('aviso-tmdb',
        arranco
          ? 'Clave guardada. Todo se está actualizando solo.'
          : 'Clave guardada en este navegador. Al importar tu lista, TMDb buscará solo.',
        'ok');
    });
    $('btn-borrar-clave').addEventListener('click', function () {
      localStorage.removeItem(CLAVES.tmdb);
      $('clave-tmdb').value = '';
      pintarEstadoClave();
      aviso('aviso-tmdb', 'Clave borrada de este navegador.', 'info');
    });
    $('btn-tmdb-buscar').addEventListener('click', buscarPortadas);
    $('btn-tmdb-logo-trailer').addEventListener('click', buscarLogoTrailer);
    $('btn-tmdb-tendencias').addEventListener('click', function () {
      if (trabajoTmdb) {
        aviso('aviso-tmdb', 'Espera a que termine la búsqueda en curso y luego actualiza las destacadas.', 'info');
        return;
      }
      actualizarDestacadasTendencia({});
    });
    $('auto-tendencia').addEventListener('change', function () {
      var encendido = $('auto-tendencia').checked;
      try { localStorage.setItem(CLAVES.autoTendencia, encendido ? '1' : '0'); }
      catch (e) { /* sin guardar */ }
      if (encendido) {
        avisoAutomatico('Actualización automática encendida.', 'ok');
        intentarAutoTendenciaAlAbrir();
      } else {
        autoPublicarAlTerminarTmdb = false;
        avisoAutomatico('Actualización automática apagada. Las destacadas y la publicación quedan a mano.', 'info');
      }
    });
    $('btn-tmdb-pausa').addEventListener('click', alternarPausaTmdb);
    $('btn-tmdb-pausa-mini').addEventListener('click', alternarPausaTmdb);

    $('lista-origenes').addEventListener('click', function (evento) {
      var boton = evento.target.closest('button[data-eliminar-lista]');
      if (boton) eliminarLista(boton.getAttribute('data-eliminar-lista'));
    });
    $('btn-borrar-todo').addEventListener('click', borrarTodo);

    $('btn-descargar').addEventListener('click', descargarCatalogo);
    $('btn-importar-catalogo').addEventListener('click', importarCatalogo);
    $('btn-guardar-supabase').addEventListener('click', guardarDatosSupabase);
    $('btn-publicar').addEventListener('click', publicarSupabase);
    $('btn-copiar-datos').addEventListener('click', function () {
      var texto = $('datos-app-texto');
      texto.select();
      function listo() {
        aviso('aviso-publicar', 'Datos copiados.', 'ok');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(texto.value).then(listo, function () {
          document.execCommand('copy');
          listo();
        });
      } else {
        document.execCommand('copy');
        listo();
      }
    });
  }

  window.addEventListener('online', function () {
    if (autoTendenciaActiva()) intentarAutoTendenciaAlAbrir(true);
  });

  /* ---------------- Inicio ---------------- */

  function cargarConfigOpcional() {
    // Si existe un config.js junto al panel (ver config.ejemplo.js), se usa
    // solo para prellenar Supabase cuando este navegador aún no tiene datos.
    var script = document.createElement('script');
    script.src = 'config.js';
    script.onload = function () {
      var config = window.CONFIG_PANEL || {};
      if (config.supabaseUrl && !$('supabase-url').value) {
        $('supabase-url').value = config.supabaseUrl;
      }
      if (config.supabaseAnonKey && !$('supabase-anon').value) {
        $('supabase-anon').value = config.supabaseAnonKey;
      }
      mostrarDatosApp();
    };
    script.onerror = function () { /* sin config.js no pasa nada */ };
    document.body.appendChild(script);
  }

  function iniciar() {
    conectarEventos();
    var desdeEnlace = (window.location.hash || '').replace('#seccion-', '');
    var seccionGuardada = null;
    try { seccionGuardada = localStorage.getItem(CLAVES.seccion); } catch (e) { /* sin guardar */ }
    mostrarSeccion(
      SECCIONES.indexOf(desdeEnlace) !== -1 ? desdeEnlace : (seccionGuardada || 'importar'),
      false);
    // config.js (cargado en index.html) trae el proyecto ya creado:
    // la sección 6 sale conectada sin pegar datos a mano. Lo guardado
    // en este navegador manda si Erick cambió de proyecto.
    var configPanel = window.CONFIG_PANEL || {};
    $('supabase-url').value = localStorage.getItem(CLAVES.supabaseUrl)
      || configPanel.supabaseUrl || '';
    $('supabase-anon').value = localStorage.getItem(CLAVES.supabaseAnon)
      || configPanel.supabaseAnonKey || '';
    pintarEstadoClave();
    pintarInterruptorAuto();
    mostrarDatosApp();
    cargarConfigOpcional();

    idbLeer().then(function (guardado) {
      if (guardado && Array.isArray(guardado.fichas)) {
        var antes = guardado.fichas.length + '|' + guardado.fichas.map(function (f) {
          return f.tipo;
        }).join(',');
        estado.fichas = A.fusionarFichas(guardado.fichas, []);
        estado.listas = Array.isArray(guardado.listas) ? guardado.listas : [];
        reconstruirIndice();
        var despues = estado.fichas.length + '|' + estado.fichas.map(function (f) {
          return f.tipo;
        }).join(',');
        if (antes !== despues) guardarEstado();
        $('estado-guardado').innerHTML = icono('check') + '<span>' + (estado.fichas.length
          ? 'Se recuperó tu catálogo guardado en este navegador (' +
            estado.fichas.length + ' fichas).'
          : 'Tu trabajo se guarda solo en este navegador.') + '</span>';
      }
      renderTodo();
      intentarAutoTendenciaAlAbrir();
    }).catch(function () {
      $('estado-guardado').innerHTML = icono('alerta') +
        '<span>Este navegador no guarda el trabajo. Descarga un respaldo en la sección 6.</span>';
      renderTodo();
      intentarAutoTendenciaAlAbrir();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();
