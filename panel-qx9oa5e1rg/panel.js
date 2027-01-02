/*
 * panel.js — Panel web del Reproductor M3U (vanilla, sin frameworks).
 *
 * - Importa listas .m3u / .m3u8 / .m3u8.cac (link, archivo o texto pegado).
 * - Agrupa con agrupador.js: una portada por película, versiones adentro.
 * - Portadas TMDb con la clave de Erick guardada OCULTA en el
 *   servidor (v39): cualquier dispositivo la usa sin verla;
 *   localStorage solo queda de respaldo si la función es vieja.
 * - Estado guardado en IndexedDB y en el servidor (v38): abrir el
 *   panel en cualquier dispositivo se ve igual, todo importado.
 * - Publica catalogo.json o sube el catálogo a Supabase (tabla catalogo).
 */
(function () {
  'use strict';

  var A = window.Agrupador;

  /* ---------------- Estado ---------------- */

  var estado = {
    fichas: [],
    listas: [], // { id, nombre, fecha, entradas }
    // v37: memoria permanente de metadatos, APARTE del catálogo.
    // Si una película no viene en la lista, se oculta del
    // catálogo pero su portada/fondo/logo/tráiler/tmdb_id quedan
    // aquí; si vuelve en cualquier lista, hereda todo.
    memoria: { version: 1, actualizado: '', entradas: {} }
  };
  var memoriaCargada = false;
  var memoriaSucia = false;
  var promesaMemoriaLocal = null;
  // v38: panel guardado en el servidor, igual en cualquier
  // dispositivo. revision/hash/partes = última foto que este
  // navegador sabe que quedó guardada en Supabase.
  var panelServidor = {
    listo: false, revision: 0, hash: '', hashBase: '',
    partes: [], actualizado: '', conflicto: null,
    sincronizando: false, pendiente: false, sucio: false,
    temporizador: null, fallosSync: 0, hashFallido: '',
    aplicando: false, ultimoError: ''
  };
  // v39: clave TMDb en el servidor, oculta. Aquí solo se sabe
  // si está guardada; la clave nunca vuelve a este navegador.
  var claveTmdbServidor = {
    conocida: false, guardada: false, borrada: false,
    origen: '', actualizada: '', revisando: false,
    revisionIntentada: false
  };
  var mostradas = 30;
  var seccionActual = 'importar';
  var editorId = null;
  var importando = false;
  var indiceFichas = new Map(); // id -> ficha, para no recorrer miles

  function reconstruirIndice() {
    indiceFichas = new Map();
    estado.fichas.forEach(function (f) { indiceFichas.set(f.id, f); });
  }
  var resultadosManuales = [];
  // v46: galería completa de portadas TMDb de la ficha en Corregir.
  var portadasManuales = [];
  var portadasContexto = null;
  var portadasFiltroIdioma = 'todos';
  var portadasVisibles = 60;
  var portadasToken = 0;
  // v48: sin-texto pendiente del fondo recién escogido en la
  // galería (null = no viene de la galería).
  var fondoDestacadaSinTextoPendiente = null;
  var fondoDetalleSinTextoPendiente = null;

  var CLAVES = {
    tmdb: 'panel-m3u.clave-tmdb',
    supabaseUrl: 'panel-m3u.supabase-url',
    supabaseAnon: 'panel-m3u.supabase-anon',
    cacheTmdb: 'panel-m3u.cache-tmdb',
    seccion: 'panel-m3u.seccion',
    autoTendencia: 'panel-m3u.auto-tendencia',
    ultimaAutoTendencia: 'panel-m3u.ultima-auto-tendencia',
    ultimaSemanaAuto: 'panel-m3u.ultima-semana-auto',
    ultimoPublicado: 'panel-m3u.ultimo-publicado',
    versionEstado: 'panel-m3u.version-estado',
    bloqueoActivo: 'panel-m3u.bloqueo-activo',
    sesionSupabase: 'panel-m3u.sesion-supabase',
    authRequerida: 'panel-m3u.auth-requerida',
    tiempoPublicacion: 'panel-m3u.tiempo-publicacion',
    panelServidor: 'panel-m3u.panel-servidor',
    borradoPendiente: 'panel-m3u.borrado-pendiente',
    correccionesPendientes: 'panel-m3u.correcciones-pendientes'
  };

  // Dos pestañas abiertas no se pisan: cada guardado avisa a las
  // demás (storage) y la que quedó vieja deja de guardar/publicar
  // hasta recargar. El trabajo largo (TMDb/publicar/importar)
  // toma un bloqueo con latido que vence solo si la pestaña muere.
  var pestanaId = 'tab-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 8);
  var otraPestanaGuardo = false;
  var catalogoCambioDuranteTrabajo = false;
  // Revisión del catálogo: sube con cada cambio. Publicar toma
  // una foto y si la revisión cambió mientras subía, no da el
  // publicado por completo: avisa y hay que publicar otra vez.
  var revisionCatalogo = 0;
  var bloqueoPropio = null;
  var conteoBloqueo = 0;
  var latidoBloqueo = null;

  function marcarCambioCatalogo() {
    revisionCatalogo++;
    if (typeof trabajoTmdb !== 'undefined' && trabajoTmdb ||
        typeof trabajoTendencias !== 'undefined' && trabajoTendencias ||
        typeof secuenciaEnCurso !== 'undefined' && secuenciaEnCurso ||
        typeof publicando !== 'undefined' && publicando) {
      catalogoCambioDuranteTrabajo = true;
    }
  }

  function adquirirBloqueo(accion) {
    try {
      var actual = JSON.parse(localStorage.getItem(CLAVES.bloqueoActivo) || 'null');
      if (actual && actual.tab !== pestanaId &&
          Date.now() - actual.ts < 20000) {
        return false;
      }
      bloqueoPropio = accion;
      conteoBloqueo++;
      localStorage.setItem(CLAVES.bloqueoActivo, JSON.stringify({
        tab: pestanaId, accion: accion, ts: Date.now()
      }));
      clearInterval(latidoBloqueo);
      latidoBloqueo = setInterval(function () {
        if (!bloqueoPropio) return;
        try {
          localStorage.setItem(CLAVES.bloqueoActivo, JSON.stringify({
            tab: pestanaId, accion: bloqueoPropio, ts: Date.now()
          }));
        } catch (e) { /* sin guardar */ }
      }, 5000);
      return true;
    } catch (e) {
      conteoBloqueo++;
      return true; // sin localStorage no se bloquea el trabajo
    }
  }

  function soltarBloqueo() {
    conteoBloqueo = Math.max(0, conteoBloqueo - 1);
    if (conteoBloqueo > 0) return; // queda un trabajo de esta pestaña
    bloqueoPropio = null;
    clearInterval(latidoBloqueo);
    try {
      var actual = JSON.parse(localStorage.getItem(CLAVES.bloqueoActivo) || 'null');
      if (actual && actual.tab === pestanaId) {
        localStorage.removeItem(CLAVES.bloqueoActivo);
      }
    } catch (e) { /* sin guardar */ }
  }

  window.addEventListener('storage', function (evento) {
    if (evento.key !== CLAVES.versionEstado || !evento.newValue) return;
    try {
      var datos = JSON.parse(evento.newValue);
      if (datos.tab === pestanaId || otraPestanaGuardo) return;
      otraPestanaGuardo = true;
      avisoAutomatico(
        'Otra pestaña del panel guardó cambios. Recarga esta pestaña para no pisarlos.', 'error');
    } catch (e) { /* aviso sin formato: se ignora */ }
  });

  function servicioDesdeUrl(url) {
    try {
      var host = new URL(String(url)).hostname.toLowerCase();
      if (host === 'api.themoviedb.org') return 'TMDb';
      if (/\.supabase\.co$/.test(host)) return 'Supabase';
      return host || 'el servicio';
    } catch (e) {
      return 'el servicio';
    }
  }

  function crearErrorServicio(codigo, servicio, estadoHttp) {
    var error = new Error(codigo);
    error.codigo = codigo;
    error.servicio = servicio || 'el servicio';
    if (estadoHttp) error.estado = estadoHttp;
    if (codigo === 'red') {
      error.sinInternet = typeof navigator !== 'undefined' &&
        navigator.onLine === false;
    }
    return error;
  }

  // Fetch con tiempo límite: nada se queda esperando para siempre.
  // El error conserva servicio y si de verdad no hay internet;
  // un bloqueo de Brave/red no se disfraza de «sin internet».
  function fetchConTimeout(url, opciones, ms, servicio) {
    opciones = opciones || {};
    servicio = servicio || servicioDesdeUrl(url);
    var control = typeof AbortController !== 'undefined'
      ? new AbortController() : null;
    var temporizador = null;
    if (control) {
      opciones.signal = control.signal;
      temporizador = setTimeout(function () { control.abort(); }, ms || 20000);
    }
    return fetch(url, opciones).then(function (respuesta) {
      clearTimeout(temporizador);
      return respuesta;
    }).catch(function (error) {
      clearTimeout(temporizador);
      if (error && error.name === 'AbortError') {
        throw crearErrorServicio('timeout', servicio);
      }
      throw crearErrorServicio('red', servicio);
    });
  }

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

  function idbLeerClave(clave) {
    return abrirDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('estado', 'readonly');
        var pedido = tx.objectStore('estado').get(clave);
        pedido.onsuccess = function () { resolve(pedido.result || null); };
        pedido.onerror = function () { reject(pedido.error); };
      });
    });
  }

  function idbGuardarClave(clave, datos) {
    return abrirDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('estado', 'readwrite');
        tx.objectStore('estado').put(datos, clave);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function idbLeer() { return idbLeerClave('principal'); }
  function idbGuardar(datos) { return idbGuardarClave('principal', datos); }

  var guardando = null;
  var guardadoPendiente = false;
  var guardadosContador = 0; // v41: caché de foto/hash sin recalcular
  // Guarda sin copiar todo el estado a mano: IndexedDB clona al guardar.
  // Si se pide guardar mientras ya se está guardando (pasa buscando
  // portadas), se coalesce en un solo guardado final con lo último.
  // Devuelve Promise<true|false>, nunca rechaza.
  function guardarEstado() {
    guardadosContador++;
    if (otraPestanaGuardo) {
      $('estado-guardado').innerHTML = icono('alerta') +
        '<span>Otra pestaña guardó cambios. Recarga esta para seguir.</span>';
      return Promise.resolve(false);
    }
    if (guardando) {
      guardadoPendiente = true;
      return guardando;
    }
    // v37: la memoria se actualiza con lo completado y se
    // guarda APARTE (otra clave de IndexedDB): borrar el
    // catálogo o una lista nunca la borra.
    if (A.actualizarMemoriaMetadatos(
        estado.memoria, estado.fichas) > 0) memoriaSucia = true;
    var guardarMemoria = memoriaCargada && memoriaSucia
      ? idbGuardarClave('memoria-metadatos', estado.memoria)
          .then(function () { memoriaSucia = false; })
          .catch(function () { /* queda sucia: reintenta luego */ })
      : Promise.resolve();
    guardando = Promise.all([
      idbGuardar({
        fichas: estado.fichas, listas: estado.listas,
        panelServidor: {
          revision: panelServidor.revision,
          hash: panelServidor.hash,
          hashBase: panelServidor.hashBase,
          partes: panelServidor.partes,
          actualizado: panelServidor.actualizado
        }
      }),
      guardarMemoria
    ]).then(function () {
        try {
          localStorage.setItem(CLAVES.versionEstado, JSON.stringify({
            tab: pestanaId, ts: Date.now(), fichas: estado.fichas.length
          }));
        } catch (e) { /* sin guardar */ }
        var hora = new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
        $('estado-guardado').innerHTML =
          icono('check') + '<span>Guardado · ' + hora +
          ' · se guarda solo en el servidor para cualquier dispositivo</span>';
        // v38: el mismo estado va al servidor (con espera corta
        // para juntar cambios seguidos y subir solo lo que cambió).
        if (panelServidor.listo && !panelServidor.aplicando &&
            !panelServidor.conflicto) {
          panelServidor.sucio = true;
          programarSincronizacionPanelServidor(2500);
        }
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
    seccionActual = nombre;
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
    if (typeof renderTodo === 'function') renderTodo();
    if (nombre === 'publicar' &&
        typeof pintarEstadoAutomaticoServidor === 'function') {
      pintarEstadoAutomaticoServidor();
    }
    if (desplazar !== false) {
      var barra = document.querySelector('.barra-fija');
      if (barra) barra.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return nombre;
  }

  /* v61: opciones por pestanas dentro de cada seccion, sin bajar.
     Solo muestra/oculta bloques que ya existian; nada se borra. */
  function mostrarSubtab(grupo, nombre) {
    document.querySelectorAll('[data-subtab-grupo="' + grupo + '"]')
      .forEach(function (boton) {
        var activo = boton.getAttribute('data-subtab') === nombre;
        boton.classList.toggle('activo', activo);
        boton.setAttribute('aria-selected', activo ? 'true' : 'false');
      });
    document.querySelectorAll('[data-subpanel-grupo="' + grupo + '"]')
      .forEach(function (panel) {
        panel.hidden = panel.getAttribute('data-subpanel') !== nombre;
      });
    return nombre;
  }

  function conectarSubtabsYChips() {
    document.querySelectorAll('[data-subtab-grupo]').forEach(function (boton) {
      boton.addEventListener('click', function () {
        mostrarSubtab(boton.getAttribute('data-subtab-grupo'),
          boton.getAttribute('data-subtab'));
      });
    });
    document.querySelectorAll('[data-chip-select]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var id = chip.getAttribute('data-chip-select');
        var valor = chip.getAttribute('data-chip-valor');
        document.querySelectorAll('[data-chip-select="' + id + '"]')
          .forEach(function (c) {
            c.classList.toggle('activo',
              c.getAttribute('data-chip-valor') === valor);
          });
        var select = $(id);
        if (select && select.value !== valor) {
          select.value = valor;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    });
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
      [r.destacadasManuales, 'Destacadas a mano'],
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
        (f._destacadaManual ? '<span class="insignia destacada">' + icono('estrella') + 'Destacada a mano #' + (A.ordenDestacadaManualDe(f) || '') + '</span>' : '') +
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

  /* -------- Destacadas a mano (sección 4) -------- */

  function anioManual() { return new Date().getFullYear(); }

  function textoTipoManual(f) {
    return f.tipo === 'serie' ? 'Serie' : 'Película';
  }

  function filaManualElegida(f, indice, total) {
    var sinImagen = !f.logo || !f.fondo
      ? '<small class="manual-sin-imagen">Sin logo o fondo todavía: ' +
        'TMDb lo completa solo y al publicar se ve bien.</small>'
      : '<small>Lista para verse en la app.</small>';
    return '<div class="manual-fila">' +
      '<span class="manual-puesto">' + (indice + 1) + '</span>' +
      '<div class="manual-datos"><strong>' + esc(f.titulo) +
        ' (' + f.anio + ')</strong>' + sinImagen + '</div>' +
      '<div class="manual-acciones">' +
        '<button type="button" class="boton chico" data-manual-accion="subir" data-id="' +
          esc(f.id) + '"' + (indice === 0 ? ' disabled' : '') + '>Subir</button>' +
        '<button type="button" class="boton chico" data-manual-accion="bajar" data-id="' +
          esc(f.id) + '"' + (indice === total - 1 ? ' disabled' : '') + '>Bajar</button>' +
        '<button type="button" class="boton chico peligro" data-manual-accion="quitar" data-id="' +
          esc(f.id) + '">Quitar</button>' +
      '</div></div>';
  }

  function renderManuales() {
    var anio = anioManual();
    document.querySelectorAll('.anio-manual').forEach(function (el) {
      el.textContent = String(anio);
    });
    // Regla de Erick también al pintar: viejas fuera, 3 + 3.
    A.normalizarDestacadasManuales(estado.fichas, anio);
    var elegidas = A.destacadasManuales(estado.fichas, anio);
    $('manual-conteo-peliculas').textContent =
      elegidas.pelicula.length + ' de 3';
    $('manual-conteo-series').textContent =
      elegidas.serie.length + ' de 3';
    $('manual-elegidas-peliculas').innerHTML = elegidas.pelicula.length
      ? elegidas.pelicula.map(function (f, i) {
          return filaManualElegida(f, i, elegidas.pelicula.length);
        }).join('')
      : '<p class="manual-vacio">Ninguna todavía. Busca abajo y toca Elegir.</p>';
    $('manual-elegidas-series').innerHTML = elegidas.serie.length
      ? elegidas.serie.map(function (f, i) {
          return filaManualElegida(f, i, elegidas.serie.length);
        }).join('')
      : '<p class="manual-vacio">Ninguna todavía. Busca abajo y toca Elegir.</p>';

    var texto = $('manual-buscar').value || '';
    var resultados = A.buscarParaDestacadaManual(
      estado.fichas, texto, anio, 30);
    $('manual-ayuda-resultados').textContent = !estado.fichas.length
      ? 'Todavía no hay fichas. Importa tu lista en la sección 1.'
      : texto.trim()
        ? (resultados.length
          ? 'Toca Elegir en la que quieras. Solo se pueden elegir de ' + anio + '.'
          : 'Nada con ese nombre en tu catálogo.')
        : 'De ' + anio + ' en tu catálogo. Escribe un nombre para buscar otra.';
    $('manual-resultados').innerHTML = resultados.map(function (f) {
      var ya = !!f._destacadaManual;
      var puede = A.puedeSerDestacadaManual(f, anio);
      var tipo = f.tipo === 'serie' ? 'serie' : 'pelicula';
      var lleno = elegidas[tipo].length >= 3;
      var boton;
      if (ya) {
        boton = '<button type="button" class="boton chico manual-no" disabled>' +
          icono('check') + 'Ya elegida</button>';
      } else if (!puede) {
        boton = '<button type="button" class="boton chico manual-no" disabled>' +
          'No se puede</button>';
      } else if (lleno) {
        boton = '<button type="button" class="boton chico manual-no" disabled>' +
          'Ya tienes 3</button>';
      } else {
        boton = '<button type="button" class="boton chico principal" ' +
          'data-manual-accion="elegir" data-id="' + esc(f.id) + '">' +
          icono('estrella') + 'Elegir</button>';
      }
      var nota = ya
        ? 'Destacada a mano #' + (A.ordenDestacadaManualDe(f) || '')
        : !puede
          ? (f.anio
            ? 'No se puede: no es de ' + anio + '.'
            : 'No se puede: no tiene año. Ponle el año en Corregir.')
          : lleno
            ? 'Ya tienes 3 ' + (tipo === 'serie' ? 'series' : 'películas') +
              '. Quita una para cambiarla.'
            : 'Se puede elegir.';
      return '<div class="manual-resultado' + (puede ? '' : ' vieja') + '">' +
        '<div class="manual-datos"><strong>' + esc(f.titulo) +
          (f.anio ? ' (' + f.anio + ')' : '') + '</strong>' +
          '<small>' + textoTipoManual(f) + ' · ' + esc(nota) + '</small></div>' +
        boton + '</div>';
    }).join('');
  }

  function avisoManualResultado(r, ficha) {
    var anio = anioManual();
    if (r.ok && r.motivo === 'ok') {
      aviso('aviso-manual', 'Listo: «' + ficha.titulo +
        '» quedó destacada a mano. Publica para verla en la app.', 'ok');
    } else if (r.motivo === 'otro-anio') {
      aviso('aviso-manual', ficha && ficha.anio
        ? 'No se puede: «' + ficha.titulo + '» no es de ' + anio +
          '. Solo destacadas de este año.'
        : 'No se puede: «' + (ficha ? ficha.titulo : '') +
          '» no tiene año. Ponle el año en Corregir.', 'error');
    } else if (r.motivo === 'lleno') {
      aviso('aviso-manual', 'Ya tienes 3 ' +
        (ficha && ficha.tipo === 'serie' ? 'series' : 'películas') +
        ' elegidas. Quita una para cambiarla.', 'error');
    }
  }

  function accionManual(accion, id) {
    var anio = anioManual();
    var r;
    if (accion === 'elegir') r = A.elegirDestacadaManual(estado.fichas, id, anio);
    else if (accion === 'quitar') r = A.quitarDestacadaManual(estado.fichas, id, anio);
    else if (accion === 'subir') r = A.moverDestacadaManual(estado.fichas, id, -1, anio);
    else if (accion === 'bajar') r = A.moverDestacadaManual(estado.fichas, id, 1, anio);
    else return;
    if (r.ok) {
      marcarCambioCatalogo();
      guardarEstado();
      if (accion === 'quitar') {
        aviso('aviso-manual', 'Quitada de destacadas a mano. ' +
          'Publica para que se vea el cambio en la app.', 'ok');
      } else if (accion === 'subir' || accion === 'bajar') {
        aviso('aviso-manual', 'Orden cambiado. Publica para verlo en la app.', 'ok');
      } else {
        avisoManualResultado(r, r.ficha);
      }
    } else {
      avisoManualResultado(r, r.ficha);
    }
    renderTodo();
  }

  var renderPendiente = false;
  function renderTodo() {
    // Catálogo grande: coalescer repintados y pintar solo lo visible.
    // Antes cada tanda TMDb repintaba resumen+fichas+listas+manuales
    // recorriendo miles de fichas y congelaba el celular.
    if (renderPendiente) return;
    renderPendiente = true;
    var pintar = function () {
      renderPendiente = false;
      renderResumen();
      if (seccionActual === 'fichas') renderFichas();
      if (seccionActual === 'listas') renderListas();
      if (seccionActual === 'tmdb') renderManuales();
    };
    if (window.requestIdleCallback) requestIdleCallback(pintar, { timeout: 300 });
    else setTimeout(pintar, 16);
  }
  function renderTodoAhora() {
    renderResumen();
    if (seccionActual === 'fichas') renderFichas();
    if (seccionActual === 'listas') renderListas();
    if (seccionActual === 'tmdb') renderManuales();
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
      .replace(/\.(m3u8\.cac|m3u8|m3u|cac|txt|json)$/i, '')
      .trim();
  }

  var BOTONES_IMPORTAR = ['btn-importar-link', 'btn-importar-archivo', 'btn-importar-texto'];

  function pintarProgresoImportar(texto, hechas, total) {
    var caja = $('importar-progreso-caja');
    if (!caja) return;
    caja.hidden = false;
    var porcentaje = total ? Math.min(100, Math.round((hechas / total) * 100)) : 0;
    $('importar-progreso-relleno').style.transform = 'scaleX(' + (porcentaje / 100) + ')'; // v42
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
    if (otraPestanaGuardo) {
      aviso('aviso-importar',
        'Otra pestaña guardó cambios. Recarga esta pestaña antes de importar.', 'error');
      return Promise.resolve(false);
    }
    if (!adquirirBloqueo('importar')) {
      aviso('aviso-importar',
        'Otra pestaña del panel está trabajando. Espera a que termine.', 'error');
      return Promise.resolve(false);
    }
    importando = true;
    bloquearImportar(true);
    aviso('aviso-importar', '');

    var entradas = null;
    var nuevas = null;
    var resumenNuevas = null;
    var esJson = false;
    var publicarTrasImportar = false;

    function progreso(fase, hechas, total) {
      if (fase === 'leyendo') pintarProgresoImportar('Leyendo tu lista…', hechas, total);
      else if (fase === 'agrupando') pintarProgresoImportar('Agrupando películas y versiones…', hechas, total);
      else if (fase === 'ordenando') pintarProgresoImportar('Ordenando el catálogo…', 1, 1);
      else if (fase === 'fusionando') pintarProgresoImportar('Sumando a tu catálogo…', hechas, total);
    }


    // Fusiona sin duplicar, guarda y avisa. Igual para m3u y
    // para el JSON de series: lo que ya estaba se completa,
    // no se repite.
    function fusionarYGuardar(nuevasFichas, cantidadEntradas, origen) {
      nuevas = nuevasFichas;
      resumenNuevas = A.resumen(nuevas);
      pintarProgresoImportar('Sumando a tu catálogo…', 0, nuevas.length);
      // v37: cualquier lista hereda la memoria permanente
      // (local y de Supabase) antes de fusionar: lo que ya se
      // completó una vez no se vuelve a buscar en TMDb.
      return cargarMemoriaLocal().then(function () {
        A.aplicarMemoriaMetadatos(nuevas, estado.memoria);
        return pedirMemoriaServidor(nuevas);
      }).then(function () {
        A.aplicarMemoriaMetadatos(nuevas, estado.memoria);
        return A.fusionarFichasEnTandas(
          estado.fichas, nuevas, progreso);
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
            entradas: cantidadEntradas
          });
          $('nombre-lista').value = '';
          mostradas = 30;
          renderTodo();
          marcarCambioCatalogo();
          pintarProgresoImportar('Guardando tu catálogo en el servidor…', 1, 1);
          return guardarEstado();
        })
        .then(function (guardado) {
          var yaTrabajaba = !!(trabajoTmdb || trabajoTendencias || publicando || secuenciaEnCurso);
          if (yaTrabajaba) catalogoCambioDuranteTrabajo = true;
          else catalogoCambioDuranteTrabajo = false;
          cantidadAutoAlEmpezar = estado.fichas.length;
          var tmdbAutomatico = guardado && (yaTrabajaba || arrancarTmdbAutomatico());
          // JSON de series: si TMDb no va a publicar solo, se
          // publica completo al terminar de importar.
          if (esJson && guardado && !tmdbAutomatico) {
            publicarTrasImportar = true;
          }
          var total = A.resumen(estado.fichas);
          aviso('aviso-importar',
            (esJson ? 'JSON importado: ' : 'Lista importada: ') +
            resumenNuevas.peliculas.toLocaleString('es-PE') +
            ' películas y ' + resumenNuevas.series.toLocaleString('es-PE') + ' series.\n' +
            'Catálogo total: ' + total.peliculas.toLocaleString('es-PE') + ' películas · ' +
            total.series.toLocaleString('es-PE') + ' series · ' +
            total.versiones.toLocaleString('es-PE') + ' versiones.\n' +
            (guardado
              ? (tmdbAutomatico
                ? 'TMDb ya está buscando portadas, fondos sin nombre, logos y tráilers solo, y al terminar publica completo en tu app.'
                : (ultimoMotivoAutoNoArranca === 'servidor'
                  ? mensajeServidorCompletando()
                  : (publicarTrasImportar
                  ? 'Publicando el catálogo completo en tu app…'
                  : (tieneClaveTmdb()
                    ? 'Portadas, fondos, logos y tráilers ya están completos.'
                    : 'Guarda tu clave TMDb en la sección 4 y la próxima vez busca solo al importar.'))))
              : 'No se pudo guardar aquí. Publica o descarga un respaldo antes de cerrar.'),
            guardado ? 'ok' : 'error');
          return true;
        });
    }

    return Promise.resolve().then(function () {
      // JSON de series (o catálogo): archivo, link o pegado.
      if (A.pareceTextoJson(texto)) {
        esJson = true;
        pintarProgresoImportar('Leyendo tu JSON…', 0, 1);
        var origenJson = 'json-' + Date.now().toString(36) + '-' +
          Math.random().toString(36).slice(2, 7);
        var leido = A.parsearJsonCatalogo(texto, origenJson);
        texto = null;
        if (!leido.ok) {
          aviso('aviso-importar',
            leido.motivo === 'muy-grande'
              ? 'Ese JSON trae demasiadas fichas. Revisa que sea el de tus series.'
              : 'Ese JSON no trae series con links que pueda leer. Revisa el archivo, el link o el texto pegado.', 'error');
          return false;
        }
        var entradasJson = 0;
        leido.fichas.forEach(function (f) { entradasJson += A.contarVersiones(f); });
        return fusionarYGuardar(leido.fichas, entradasJson, origenJson);
      }
      var validacion = A.validarTextoLista(texto);
      if (!validacion.ok) {
        var mensajes = {
          'binario': 'Ese archivo no parece una lista. Sube el .m3u, .m3u8 o .m3u8.cac original, o pega su link.',
          'manifiesto': 'Eso es una sola película en pedacitos, no la lista completa. Sube la lista con títulos o pega su link.',
          'muy-grande': 'Esa lista pesa demasiado (más de 100 MB). Revisa que sea la lista correcta.',
          'vacio': 'No llegó texto de la lista. Inténtalo otra vez.'
        };
        aviso('aviso-importar', mensajes[validacion.motivo] ||
          'Eso no parece una lista M3U con títulos y links. Pega la lista completa, no texto suelto.', 'error');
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
            return fusionarYGuardar(agrupadas, entradas.length, origen);
          });
      });
    }).catch(function (error) {
      if (window.console) console.error('Error importando la lista:', error);
      aviso('aviso-importar',
        'No se pudo importar. Tu catálogo anterior sigue intacto. Inténtalo otra vez.', 'error');
      return false;
    }).then(function (ok) {
      importando = false;
      soltarBloqueo();
      bloquearImportar(false);
      ocultarProgresoImportar();
      entradas = null;
      nuevas = null;
      if (ok && publicarTrasImportar) {
        publicarTrasImportar = false;
        publicarSupabase({ automatico: true });
      }
      return ok;
    });
  }

  var TOPE_LISTA_BYTES = 100 * 1024 * 1024;

  function importarDesdeLink() {
    if (importando) return;
    var link = $('link-lista').value.trim();
    if (!/^https?:\/\//i.test(link)) {
      aviso('aviso-importar', 'Pega un link que empiece con http:// o https://', 'error');
      return;
    }
    importando = true; // bloquea también archivo/texto mientras descarga
    bloquearImportar(true);
    var boton = $('btn-importar-link');
    boton.textContent = 'Descargando la lista…';
    aviso('aviso-importar', 'Descargando tu lista, espera un momento…', 'info');
    pintarProgresoImportar('Descargando tu lista…', 0, 1);

    function leerConTope(respuesta) {
      var declarado = parseInt(
        respuesta.headers.get('content-length') || '0', 10);
      if (declarado > TOPE_LISTA_BYTES) {
        var eGrande = new Error('muy-grande');
        eGrande.codigo = 'muy-grande';
        throw eGrande;
      }
      if (!respuesta.body || !respuesta.body.getReader) {
        return respuesta.text().then(function (texto) {
          if (texto.length > TOPE_LISTA_BYTES) {
            var e = new Error('muy-grande'); e.codigo = 'muy-grande'; throw e;
          }
          return texto;
        });
      }
      var lector = respuesta.body.getReader();
      var decodificador = new TextDecoder();
      var partes = [];
      var total = 0;
      function paso() {
        return lector.read().then(function (resultado) {
          if (resultado.done) {
            partes.push(decodificador.decode());
            return partes.join('');
          }
          total += resultado.value.length;
          if (total > TOPE_LISTA_BYTES) {
            lector.cancel();
            var e = new Error('muy-grande'); e.codigo = 'muy-grande'; throw e;
          }
          partes.push(decodificador.decode(resultado.value, { stream: true }));
          pintarProgresoImportar('Descargando tu lista…', total,
            declarado || total);
          return paso();
        });
      }
      return paso();
    }

    fetchConTimeout(link, {}, 60000, 'la lista').then(function (respuesta) {
      if (!respuesta.ok) {
        throw crearErrorServicio(
          respuesta.status >= 500 ? 'servidor' : 'http',
          'la lista', respuesta.status);
      }
      return leerConTope(respuesta);
    }).then(function (texto) {
      importando = false; // procesarTextoLista toma el bloqueo
      if (!A.pareceTextoJson(texto) && !A.validarTextoLista(texto).ok) {
        ocultarProgresoImportar();
        aviso('aviso-importar',
          'Ese link no devolvió una lista M3U ni un JSON de series (parece una página web). ' +
          'Descarga el archivo y súbelo aquí, o pega su texto.', 'error');
        return null;
      }
      return procesarTextoLista(texto, 'Lista de ' + (A.hostnameDe(link) || 'link'));
    }).catch(function (error) {
      ocultarProgresoImportar();
      aviso('aviso-importar',
        error.codigo === 'muy-grande'
          ? 'Esa lista pesa más de 100 MB y no parece una lista de películas. Revisa el link.'
          : A.detalleErrorReal(error, 'la lista').mensaje +
            ' Súbela como archivo o pega su texto.', 'error');
    }).then(function () {
      importando = false;
      bloquearImportar(false);
      boton.textContent = 'Poner desde link';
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
      aviso('aviso-importar', 'Primero elige el archivo de tu lista (.m3u, .m3u8, .m3u8.cac o el .json de tus series).', 'error');
      return;
    }
    if (archivo.size > TOPE_LISTA_BYTES) {
      aviso('aviso-importar',
        'Ese archivo pesa más de 100 MB y no parece una lista de películas. ' +
        'Revisa que elegiste el archivo correcto (.m3u, .m3u8 o .m3u8.cac).', 'error');
      return;
    }
    importando = true;
    bloquearImportar(true);
    var boton = $('btn-importar-archivo');
    boton.textContent = 'Leyendo el archivo…';
    pintarProgresoImportar('Leyendo tu archivo…', 0, 1);
    leerArchivo(archivo).then(function (texto) {
      importando = false;
      return procesarTextoLista(texto, nombreLimpio(archivo.name));
    }).catch(function () {
      ocultarProgresoImportar();
      aviso('aviso-importar', 'No pude leer ese archivo. Inténtalo otra vez o pega el texto.', 'error');
    }).then(function () {
      importando = false;
      bloquearImportar(false);
      boton.textContent = 'Poner mi archivo';
    });
  }

  function importarDesdeTexto() {
    if (importando) return;
    var texto = $('texto-lista').value;
    if (texto.length > TOPE_LISTA_BYTES) {
      aviso('aviso-importar', 'Ese texto es demasiado grande. Sube la lista como archivo.', 'error');
      return;
    }
    if (!texto.trim()) {
      aviso('aviso-importar', 'Pega primero el texto completo de tu lista.', 'error');
      return;
    }
    procesarTextoLista(texto, 'Lista pegada').then(function (ok) {
      if (ok) $('texto-lista').value = '';
    });
  }

  /* ---------------- 3. Corregir una ficha ---------------- */

  // v45: corregir guarda solo y sube solo a la app. Antes
  // «Guardar cambios» solo guardaba en el panel y había que ir
  // a la sección 6 a publicar a mano; por eso la corrección no
  // se veía en la app. La publicación se junta en una sola cola:
  // si ya está subiendo, si Supabase completa solo o si hay otro
  // trabajo, queda pendiente y se reintenta sola sin chocar.
  // v63: ids corregidos a mano. Si Supabase completa solo, se
  // mandan SOLO estas fichas y el servidor las fusiona sobre
  // lo publicado: la correccion sube ya, sin esperar horas ni
  // pisar los extras que el automatico ya completo.
  var correccionesIds = {};
  var correccionesEliminadas = {};
  try {
    var guardadas63 = JSON.parse(localStorage.getItem(
      CLAVES.correccionesPendientes) || '{}');
    correccionesIds = guardadas63.ids || {};
    correccionesEliminadas = guardadas63.eliminadas || {};
  } catch (e63) { /* sin guardar */ }
  function guardarCorreccionesIds() {
    try {
      localStorage.setItem(CLAVES.correccionesPendientes,
        JSON.stringify({ ids: correccionesIds,
          eliminadas: correccionesEliminadas }));
    } catch (e) { /* sin guardar */ }
  }
  function marcarCorreccion(id, eliminada) {
    if (id == null) return;
    if (eliminada) {
      correccionesEliminadas[String(id)] = true;
      delete correccionesIds[String(id)];
    } else {
      correccionesIds[String(id)] = true;
      delete correccionesEliminadas[String(id)];
      // Duplicadas mismo tipo+tmdb y destacadas manuales van
      // juntas: su orden/portada/fondos se sincronizan.
      var f = buscarFicha(id);
      estado.fichas.forEach(function (otra) {
        if (otra && ((f && f.tmdb_id && otra.tipo === f.tipo &&
              otra.tmdb_id === f.tmdb_id) || otra._destacadaManual)) {
          correccionesIds[String(otra.id)] = true;
        }
      });
    }
    guardarCorreccionesIds();
  }
  function aplicarCorreccionSinEsperar() {
    var ids = Object.keys(correccionesIds);
    var eliminadas = Object.keys(correccionesEliminadas);
    if (!ids.length && !eliminadas.length) {
      return Promise.resolve(false);
    }
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) return Promise.resolve(false);
    datos.url = valida.url;
    var fichas = estado.fichas.filter(function (f) {
      return correccionesIds[String(f.id)];
    });
    var publicas = A.crearCatalogo(fichas).fichas;
    return tokenPublicacion(datos).then(function (token) {
      return pedirFuncionPublicar(datos, token, JSON.stringify({
        accion: 'correccion-aplicar',
        fichas: publicas, eliminadas: eliminadas
      }));
    }).then(function (r) {
      if (!r || !r.ok) return false;
      ids.forEach(function (id) { delete correccionesIds[id]; });
      eliminadas.forEach(function (id) {
        delete correccionesEliminadas[id];
      });
      guardarCorreccionesIds();
      return true;
    }).catch(function () { return false; });
  }
  var correccionPendientePublicar = false;
  var correccionPublicando = false;
  var correccionReintento = null;
  var correccionIntentos = 0;
  function publicarCorreccionAutomatica() {
    correccionPendientePublicar = true;
    if (correccionPublicando) return Promise.resolve(false);
    correccionPublicando = true;
    correccionPendientePublicar = false;
    var intento = servidorCompletandoSolo()
      ? aplicarCorreccionSinEsperar().then(function (okRapido) {
          return okRapido || publicarSupabase({
            automatico: true, soloSiCambio: true
          });
        })
      : publicarSupabase({
      automatico: true, soloSiCambio: true
    });
    return intento.then(function (ok) {
      correccionPublicando = false;
      if (ok) correccionIntentos = 0;
      if (ok && !correccionPendientePublicar) {
        aviso('aviso-editor',
          'Guardado y publicado en tu app. Se ve al abrirla ' +
          'o en menos de un minuto si ya está abierta.', 'ok');
        return true;
      }
      // No salió (Supabase completando solo, otro trabajo o
      // falló) o entró otra corrección mientras subía: queda
      // pendiente y se reintenta sola.
      correccionPendientePublicar = true;
      // v52 anti-atasco: si el servidor completa, esperar es lo
      // correcto (él ya no se atasca). Si falla por otra cosa,
      // backoff 20 s → 5 min y tope de 12 intentos: queda
      // guardado y se publica al tocar Publicar o al terminar
      // el servidor, sin bucle cada 20 s para siempre.
      var esperandoServidor = servidorCompletandoSolo();
      if (!esperandoServidor) correccionIntentos++;
      if (!esperandoServidor && correccionIntentos > 12) {
        aviso('aviso-editor',
          'Guardado en tu panel. No se pudo subir solo tras ' +
          'varios intentos: toca Publicar en la sección 6.',
          'error');
        return false;
      }
      aviso('aviso-editor',
        'Guardado. Subiendo a tu app solo… si Supabase está ' +
        'completando, se reintenta sola en segundos, sin tocar nada.',
        'info');
      clearTimeout(correccionReintento);
      correccionReintento = setTimeout(function () {
        if (correccionPendientePublicar) {
          publicarCorreccionAutomatica();
        }
      }, esperandoServidor ? 8000
        : Math.min(20000 * Math.pow(2, correccionIntentos - 1),
            300000));
      if (correccionReintento && correccionReintento.unref) {
        correccionReintento.unref();
      }
      return false;
    });
  }
  var correccionAutoTemporizador = null;
  function programarGuardadoCorreccion() {
    if (!editorId) return;
    aviso('aviso-editor',
      'Editando… se guarda solo y se sube solo a tu app.', 'info');
    clearTimeout(correccionAutoTemporizador);
    correccionAutoTemporizador = setTimeout(function () {
      guardarFichaEditor({ automatico: true });
    }, 1500);
    if (correccionAutoTemporizador &&
        correccionAutoTemporizador.unref) {
      correccionAutoTemporizador.unref();
    }
  }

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
    // Portada TV aparte: solo la lee la app de televisor;
    // la portada del celular no se cruza con esta.
    $('editor-portada-tv').value = ficha.portadaTv || '';
    $('editor-fondo-destacada').value =
      ficha._fondoDestacadaManual ? (ficha.fondoDestacada || '') : '';
    $('editor-fondo-detalle').value =
      ficha._fondoDetalleManual ? (ficha.fondoDetalle || '') : '';
    fondoDestacadaSinTextoPendiente = null;
    fondoDetalleSinTextoPendiente = null;
    $('editor-logo').value = ficha.logo || '';
    $('editor-trailer').value = ficha.trailer || '';
    $('editor-sinopsis').value = ficha.sinopsis || '';
    $('editor-destacada').checked = !!ficha._destacadaManual ||
      (!!ficha.destacada && ficha.tendencia == null);
    $('resultados-tmdb').innerHTML = '';
    limpiarGaleriaPortadas();
    $('btn-portadas-tmdb-ficha').hidden = !ficha.tmdb_id;
    aviso('aviso-editor', '');
    pintarPortadaEditor(ficha.portada);
    pintarImagenesSeparadas(ficha);
    pintarLogoEditor(ficha.logo);
    renderVersionesEditor(ficha);
    mostrarSubtab('corregir', 'datos');
    mostrarSeccion('corregir');
  }

  function cerrarEditor() {
    editorId = null;
    limpiarGaleriaPortadas();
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
      $('editor-sin-logo').textContent = 'Sin logo: no saldrá en destacadas.';
    }
  }

  // v48: vista previa de las tres imágenes separadas. Si no
  // escogió fondo de destacada/detalle, se ve el de siempre.
  // El logo con nombre no se toca.
  function pintarImagenesSeparadas(ficha) {
    if (!ficha) return;
    var pares = [
      ['img-portada-normal', ficha.portada || ficha.fondo || ''],
      ['img-fondo-destacada',
        (ficha._fondoDestacadaManual && ficha.fondoDestacada) ||
        ficha.fondo || ficha.portada || ''],
      ['img-fondo-detalle',
        (ficha._fondoDetalleManual && ficha.fondoDetalle) ||
        ficha.fondo || ficha.portada || '']
    ];
    pares.forEach(function (par) {
      var img = $(par[0]);
      if (!img) return;
      if (par[1]) { img.src = par[1]; img.hidden = false; }
      else { img.removeAttribute('src'); img.hidden = true; }
    });
    document.querySelectorAll('[data-usar-siempre]')
      .forEach(function (boton) {
        var uso = boton.getAttribute('data-usar-siempre');
        boton.hidden = !(uso === 'destacada'
          ? ficha._fondoDestacadaManual
          : ficha._fondoDetalleManual);
      });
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

  function guardarFichaEditor(opciones) {
    var automatico = !!(opciones && opciones.automatico);
    var ficha = buscarFicha(editorId);
    if (!ficha) return Promise.resolve(false);
    // En automático, un dato a medias (título vacío mientras
    // escribe, link incompleto) no guarda ni borra nada: espera
    // a que esté completo y el siguiente cambio lo guarda solo.
    function invalido(mensaje) {
      aviso('aviso-editor', automatico
        ? 'Todavía no se guarda: ' + mensaje +
          ' Se guarda solo apenas esté completo.'
        : mensaje, automatico ? 'info' : 'error');
      return Promise.resolve(false);
    }
    // 1) Leer y validar TODO antes de tocar la ficha: si algo
    // está mal, no se guarda ni la mitad.
    var tituloNuevo = $('editor-titulo').value.trim();
    if (!tituloNuevo) {
      return invalido('El título no puede quedar vacío.');
    }
    var anioTexto = $('editor-anio').value.trim();
    var anioNuevo = anioTexto ? parseInt(anioTexto, 10) : null;
    if (anioTexto && (!anioNuevo || anioNuevo < 1900 || anioNuevo > 2039)) {
      return invalido('El año debe estar entre 1900 y 2039, o déjalo vacío.');
    }
    var tipoNuevo = $('editor-tipo').value;
    var portadaNueva = $('editor-portada').value.trim();
    var portadaTvNueva = $('editor-portada-tv').value.trim();
    var fondoDestacadaNuevo =
      $('editor-fondo-destacada').value.trim();
    var fondoDetalleNuevo = $('editor-fondo-detalle').value.trim();
    var logoNuevo = $('editor-logo').value.trim();
    var camposUrl = [
      [portadaNueva, 'portada'],
      [portadaTvNueva, 'portada TV'],
      [fondoDestacadaNuevo, 'fondo de la destacada'],
      [fondoDetalleNuevo, 'fondo de Más información'],
      [logoNuevo, 'logo']
    ];
    for (var i = 0; i < camposUrl.length; i++) {
      if (camposUrl[i][0] && !A.sanitizarUrl(camposUrl[i][0])) {
        return invalido(
          'El link de ' + camposUrl[i][1] + ' debe empezar con http:// o https://');
      }
    }
    var trailerTexto = $('editor-trailer').value.trim();
    var trailerNuevo = trailerTexto ? A.normalizarTrailerYoutube(trailerTexto) : '';
    if (trailerTexto && !trailerNuevo) {
      return invalido(
        'Ese link de tráiler no se reconoce como YouTube. Pega un link tipo https://www.youtube.com/watch?v=… o déjalo vacío.');
    }
    // Destacada a mano: solo de este año y máximo 3 por tipo,
    // contando el año/tipo que Erick está guardando ahora.
    if ($('editor-destacada').checked) {
      if (anioNuevo !== anioManual()) {
        return invalido(anioNuevo
          ? 'No se puede destacar a mano: no es de ' + anioManual() +
            '. Solo destacadas de este año.'
          : 'No se puede destacar a mano sin año. Pon el año de este año.');
      }
      var yaManualMismoTipo = !!ficha._destacadaManual &&
        ficha.tipo === tipoNuevo;
      var manualesTipo = A.destacadasManuales(estado.fichas, anioManual())
        [tipoNuevo === 'serie' ? 'serie' : 'pelicula']
        .filter(function (f) { return f.id !== ficha.id; }).length;
      if (!yaManualMismoTipo && manualesTipo >= 3) {
        return invalido('Ya tienes 3 ' +
          (tipoNuevo === 'serie' ? 'series' : 'películas') +
          ' destacadas a mano. Quita una en la sección 4.');
      }
    }
    if (tipoNuevo !== ficha.tipo) {
      var mensaje = tipoNuevo === 'serie'
        ? 'Vas a pasar esta película a serie: sus versiones quedan como Temporada 1, Episodio 1. ¿Seguir?'
        : 'Vas a pasar esta serie a película: todas las versiones de sus episodios quedan juntas como versiones de la película. ¿Seguir?';
      if (!window.confirm(mensaje)) return Promise.resolve(false);
    }
    // 2) Foto de respaldo: si el guardado falla, se revierte todo.
    var respaldo = JSON.parse(JSON.stringify(ficha));
    var indice = estado.fichas.indexOf(ficha);
    // 3) Aplicar todo junto.
    if (tipoNuevo !== ficha.tipo) {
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
      ficha.tmdb_id = null;
      ficha._sinCoincidencia = false;
    }
    if (tituloNuevo !== ficha.titulo || anioNuevo !== ficha.anio) {
      ficha._sinCoincidencia = false;
    }
    ficha.titulo = tituloNuevo;
    ficha.anio = anioNuevo;
    ficha.categoria = $('editor-categoria').value.trim() ||
      (ficha.tipo === 'serie' ? 'Series' : 'Películas');
    if (portadaNueva !== (ficha.portada || '')) {
      ficha.portada = portadaNueva;
      // v50: quitarla a mano también manda (manual vacío).
      ficha._portadaManual = true;
      // v47: la misma película puede estar duplicada con otro
      // título (Vengadores/Avengers Doomsday, mismo tmdb_id);
      // la portada escogida va a todas o la app fusiona y la
      // duplicada pisa el cambio.
      if (ficha.tmdb_id) {
        estado.fichas.forEach(function (otra) {
          if (otra !== ficha && otra.tipo === ficha.tipo &&
              otra.tmdb_id === ficha.tmdb_id) {
            otra.portada = portadaNueva;
            otra._portadaManual = true;
          }
        });
      }
    }
    // Portada TV: se guarda aparte y se sincroniza a las
    // duplicadas (mismo tipo+tmdb_id), igual que la portada.
    // No toca ficha.portada: celular y TV no se cruzan.
    if (portadaTvNueva !== (ficha.portadaTv || '')) {
      ficha.portadaTv = portadaTvNueva;
      // v65: puesta o quitada a mano manda; el automático
      // TMDb no la pisa ni la resucita.
      ficha._portadaTvManual = true;
      if (ficha.tmdb_id) {
        estado.fichas.forEach(function (otra) {
          if (otra !== ficha && otra.tipo === ficha.tipo &&
              otra.tmdb_id === ficha.tmdb_id) {
            otra.portadaTv = portadaTvNueva;
            otra._portadaTvManual = true;
          }
        });
      }
    }
    // v48: cada fondo separado se guarda por su lado y se
    // sincroniza a las duplicadas (mismo tipo+tmdb_id), igual
    // que la portada en v47. Vacío = vuelve el de siempre.
    [['fondoDestacada', fondoDestacadaNuevo,
      fondoDestacadaSinTextoPendiente],
     ['fondoDetalle', fondoDetalleNuevo,
      fondoDetalleSinTextoPendiente]].forEach(function (par) {
      var campo = par[0];
      var nuevo = par[1];
      var manual = '_' + campo + 'Manual';
      var sinTexto = '_' + campo + 'SinTexto';
      var actual = ficha[manual] ? (ficha[campo] || '') : '';
      if (nuevo === actual) return;
      ficha[campo] = nuevo;
      ficha[manual] = true; // vacío = usar el de siempre, sin resucitar el viejo
      ficha[sinTexto] = !!nuevo && par[2] === true;
      if (ficha.tmdb_id) {
        estado.fichas.forEach(function (otra) {
          if (otra !== ficha && otra.tipo === ficha.tipo &&
              otra.tmdb_id === ficha.tmdb_id) {
            otra[campo] = nuevo;
            otra[manual] = true;
            otra[sinTexto] = ficha[sinTexto];
          }
        });
      }
    });
    fondoDestacadaSinTextoPendiente = null;
    fondoDetalleSinTextoPendiente = null;
    if (logoNuevo !== (ficha.logo || '')) {
      ficha.logo = logoNuevo;
      ficha._logoManual = true;
      ficha._sinLogoTmdb = false;
    }
    if (trailerNuevo !== (ficha.trailer || '')) {
      ficha.trailer = trailerNuevo;
      ficha._trailerManual = true;
      ficha._sinTrailerTmdb = false;
    }
    $('editor-trailer').value = ficha.trailer || '';
    var sinopsisNueva = $('editor-sinopsis').value.trim();
    if (sinopsisNueva !== (ficha.sinopsis || '')) {
      // Sinopsis puesta a mano: TMDb no la pisa nunca más.
      ficha.sinopsis = sinopsisNueva;
      ficha._sinopsisManual = true;
    }
    if ($('editor-destacada').checked) {
      if (!ficha._destacadaManual) {
        var cuantas = A.destacadasManuales(estado.fichas, anioManual())
          [ficha.tipo === 'serie' ? 'serie' : 'pelicula']
          .filter(function (f) { return f.id !== ficha.id; }).length;
        ficha._destacadaManual = true;
        ficha._ordenDestacadaManual = cuantas + 1;
      }
      ficha.tendencia = null;
    } else {
      ficha._destacadaManual = false;
      ficha._ordenDestacadaManual = null;
    }
    A.recalcularDestacada(ficha);
    A.normalizarDestacadasManuales(estado.fichas, anioManual());
    marcarCambioCatalogo();

    var boton = $('btn-guardar-ficha');
    boton.disabled = true;
    return guardarEstado().then(function (guardado) {
      boton.disabled = false;
      if (!guardado) {
        if (indice >= 0) estado.fichas[indice] = respaldo;
        reconstruirIndice();
        aviso('aviso-editor',
          'No se pudo guardar. No se cambió nada; revisa el espacio o recarga si otra pestaña guardó.', 'error');
        renderTodo();
        return false;
      }
      marcarCorreccion(ficha.id);
      renderTodo();
      pintarPortadaEditor(ficha.portada);
      pintarImagenesSeparadas(ficha);
      pintarLogoEditor(ficha.logo);
      renderVersionesEditor(ficha);
      aviso('aviso-editor',
        'Guardado. Subiendo a tu app solo…', 'info');
      return publicarCorreccionAutomatica();
    });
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
    marcarCambioCatalogo();
    marcarCorreccion(ficha.id);
    renderTodo();
    renderVersionesEditor(ficha);
    aviso('aviso-editor',
      'Versión eliminada. Guardando y subiendo a tu app solo…', 'info');
    guardarEstado().then(function (guardado) {
      if (guardado) publicarCorreccionAutomatica();
    });
  }

  function eliminarFicha(id) {
    var ficha = buscarFicha(id);
    if (!ficha) return;
    if (!window.confirm('¿Eliminar la ficha «' + ficha.titulo + '» con todas sus versiones?')) return;
    estado.fichas = estado.fichas.filter(function (f) { return f.id !== id; });
    marcarCorreccion(id, true);
    marcarCambioCatalogo();
    indiceFichas.delete(id);
    if (editorId === id) cerrarEditor();
    renderTodo();
    guardarEstado().then(function (guardado) {
      if (guardado) publicarCorreccionAutomatica();
    });
  }

  /* ---------------- 4. TMDb ---------------- */

  function claveTmdb() {
    return localStorage.getItem(CLAVES.tmdb) || '';
  }
  // Hay clave usable si está en el servidor (cualquier
  // dispositivo) o, de respaldo, en este navegador.
  function tieneClaveTmdb() {
    return !!claveTmdbServidor.guardada || !!claveTmdb();
  }

  function pintarEstadoClave() {
    var caja = $('estado-clave');
    if (!caja) return;
    caja.textContent = claveTmdbServidor.revisando
      ? 'Revisando tu clave TMDb guardada en el servidor…'
      : claveTmdbServidor.guardada
        ? 'Clave guardada oculta en el servidor: funciona en ' +
          'cualquier dispositivo y no se muestra. Para cambiarla, ' +
          'pega una nueva y toca «Guardar en el servidor».'
        : claveTmdb()
          ? 'Clave guardada en este navegador. Al revisar el ' +
            'servidor se pasa sola para cualquier dispositivo.'
          : 'Todavía no hay clave guardada. Pégala una vez y ' +
            'queda oculta en el servidor para cualquier dispositivo.';
  }
  function adoptarEstadoClaveTmdb(respuesta) {
    var estado = A.estadoClaveTmdbServidor(respuesta);
    if (!estado) return false;
    claveTmdbServidor.conocida = true;
    claveTmdbServidor.guardada = estado.guardada;
    claveTmdbServidor.borrada = estado.borrada;
    claveTmdbServidor.origen = estado.origen;
    claveTmdbServidor.actualizada = estado.actualizada;
    // Ya vive en el servidor (o se borró de verdad): la copia
    // de este navegador se quita para no exponerla ni revivirla.
    if (estado.guardada || estado.borrada) {
      try { localStorage.removeItem(CLAVES.tmdb); } catch (e) {}
    }
    pintarEstadoClave();
    return true;
  }
  function pedirAccionClaveTmdb(cuerpo) {
    var datos = conexionPanelServidor();
    if (!datos) {
      return Promise.reject(
        crearErrorServicio('conexion-invalida', 'Supabase'));
    }
    return tokenPanelServidor(datos).then(function (token) {
      return pedirFuncionPanel(datos, token, cuerpo);
    });
  }
  // Al abrir: si el servidor ya tiene la clave, este dispositivo
  // la usa sin pegarla. Si solo estaba en este navegador (de
  // antes), se sube sola una vez y se borra la copia local.
  function revisarClaveTmdbServidor() {
    if (claveTmdbServidor.revisando) return Promise.resolve(false);
    claveTmdbServidor.revisando = true;
    claveTmdbServidor.revisionIntentada = true;
    pintarEstadoClave();
    return pedirAccionClaveTmdb({ accion: 'tmdb-clave-estado' })
      .then(function (r) {
        if (!adoptarEstadoClaveTmdb(r)) {
          throw crearErrorServicio('funcion-vieja', 'Supabase');
        }
        var local = claveTmdb();
        if (!claveTmdbServidor.guardada &&
            !claveTmdbServidor.borrada && local) {
          return pedirAccionClaveTmdb({
            accion: 'tmdb-clave-guardar', clave: local
          }).then(function (r2) {
            return adoptarEstadoClaveTmdb(r2);
          });
        }
        return true;
      }).catch(function () {
        // Función vieja o sin conexión: la copia local (si hay)
        // sigue funcionando como antes, sin error rojo.
        return false;
      }).then(function (ok) {
        claveTmdbServidor.revisando = false;
        pintarEstadoClave();
        return ok;
      });
  }

  function leerCacheTmdb() {
    try {
      var cache = JSON.parse(localStorage.getItem(CLAVES.cacheTmdb) || '{}');
      return (cache && typeof cache === 'object' && !Array.isArray(cache))
        ? cache : {};
    } catch (e) {
      return {};
    }
  }

  function guardarCacheTmdb(cache) {
    // Poda: fuera vencidas y tope de entradas (las más nuevas quedan).
    var ahora = Date.now();
    var claves = Object.keys(cache).filter(function (clave) {
      return A.cacheTmdbVigente(cache[clave], ahora, false);
    });
    if (claves.length > 2500) {
      claves.sort(function (a, b) {
        return (cache[b].guardado || 0) - (cache[a].guardado || 0);
      });
      claves = claves.slice(0, 2500);
    }
    var podada = {};
    claves.forEach(function (clave) { podada[clave] = cache[clave]; });
    try {
      localStorage.setItem(CLAVES.cacheTmdb, JSON.stringify(podada));
    } catch (e) {
      // Si el navegador se llena, se guarda la mitad más nueva.
      try {
        var mitad = {};
        claves.slice(0, Math.floor(claves.length / 2)).forEach(function (c) {
          mitad[c] = cache[c];
        });
        localStorage.setItem(CLAVES.cacheTmdb, JSON.stringify(mitad));
      } catch (e2) { /* se sigue sin caché: no se pierde el catálogo */ }
    }
  }

  // Pide algo a TMDb. Si la clave está en el servidor, la
  // función la pone allá y este navegador nunca la ve. La
  // copia local solo es respaldo (función vieja/sin conexión).
  function pedirTmdbDirecto(ruta, parametros) {
    var clave = claveTmdb();
    if (!clave) {
      return Promise.reject(crearErrorServicio('sin-clave', 'TMDb'));
    }
    var cabeceras = { accept: 'application/json' };
    var params = new URLSearchParams(parametros.toString());
    if (clave.indexOf('eyJ') === 0) {
      cabeceras.Authorization = 'Bearer ' + clave; // token v4
    } else {
      params.set('api_key', clave); // clave API v3
    }
    return fetchConTimeout(
      'https://api.themoviedb.org/3/' + ruta + '?' + params.toString(),
      { headers: cabeceras }, 15000, 'TMDb'
    ).then(function (respuesta) {
      if (respuesta.status === 401) {
        throw crearErrorServicio('clave-mala', 'TMDb', respuesta.status);
      }
      if (respuesta.status === 429) {
        var e429 = crearErrorServicio('limite', 'TMDb', respuesta.status);
        var espera = parseInt(respuesta.headers.get('retry-after') || '5', 10);
        e429.esperaMs = Math.min(Math.max(espera || 5, 1), 30) * 1000;
        throw e429;
      }
      if (!respuesta.ok) {
        throw crearErrorServicio(
          respuesta.status >= 500 ? 'servidor' : 'http',
          'TMDb', respuesta.status);
      }
      return respuesta.json().catch(function () {
        throw crearErrorServicio(
          'respuesta-invalida', 'TMDb', respuesta.status);
      });
    });
  }
  function pedirTmdb(ruta, parametros) {
    if (!A.rutaTmdbPermitida(ruta)) {
      return Promise.reject(crearErrorServicio('http', 'TMDb', 400));
    }
    var objeto = {};
    parametros.forEach(function (valor, clave) {
      if (clave !== 'api_key') objeto[clave] = valor;
    });
    objeto = A.parametrosTmdbSeguros(objeto);
    if (!claveTmdbServidor.guardada) {
      // Todavía no se sabe si el servidor la tiene: se revisa
      // una vez y, si no, respaldo local como antes.
      if (!claveTmdbServidor.conocida &&
          !claveTmdbServidor.revisionIntentada) {
        return revisarClaveTmdbServidor().then(function () {
          return pedirTmdb(ruta, parametros);
        });
      }
      return pedirTmdbDirecto(ruta, parametros);
    }
    return pedirAccionClaveTmdb({
      accion: 'tmdb-pedir', ruta: ruta, parametros: objeto
    }).then(function (r) {
      if (!r || !r.datos) {
        throw crearErrorServicio('respuesta-invalida', 'TMDb');
      }
      return r.datos;
    }).catch(function (error) {
      var codigo = error && error.codigo;
      if (codigo === 'sin-clave') {
        claveTmdbServidor.guardada = false;
        claveTmdbServidor.borrada = true;
        pintarEstadoClave();
        throw crearErrorServicio('sin-clave', 'TMDb');
      }
      if (codigo === 'clave-mala' || codigo === 'limite') {
        var e = crearErrorServicio(codigo, 'TMDb',
          error.estado || (error.respuesta &&
            error.respuesta.estado) || null);
        if (error.respuesta && error.respuesta.esperaMs) {
          e.esperaMs = error.respuesta.esperaMs;
        }
        throw e;
      }
      // Servidor caído/función vieja: respaldo local si existe.
      if (claveTmdb()) return pedirTmdbDirecto(ruta, parametros);
      throw error;
    });
  }

  function pedirResultadosTmdb(ficha, consulta) {
    var ruta = ficha.tipo === 'serie' ? 'search/tv' : 'search/movie';
    var parametros = new URLSearchParams({
      query: consulta ? consulta.query : ficha.titulo,
      language: consulta && consulta.idioma ? consulta.idioma : 'es-ES',
      include_adult: 'false'
    });
    var anioConsulta = consulta ? consulta.anio : ficha.anio;
    if (anioConsulta) {
      parametros.set(ficha.tipo === 'serie' ? 'first_air_date_year' : 'year', anioConsulta);
    }
    return pedirTmdb(ruta, parametros).then(function (datos) {
      return datos.results || [];
    });
  }

  // v27 búsqueda COMPLETA: prueba las consultas en orden (nombre
  // limpio con año, sin año, sin artículo, sin subtítulo, inglés)
  // hasta encontrar la película/serie. Solo gasta la siguiente
  // consulta si la anterior no encontró nada que calce.
  function buscarElegidoTmdb(ficha) {
    A.limpiarTituloFicha(ficha);
    var consultas = A.consultasTMDb(ficha.titulo, ficha.anio);
    var respaldo = null;
    function paso(i) {
      if (i >= consultas.length) return Promise.resolve(respaldo);
      var consulta = consultas[i];
      return pedirResultadosTmdb(ficha, consulta).then(function (resultados) {
        // v12.1: se compara contra la CONSULTA (nombre limpio /
        // corte), no contra el título crudo de la lista, y el
        // año de la consulta manda (la sin-año rescata años de
        // lista equivocados). El corte exige el año de la ficha.
        var elegido = A.elegirMejorTMDb(
          resultados, consulta.query,
          consulta.anio || (consulta.minSim >= 90 ? ficha.anio : null),
          { minSim: consulta.minSim });
        // v12.1: candidato sin póster NO frena la búsqueda
        // («Hostiles» 2015 sin póster tapaba la de 2017 con
        // póster): queda de respaldo y se sigue probando.
        if (elegido && elegido.poster_path) return elegido;
        if (elegido && !respaldo) respaldo = elegido;
        return paso(i + 1);
      });
    }
    return paso(0);
  }

  // Detalle con videos e imágenes: de ahí salen el fondo sin nombre
  // (backdrop iso_639_1 null en w1280), el logo del título
  // (es > en > sin idioma) y el tráiler de YouTube. El
  // include_image_language trae es/en para el logo y null para
  // poder elegir el backdrop limpio.
  function pedirDetalleTmdb(tipo, tmdbId) {
    var base = (tipo === 'serie' ? 'tv/' : 'movie/') + encodeURIComponent(tmdbId);
    var parametros = new URLSearchParams({
      language: 'es-ES',
      append_to_response: 'videos,images',
      include_image_language: 'es,en,null',
      include_video_language: A.IDIOMAS_IMAGENES_TMDB
    });
    return pedirTmdb(base, parametros).then(function (detalle) {
      var datos = A.datosDesdeTMDb(detalle);
      if (!datos || (datos.logo && datos.fondoSinTexto)) {
        if (datos) datos._busquedaAmplia = true;
        return datos;
      }
      // v26: falta logo o fondo sin nombre -> segunda búsqueda en
      // TODOS los idiomas y fondos de TMDb (otros logos/fondos).
      var paramsImg = new URLSearchParams({
        include_image_language: A.IDIOMAS_IMAGENES_TMDB
      });
      return pedirTmdb(base + '/images', paramsImg).then(function (images) {
        var logoAmplio = A.elegirLogoTMDb(images);
        if (logoAmplio) datos.logo = logoAmplio;
        var fondoAmplio = A.elegirFondoTMDb(images, detalle.backdrop_path);
        if (fondoAmplio.fondoSinTexto && fondoAmplio.fondo) {
          datos.fondo = fondoAmplio.fondo;
          datos.fondoSinTexto = true;
        }
        datos._busquedaAmplia = true;
        return datos;
      }).catch(function () {
        // Si la amplia falla, queda lo primero y se reintenta luego.
        return datos;
      });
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
    datos._busquedaAmplia = !!detalle._busquedaAmplia;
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

  // Completa SOLO lo que falta: portada, fondo, logo y tráiler
  // que ya están no se tocan ni se reemplazan por otros. La única
  // excepción es «reemplazar»: la ficha se corrigió a otro TMDb
  // (o Erick eligió el resultado a mano) y las imágenes viejas
  // eran de otra película.
  // Devuelve true si el fondo quedó refrescado a uno sin nombre.
  function aplicarCompletarTmdb(ficha, datos, reemplazar) {
    if (!datos || (datos.tipo && datos.tipo !== ficha.tipo)) return false;
    var fondoRefrescado = false;
    // Portada: entra si falta o si la que hay es de la lista m3u
    // (queda de respaldo oculto). Una portada TMDb que ya está
    // no se cambia; solo se normaliza el tamaño si es la misma.
    if (datos.portada && !ficha._portadaManual &&
        (reemplazar || !ficha.portada || !esImagenTmdb(ficha.portada) ||
         mismaImagenTmdb(ficha.portada, datos.portada))) {
      A.guardarRespaldoM3u(ficha, 'portada', '_portadaM3u', datos.portada);
    }
    if (!ficha._fondoManual &&
        (reemplazar || !ficha._fondoSinTextoTmdb || !ficha.fondo) &&
        (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      if (datos.fondoSinTexto && datos.fondo) {
        fondoRefrescado = ficha.fondo !== datos.fondo;
        A.guardarRespaldoM3u(ficha, 'fondo', '_fondoM3u', datos.fondo);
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
      // Solo si falta: un logo que ya está no se cambia por otro.
      if (datos.logo && (reemplazar || !ficha.logo)) {
        ficha.logo = datos.logo;
      } else if (reemplazar && !datos.logo) {
        ficha.logo = '';
      }
      ficha._sinLogoTmdb = !ficha.logo;
    }
    if (!ficha._trailerManual) {
      if (datos.trailer && (reemplazar || !ficha.trailer)) {
        ficha.trailer = datos.trailer;
      } else if (reemplazar && !datos.trailer) {
        ficha.trailer = '';
      }
      ficha._sinTrailerTmdb = !ficha.trailer;
    }
    if (datos._busquedaAmplia) {
      ficha._busquedaAmpliaLogo = true;
      ficha._busquedaAmpliaFondo = true;
    }
    // Revisado una vez: no se repite al abrir. Solo reintentar manual.
    ficha._completarRevisadoEn = Date.now();
    ficha._tmdbCompletoRevisado = true;
    ficha._tmdbRevisado = true;
    ficha._busquedaCompletaV27 = true; // v27: ya buscó completo
    // v12.1: si tras buscar sigue sin portada visible, rev=3
    // (búsqueda corregida ya probada; igual que el servidor).
    if (A.sinPortadaVisible && A.sinPortadaVisible(ficha)) ficha.rev = 3;
    return fondoRefrescado;
  }

  function aplicarDatosTmdb(ficha, datos, opciones) {
    if (!datos) {
      ficha._sinCoincidencia = true;
      ficha._sinCoincidenciaEn = Date.now();
      ficha._tmdbRevisado = true; // sin TMDb: queda su portada m3u
      ficha._busquedaCompletaV27 = true; // buscó completo, no repite
      if (A.sinPortadaVisible && A.sinPortadaVisible(ficha)) ficha.rev = 3;
      return false;
    }
    if (datos.tipo && datos.tipo !== ficha.tipo) {
      // Datos de movie para una serie (o al revés): no se aplican.
      ficha._sinCoincidencia = false;
      return false;
    }
    // Reemplazar solo si se corrigió a otro TMDb o Erick eligió
    // el resultado a mano; si es el mismo, lo que ya está queda.
    var reemplazar = !!(opciones && opciones.manual) ||
      (ficha.tmdb_id != null && datos.tmdb_id != null &&
       Number(ficha.tmdb_id) !== Number(datos.tmdb_id));
    ficha.tmdb_id = datos.tmdb_id;
    if (reemplazar && datos.fondo && !ficha._fondoManual &&
        (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      A.guardarRespaldoM3u(ficha, 'fondo', '_fondoM3u', datos.fondo);
    }
    if (!ficha._fondoManual && typeof datos.fondoSinTexto === 'boolean' &&
        (reemplazar || !ficha._fondoSinTextoTmdb) &&
        (!ficha.fondo || esImagenTmdb(ficha.fondo))) {
      ficha._fondoSinTextoTmdb = !!datos.fondoSinTexto;
      ficha._sinFondoSinTextoTmdb = !datos.fondoSinTexto;
    }
    aplicarCompletarTmdb(ficha, datos, reemplazar);
    if (datos.sinopsis && !ficha._sinopsisManual &&
        (reemplazar || !ficha.sinopsis)) ficha.sinopsis = datos.sinopsis;
    if (datos.generos && datos.generos.length &&
        (reemplazar || !(ficha.generos && ficha.generos.length))) {
      ficha.generos = datos.generos;
    }
    if (!ficha.anio && datos.anio) ficha.anio = datos.anio;
    ficha._sinCoincidencia = false;
    delete ficha._sinCoincidenciaEn;
    ficha._tmdbRevisado = true;
    return true;
  }

  var trabajoTmdb = null;
  // Varias fichas a la vez, con límite prudente: rápido sin saturar
  // TMDb. Ante un 429 todos esperan y se reintenta la misma ficha.
  var CONCURRENCIA_TMDB = 6; // v41: tandas seguras, 429 espera solo

  var ultimoProgresoTmdb = 0;
  function pintarProgresoTmdb(textoExtra) {
    if (!trabajoTmdb) return;
    var ahoraP = Date.now();
    var esFinal = trabajoTmdb.completadas >= trabajoTmdb.cola.length;
    if (!textoExtra && !esFinal && ahoraP - ultimoProgresoTmdb < 300) return;
    ultimoProgresoTmdb = ahoraP;
    var total = trabajoTmdb.cola.length;
    var hechas = trabajoTmdb.completadas;
    var porcentaje = total ? Math.round((hechas / total) * 100) : 100;
    $('tmdb-progreso-caja').hidden = false;
    $('tmdb-progreso-relleno').style.transform = 'scaleX(' + (porcentaje / 100) + ')'; // v42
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
      $('tmdb-mini-texto').textContent = 'Completando en segundo plano: ' + hechas.toLocaleString('es-PE') + ' de ' + total.toLocaleString('es-PE') + '.' + (trabajoTmdb.pausado ? ' (pausado)' : '');
      $('tmdb-mini-relleno').style.transform = 'scaleX(' + (porcentaje / 100) + ')'; // v42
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
    $('btn-tmdb-buscar').textContent = 'Completar portadas que faltan';
    $('btn-tmdb-logo-trailer').textContent = 'Completar fondo, logo y tráiler';
    $('btn-tmdb-tendencias').textContent = 'Actualizar destacadas de la semana';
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

  function semanaActual() { return A.claveSemana(hoyLocal()); }
  function tendenciasHechasEstaSemana() {
    try {
      return localStorage.getItem(CLAVES.ultimaSemanaAuto) === semanaActual();
    } catch (e) { return false; }
  }
  function marcarTendenciasSemana() {
    try {
      localStorage.setItem(CLAVES.ultimaAutoTendencia, hoyLocal());
      localStorage.setItem(CLAVES.ultimaSemanaAuto, semanaActual());
    } catch (e) { /* sin guardar */ }
  }

  // Apagar el automático a mitad detiene el trabajo en curso y
  // cancela reintentos: no publica ni sigue solo.
  var cancelarTendencias = false;
  function detenerAutomatico() {
    cancelarTendencias = true;
    clearTimeout(temporizadorReintentoAuto);
    temporizadorReintentoAuto = null;
    reintentoAutoVenceEn = 0;
    reintentosAuto = 0;
    ultimoErrorAuto = null;
    ultimoErrorAutoCodigo = '';
    if (trabajoTmdb) {
      trabajoTmdb.detenido = true;
      trabajoTmdb.pausado = false;
    }
  }

  function buscarPortadas() {
    if (secuenciaEnCurso) {
      aviso('aviso-tmdb', 'El automático está trabajando. Espera a que termine.', 'info');
      return;
    }
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('portadas', false);
  }

  function buscarLogoTrailer() {
    if (secuenciaEnCurso) {
      aviso('aviso-tmdb', 'El automático está trabajando. Espera a que termine.', 'info');
      return;
    }
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('logo-trailer', false);
  }

  function marcaVencida(ficha, campo, dias) {
    var cuando = ficha[campo];
    // Sin fecha (marcas viejas) ya venció: se reintenta una vez
    // y queda fechada.
    return !cuando || Date.now() - cuando > dias * 86400000;
  }

  function colaPendienteTmdb(modo, reintentar) {
    // Solo faltantes/nuevos. Lo completado no se repite al abrir;
    // «reintentar» manual es la única forma de revisar de nuevo.
    return estado.fichas.filter(function (f) {
      return A.pendienteTMDb(f, modo, reintentar);
    });
  }

  // Arranque solo tras importar (o al guardar la clave): primero las
  // fichas sin TMDb; si ya tienen, completa fondo sin texto,
  // logo y tráiler que falten. Al terminar, destacadas de tendencia
  // y publicación solas si el interruptor está encendido.
  var reintentosAuto = 0;
  var temporizadorReintentoAuto = null;
  var reintentoAutoVenceEn = 0;
  var ultimoErrorAuto = null;
  var ultimoErrorAutoCodigo = '';
  var ultimoMotivoAutoNoArranca = '';

  function registrarErrorAuto(error, servicio) {
    ultimoErrorAuto = A.detalleErrorReal(error, servicio);
    ultimoErrorAutoCodigo = ultimoErrorAuto.codigo;
    return ultimoErrorAuto;
  }

  function limpiarErrorAuto() {
    ultimoErrorAuto = null;
    ultimoErrorAutoCodigo = '';
    reintentosAuto = 0;
    reintentoAutoVenceEn = 0;
    clearTimeout(temporizadorReintentoAuto);
    temporizadorReintentoAuto = null;
  }

  function textoEsperaReintento(ms) {
    if (ms < 60000) return 'en ' + Math.round(ms / 1000) + ' segundos';
    if (ms === 60000) return 'en 1 minuto';
    return 'en ' + Math.round(ms / 60000) + ' minutos';
  }

  function ejecutarReintentoAuto(forzar) {
    if (!autoTendenciaActiva()) {
      limpiarErrorAuto();
      return false;
    }
    if (!forzar && reintentoAutoVenceEn &&
        Date.now() < reintentoAutoVenceEn) return false;
    clearTimeout(temporizadorReintentoAuto);
    temporizadorReintentoAuto = null;
    reintentoAutoVenceEn = 0;
    if (secuenciaEnCurso || trabajoTmdb || trabajoTendencias ||
        publicando || importando) {
      // No se pierde el reintento por estar ocupado: vuelve a
      // mirar en 5 segundos, sin gastar un intento.
      temporizadorReintentoAuto = setTimeout(function () {
        temporizadorReintentoAuto = null;
        ejecutarReintentoAuto(false);
      }, 5000);
      reintentoAutoVenceEn = Date.now() + 5000;
      return false;
    }
    avisoAutomatico('Reintentando ahora…', 'info');
    var arranco = intentarAutoTendenciaAlAbrir();
    if (!arranco &&
        ['ya-semana', 'sin-clave', 'sin-catalogo', 'apagado',
          'otra-pestana', 'servidor']
          .indexOf(ultimoMotivoAutoNoArranca) !== -1) {
      // Ya no hay nada que reintentar; el aviso de la decisión
      // reemplaza al error viejo para que no quede pegado.
      reintentosAuto = 0;
      ultimoErrorAuto = null;
      ultimoErrorAutoCodigo = '';
    }
    return arranco;
  }

  /*
   * Reintento real: solo si el error puede pasar solo. Nunca se
   * rinde a los 5 intentos dejando «en un minuto» para siempre:
   * espera 15 s, 30 s, 1, 2 y luego cada 5 minutos mientras el
   * panel siga abierto. Si no es reintentable, dice el error real
   * y qué tocar, sin prometer un reintento que no va a pasar.
   */
  function programarReintentoAuto(error, servicio) {
    if (error) registrarErrorAuto(error, servicio);
    if (!autoTendenciaActiva()) return false;
    if (ultimoErrorAuto && !ultimoErrorAuto.reintentable) {
      avisoAutomatico(ultimoErrorAuto.mensaje, 'error');
      return false;
    }
    if (temporizadorReintentoAuto) return true;
    var espera = A.esperaReintentoAutoMs(reintentosAuto);
    reintentosAuto++;
    reintentoAutoVenceEn = Date.now() + espera;
    var base = ultimoErrorAuto
      ? ultimoErrorAuto.mensaje
      : 'El trabajo automático no terminó.';
    avisoAutomatico(base + ' Reintento solo ' +
      textoEsperaReintento(espera) + '.', 'error');
    temporizadorReintentoAuto = setTimeout(function () {
      temporizadorReintentoAuto = null;
      ejecutarReintentoAuto(false);
    }, espera);
    return true;
  }

  function iniciarTrabajoTmdbAsync(modo) {
    if (!colaPendienteTmdb(modo, false).length) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var arranco = iniciarTrabajoTmdb(modo, true, function (ok) {
        resolve(!!ok);
      });
      if (!arranco) {
        registrarErrorAuto(crearErrorServicio(
          tieneClaveTmdb() ? 'trabajando' : 'sin-clave', 'TMDb'));
        resolve(false);
      }
    });
  }

  /*
   * Al abrir (prioridad de Erick): primero se guarda DE UNA VEZ
   * en la app todo lo que ya está en el panel, sin esperar a
   * TMDb. Después tendencias de la semana (solo las 6
   * destacadas) y completar SOLO lo que falta en segundo plano,
   * publicando por tandas lo que se va completando y completo
   * al terminar. Si algo falla a mitad, lo ya completado igual
   * se publica: no queda esperando a la próxima vez.
   */
  var secuenciaEnCurso = false;
  function arrancarTmdbAutomatico() {
    if (secuenciaEnCurso || trabajoTmdb || trabajoTendencias ||
        publicando || importando) {
      ultimoMotivoAutoNoArranca = 'ocupado';
      return false;
    }
    if (!estado.fichas.length) {
      ultimoMotivoAutoNoArranca = 'sin-catalogo';
      return false;
    }
    if (!autoTendenciaActiva()) {
      ultimoMotivoAutoNoArranca = 'apagado';
      return false;
    }
    if (servidorCompletandoSolo()) {
      // Supabase ya lo hace solo: el panel no arranca encima.
      ultimoMotivoAutoNoArranca = 'servidor';
      limpiarErrorAuto();
      avisoAutomatico(mensajeServidorCompletando(), 'info');
      return false;
    }
    if (otraPestanaGuardo) {
      ultimoMotivoAutoNoArranca = 'otra-pestana';
      registrarErrorAuto(crearErrorServicio('otra-pestana', 'el panel'));
      avisoAutomatico(ultimoErrorAuto.mensaje, 'error');
      return false;
    }
    secuenciaEnCurso = true;
    cancelarTendencias = false;
    var vueltas = 0;
    var reiniciarPorCambio = false;

    function ejecutarPlan(plan) {
      var tendenciasListas = false;
      var tendenciasFallaron = false;
      var falloTrabajo = false;
      var detenidoPorServidor = false;
      var cadena = Promise.resolve(true);
      plan.forEach(function (paso) {
        cadena = cadena.then(function () {
          if (detenidoPorServidor) return false;
          if (servidorCompletandoSolo()) {
            detenidoPorServidor = true;
            limpiarErrorAuto();
            avisoAutomatico(mensajeServidorCompletando(), 'info');
            return false;
          }
          if (!autoTendenciaActiva()) {
            falloTrabajo = true;
            return false;
          }
          if (paso === 'publicar-ya') {
            // De una vez todo lo guardado. Si no cambió nada, no
            // se sube. Si falla, igual se completa lo que falta
            // y se vuelve a intentar publicar al final.
            avisoAutomatico(
              'Guardando de una vez en tu app todo lo que ya está…', 'info');
            return guardarEstado().then(function () {
              return publicarSupabase({
                automatico: true, interno: true, soloSiCambio: true
              });
            }).then(function (publicado) {
              if (!publicado && ultimaPublicacionOmitidaServidor) {
                detenidoPorServidor = true;
              } else if (!publicado) falloTrabajo = true;
              return true;
            });
          }
          if (paso === 'tendencias-rapidas') {
            avisoAutomatico(
              'Destacadas de la semana: buscando lo más visto…', 'info');
            return actualizarDestacadasTendencia(
              { automatico: true, publicar: false }).then(function (listo) {
                tendenciasListas = !!listo;
                if (!listo) {
                  tendenciasFallaron = true;
                  falloTrabajo = true;
                }
                return true;
              });
          }
          if (paso === 'publicar' || paso === 'publicar-final') {
            // Si tendencias fallaron igual se publica lo guardado:
            // es la única publicación de este tramo (cuota).
            if (catalogoCambioDuranteTrabajo) {
              // Entró una lista nueva: se rehace con el catálogo
              // nuevo, sin publicar el de antes ni marcar la semana.
              reiniciarPorCambio = true;
              falloTrabajo = true;
              return false;
            }
            return guardarEstado().then(function () {
              return publicarSupabase({
                automatico: true, interno: true, soloSiCambio: true
              });
            }).then(function (publicado) {
              if (publicado && tendenciasListas) {
                marcarTendenciasSemana();
                tendenciasListas = false;
              }
              if (!publicado && ultimaPublicacionOmitidaServidor) {
                detenidoPorServidor = true;
              } else if (!publicado) falloTrabajo = true;
              if (publicado && paso === 'publicar-final' &&
                  !falloTrabajo) {
                avisoAutomatico(
                  'Listo: todo guardado en tu app.', 'ok');
              }
              return publicado;
            });
          }
          var modo = paso === 'portadas' ? 'portadas' : 'logo-trailer';
          avisoAutomatico(paso === 'portadas'
            ? 'Completando solo las portadas que faltan…'
            : 'Completando solo fondos, logos y tráilers que faltan…',
            'info');
          return iniciarTrabajoTmdbAsync(modo).then(function (listo) {
            // Aunque alguna ficha falle, se sigue y al final se
            // publica lo completado; el reintento va después.
            if (!listo) falloTrabajo = true;
            return true;
          });
        });
      });
      return cadena.then(function () { return !falloTrabajo; });
    }

    function vuelta() {
      cantidadAutoAlEmpezar = estado.fichas.length;
      catalogoCambioDuranteTrabajo = false;
      var plan = A.planAutomatico({
        sinClave: !tieneClaveTmdb(),
        pendientesPortadas: colaPendienteTmdb('portadas', false).length,
        pendientesCompletar: colaPendienteTmdb('logo-trailer', false).length,
        tendenciasHechas: tendenciasHechasEstaSemana()
      });
      if (!plan.length) return Promise.resolve(true);
      return ejecutarPlan(plan).then(function (ok) {
        // Importó/editó mientras trabajaba: se completa lo nuevo
        // y se publica completo (sin repetir tendencias ya marcadas).
        if ((catalogoCambioDuranteTrabajo || reiniciarPorCambio) &&
            vueltas < 2 && autoTendenciaActiva()) {
          reiniciarPorCambio = false;
          vueltas++;
          return vuelta();
        }
        if (!ok && (catalogoCambioDuranteTrabajo || reiniciarPorCambio)) {
          registrarErrorAuto(crearErrorServicio('cambio', 'el panel'));
        }
        return ok;
      });
    }

    vuelta().then(function (ok) {
      secuenciaEnCurso = false;
      if (ok || servidorCompletandoSolo()) {
        limpiarErrorAuto();
      } else if (autoTendenciaActiva()) {
        // El paso que falló ya registró su error real; aquí solo
        // se programa (o se muestra por qué no se reintenta).
        programarReintentoAuto();
      }
    }).catch(function (error) {
      secuenciaEnCurso = false;
      if (servidorCompletandoSolo()) limpiarErrorAuto();
      else if (autoTendenciaActiva()) programarReintentoAuto(error);
    });
    return true;
  }

  function iniciarTrabajoTmdb(modo, automatico, alTerminar) {
    if (trabajoTmdb) return false;
    if (automatico && servidorCompletandoSolo()) return false;
    if (!tieneClaveTmdb()) {
      if (!automatico) {
        aviso('aviso-tmdb', 'Pega tu clave TMDb y toca «Guardar en el servidor».', 'error');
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

    if (!adquirirBloqueo('tmdb')) {
      if (!automatico) {
        aviso('aviso-tmdb',
          'Otra pestaña del panel está trabajando. Espera a que termine.', 'error');
      }
      return false;
    }
    var trabajo = {
      modo: modo, cola: cola, indice: 0, completadas: 0, pausado: false,
      reintentar: reintentar, automatico: !!automatico,
      encontradas: 0, sinCoincidencia: 0, errores: 0,
      erroresReintentables: 0, ultimoError: null,
      ultimoErrorReintentable: null,
      conFondoSinTexto: 0, fondosRefrescados: 0,
      conLogo: 0, conTrailer: 0, sinLogo: 0, sinTrailer: 0,
      esperaLimiteHasta: 0, detenido: false, terminado: false,
      promesasCache: {},
      completadasAlPublicar: 0, ultimaPublicacionEn: Date.now(),
      publicandoTanda: false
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
      soltarBloqueo();
      botonesTmdbLibres();
    }

    function contarLogoTrailer(ficha) {
      if (ficha._fondoSinTextoTmdb) trabajo.conFondoSinTexto++;
      if (ficha.logo) trabajo.conLogo++; else trabajo.sinLogo++;
      if (ficha.trailer) trabajo.conTrailer++; else trabajo.sinTrailer++;
    }

    var ultimoGuardadoTmdb = Date.now();
    function guardarCadaTanto() {
      // Guardar 11 mil fichas + caché cada 50 congelaba: ahora cada
      // 250 fichas o 20 s, lo que llegue último. Al terminar/pausar
      // siempre se guarda completo.
      if (trabajo.completadas % 250 !== 0) return;
      if (Date.now() - ultimoGuardadoTmdb < 20000 &&
          trabajo.completadas < trabajo.cola.length) return;
      ultimoGuardadoTmdb = Date.now();
      guardarCacheTmdb(cache);
      guardarEstado();
      renderTodo();
    }

    // Por tandas: lo ya completado se guarda en la app sin
    // esperar a que termine toda la cola. La foto que se sube
    // es el catálogo COMPLETO; las fichas que aún faltan salen
    // con su imagen de la lista y entran completas en la
    // siguiente tanda. No detiene el trabajo ni toca lo listo.
    function publicarCadaTanto() {
      if (!autoTendenciaActiva() || trabajo.detenido ||
          trabajo.terminado || otraPestanaGuardo) return;
      if (!A.debePublicarIncremental({
        completadas: trabajo.completadas,
        completadasAlPublicar: trabajo.completadasAlPublicar,
        msDesdeUltimaPublicacion:
          Date.now() - trabajo.ultimaPublicacionEn,
        publicando: trabajo.publicandoTanda || publicando
      })) return;
      trabajo.publicandoTanda = true;
      var completadasFoto = trabajo.completadas;
      guardarCacheTmdb(cache);
      guardarEstado().then(function () {
        return publicarSupabase({
          automatico: true, interno: true,
          incremental: true, soloSiCambio: true
        });
      }).then(function (publicado) {
        trabajo.publicandoTanda = false;
        if (publicado) {
          trabajo.completadasAlPublicar = completadasFoto;
          trabajo.ultimaPublicacionEn = Date.now();
        }
      }).catch(function () {
        trabajo.publicandoTanda = false;
      });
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
        if (error.codigo === 'limite' && intento < 3) {
          // Todos los hilos esperan lo mismo (esperaLimiteHasta):
          // el 429 no multiplica pedidos.
          trabajo.esperaLimiteHasta = Math.max(trabajo.esperaLimiteHasta,
            Date.now() + (error.esperaMs || 5000));
          pintarProgresoTmdb('TMDb pidió esperar un poco…');
          return pedirConReintento(hacerPedido, intento + 1);
        }
        if (A.debeReintentar(error.codigo, intento)) {
          pintarProgresoTmdb(A.detalleErrorReal(error, 'TMDb').mensaje +
            ' Reintentando solo…');
          return dormir(A.esperaReintentoMs(intento)).then(function () {
            return pedirConReintento(hacerPedido, intento + 1);
          });
        }
        throw error;
      });
    }

    function datosDeFicha(ficha) {
      var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
      var entrada = cache[claveCache];
      var reintentar = !!trabajo.reintentar;
      // Caché vigente y sin reintentar: sin gastar pedidos. Con
      // «reintentar» o caché vencida se busca DE VERDAD otra vez.
      // v27: sin logo y sin búsqueda completa, la caché vieja
      // (buscada con el número raro) no bloquea la nueva búsqueda.
      var saltarCache = (!ficha.logo && !ficha._logoManual &&
        !ficha._busquedaCompletaV27) ||
        // v12.1: caché vieja sin portada no bloquea el reintento
        // de las rev=2 con la búsqueda corregida.
        (A.sinPortadaVisible && A.sinPortadaVisible(ficha) &&
         (Number(ficha.rev) || 0) < 3);
      if (!saltarCache && A.cacheTmdbVigente(entrada, Date.now(), reintentar)) {
        var datosCache = entrada.datos;
        if (!datosCache || (datosCache.logo !== undefined &&
            datosCache.trailer !== undefined &&
            datosCache.fondoSinTexto !== undefined)) {
          return Promise.resolve(datosCache);
        }
      }
      if (trabajo.promesasCache[claveCache]) return trabajo.promesasCache[claveCache];
      var promesa = pedirConReintento(function () {
        return buscarElegidoTmdb(ficha).then(function (elegido) {
          var datos = elegido ? A.datosDesdeTMDb(elegido) : null;
          return datos
            ? pedirDetalleTmdb(ficha.tipo, datos.tmdb_id).then(function (detalle) {
                return fusionarDatosTmdb(datos, detalle);
              })
            : null;
        });
      }).then(function (datos) {
        cache[claveCache] = { datos: datos, guardado: Date.now() };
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
          // v27: si ese TMDb no tiene logo, se re-busca completo
          // por el nombre limpio; si aparece otra ficha que sí
          // tiene logo, se corrige a esa.
          if (datos && !datos.logo && !ficha._logoManual &&
              !ficha._busquedaCompletaV27) {
            return pedirConReintento(function () {
              return buscarElegidoTmdb(ficha);
            }).then(function (elegido) {
              if (!elegido || elegido.id === ficha.tmdb_id) return datos;
              return pedirConReintento(function () {
                return pedirDetalleTmdb(ficha.tipo, elegido.id);
              }).then(function (nuevo) {
                return nuevo && nuevo.logo
                  ? fusionarDatosTmdb(A.datosDesdeTMDb(elegido), nuevo)
                  : datos;
              });
            }).catch(function () { return datos; });
          }
          return datos;
        }).then(function (datos) {
          if (datos && datos.tmdb_id && datos.tmdb_id !== ficha.tmdb_id) {
            aplicarDatosTmdb(ficha, datos);
          } else if (aplicarCompletarTmdb(ficha, datos)) {
            trabajo.fondosRefrescados++;
          }
          trabajo.encontradas++;
          contarLogoTrailer(ficha);
          var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
          if (cache[claveCache] && cache[claveCache].datos) {
            cache[claveCache] = {
              datos: fusionarDatosTmdb(cache[claveCache].datos, datos),
              guardado: Date.now()
            };
          }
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
        publicarCadaTanto();
        pintarProgresoTmdb();
        return dormir(25); // v41: ritmo prudente, sin frenar de más
      }).catch(function (error) {
        if (error.codigo === 'clave-mala') {
          trabajo.detenido = true;
          trabajo.ultimoError = error;
          autoPublicarAlTerminarTmdb = false;
          terminar(A.detalleErrorReal(error, 'TMDb').mensaje, 'error');
          if (alTerminar) alTerminar(false);
          return null;
        }
        if (error.codigo === 'detenido') return null;
        if (error.codigo === 'http' &&
            [400, 403, 404, 422].indexOf(error.estado) !== -1) {
          // v52: rechazo permanente de ESA ficha se sella igual
          // que el 404; antes volvía en cada apertura del panel.
          // Esa ficha ya no está en TMDb: queda con su portada
          // m3u y no bloquea al resto reintentando para siempre.
          if (trabajo.modo === 'logo-trailer') {
            ficha._completarRevisadoEn = Date.now();
            ficha._tmdbCompletoRevisado = true;
            ficha._tmdbRevisado = true;
            ficha._busquedaAmpliaLogo = true;
            ficha._busquedaAmpliaFondo = true;
            ficha._busquedaCompletaV27 = true;
            contarLogoTrailer(ficha);
            trabajo.encontradas++;
          } else {
            aplicarDatosTmdb(ficha, null);
            trabajo.sinCoincidencia++;
          }
          trabajo.completadas++;
          guardarCadaTanto();
          publicarCadaTanto();
          pintarProgresoTmdb();
          return dormir(25);
        }
        trabajo.errores++;
        if (A.esErrorReintentable(error.codigo)) {
          trabajo.erroresReintentables++;
          trabajo.ultimoErrorReintentable = error;
        }
        trabajo.ultimoError = error;
        trabajo.completadas++;
        pintarProgresoTmdb();
        return dormir(25);
      }).then(function () {
        return trabajador();
      });
    }

    var hilos = [];
    for (var i = 0; i < Math.min(CONCURRENCIA_TMDB, cola.length); i++) {
      hilos.push(trabajador());
    }
    Promise.all(hilos).then(function () {
      if (trabajo.terminado) return;
      if (trabajo.detenido) {
        terminar('Trabajo detenido. No se publicó nada a medias.', 'info');
        if (alTerminar) alTerminar(false);
        return;
      }
      pintarProgresoTmdb('terminado');
      if (trabajo.errores > 0) {
        // Con errores no se sigue ni se publica a medias. El
        // aviso dice el error real de la última ficha, no
        // «internet» por defecto.
        var detalleTrabajo = A.detalleErrorReal(
          trabajo.ultimoError, 'TMDb');
        terminar(detalleTrabajo.mensaje + ' Pasó en ' +
          trabajo.errores + ' ficha(s). No publiqué a medias.', 'error');
        if (automatico) {
          // Si además hubo un error que sí puede pasar solo,
          // ese manda para reintentar; si no, no se promete.
          if (trabajo.erroresReintentables > 0 &&
              !detalleTrabajo.reintentable) {
            programarReintentoAuto(
              trabajo.ultimoErrorReintentable, 'TMDb');
          } else {
            programarReintentoAuto(trabajo.ultimoError, 'TMDb');
          }
        }
        if (alTerminar) alTerminar(false);
        return;
      }
      limpiarErrorAuto();
      terminar('TMDb terminó.', 'ok');
      if (alTerminar) { alTerminar(true); return; }
      if (autoTendenciaActiva() && !tendenciasHechasEstaSemana()) {
        actualizarDestacadasTendencia({ automatico: true, publicar: false });
      }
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
  function intentarAutoTendenciaAlAbrir() {
    ultimoMotivoAutoNoArranca = '';
    if (secuenciaEnCurso || trabajoTmdb || trabajoTendencias ||
        publicando || importando) {
      ultimoMotivoAutoNoArranca = 'ocupado';
      return false;
    }
    var ultimaSemana = null;
    try {
      ultimaSemana = localStorage.getItem(CLAVES.ultimaSemanaAuto) ||
        A.claveSemana(localStorage.getItem(CLAVES.ultimaAutoTendencia) || '');
    } catch (e) { /* sin guardar */ }
    if (servidorCompletandoSolo()) {
      ultimoMotivoAutoNoArranca = 'servidor';
      limpiarErrorAuto();
      avisoAutomatico(mensajeServidorCompletando(), 'info');
      return false;
    }
    // v57: el servidor ya termino y tiene igual o mas fichas
    // que este panel (ej. 19.650 contra 19.649 locales): no se
    // publica encima ni se reintenta con error 500; se trae lo
    // del servidor y el panel queda al dia sin subir nada.
    var estSrv = estadoAutomaticoServidor;
    if (estSrv && !estSrv.pendiente && !Number(estSrv.faltan || 0)
        && Number(estSrv.hechas || 0) >= estado.fichas.length
        && estado.fichas.length) {
      ultimoMotivoAutoNoArranca = 'servidor';
      limpiarErrorAuto();
      avisoAutomatico(
        'Todo completado y publicado en tu app. No tienes que hacer nada.',
        'ok');
      sincronizarCompletadoServidor();
      return false;
    }
    var pendientes = tieneClaveTmdb() && estado.fichas.length
      ? colaPendienteTmdb('portadas', false).length +
        colaPendienteTmdb('logo-trailer', false).length
      : 0;
    var decision = A.decisionAutoTendencia({
      activa: autoTendenciaActiva(),
      tieneClave: tieneClaveTmdb(),
      cantidadFichas: estado.fichas.length,
      pendientes: pendientes,
      sinPublicar: estado.fichas.length
        ? hayCambiosSinPublicar() : false,
      ultimaSemana: ultimaSemana,
      semanaActual: semanaActual()
    });
    if (!decision.hacer) {
      ultimoMotivoAutoNoArranca = decision.motivo || '';
      var mensajes = {
        'apagado': 'Automático apagado (sección 4).',
        'sin-clave': 'Guarda tu clave TMDb una vez en la sección 4.',
        'sin-catalogo': 'Importa tu lista una vez en la sección 1.',
        'ya-semana': 'Todo listo. Las destacadas se renuevan la próxima semana.'
      };
      if (mensajes[decision.motivo]) avisoAutomatico(mensajes[decision.motivo], 'info');
      return false;
    }
    avisoAutomatico(
      'Guardando de una vez en tu app todo lo que ya está…', 'info');
    return arrancarTmdbAutomatico();
  }

  // Reintentos con tope (3) y espera: ante 429 se respeta el
  // tiempo que pide TMDb, sin multiplicar pedidos.
  function conReintentos(hacer, intento) {
    intento = intento || 0;
    return hacer().catch(function (error) {
      if (cancelarTendencias) throw error;
      if (A.debeReintentar(error.codigo, intento)) {
        var espera = error.codigo === 'limite'
          ? (error.esperaMs || 5000)
          : A.esperaReintentoMs(intento);
        return dormir(espera).then(function () {
          return conReintentos(hacer, intento + 1);
        });
      }
      throw error;
    });
  }

  // trending de la semana, 3 páginas por tipo, en fila (no todas
  // a la vez: así un 429 no se multiplica). El puesto manda el
  // orden: puesto 1 primero en destacadas.
  function pedirTendenciasTmdb() {
    var pedidos = [];
    [['trending/movie/week', 'pelicula'], ['trending/tv/week', 'serie']]
      .forEach(function (par) {
        [1, 2, 3].forEach(function (numero) {
          pedidos.push({ ruta: par[0], tipo: par[1], numero: numero });
        });
      });
    var salida = { pelicula: [], serie: [] };
    var cadena = Promise.resolve();
    pedidos.forEach(function (pedido) {
      cadena = cadena.then(function () {
        if (cancelarTendencias) {
          var e = new Error('cancelado'); e.codigo = 'cancelado'; throw e;
        }
        return conReintentos(function () {
          return pedirTmdb(pedido.ruta, new URLSearchParams({
            language: 'es-ES', page: String(pedido.numero)
          }));
        }).then(function (datos) {
          (datos.results || []).forEach(function (r, j) {
            if (r && r.id != null) {
              salida[pedido.tipo].push({
                id: r.id,
                puesto: (pedido.numero - 1) * 20 + j + 1,
                titulo: r.title || r.name || '',
                tituloOriginal: r.original_title || r.original_name || '',
                anio: A.anioDeResultado(r)
              });
            }
          });
        });
      });
    });
    return cadena.then(function () { return salida; });
  }

  /*
   * VÍA RÁPIDA de destacadas: cruza tendencias con el catálogo,
   * elige 3 películas + 3 series reproducibles de mejor puesto,
   * completa SOLO esas 6 (logo, fondo sin nombre, tráiler,
   * portada) y las deja destacadas en orden de puesto. Si una
   * película nueva llega al puesto 1 y está en el catálogo, al
   * renovar la semana queda primera. Sin cruce suficiente,
   * respaldo 3+3 con logo/fondo rotando por semana, con aviso
   * honesto. Publicar va aparte (catálogo completo o nada).
   */
  function actualizarDestacadasTendencia(opciones) {
    opciones = opciones || {};
    if (trabajoTendencias || trabajoTmdb || importando) {
      if (opciones.automatico) {
        registrarErrorAuto(crearErrorServicio('trabajando', 'TMDb'));
      }
      return Promise.resolve(false);
    }
    if (!tieneClaveTmdb()) {
      if (opciones.automatico) {
        registrarErrorAuto(crearErrorServicio('sin-clave', 'TMDb'));
      } else {
        aviso('aviso-tmdb', 'Pega tu clave TMDb y toca «Guardar en el servidor».', 'error');
        mostrarSeccion('tmdb');
        $('clave-tmdb').focus();
      }
      return Promise.resolve(false);
    }
    if (!estado.fichas.length) {
      if (opciones.automatico) {
        registrarErrorAuto(crearErrorServicio('sin-catalogo', 'TMDb'));
      } else {
        aviso('aviso-tmdb', 'Todavía no hay fichas. Importa tu lista en la sección 1.', 'info');
      }
      return Promise.resolve(false);
    }
    if (!adquirirBloqueo('tendencias')) {
      if (opciones.automatico) {
        registrarErrorAuto(crearErrorServicio('trabajando', 'TMDb'));
      }
      avisoAutomatico('Otra pestaña del panel está trabajando. Espera.', 'error');
      return Promise.resolve(false);
    }
    trabajoTendencias = true;
    cancelarTendencias = false;
    var boton = $('btn-tmdb-tendencias');
    boton.disabled = true;
    boton.textContent = 'Buscando lo más visto en TMDb…';
    if (!opciones.automatico) {
      aviso('aviso-tmdb', 'Buscando lo más visto esta semana…', 'info');
    }
    var erroresTransitorios = 0;
    var ultimoErrorTransitorio = null;
    return pedirTendenciasTmdb().then(function (tendencias) {
      var seleccion = A.seleccionarCandidatasTendencia(
        estado.fichas, tendencias, { semana: semanaActual() });
      var porCompletar = seleccion.pelicula.concat(seleccion.serie)
        .filter(function (c) {
          var f = c.ficha;
          // Solo se pide detalle si falta algo de la destacada.
          return !(f.logo && f.fondo && f._fondoSinTextoTmdb &&
            f.trailer && f.portada && f.tmdb_id != null);
        });
      var indice = 0;
      function trabajador() {
        if (indice >= porCompletar.length || cancelarTendencias) {
          return Promise.resolve();
        }
        var item = porCompletar[indice++];
        var ficha = item.ficha;
        var idDetalle = item.idTendencia != null
          ? item.idTendencia : ficha.tmdb_id;
        if (idDetalle == null) return trabajador();
        return conReintentos(function () {
          return pedirDetalleTmdb(ficha.tipo, idDetalle);
        }).then(function (datos) {
          if (ficha.tmdb_id == null) aplicarDatosTmdb(ficha, datos);
          else aplicarCompletarTmdb(ficha, datos);
        }).catch(function (error) {
          if (error.codigo === 'clave-mala' || error.codigo === 'cancelado') {
            throw error;
          }
          if (A.esErrorReintentable(error.codigo)) {
            erroresTransitorios++;
            ultimoErrorTransitorio = error;
          }
          // Error definitivo de una ficha: queda el respaldo.
        }).then(trabajador);
      }
      var hilos = [];
      for (var i = 0; i < Math.min(CONCURRENCIA_TMDB, porCompletar.length); i++) {
        hilos.push(trabajador());
      }
      return Promise.all(hilos).then(function () {
        return { tendencias: tendencias, seleccion: seleccion };
      });
    }).then(function (resultado) {
      if (cancelarTendencias) {
        avisoAutomatico('Automático apagado. No se publicó nada.', 'info');
        return false;
      }
      if (erroresTransitorios > 0) {
        // Sin completar las destacadas no se marca la semana ni
        // se publica: se reintenta solo, con el error real.
        registrarErrorAuto(ultimoErrorTransitorio, 'TMDb');
        avisoAutomatico(ultimoErrorAuto.mensaje +
          ' Pasó completando las destacadas.', 'error');
        return false;
      }
      var r = A.aplicarTendenciasTMDb(
        estado.fichas, resultado.tendencias, { semana: semanaActual() });
      var primera = r.titulos.filter(function (t) {
        return !t.respaldo && !t.manual && t.puesto === 1;
      })[0];
      var mensaje;
      if (!r.coincidencias) {
        mensaje = 'Ninguna de tu catálogo está en tendencia esta semana. ' +
          'Quedaron ' + r.destacadas + ' destacadas de respaldo con logo y fondo.';
      } else if (r.tendenciaReal && r.respaldo) {
        mensaje = 'Destacadas listas: ' + r.tendenciaReal +
          ' en tendencia' + (primera ? ' (puesto 1: ' + primera.titulo + ')' : '') +
          ' y ' + r.respaldo + ' de respaldo.';
      } else if (r.tendenciaReal) {
        mensaje = 'Destacadas en tendencia listas: ' + r.destacadas +
          ' (' + r.peliculas + ' películas · ' + r.series + ' series)' +
          (primera ? '. Puesto 1: ' + primera.titulo + '.' : '.');
      } else {
        mensaje = 'Las de tendencia aún no tienen logo o fondo sin nombre. ' +
          'Quedaron ' + r.destacadas + ' de respaldo.';
      }
      if (r.manuales) {
        mensaje += ' Tus ' + r.manuales +
          ' destacada(s) a mano van primero.';
      }
      if (r.destacadas < 6) {
        mensaje += ' Solo ' + r.destacadas +
          ' destacadas: faltan logo/fondo en el catálogo.';
      }
      aviso('aviso-tmdb', mensaje, r.destacadas ? 'ok' : 'info');
      if (opciones.automatico) aviso('aviso-automatico', mensaje, 'ok');
      renderTodo();
      return guardarEstado().then(function () { return true; });
    }).catch(function (error) {
      var detalle = opciones.automatico
        ? registrarErrorAuto(error, 'TMDb')
        : A.detalleErrorReal(error, 'TMDb');
      var mensajeError = detalle.mensaje +
        ' Tus destacadas quedaron como estaban.';
      if (opciones.automatico) avisoAutomatico(mensajeError, 'error');
      else aviso('aviso-tmdb', mensajeError, 'error');
      return false;
    }).then(function (ok) {
      trabajoTendencias = false;
      soltarBloqueo();
      boton.disabled = false;
      boton.textContent = 'Actualizar destacadas de la semana';
      return ok;
    });
  }

  // v46: elegir entre TODAS las portadas de TMDb, no solo la
  // principal del resultado. La ruta /images sin parámetro de
  // idioma devuelve los carteles de todos los idiomas (como la
  // galería de themoviedb.org: Doomsday tiene 100+). Se pintan
  // de 60 en 60 con miniaturas lazy para no trabar el panel.
  function limpiarGaleriaPortadas() {
    portadasToken++;
    portadasManuales = [];
    portadasContexto = null;
    portadasFiltroIdioma = 'todos';
    portadasVisibles = 60;
    var galeria = $('galeria-portadas-tmdb');
    if (galeria) {
      galeria.innerHTML = '';
      galeria.hidden = true;
    }
  }
  var NOMBRES_IDIOMA_PORTADA = {
    es: 'Español', en: 'Inglés', pt: 'Portugués', fr: 'Francés',
    it: 'Italiano', de: 'Alemán', nl: 'Holandés', ca: 'Catalán',
    gl: 'Gallego', eu: 'Euskera', pl: 'Polaco', cs: 'Checo',
    sk: 'Eslovaco', hu: 'Húngaro', ro: 'Rumano', tr: 'Turco',
    id: 'Indonesio', vi: 'Vietnamita', ms: 'Malayo', tl: 'Tagalo',
    sv: 'Sueco', da: 'Danés', no: 'Noruego', fi: 'Finés',
    hr: 'Croata', sl: 'Esloveno', lt: 'Lituano', lv: 'Letón',
    et: 'Estonio', sq: 'Albanés', bs: 'Bosnio', af: 'Afrikáans',
    sw: 'Suajili', hi: 'Hindi', ja: 'Japonés', ko: 'Coreano',
    zh: 'Chino', ru: 'Ruso', uk: 'Ucraniano', ar: 'Árabe',
    fa: 'Persa', he: 'Hebreo', th: 'Tailandés', el: 'Griego',
    bg: 'Búlgaro', sr: 'Serbio', mk: 'Macedonio', be: 'Bielorruso',
    ka: 'Georgiano', hy: 'Armenio', az: 'Azerí', kk: 'Kazajo',
    uz: 'Uzbeko', mn: 'Mongol', ps: 'Pastún', ku: 'Kurdo',
    am: 'Amárico', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo',
    zu: 'Zulú', xh: 'Xhosa', ur: 'Urdu', bn: 'Bengalí',
    ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Canarés',
    mr: 'Maratí', pa: 'Panyabí', gu: 'Guyaratí', ne: 'Nepalí',
    si: 'Cingalés', km: 'Jemer', my: 'Birmano', lo: 'Lao',
    la: 'Latín', eo: 'Esperanto', an: 'Aragonés', ast: 'Asturiano'
  };
  function nombreIdiomaPortada(codigo) {
    if (!codigo) return 'Sin idioma';
    return NOMBRES_IDIOMA_PORTADA[codigo] || codigo.toUpperCase();
  }
  function rutaImagenActual() {
    var ficha = buscarFicha(editorId);
    var uso = portadasContexto && portadasContexto.uso;
    var url = !ficha ? ''
      : uso === 'destacada'
        ? ((ficha._fondoDestacadaManual && ficha.fondoDestacada) ||
           ficha.fondo || '')
        : uso === 'detalle'
          ? ((ficha._fondoDetalleManual && ficha.fondoDetalle) ||
             ficha.fondo || '')
          : (ficha.portada || '');
    var m = String(url || '')
      .match(/image\.tmdb\.org\/t\/p\/[^/]+(\/.+)$/i);
    return m ? m[1] : '';
  }
  function sustantivoImagenes() {
    return portadasContexto && portadasContexto.uso !== 'portada'
      ? 'fondos' : 'portadas';
  }
  function pintarGaleriaPortadas() {
    var galeria = $('galeria-portadas-tmdb');
    if (!galeria || !portadasContexto) return;
    var conteos = {};
    var ordenIdiomas = [];
    portadasManuales.forEach(function (poster) {
      var clave = poster.idioma || 'sin-idioma';
      if (!conteos[clave]) ordenIdiomas.push(clave);
      conteos[clave] = (conteos[clave] || 0) + 1;
    });
    var filtradas = portadasManuales
      .map(function (poster, indice) {
        return { poster: poster, indice: indice };
      })
      .filter(function (item) {
        return portadasFiltroIdioma === 'todos' ||
          (item.poster.idioma || 'sin-idioma') === portadasFiltroIdioma;
      });
    var visibles = filtradas.slice(0, portadasVisibles);
    var rutaActual = rutaImagenActual();
    var opciones = '<option value="todos"' +
      (portadasFiltroIdioma === 'todos' ? ' selected' : '') +
      '>Todos los idiomas (' + portadasManuales.length + ')</option>' +
      ordenIdiomas.map(function (clave) {
        return '<option value="' + esc(clave) + '"' +
          (portadasFiltroIdioma === clave ? ' selected' : '') + '>' +
          esc(nombreIdiomaPortada(clave === 'sin-idioma' ? '' : clave)) +
          ' (' + conteos[clave] + ')</option>';
      }).join('');
    galeria.innerHTML =
      '<div class="galeria-portadas-cabecera"><div>' +
      '<h4>' + (sustantivoImagenes() === 'fondos'
        ? 'Fondos' : 'Portadas') + ' de «' +
      esc(portadasContexto.titulo) + '»</h4>' +
      '<p class="ayuda">' + portadasManuales.length + ' ' +
      sustantivoImagenes() +
      ' en TMDb. Toca la que quieras: se guarda sola y ' +
      'se sube sola a tu app. El logo con nombre queda encima igual.</p></div>' +
      '<label class="campo galeria-portadas-filtro"><span>Idioma</span>' +
      '<select id="filtro-idioma-portadas">' + opciones +
      '</select></label></div>' +
      (filtradas.length
        ? '<div class="grilla-portadas-tmdb' +
          (sustantivoImagenes() === 'fondos'
            ? ' grilla-fondos-tmdb' : '') + '">' +
          visibles.map(function (item) {
            var poster = item.poster;
            var elegida = !!rutaActual && poster.file_path === rutaActual;
            return '<button type="button" class="portada-tmdb' +
              (elegida ? ' elegida' : '') + '" data-portada-tmdb="' +
              item.indice + '" aria-pressed="' + (elegida ? 'true' : 'false') +
              '"><img src="' + esc(poster.miniatura) + '" alt="" loading="lazy">' +
              (elegida ? '<span class="portada-tmdb-marca">Actual</span>' : '') +
              '<span class="portada-tmdb-meta">' +
              esc(nombreIdiomaPortada(poster.idioma)) +
              (poster.ancho && poster.alto
                ? ' · ' + poster.ancho + '×' + poster.alto : '') +
              '</span></button>';
          }).join('') + '</div>' +
          '<p class="conteo">Mostrando ' + visibles.length + ' de ' +
          filtradas.length + ' ' + sustantivoImagenes() + '' +
          (portadasFiltroIdioma === 'todos' ? '' : ' en este idioma') +
          '.</p>' +
          (filtradas.length > visibles.length
            ? '<button type="button" class="boton" data-ver-mas-portadas>' +
              'Ver más ' + sustantivoImagenes() + '</button>' : '')
        : '<p class="conteo">No hay ' + sustantivoImagenes() +
          ' en este idioma.</p>');
    galeria.hidden = false;
  }
  function cargarPortadasTmdb(contexto) {
    var ficha = buscarFicha(editorId);
    if (!ficha || !contexto || !contexto.tmdbId) return;
    if (!tieneClaveTmdb()) {
      aviso('aviso-editor', 'Primero guarda tu clave TMDb en la sección 4.', 'error');
      mostrarSeccion('tmdb');
      return;
    }
    var token = ++portadasToken;
    var idEditor = editorId;
    portadasContexto = contexto;
    portadasManuales = [];
    portadasFiltroIdioma = 'todos';
    portadasVisibles = 60;
    var galeria = $('galeria-portadas-tmdb');
    var sustantivo = contexto.uso && contexto.uso !== 'portada'
      ? 'fondos' : 'portadas';
    galeria.innerHTML = '<p class="conteo">Buscando todos los ' +
      sustantivo + ' en TMDb…</p>';
    galeria.hidden = false;
    aviso('aviso-editor',
      'Buscando todos los ' + sustantivo + ' de «' +
      contexto.titulo + '» en TMDb…', 'info');
    var base = (contexto.tipo === 'serie' ? 'tv/' : 'movie/') +
      encodeURIComponent(contexto.tmdbId);
    // Sin language/include_image_language: TMDb devuelve los
    // carteles de TODOS los idiomas, como su galería web.
    pedirTmdb(base + '/images', new URLSearchParams())
      .then(function (images) {
        if (token !== portadasToken || editorId !== idEditor) return;
        var fichaActual = buscarFicha(editorId);
        if (!fichaActual) return;
        portadasManuales = contexto.uso === 'destacada'
          ? A.ordenarFondosTMDb(images,
              (fichaActual._fondoDestacadaManual &&
               fichaActual.fondoDestacada) || fichaActual.fondo)
          : contexto.uso === 'detalle'
            ? A.ordenarFondosTMDb(images,
                (fichaActual._fondoDetalleManual &&
                 fichaActual.fondoDetalle) || fichaActual.fondo)
            : A.ordenarPortadasTMDb(images, fichaActual.portada);
        if (!portadasManuales.length) {
          galeria.innerHTML = '<p class="conteo">TMDb no tiene ' +
            sustantivo + ' para «' + esc(contexto.titulo) + '».</p>';
          aviso('aviso-editor',
            'TMDb no tiene ' + sustantivo +
            ' para esta película o serie.', 'error');
          return;
        }
        pintarGaleriaPortadas();
        aviso('aviso-editor',
          portadasManuales.length + ' ' + sustantivo +
          ' encontrados. ' +
          'Toca la que quieras y se guarda y se sube sola a tu app.',
          'ok');
        galeria.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }).catch(function (error) {
        if (token !== portadasToken || editorId !== idEditor) return;
        galeria.innerHTML = '';
        galeria.hidden = true;
        aviso('aviso-editor',
          A.detalleErrorReal(error, 'TMDb').mensaje +
          ' Intenta de nuevo.', 'error');
      });
  }
  function verPortadasDeEstaFicha() {
    verImagenesDeEstaFicha('portada');
  }
  function verImagenesDeEstaFicha(uso) {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    if (!ficha.tmdb_id) {
      aviso('aviso-editor',
        'Primero toca Buscar en TMDb y elige la correcta; ' +
        'después podrás escoger cada imagen por separado.', 'info');
      return;
    }
    mostrarSubtab('corregir', 'buscar');
    cargarPortadasTmdb({
      tipo: ficha.tipo,
      tmdbId: ficha.tmdb_id,
      titulo: ficha.titulo || 'esta película',
      uso: uso || 'portada'
    });
  }
  function verPortadasResultado(indice, uso) {
    var resultado = resultadosManuales[indice];
    if (!resultado || !resultado.id) return;
    cargarPortadasTmdb({
      tipo: $('editor-tipo').value,
      tmdbId: resultado.id,
      titulo: resultado.title || resultado.name || 'esta película',
      uso: uso || 'portada'
    });
  }
  function elegirPortadaTmdb(indice) {
    var ficha = buscarFicha(editorId);
    var poster = portadasManuales[indice];
    if (!ficha || !poster || !portadasContexto) return;
    clearTimeout(correccionAutoTemporizador);
    // Queda como corrección manual: el automático y el servidor
    // nunca pisan la imagen que Erick escogió. El logo con
    // nombre no se toca.
    ficha.tmdb_id = portadasContexto.tmdbId;
    ficha._sinCoincidencia = false;
    delete ficha._sinCoincidenciaEn;
    var uso = portadasContexto.uso || 'portada';
    var nombre = 'Portada elegida';
    if (uso === 'destacada') {
      $('editor-fondo-destacada').value = poster.url;
      fondoDestacadaSinTextoPendiente = !poster.idioma;
      nombre = 'Fondo de la destacada elegido';
    } else if (uso === 'detalle') {
      $('editor-fondo-detalle').value = poster.url;
      fondoDetalleSinTextoPendiente = !poster.idioma;
      nombre = 'Fondo de Más información elegido';
    } else {
      ficha._portadaManual = true;
      $('editor-portada').value = poster.url;
      pintarPortadaEditor(poster.url);
    }
    aviso('aviso-editor',
      nombre + '. Guardando y subiendo a tu app solo…', 'info');
    guardarFichaEditor().then(function () {
      var actual = buscarFicha(editorId);
      $('btn-portadas-tmdb-ficha').hidden = !actual ||
        !actual.tmdb_id;
      if (actual) pintarImagenesSeparadas(actual);
      pintarGaleriaPortadas();
    });
  }

  function buscarTmdbManual() {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    if (!tieneClaveTmdb()) {
      aviso('aviso-editor', 'Primero guarda tu clave TMDb en la sección 4.', 'error');
      mostrarSeccion('tmdb');
      return;
    }
    limpiarGaleriaPortadas();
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
        return '<div class="resultado-tmdb">' +
          '<button type="button" class="resultado-tmdb-principal" data-resultado="' + i + '">' + img +
          '<span><span class="titulo">' + esc(titulo) + ' (' + anio + ')</span>' +
          '<span class="meta">' + esc((r.overview || 'Sin sinopsis.').slice(0, 140)) + '</span></span></button>' +
          '<button type="button" class="boton chico" data-portadas-resultado="' + i + '">' +
          icono('imagen') + 'Ver todas las portadas</button>' +
          '<button type="button" class="boton chico" data-fondos-resultado="' + i + '|destacada">' +
          icono('imagen') + 'Fondos de la destacada</button>' +
          '<button type="button" class="boton chico" data-fondos-resultado="' + i + '|detalle">' +
          icono('imagen') + 'Fondos de Más información</button></div>';
      }).join('');
      aviso('aviso-editor', 'Toca el resultado correcto para aplicar sus datos, o «Ver todas las portadas» para escoger entre todos los carteles de TMDb.', 'info');
    }).catch(function (error) {
      aviso('aviso-editor',
        A.detalleErrorReal(error, 'TMDb').mensaje +
        ' Intenta de nuevo.', 'error');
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
      aplicarDatosTmdb(ficha, datosCompletos, { manual: true });
      // Reflejar en el editor sin pisar el título que Erick escribió.
      $('editor-portada').value = ficha.portada || '';
      $('editor-logo').value = ficha.logo || '';
      $('editor-trailer').value = ficha.trailer || '';
      $('editor-sinopsis').value = ficha.sinopsis || '';
      if (ficha.anio) $('editor-anio').value = ficha.anio;
      pintarPortadaEditor(ficha.portada);
      pintarImagenesSeparadas(ficha);
      pintarLogoEditor(ficha.logo);
      $('btn-portadas-tmdb-ficha').hidden = !ficha.tmdb_id;
      marcarCambioCatalogo();
      marcarCorreccion(ficha.id);
      renderTodo();
      aviso('aviso-editor',
        'Datos de TMDb aplicados: ' +
        (ficha._fondoSinTextoTmdb ? 'fondo sin nombre, ' : '') +
        (ficha.logo ? 'con logo' : 'sin logo') + ' y ' +
        (ficha.trailer ? 'con tráiler.' : 'sin tráiler.') +
        ' Guardando y subiendo a tu app solo…', 'info');
      guardarEstado().then(function (guardado) {
        if (guardado) publicarCorreccionAutomatica();
      });
    }).catch(function (error) {
      aviso('aviso-editor',
        error.codigo === 'clave-mala'
          ? 'TMDb rechazó la clave. Revisa la clave en la sección 4.'
          : 'TMDb pidió esperar un poco. Espera unos segundos y toca el resultado otra vez.', 'error');
    });
  }

  /* ---------------- 5. Listas guardadas ---------------- */

  // v40: borrar una lista borra también lo guardado en el
  // servidor y publica el resultado en la app (lo que solo
  // venía de esa lista se oculta). La memoria permanente de
  // portadas/logos/tráilers NUNCA se borra: si el título
  // vuelve en cualquier lista, reaparece heredando todo.
  var borradoPendienteEn = 0;
  // v63: el borrado pendiente guarda la FOTO esperada (cuántas
  // fichas/listas quedaron tras borrar). Antes era solo «1»:
  // si la sincronización resucitaba el catálogo viejo, el
  // reintento publicaba ese catálogo completo como si fuera el
  // borrado. Ahora, si lo local ya no calza con la foto, no se
  // publica nada como borrado.
  function fotoBorradoActual() {
    return {
      cantidad: estado.fichas.length,
      listas: estado.listas.map(function (l) { return l.id; })
    };
  }
  function borradoPendienteFoto() {
    try {
      var crudo = localStorage.getItem(CLAVES.borradoPendiente);
      if (!crudo) return null;
      if (crudo === '1') return { legado: true };
      var foto = JSON.parse(crudo);
      return foto && Array.isArray(foto.listas) ? foto : null;
    } catch (e) { return null; }
  }
  function borradoPendiente() {
    return !!borradoPendienteFoto();
  }
  function borradoPendienteVigente() {
    var foto = borradoPendienteFoto();
    if (!foto) return false;
    if (foto.legado) {
      // Marca vieja sin foto: solo vale si de verdad quedó
      // vacío. Si el catálogo volvió, es una marca vencida y
      // se limpia sin publicar el catálogo viejo.
      if (!estado.fichas.length && !estado.listas.length) return true;
      marcarBorradoPendiente(false);
      return false;
    }
    var actual = fotoBorradoActual();
    return actual.cantidad === foto.cantidad &&
      actual.listas.length === foto.listas.length &&
      actual.listas.every(function (id, i) {
        return id === foto.listas[i];
      });
  }
  function marcarBorradoPendiente(pendiente) {
    try {
      if (pendiente) {
        localStorage.setItem(CLAVES.borradoPendiente,
          JSON.stringify(fotoBorradoActual()));
      } else localStorage.removeItem(CLAVES.borradoPendiente);
    } catch (e) { /* sigue en memoria de la sesión */ }
  }
  function publicarBorradoLista(mensaje) {
    if (!borradoPendienteVigente()) marcarBorradoPendiente(true);
    borradoPendienteEn = Date.now();
    aviso('aviso-listas', mensaje +
      ' Guardando en el servidor y ocultando en tu app…', 'info');
    return guardarEstado().then(function () {
      // Primero el estado del panel en el servidor (listas ya
      // borradas): si esto falla, la marca queda y la
      // sincronización sube este vacío, no baja lo viejo.
      return sincronizarPanelServidor(false);
    }).then(function () {
      if (!borradoPendienteVigente()) return false;
      return publicarSupabase({ borradoConfirmado: true });
    }).then(function (publicado) {
      if (!publicado) return false;
      return sincronizarPanelServidor(false).then(function (syncOk) {
        // Solo se limpia la marca si el servidor quedó con el
        // estado borrado Y la app ya publicó el borrado.
        return !!syncOk && borradoPendienteVigente();
      });
    }).then(function (ok) {
      if (ok) marcarBorradoPendiente(false);
      aviso('aviso-listas', ok
        ? mensaje + ' Ya se borró del servidor y se ocultó ' +
          'en tu app. Tus portadas y logos quedan guardados: ' +
          'si vuelve en otra lista, reaparece con todo.'
        : mensaje + ' Se borró del panel; falta ocultar en ' +
          'tu app todavía: reintento solo y también puedes tocar Publicar en la sección 6.', ok ? 'ok' : 'error');
      return ok;
    });
  }
  function eliminarLista(id) {
    var lista = estado.listas.filter(function (l) { return l.id === id; })[0];
    if (!lista) return;
    if (!window.confirm(
      '¿Eliminar la lista «' + lista.nombre + '»?\n' +
      'Se borra del servidor y lo que solo venía de esa lista ' +
      'se oculta en tu app. Si una película también está en ' +
      'otra lista, se queda. Tus portadas y logos NO se ' +
      'borran nunca.')) return;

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
    marcarCambioCatalogo();
    if (editorId && !buscarFicha(editorId)) cerrarEditor();
    guardarEstado();
    renderTodo();
    publicarBorradoLista('Lista «' + lista.nombre + '» eliminada.');
  }

  function borrarTodo() {
    if (!estado.fichas.length && !estado.listas.length) {
      aviso('aviso-listas', 'Ya está todo vacío.', 'info');
      return;
    }
    if (!window.confirm(
      '¿Borrar TODO el catálogo del panel?\n' +
      'Se borra de este navegador, del servidor y se oculta ' +
      'todo en tu app. La memoria ' +
      'permanente de portadas/logos se queda: si una película ' +
      'vuelve en otra lista, hereda todo.')) return;
    estado.fichas = [];
    estado.listas = [];
    marcarCambioCatalogo();
    indiceFichas = new Map();
    cerrarEditor();
    guardarEstado();
    renderTodo();
    publicarBorradoLista('Catálogo borrado en todos tus dispositivos.');
  }

  /* ---------------- 6. Publicar ---------------- */

  function descargarJson(nombre, datos) {
    var blob = new Blob([JSON.stringify(datos, null, 2)],
      { type: 'application/json' });
    var enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(blob);
    enlace.download = nombre;
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(function () { URL.revokeObjectURL(enlace.href); }, 4000);
  }

  function descargarCatalogo() {
    if (!estado.fichas.length) {
      aviso('aviso-publicar', 'Todavía no hay fichas para descargar. Importa tu lista en la sección 1.', 'error');
      return;
    }
    var catalogo = A.crearCatalogo(estado.fichas);
    if (catalogo.fichas.length !== estado.fichas.length) {
      var sinLink = estado.fichas.length - catalogo.fichas.length;
      aviso('aviso-publicar',
        'No descargué un catálogo incompleto: ' + sinLink +
        ' ficha(s) no tienen link. Corrígelas o elimínalas y vuelve a intentarlo.',
        'error');
      return;
    }
    descargarJson('catalogo.json', catalogo);
    aviso('aviso-publicar',
      'catalogo.json descargado con ' + catalogo.fichas.length + ' fichas.', 'ok');
  }

  // tendencias.json de la semana: para actualizar destacadas
  // SIN abrir el panel (formato exacto en el README).
  function descargarTendencias() {
    var tendencias = A.crearTendenciasJson(
      estado.fichas, semanaActual(), new Date());
    if (!tendencias.peliculas.length && !tendencias.series.length) {
      aviso('aviso-publicar',
        'Todavía no hay destacadas. Actualiza las destacadas en la sección 4.', 'error');
      return;
    }
    descargarJson('tendencias.json', tendencias);
    aviso('aviso-publicar',
      'tendencias.json descargado: ' + tendencias.peliculas.length +
      ' películas y ' + tendencias.series.length + ' series, en orden de puesto.', 'ok');
  }

  function importarCatalogo() {
    if (importando || trabajoTmdb || trabajoTendencias || publicando) {
      aviso('aviso-publicar',
        'Espera a que termine el trabajo en curso para importar el respaldo.', 'error');
      return;
    }
    var archivo = $('archivo-catalogo').files[0];
    if (!archivo) {
      aviso('aviso-publicar', 'Primero elige el archivo catalogo.json.', 'error');
      return;
    }
    if (archivo.size > TOPE_LISTA_BYTES) {
      aviso('aviso-publicar', 'Ese archivo pesa más de 100 MB. No parece un catalogo.json.', 'error');
      return;
    }
    importando = true;
    bloquearImportar(true);
    leerArchivo(archivo).then(function (texto) {
      var datos;
      try {
        datos = JSON.parse(texto);
      } catch (e) {
        aviso('aviso-publicar', 'Ese archivo no es un catalogo.json válido.', 'error');
        return null;
      }
      // Sanitizado campo por campo: un catalogo.json manipulado
      // no ejecuta código, no mete links raros ni roba claves
      // (cualquier campo extra, como una clave, se ignora).
      var origen = 'catalogo-' + Date.now().toString(36);
      var validado = A.validarCatalogoImportado(datos, origen);
      if (!validado.ok) {
        aviso('aviso-publicar',
          validado.motivo === 'muy-grande'
            ? 'Ese catálogo trae demasiadas fichas. No lo importé.'
            : 'Ese archivo no trae fichas válidas con link. No lo importé.', 'error');
        return null;
      }
      if (estado.fichas.length && !window.confirm(
        'Importar este catalogo.json reemplaza el catálogo actual (' +
        estado.fichas.length + ' fichas) por el del archivo (' +
        validado.fichas.length + ' fichas válidas). ¿Seguir?')) return null;
      estado.fichas = A.fusionarFichas(validado.fichas, []);
      var entradas = 0;
      estado.fichas.forEach(function (f) { entradas += A.contarVersiones(f); });
      estado.listas = [{
        id: origen,
        nombre: 'catalogo.json importado',
        fecha: new Date().toISOString(),
        entradas: entradas
      }];
      cerrarEditor();
      mostradas = 30;
      reconstruirIndice();
      renderTodo();
      marcarCambioCatalogo();
      return guardarEstado().then(function (guardado) {
        aviso('aviso-publicar',
          'Catálogo importado: ' + estado.fichas.length.toLocaleString('es-PE') +
          ' fichas.' +
          (validado.omitidas
            ? ' ' + validado.omitidas + ' fichas sin link válido no entraron.' : '') +
          (guardado ? '' : ' No se pudo guardar aquí; publícalo o descarga el respaldo.'),
          guardado ? 'ok' : 'error');
      });
    }).catch(function () {
      aviso('aviso-publicar', 'No pude leer ese archivo.', 'error');
    }).then(function () {
      importando = false;
      bloquearImportar(false);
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
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) {
      aviso('aviso-publicar', mensajeConexionInvalida(valida.motivo), 'error');
      return;
    }
    localStorage.setItem(CLAVES.supabaseUrl, valida.url);
    localStorage.setItem(CLAVES.supabaseAnon, datos.anon);
    mostrarDatosApp();
    aviso('aviso-publicar', 'Datos de Supabase guardados en este navegador.', 'ok');
    sincronizarPanelServidor(true);
  }

  function mensajeConexionInvalida(motivo) {
    if (motivo === 'clave-secreta') {
      return 'Esa es la clave secreta de Supabase. No la pongas aquí: ' +
        'usa solo la clave anon pública.';
    }
    if (motivo === 'url-no-segura' || motivo === 'url-con-clave' ||
        motivo === 'url-invalida') {
      return 'La URL de Supabase debe ser https y sin claves adentro.';
    }
    return 'Faltan la URL o la clave anon de Supabase.';
  }

  function mostrarDatosApp() {
    var datos = datosSupabase();
    if (!A.validarConexionSupabase(datos.url, datos.anon).ok) {
      $('datos-app').hidden = true;
      return;
    }
    $('datos-app').hidden = false;
    $('datos-app-texto').value = [
      'URL del proyecto: ' + datos.url,
      'Clave anon (pública, va en la app): ' + datos.anon,
      'Tabla: catalogo · Fila: id = 1 · Campo: datos',
      'Lectura: GET ' + datos.url + '/rest/v1/catalogo?id=eq.1&select=datos',
      'Cabeceras: apikey: <clave anon> · Authorization: Bearer <clave anon>'
    ].join('\n');
  }

  /*
   * Seguridad de publicación (v21, modo compatible sin romper):
   * - Con sesión de Erick (Supabase Auth, sección 6) el panel
   *   publica con SU cuenta y la app sigue leyendo con anon.
   * - Si la seguridad está activada —casilla «Ya activé publicar
   *   solo yo», supabaseAuthRequerida en config.js, o Supabase ya
   *   rechazó una publicación anon— sin sesión NO se publica.
   * - Una sesión vencida nunca cae en silencio a anon: se renueva
   *   o se pide iniciar sesión otra vez.
   * - Cuando Erick corra supabase-seguro.sql (pasos en README),
   *   anon solo lee en el servidor y solo su cuenta publica.
   * La contraseña no se guarda; la sesión vive en esta pestaña.
   */
  function authRequerida() {
    var config = window.CONFIG_PANEL || {};
    if (config.supabaseAuthRequerida || config.authRequerida) return true;
    try {
      return localStorage.getItem(CLAVES.authRequerida) === '1';
    } catch (e) { return false; }
  }
  function marcarAuthRequerida() {
    try { localStorage.setItem(CLAVES.authRequerida, '1'); }
    catch (e) { /* sin guardar */ }
    pintarEstadoSesion();
  }
  function sesionSupabase() {
    try {
      var sesion = JSON.parse(
        sessionStorage.getItem(CLAVES.sesionSupabase) || 'null');
      if (!sesion || typeof sesion.accessToken !== 'string' ||
          !sesion.accessToken) return null;
      return sesion;
    } catch (e) { return null; }
  }
  function sesionVigente() {
    var sesion = sesionSupabase();
    return !!(sesion && sesion.vence &&
      Date.now() < sesion.vence - 60000);
  }

  function pintarEstadoSesion() {
    var caja = $('estado-sesion');
    if (!caja) return;
    var sesion = sesionSupabase();
    caja.textContent = sesion && sesion.email
      ? 'Sesión iniciada como ' + sesion.email + '. Publicas con tu cuenta.'
      : authRequerida()
        ? 'Publicar solo tú está activado: inicia sesión para publicar.'
        : 'Sin sesión: publicas en modo compatible (anon). Inicia sesión para publicar solo tú.';
    $('btn-cerrar-sesion').hidden = !sesion;
    $('btn-iniciar-sesion').hidden = !!sesion;
    var casilla = $('auth-requerida');
    if (casilla) casilla.checked = authRequerida();
  }

  function guardarSesion(datos, email) {
    sessionStorage.setItem(CLAVES.sesionSupabase, JSON.stringify({
      email: email || (datos.user && datos.user.email) || '',
      accessToken: datos.access_token,
      refreshToken: datos.refresh_token,
      vence: Date.now() + (datos.expires_in || 3600) * 1000
    }));
    pintarEstadoSesion();
  }

  function iniciarSesionSupabase() {
    var datos = datosSupabase();
    var email = $('supabase-email').value.trim();
    var clave = $('supabase-clave').value;
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) {
      aviso('aviso-publicar', mensajeConexionInvalida(valida.motivo), 'error');
      return;
    }
    if (!email || !clave) {
      aviso('aviso-publicar', 'Escribe tu correo y tu contraseña de Supabase.', 'error');
      return;
    }
    var boton = $('btn-iniciar-sesion');
    boton.disabled = true;
    fetchConTimeout(valida.url + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'apikey': datos.anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: clave })
    }, 20000, 'Supabase').then(function (respuesta) {
      if (!respuesta.ok) {
        throw crearErrorServicio(
          respuesta.status >= 500 ? 'servidor' : 'sesion',
          'Supabase', respuesta.status);
      }
      return respuesta.json().catch(function () {
        throw crearErrorServicio(
          'respuesta-invalida', 'Supabase', respuesta.status);
      });
    }).then(function (sesion) {
      $('supabase-clave').value = '';
      guardarSesion(sesion, email);
      aviso('aviso-publicar',
        'Sesión iniciada. Ya publicas con tu cuenta; la app sigue leyendo sola.', 'ok');
      sincronizarPanelServidor(true);
    }).catch(function (error) {
      var mensaje = error.codigo === 'sesion'
        ? 'Supabase rechazó el correo o la contraseña (error ' +
          (error.estado || '') + '). Revisa ambos o crea tu usuario ' +
          'en Supabase (pasos en el README).'
        : A.detalleErrorReal(error, 'Supabase').mensaje;
      aviso('aviso-publicar', mensaje, 'error');
    }).then(function () { boton.disabled = false; });
  }

  function cerrarSesionSupabase() {
    sessionStorage.removeItem(CLAVES.sesionSupabase);
    pintarEstadoSesion();
    aviso('aviso-publicar', authRequerida()
      ? 'Sesión cerrada. Para publicar, inicia sesión otra vez.'
      : 'Sesión cerrada en esta pestaña.', 'info');
  }

  /*
   * Token para publicar: el de la sesión si hay (renovado si
   * venció). Sin sesión solo anon en modo compatible; con la
   * seguridad activada, sin sesión no hay token y no se publica.
   * Una sesión que no se pudo renovar tampoco cae a anon.
   */
  function tokenPublicacion(datos) {
    var sesion = sesionSupabase();
    if (!sesion) {
      if (authRequerida()) {
        return Promise.reject(
          crearErrorServicio('sin-sesion', 'Supabase'));
      }
      return Promise.resolve(datos.anon);
    }
    if (sesionVigente()) return Promise.resolve(sesion.accessToken);
    if (!sesion.refreshToken) {
      sessionStorage.removeItem(CLAVES.sesionSupabase);
      pintarEstadoSesion();
      return Promise.reject(
        crearErrorServicio('sin-sesion', 'Supabase'));
    }
    return fetchConTimeout(datos.url + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'apikey': datos.anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: sesion.refreshToken })
    }, 20000, 'Supabase').then(function (respuesta) {
      if (!respuesta.ok) {
        throw crearErrorServicio(
          respuesta.status >= 500 ? 'servidor' : 'sesion',
          'Supabase', respuesta.status);
      }
      return respuesta.json().catch(function () {
        throw crearErrorServicio(
          'respuesta-invalida', 'Supabase', respuesta.status);
      });
    }).then(function (nueva) {
      guardarSesion(nueva, sesion.email);
      return nueva.access_token;
    }).catch(function (error) {
      if (error.codigo === 'sesion') {
        sessionStorage.removeItem(CLAVES.sesionSupabase);
        pintarEstadoSesion();
        throw crearErrorServicio(
          'sin-sesion', 'Supabase', error.estado);
      }
      // Red/timeout/servidor: la sesión no se borra y el error
      // real sube para reintentar solo.
      throw error;
    });
  }

  var publicando = false;

  function ultimoPublicado() {
    try {
      return JSON.parse(localStorage.getItem(CLAVES.ultimoPublicado) || 'null');
    } catch (e) { return null; }
  }

  // ¿Hay algo completado en el panel que todavía no está en la
  // app? Se compara la firma del catálogo con la última
  // publicada desde este navegador.
  var cacheHashCatalogo = { clave: '', hash: '' };
  function hayCambiosSinPublicar() {
    if (!estado.fichas.length) return false;
    var ultimo = ultimoPublicado();
    if (!ultimo || !ultimo.hash) return true;
    var clave = guardadosContador + '|' + estado.fichas.length;
    if (cacheHashCatalogo.clave !== clave) {
      cacheHashCatalogo = {
        clave: clave, hash: A.crearCatalogo(estado.fichas).hash
      };
    }
    return cacheHashCatalogo.hash !== ultimo.hash;
  }

  function mensajeNoPublica(motivo, datos) {
    datos = datos || {};
    if (motivo === 'trabajando') {
      return 'Espera a que termine el trabajo en curso. No publico a medias.';
    }
    if (motivo === 'cambio') {
      return 'El catálogo cambió mientras trabajaba. No publiqué: ' +
        'espera a que termine y publica otra vez.';
    }
    if (motivo === 'incompleto') {
      return 'No publiqué un catálogo incompleto: ' +
        (datos.sinLink || 0) + ' ficha(s) no tienen link. ' +
        'Corrígelas o elimínalas y vuelve a intentarlo.';
    }
    if (motivo === 'menor-que-publicado') {
      return 'No publiqué: este catálogo (' + datos.cantidad +
        ' fichas) es mucho más chico que el publicado (' +
        datos.yaPublicado + '). Revisa que sea el catálogo completo.';
    }
    if (motivo === 'sin-sesion') {
      return 'No publiqué: inicia sesión con tu cuenta en la sección 6.';
    }
    if (motivo === 'otra-pestana') {
      return 'Otra pestaña guardó cambios. Recarga esta antes de publicar.';
    }
    return 'No hay fichas con link para publicar. Importa tu lista en la sección 1.';
  }

  /*
   * Publicar completo o nada, verificando la subida:
   * - la foto que se sube es SIEMPRE el catálogo completo con
   *   lo ya listo; por tandas (incremental) puede ir mientras
   *   TMDb sigue completando solo lo que falta, porque la foto
   *   ya quedó tomada y lo nuevo entra en la siguiente tanda;
   * - si la firma no cambió (soloSiCambio), no se sube nada:
   *   ya está guardado en la app tal cual;
   * - conteos reales: si alguna ficha quedaría fuera (sin link)
   *   o si es mucho más chico que el ya publicado (leído en
   *   vivo), no publica y avisa simple;
   * - sin sesión no publica si la seguridad está activada;
   * - tras subir, lee de vuelta y comprueba conteo, fecha, ids
   *   y versiones;
   * - nunca queda trabado: timeout y botones siempre se sueltan.
   */
  // v32: antes de subir NADA se revisa el automático de
  // Supabase en vivo. Si está completando solo, no se publica
  // encima (ni a mano ni por tandas): se avisa simple, sin
  // error 500 y sin reintentos que choquen otra vez.
  // v34 cuota (100/1000/1M amigos): tras publicar el completo,
  // se guarda también solo el cambio (delta fila id=4) para que
  // las apps que ya tienen el catálogo no lo bajen entero de
  // Supabase. Mejor esfuerzo: si la seguridad no deja escribir
  // id=4, la publicación principal ya quedó y no se rompe nada.
  function publicarDeltaCatalogo(datos, token, catalogo, hashVivo) {
    return idbLeerClave('publicado').catch(function () { return null; })
      .then(function (snap) {
        var guardarSnap = function () {
          return idbGuardarClave('publicado', {
            hash: catalogo.hash, fichas: catalogo.fichas
          }).catch(function () { /* sin foto: próximo delta no sale */ });
        };
        var delta = null;
        if (snap && snap.hash === hashVivo &&
            Array.isArray(snap.fichas)) {
          delta = A.crearDeltaCatalogo(snap.fichas, catalogo);
        }
        if (!delta || delta.baseHash !== hashVivo) {
          return guardarSnap().then(function () { return false; });
        }
        return fetchConTimeout(
          datos.url + '/rest/v1/catalogo?on_conflict=id', {
            method: 'POST',
            headers: {
              'apikey': datos.anon,
              'Authorization': 'Bearer ' + token,
              'Content-Type': 'application/json',
              'Prefer': 'resolution=merge-duplicates,return=minimal'
            },
            body: JSON.stringify({
              id: 4, datos: delta, actualizado: catalogo.actualizado
            })
          }, 60000, 'Supabase').then(function (respuesta) {
            return guardarSnap().then(function () {
              return respuesta.ok;
            });
          }).catch(function () {
            return guardarSnap().then(function () { return false; });
          });
      });
  }

  // v36: cuánto demora subir/publicar, en tiempo real. La barra
  // se repinta cada 250 ms con % , MB, tiempo que lleva, cuánto
  // falta y total estimado según la velocidad real de subida.
  var progresoPublicar = null;
  // v36: si la publicación del panel falló, el 100% del
  // automático NO debe decir que todo quedó publicado: ese
  // 100% es del catálogo anterior y los cambios siguen fuera.
  var cambiosSinPublicar = false;
  function bytesTexto(texto) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(texto).length;
    }
    return texto.length;
  }
  function formatoMB(bytes) {
    return (Math.max(0, Number(bytes) || 0) / 1048576)
      .toLocaleString('es-PE', {
        minimumFractionDigits: 1, maximumFractionDigits: 1
      }) + ' MB';
  }
  function pintarProgresoPublicar() {
    var p = progresoPublicar;
    var caja = $('publicar-progreso-caja');
    if (!p || !caja) return;
    caja.hidden = false;
    var ahora = Date.now();
    var llevanSeg = Math.max(0, (ahora - p.inicio) / 1000);
    var estimacion = null;
    if (p.subidaInicio && p.bytesSubidos > 0) {
      estimacion = A.estimarSubidaPublicacion({
        bytesSubidos: p.bytesSubidos,
        bytesTotales: p.bytesTotales,
        msTranscurridos: ahora - p.subidaInicio,
        segundosVerificacion: 8
      });
    }
    var porcentaje = p.porcentaje || 0;
    if (p.fase === 'preparando') porcentaje = 2;
    else if (p.fase === 'subiendo' || p.fase === 'reintentando') {
      var pctSubida = p.bytesTotales
        ? Math.min(100, p.bytesSubidos / p.bytesTotales * 100) : 0;
      porcentaje = 3 + pctSubida * 0.87;
    } else if (p.fase === 'verificando') porcentaje = 94;
    else if (p.fase === 'listo') porcentaje = 100;
    p.porcentaje = porcentaje;
    var relleno = $('publicar-progreso-relleno');
    if (relleno) relleno.style.transform =
      'scaleX(' + Math.max(0, Math.min(1, porcentaje / 100)) + ')';
    var barra = $('publicar-progreso-barra');
    if (barra) barra.setAttribute('aria-valuenow',
      String(Math.round(porcentaje)));
    var texto = $('publicar-progreso-texto');
    if (texto) {
      texto.textContent = Math.round(porcentaje) + '% · ' + p.texto;
    }
    var tiempo = $('publicar-progreso-tiempo');
    if (!tiempo) return;
    var mb = formatoMB(p.bytesSubidos) + ' de ' +
      formatoMB(p.bytesTotales);
    if (p.fase === 'listo') {
      tiempo.textContent = 'Demoró ' +
        A.formatoSegundosAprox(llevanSeg) + ' en total · ' + mb + '.';
    } else if (p.fase === 'error') {
      tiempo.textContent = 'Se detuvo a los ' +
        A.formatoSegundosAprox(llevanSeg) +
        '. No se publicó incompleto: tu app sigue con lo anterior.';
    } else if (p.fase === 'reintentando' && p.reintentaEn) {
      tiempo.textContent = 'Reintentando en ' +
        Math.max(0, Math.ceil((p.reintentaEn - ahora) / 1000)) +
        ' s · llevan ' + A.formatoSegundosAprox(llevanSeg) +
        ' · ' + mb + '.';
    } else if (estimacion && p.fase === 'subiendo') {
      tiempo.textContent = 'Faltan aprox. ' +
        A.formatoSegundosAprox(estimacion.segundosRestantes) +
        ' · total aprox. ' +
        A.formatoSegundosAprox(llevanSeg +
          estimacion.segundosRestantes) +
        ' · llevan ' + A.formatoSegundosAprox(llevanSeg) +
        ' · ' + mb + '.';
    } else if (p.estimadoTotalSeg) {
      var faltanEst = p.estimadoTotalSeg - llevanSeg;
      tiempo.textContent = (faltanEst > 2
        ? 'Faltan aprox. ' + A.formatoSegundosAprox(faltanEst) +
          ' · total aprox. ' +
          A.formatoSegundosAprox(p.estimadoTotalSeg)
        : 'Falta poco') +
        ' · llevan ' + A.formatoSegundosAprox(llevanSeg) +
        ' · ' + mb + '.';
    } else {
      tiempo.textContent = 'Calculando cuánto demora… llevan ' +
        A.formatoSegundosAprox(llevanSeg) + ' · ' + mb + '.';
    }
  }
  function iniciarProgresoPublicar(bytesTotales) {
    var estimado = null;
    try {
      var previo = JSON.parse(
        localStorage.getItem(CLAVES.tiempoPublicacion) || 'null');
      if (previo && previo.bytes > 0 && previo.segundos > 0) {
        estimado = Math.min(600, Math.max(5,
          previo.segundos * bytesTotales / previo.bytes));
      }
    } catch (e) { /* sin estimado previo */ }
    progresoPublicar = {
      fase: 'preparando',
      texto: 'Preparando y revisando lo publicado…',
      inicio: Date.now(),
      subidaInicio: 0,
      bytesSubidos: 0,
      bytesTotales: bytesTotales,
      porcentaje: 2,
      estimadoTotalSeg: estimado,
      reintentaEn: 0,
      intervalo: setInterval(pintarProgresoPublicar, 250)
    };
    pintarProgresoPublicar();
  }
  function faseProgresoPublicar(fase, texto) {
    if (!progresoPublicar) return;
    progresoPublicar.fase = fase;
    if (texto) progresoPublicar.texto = texto;
    if (fase === 'subiendo' && !progresoPublicar.subidaInicio) {
      progresoPublicar.subidaInicio = Date.now();
    }
    pintarProgresoPublicar();
  }
  function terminarProgresoPublicar(ok, texto) {
    if (!progresoPublicar) return;
    clearInterval(progresoPublicar.intervalo);
    progresoPublicar.fase = ok ? 'listo' : 'error';
    if (texto) progresoPublicar.texto = texto;
    if (ok) {
      progresoPublicar.bytesSubidos = progresoPublicar.bytesTotales;
      try {
        localStorage.setItem(CLAVES.tiempoPublicacion, JSON.stringify({
          bytes: progresoPublicar.bytesTotales,
          segundos: Math.max(1,
            (Date.now() - progresoPublicar.inicio) / 1000)
        }));
      } catch (e) { /* sin guardar */ }
    }
    pintarProgresoPublicar();
  }
  // Sube UNA parte chica a la función de Supabase con progreso
  // real de bytes (XMLHttpRequest sí informa cuánto va subido).
  function pedirFuncionPublicar(datos, token, cuerpo, alProgreso) {
    var url = datos.url + '/functions/v1/completar-catalogo';
    if (typeof XMLHttpRequest === 'undefined') {
      return fetchConTimeout(url, {
        method: 'POST',
        headers: {
          'apikey': datos.anon,
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: cuerpo
      }, 60000, 'Supabase').then(function (respuesta) {
        return respuesta.text().then(function (detalle) {
          var datosRespuesta = null;
          try { datosRespuesta = JSON.parse(detalle); } catch (e) {}
          if (!respuesta.ok) {
            var eHttp = crearErrorServicio(
              respuesta.status >= 500 ? 'servidor'
                : (respuesta.status === 401 ||
                   respuesta.status === 403) ? 'sin-permiso' : 'http',
              'Supabase', respuesta.status);
            eHttp.detalle = detalle.slice(0, 200);
            if (datosRespuesta && datosRespuesta.codigo) {
              eHttp.codigo = datosRespuesta.codigo;
              eHttp.respuesta = datosRespuesta;
            }
            throw eHttp;
          }
          if (alProgreso) alProgreso(bytesTexto(cuerpo));
          return datosRespuesta || {};
        });
      });
    }
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.timeout = 60000;
      xhr.setRequestHeader('apikey', datos.anon);
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (xhr.upload && alProgreso) {
        xhr.upload.onprogress = function (evento) {
          if (evento.lengthComputable) alProgreso(evento.loaded);
        };
      }
      xhr.onload = function () {
        var detalle = xhr.responseText || '';
        var datosRespuesta = null;
        try { datosRespuesta = JSON.parse(detalle); } catch (e) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(datosRespuesta || {});
          return;
        }
        var eHttp = crearErrorServicio(
          xhr.status >= 500 ? 'servidor'
            : (xhr.status === 401 || xhr.status === 403)
              ? 'sin-permiso' : 'http',
          'Supabase', xhr.status);
        eHttp.detalle = detalle.slice(0, 200);
        if (datosRespuesta && datosRespuesta.codigo) {
          eHttp.codigo = datosRespuesta.codigo;
          eHttp.respuesta = datosRespuesta;
        }
        reject(eHttp);
      };
      xhr.onerror = function () {
        reject(crearErrorServicio('red', 'Supabase'));
      };
      xhr.ontimeout = function () {
        reject(crearErrorServicio('timeout', 'Supabase'));
      };
      xhr.send(cuerpo);
    });
  }

  function publicarSupabase(opciones) {
    opciones = (opciones && typeof opciones === 'object' && !opciones.type)
      ? opciones : {};
    if (publicando) return Promise.resolve(false);
    // v66 anti-resurrección: con conflicto entre dispositivos
    // no se publica nada hasta elegir en 5 · Guardado. Así un
    // dispositivo con el estado viejo no resucita su catálogo.
    if (panelServidor.conflicto && opciones.automatico &&
        estado.fichas.length >
          (Number(panelServidor.conflicto.cantidad) || 0) * 1.5 &&
        estado.fichas.length -
          (Number(panelServidor.conflicto.cantidad) || 0) > 500) {
      aviso('aviso-publicar',
        'Hay cambios en dos dispositivos: elige cuál queda ' +
        'en 5 · Guardado antes de publicar.', 'error');
      return Promise.resolve(false);
    }
    return leerEstadoAutomaticoServidor(true).then(function () {
      if (servidorCompletandoSolo()) {
        ultimaPublicacionOmitidaServidor = true;
        limpiarErrorAuto();
        aviso('aviso-publicar', mensajeServidorCompletando(), 'info');
        avisoAutomatico(mensajeServidorCompletando(), 'info');
        return false;
      }
      ultimaPublicacionOmitidaServidor = false;
      return publicarSupabaseInterno(opciones);
    });
  }
  function publicarSupabaseInterno(opciones) {
    opciones = (opciones && typeof opciones === 'object' && !opciones.type)
      ? opciones : {};
    if (publicando) return Promise.resolve(false);
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) {
      var faltaConexion = mensajeConexionInvalida(valida.motivo);
      if (opciones.automatico) {
        registrarErrorAuto(
          crearErrorServicio('conexion-invalida', 'Supabase'));
        avisoAutomatico(faltaConexion, 'error');
      }
      aviso('aviso-publicar', faltaConexion, 'error');
      return Promise.resolve(false);
    }
    datos.url = valida.url;
    // v37: antes de publicar, cada ficha hereda la memoria
    // permanente (por si volvió en una lista nueva).
    A.aplicarMemoriaMetadatos(estado.fichas, estado.memoria);
    var catalogo = A.crearCatalogo(estado.fichas);
    var revisionInicio = revisionCatalogo;
    var cantidadInicio = estado.fichas.length;
    var ultimo = ultimoPublicado();
    if (opciones.soloSiCambio && ultimo && ultimo.hash &&
        ultimo.hash === catalogo.hash) {
      // Ya está en la app tal cual: no se suben las 11 mil otra vez.
      if (!opciones.incremental) {
        aviso('aviso-publicar',
          'Ya está todo guardado en tu app, sin cambios.', 'ok');
      }
      return Promise.resolve(true);
    }
    var decision = A.decisionPublicacion({
      otraPestana: otraPestanaGuardo,
      tmdbTrabajando: !!trabajoTmdb,
      incremental: !!opciones.incremental,
      tendenciasTrabajando: !!trabajoTendencias,
      importando: importando,
      secuenciaTrabajando: !!secuenciaEnCurso && !opciones.interno,
      cantidadFichas: cantidadInicio,
      cantidadPublicar: catalogo.fichas.length,
      cantidadAlEmpezar: opciones.incremental
        ? null
        : (opciones.automatico ? cantidadAutoAlEmpezar : null),
      catalogoCambio: !opciones.incremental &&
        !!opciones.automatico && catalogoCambioDuranteTrabajo,
      cantidadUltimoPublicado: ultimo && ultimo.cantidad,
      borradoConfirmado: !!opciones.borradoConfirmado,
      authRequerida: authRequerida(),
      tieneSesion: !!sesionSupabase()
    });
    if (!decision.puede) {
      var mensaje = mensajeNoPublica(decision.motivo, {
        sinLink: cantidadInicio - catalogo.fichas.length,
        cantidad: catalogo.fichas.length,
        yaPublicado: decision.yaPublicado
      });
      if (opciones.automatico) {
        registrarErrorAuto(
          crearErrorServicio(decision.motivo, 'Supabase'));
        avisoAutomatico(mensaje, 'info');
      }
      aviso('aviso-publicar', mensaje, 'error');
      return Promise.resolve(false);
    }
    if (!adquirirBloqueo('publicar')) {
      if (opciones.automatico) {
        registrarErrorAuto(crearErrorServicio('trabajando', 'Supabase'));
      }
      avisoAutomatico('Otra pestaña del panel está trabajando. Espera.', 'error');
      return Promise.resolve(false);
    }
    publicando = true;
    try {
      localStorage.setItem(CLAVES.supabaseUrl, datos.url);
      localStorage.setItem(CLAVES.supabaseAnon, datos.anon);
    } catch (e) { /* sin guardar */ }
    var boton = $('btn-publicar');
    boton.disabled = true;
    boton.textContent = 'Publicando…';
    // v36: partes chicas + barra con cuánto demora en tiempo real.
    var planPublicar = A.planPublicacionCatalogo(catalogo);
    var partesPublicar = planPublicar.partes;
    var bytesTotalesPublicar = planPublicar.bytesTotales;
    iniciarProgresoPublicar(bytesTotalesPublicar);
    aviso('aviso-publicar', 'Subiendo por partes (' +
      formatoMB(bytesTotalesPublicar) +
      ') para que Supabase no dé error 500. ' +
      'Arriba ves cuánto demora.', 'info');

    function cambioMientrasPublica() {
      // Por tandas, que TMDb complete más fichas mientras sube
      // es lo esperado: la foto ya está tomada y lo nuevo va en
      // la siguiente tanda. Solo frena si cambia la cantidad de
      // fichas (entró/salió una lista) u otra pestaña guardó.
      if (opciones.incremental) {
        return estado.fichas.length !== cantidadInicio ||
          otraPestanaGuardo;
      }
      return revisionCatalogo !== revisionInicio ||
        estado.fichas.length !== cantidadInicio || otraPestanaGuardo;
    }
    function errorCambio() {
      return crearErrorServicio('cambio', 'Supabase');
    }
    // v63: hash/cantidad/fecha vienen de la meta chica que la
    // función guarda aparte (id=9). Antes se extraían del JSON
    // gigante id=1 y Supabase cortaba por
    // statement timeout (500) antes de subir: publicar quedaba
    // detenido en 2% aunque la conexión estuviera bien.
    function leerPublicadoLigero(token) {
      return pedirFuncionPublicar(datos, token, JSON.stringify({
        accion: 'publicar-estado'
      })).then(function (estadoFn) {
        if (!estadoFn || !estadoFn.publicarPorPartes ||
            (opciones.borradoConfirmado &&
             !estadoFn.borradoListaServidor)) {
          throw crearErrorServicio('funcion-vieja', 'Supabase');
        }
        // Backend anterior sin meta: no se extrae del JSON
        // gigante; se usa lo último publicado local y la
        // respuesta del finalizador (hash ya comprobado).
        return estadoFn.publicado === undefined
          ? { sinMeta: true } : estadoFn.publicado;
      });
    }

    // v36: subir por partes chicas a la función de Supabase.
    // De una sola vez (9,9 MB con anon) Supabase cortaba por
    // tiempo y salía error 500. Por partes ninguna pasa el
    // límite, cada una se reintenta sola y la función publica
    // el completo solo cuando están todas y la firma calza.
    function subirPorPartes(token) {
      var sesionPub = 'pub-' + Date.now().toString(36) + '-' +
        Math.random().toString(36).slice(2, 10);
      var meta = {
        version: 1,
        actualizado: catalogo.actualizado,
        completo: true,
        hash: catalogo.hash,
        cantidad: catalogo.fichas.length,
        borradoConfirmado: !!opciones.borradoConfirmado
      };
      // v41: 4 partes a la vez (antes una por una: 59 pedidos
      // seguidos para 14.599 fichas tardaban 2 min 18 s). Cada
      // cuerpo se arma recién cuando su hilo lo va a subir y el
      // progreso suma los bytes de las partes en curso.
      var bytesConfirmados = 0;
      var bytesEnCurso = {};
      var partesListas = 0;
      function pintarBytesSubidos() {
        if (!progresoPublicar) return;
        var enCurso = 0;
        Object.keys(bytesEnCurso).forEach(function (k) {
          enCurso += bytesEnCurso[k] || 0;
        });
        progresoPublicar.bytesSubidos = Math.min(
          bytesTotalesPublicar, bytesConfirmados + enCurso);
      }
      function esperarReintento(error, intento, texto) {
        var espera = [2000, 5000, 10000][Math.min(intento, 2)];
        if (progresoPublicar) {
          progresoPublicar.reintentaEn = Date.now() + espera;
        }
        faseProgresoPublicar('reintentando',
          texto + ' ' +
          A.detalleErrorReal(error, 'Supabase').mensaje);
        aviso('aviso-publicar',
          A.detalleErrorReal(error, 'Supabase').mensaje +
          ' Reintentando solo esa parte…', 'info');
        return dormir(espera);
      }
      function subirParte(i, intento) {
        if (cambioMientrasPublica()) {
          return Promise.reject(errorCambio());
        }
        var cuerpo = JSON.stringify({
          accion: 'publicar-parte',
          sesion: sesionPub,
          parte: i,
          totalPartes: partesPublicar.length,
          catalogo: meta,
          fichas: partesPublicar[i]
        });
        var bytesParte = planPublicar.bytesPartes[i] ||
          bytesTexto(cuerpo);
        faseProgresoPublicar('subiendo',
          'Subiendo en paralelo · ' + partesListas + ' de ' +
          partesPublicar.length + ' partes (' +
          formatoMB(bytesTotalesPublicar) + ' en total)…');
        return pedirFuncionPublicar(datos, token, cuerpo,
          function (cargados) {
            bytesEnCurso[i] = Math.min(bytesParte, cargados);
            pintarBytesSubidos();
          }).then(function () {
            delete bytesEnCurso[i];
            bytesConfirmados = Math.min(bytesTotalesPublicar,
              bytesConfirmados + bytesParte);
            partesListas++;
            pintarBytesSubidos();
            pintarProgresoPublicar();
          }).catch(function (error) {
            delete bytesEnCurso[i];
            pintarBytesSubidos();
            if (intento < 3 &&
                (error.codigo === 'red' ||
                 error.codigo === 'timeout' ||
                 error.codigo === 'servidor' ||
                 error.codigo === 'limite')) {
              return esperarReintento(error, intento,
                'La parte ' + (i + 1) + ' falló.').then(function () {
                return subirParte(i, intento + 1);
              });
            }
            throw error;
          });
      }
      function subirPartesEnParalelo(indices) {
        var siguiente = 0;
        function hilo() {
          if (siguiente >= indices.length) return Promise.resolve();
          var i = indices[siguiente++];
          return subirParte(i, 0).then(hilo);
        }
        var hilos = [];
        var totalHilos = Math.min(planPublicar.concurrencia || 4,
          indices.length);
        for (var h = 0; h < totalHilos; h++) hilos.push(hilo());
        return Promise.all(hilos);
      }
      function finalizar(intento) {
        faseProgresoPublicar('verificando',
          'Ya subió todo. Verificando y publicando completo…');
        // v58: con 19.649 fichas el finalizador escribia el
        // catalogo pero moria antes de responder y el panel
        // quedaba clavado en 94% reintentando. Mientras espera,
        // se verifica en paralelo lo publicado: si ya calza,
        // listo, sin esperar la respuesta perdida.
        var yaConfirmado = false;
        var vigilante = setInterval(function () {
          verificar(token).then(function () { yaConfirmado = true; })
            .catch(function () { /* aun no: seguir esperando */ });
        }, 8000);
        function pararVigilante() { clearInterval(vigilante); }
        var esperaConfirmado = new Promise(function (resolve) {
          var chequeo = setInterval(function () {
            if (yaConfirmado) {
              clearInterval(chequeo);
              resolve({ ok: true, hash: catalogo.hash,
                delta: false, yaPublicado: true });
            }
          }, 1000);
          setTimeout(function () { clearInterval(chequeo); }, 180000);
        });
        var pedidoFinalizar = pedirFuncionPublicar(datos, token,
          JSON.stringify({
            accion: 'publicar-finalizar',
            sesion: sesionPub,
            totalPartes: partesPublicar.length,
            catalogo: meta
          }));
        return Promise.race([pedidoFinalizar, esperaConfirmado])
          .then(function (resultado) {
          pararVigilante();
          if (!resultado || resultado.hash !== catalogo.hash) {
            throw crearErrorServicio('verificacion', 'Supabase');
          }
          return resultado;
        }).catch(function (error) {
          pararVigilante();
          // Si la respuesta se perdió pero sí publicó, la
          // verificación ligera lo confirma sin republicar.
          return verificar(token).then(function () {
            return { ok: true, hash: catalogo.hash, delta: false };
          }).catch(function () {
            // v36: 409 al armar se cura solo: se vuelven a subir
            // las partes que faltan (o todas si no calza) y se
            // finaliza otra vez, sin que Erick toque nada.
            if (intento < 2 &&
                (error.codigo === 'faltan-partes' ||
                 error.codigo === 'parte-no-calza' ||
                 error.codigo === 'catalogo-no-calza')) {
              var faltantes = error.respuesta &&
                Array.isArray(error.respuesta.faltantes) &&
                error.respuesta.faltantes.length
                ? error.respuesta.faltantes
                : partesPublicar.map(function (_p, i) { return i; });
              faseProgresoPublicar('reintentando',
                'Supabase no armó todo: reponiendo ' +
                faltantes.length + ' parte(s) solo…');
              return subirPartesEnParalelo(faltantes).then(function () {
                return finalizar(intento + 1);
              });
            }
            if (intento < 2 &&
                (error.codigo === 'red' ||
                 error.codigo === 'timeout' ||
                 error.codigo === 'servidor')) {
              return esperarReintento(error, intento,
                'La verificación falló.').then(function () {
                return finalizar(intento + 1);
              });
            }
            throw error;
          });
        });
      }
      // La función ya se confirmó en leerPublicadoLigero
      // (publicar-estado con meta chica) antes de subir.
      return subirPartesEnParalelo(
        partesPublicar.map(function (_parte, i) { return i; })
      ).then(function () {
        if (cambioMientrasPublica()) throw errorCambio();
        return finalizar(0);
      });
    }

    function verificar(token) {
      // Verificación ligera: hash + cantidad + fecha guardados.
      // El hash se calcula sobre todas las fichas, así que si
      // coincide, el catálogo quedó completo sin bajarlo entero.
      return leerPublicadoLigero(token).then(function (fila) {
        if (fila && fila.sinMeta) return true;
        var cantidadLeida = fila ? Number(fila.cantidad) : NaN;
        if (!fila || fila.hash !== catalogo.hash ||
            cantidadLeida !== catalogo.fichas.length ||
            (fila.datosActualizado || fila.actualizado) !==
              catalogo.actualizado) {
          throw crearErrorServicio('verificacion', 'Supabase');
        }
        return true;
      });
    }

    var hashVivo = '';
    var tokenPublicado = '';
    return tokenPublicacion(datos).then(function (token) {
      tokenPublicado = token;
      // Antes de subir: lo publicado en vivo manda. Si este
      // catálogo es mucho más chico, no se pisa el grande.
      return leerPublicadoLigero(token).then(function (fila) {
        hashVivo = (fila && fila.hash) || '';
        if (fila && fila.sinMeta) {
          return ultimo ? (Number(ultimo.cantidad) || 0) : 0;
        }
        return fila ? (Number(fila.cantidad) || 0) : 0;
      }).then(function (cantidadViva) {
        var decisionViva = A.decisionPublicacion({
          cantidadFichas: cantidadInicio,
          cantidadPublicar: catalogo.fichas.length,
          cantidadPublicadaActual: cantidadViva,
          borradoConfirmado: !!opciones.borradoConfirmado,
          // v66: este panel ya trajo el actual del servidor
          // (listo, sin conflicto) y lo publicado es muchísimo
          // más grande = catálogo viejo resucitado: restaurar.
          restaurarActual: panelServidor.listo &&
            !panelServidor.conflicto &&
            cantidadViva > catalogo.fichas.length * 1.5 &&
            cantidadViva - catalogo.fichas.length > 500,
          catalogoCambio: cambioMientrasPublica()
        });
        if (!decisionViva.puede) {
          var e = crearErrorServicio(decisionViva.motivo, 'Supabase');
          e.yaPublicado = decisionViva.yaPublicado;
          throw e;
        }
        if (hashVivo && hashVivo === catalogo.hash) {
          // Ya está publicado igual (p. ej. lo completó y
          // publicó Supabase solo): no se suben los 9,9 MB
          // otra vez ni se provoca el error 500.
          return { ok: true, hash: catalogo.hash, delta: true,
            yaEstaba: true };
        }
        return subirPorPartes(token);
      });
    }).then(function (resultado) {
      if (cambioMientrasPublica()) throw errorCambio();
      // v41: la función ya dejó delta/CDN al finalizar; no se
      // repite ese trabajo ni se clonan las 14.599 fichas a
      // IndexedDB otra vez (eso daba lag al terminar).
      if (resultado && resultado.delta) return true;
      return verificar(tokenPublicado).then(function () {
        return publicarDeltaCatalogo(
          datos, tokenPublicado, catalogo, hashVivo);
      });
    }).then(function (deltaOk) {
      try {
        localStorage.setItem(CLAVES.ultimoPublicado, JSON.stringify({
          cantidad: catalogo.fichas.length,
          fecha: catalogo.actualizado,
          hash: catalogo.hash,
          semana: semanaActual()
        }));
      } catch (e) { /* sin guardar */ }
      mostrarDatosApp();
      var mensaje = opciones.incremental
        ? 'Guardado en tu app lo completado hasta ahora (' +
          catalogo.fichas.length.toLocaleString('es-PE') +
          ' fichas). Sigo con lo que falta.'
        : 'Listo: todo guardado en tu app (' +
          catalogo.fichas.length.toLocaleString('es-PE') +
          ' fichas). Tu app lo baja sola.';
      if (deltaOk) {
        mensaje += ' Tus amigos bajan solo los cambios, ' +
          'sin gastar tu Supabase gratis.';
      }
      cambiosSinPublicar = false;
      correccionesIds = {}; correccionesEliminadas = {};
      guardarCorreccionesIds();
      pintarProgresoAutomaticoServidor();
      terminarProgresoPublicar(true,
        'Listo: publicado completo y verificado.');
      aviso('aviso-publicar', mensaje, 'ok');
      if (opciones.automatico && !opciones.incremental) {
        avisoAutomatico(mensaje, 'ok');
      }
      return true;
    }).catch(function (error) {
      if (error.codigo === 'sin-permiso' && !sesionSupabase()) {
        // Supabase ya cerró la puerta a anon: desde ahora el
        // panel exige sesión antes de intentar publicar.
        marcarAuthRequerida();
      }
      // Una tanda que falla no detiene el trabajo ni pisa el
      // aviso de progreso: se reintenta en la siguiente tanda y
      // al final. El error real queda en la sección 6.
      var detalle = opciones.automatico && !opciones.incremental
        ? registrarErrorAuto(error, 'Supabase')
        : A.detalleErrorReal(error, 'Supabase');
      var mensaje = error.codigo === 'menor-que-publicado'
        ? mensajeNoPublica('menor-que-publicado', {
            cantidad: catalogo.fichas.length,
            yaPublicado: error.yaPublicado
          })
        : detalle.mensaje;
      cambiosSinPublicar = true;
      pintarProgresoAutomaticoServidor();
      terminarProgresoPublicar(false,
        'No se publicó. Tu app sigue con lo anterior.');
      aviso('aviso-publicar', mensaje, 'error');
      if (opciones.automatico && !opciones.incremental) {
        avisoAutomatico(mensaje, 'error');
      }
      return false;
    }).then(function (ok) {
      publicando = false;
      soltarBloqueo();
      boton.disabled = false;
      boton.innerHTML = icono('publicar') + 'Publicar en mi app';
      if (ok) {
        // Lo publicado también queda en el panel del servidor.
        panelServidor.sucio = true;
        programarSincronizacionPanelServidor(1200);
      }
      return ok;
    });
  }


  /* v31: automático en Supabase sin panel abierto. Al abrir,
   * si Supabase completó y publicó mientras el panel estaba
   * cerrado, se trae eso una vez (solo si el hash cambió) y se
   * fusiona sin pisar lo local. Así publicar desde el panel
   * nunca borra lo que el servidor ya completó. */
  function cabecerasSupabase(datos) {
    return { 'apikey': datos.anon,
      'Authorization': 'Bearer ' + datos.anon };
  }

  // v37: memoria permanente local (IndexedDB, clave aparte del
  // catálogo). Se carga una vez; si no existe todavía, se siembra
  // con lo ya completado en el catálogo guardado.
  function cargarMemoriaLocal() {
    if (promesaMemoriaLocal) return promesaMemoriaLocal;
    promesaMemoriaLocal = idbLeerClave('memoria-metadatos')
      .then(function (guardada) {
        if (guardada && guardada.entradas) {
          A.fusionarEntradasMemoria(
            estado.memoria, guardada.entradas);
        }
        memoriaCargada = true;
        if (A.actualizarMemoriaMetadatos(
            estado.memoria, estado.fichas) > 0) memoriaSucia = true;
        return true;
      }).catch(function () {
        memoriaCargada = true;
        return false;
      });
    return promesaMemoriaLocal;
  }

  // v37: pide a Supabase SOLO las entradas de memoria de los
  // títulos que vienen en la lista nueva (no toda la memoria:
  // cuota cuidada). Mejor esfuerzo: si la función todavía es
  // vieja o no hay conexión, la memoria local sigue mandando
  // y la importación no se frena ni da error.
  function pedirMemoriaServidor(fichas) {
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok || !fichas || !fichas.length) {
      return Promise.resolve(false);
    }
    datos.url = valida.url;
    return tokenPublicacion(datos).then(function (token) {
      var cadena = Promise.resolve(true);
      for (var i = 0; i < fichas.length; i += 2000) {
        (function (tanda) {
          cadena = cadena.then(function (sigue) {
            if (!sigue) return false;
            var pedido = A.clavesMemoriaParaPedir(tanda);
            return fetchConTimeout(
              datos.url + '/functions/v1/completar-catalogo', {
                method: 'POST',
                headers: {
                  'apikey': datos.anon,
                  'Authorization': 'Bearer ' + token,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  accion: 'memoria-obtener',
                  claves: pedido.claves,
                  titulos: pedido.titulos
                })
              }, 30000, 'Supabase').then(function (respuesta) {
              if (!respuesta.ok) return false;
              return respuesta.json().then(function (cuerpo) {
                if (cuerpo && cuerpo.entradas &&
                    A.fusionarEntradasMemoria(
                      estado.memoria, cuerpo.entradas) > 0) {
                  memoriaSucia = true;
                }
                return true;
              });
            }).catch(function () { return false; });
          });
        })(fichas.slice(i, i + 2000));
      }
      return cadena;
    }).catch(function () { return false; });
  }
  /* v38: panel guardado en el servidor, igual en cualquier
   * dispositivo. El estado completo del panel (fichas con sus
   * marcas, listas y ajustes seguros) se guarda aparte del
   * catálogo publicado (fila oculta id=5 + partes chicas).
   * Al abrir en otro celular/computadora se baja y se ve igual:
   * todo importado, sin volver a poner la lista. Solo suben las
   * partes que cambiaron. La contraseña y la sesión nunca se
   * sincronizan; la clave TMDb vive aparte, oculta (v39). Si dos dispositivos cambian
   * desde la misma base, no se pisa ninguno: Erick elige. */
  function ajustesPanelActuales() {
    return {
      autoTendencia: autoTendenciaActiva(),
      authRequerida: authRequerida(),
      ultimoPublicado: ultimoPublicado()
    };
  }
  var cacheFotoPanel = { clave: '', foto: null };
  function fotoPanelActual() {
    // v41: sin cambios desde el último guardado, la foto es la
    // misma; recalcularla cada minuto congelaba con 14.599.
    var ajustes = ajustesPanelActuales();
    var clave = guardadosContador + '|' + estado.fichas.length +
      '|' + JSON.stringify(estado.listas) + '|' +
      JSON.stringify(ajustes);
    if (cacheFotoPanel.clave === clave && cacheFotoPanel.foto) {
      return cacheFotoPanel.foto;
    }
    var foto = A.crearEstadoPanel(
      estado.fichas, estado.listas, ajustes);
    cacheFotoPanel = { clave: clave, foto: foto };
    return foto;
  }
  function pintarEstadoPanelServidor(mensaje) {
    var caja = $('estado-panel-servidor');
    if (caja && mensaje) caja.textContent = mensaje;
    var conflicto = $('conflicto-panel-servidor');
    if (conflicto) conflicto.hidden = !panelServidor.conflicto;
  }
  function guardarMetaPanelServidor() {
    try {
      localStorage.setItem(CLAVES.panelServidor, JSON.stringify({
        revision: panelServidor.revision,
        hash: panelServidor.hash,
        hashBase: panelServidor.hashBase,
        partes: panelServidor.partes,
        actualizado: panelServidor.actualizado
      }));
    } catch (e) { /* IndexedDB también lo guarda */ }
  }
  function adoptarMetaPanelServidor(meta) {
    if (!meta) return;
    panelServidor.revision = Number(meta.revision) || 0;
    panelServidor.hash = meta.hash || '';
    panelServidor.hashBase = meta.hash || '';
    panelServidor.partes = Array.isArray(meta.partes)
      ? meta.partes : [];
    panelServidor.actualizado = meta.actualizado || '';
    panelServidor.sucio = false;
    guardarMetaPanelServidor();
  }
  function pedirFuncionPanel(datos, token, cuerpo) {
    return pedirFuncionPublicar(
      datos, token, JSON.stringify(cuerpo));
  }
  function conexionPanelServidor() {
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) return null;
    datos.url = valida.url;
    return datos;
  }
  // Token para sincronizar el panel sin tocar la sesión: si
  // venció, no se renueva ni se borra aquí (eso lo hace publicar);
  // se avisa iniciar sesión y el panel local sigue intacto.
  function tokenPanelServidor(datos) {
    var sesion = sesionSupabase();
    if (sesion) {
      return sesionVigente()
        ? Promise.resolve(sesion.accessToken)
        : Promise.reject(crearErrorServicio('sin-sesion', 'Supabase'));
    }
    if (authRequerida()) {
      return Promise.reject(crearErrorServicio('sin-sesion', 'Supabase'));
    }
    return Promise.resolve(datos.anon);
  }
  function obtenerMetaPanelServidor(datos, token) {
    return pedirFuncionPanel(datos, token, {
      accion: 'panel-estado-obtener'
    }).then(function (r) {
      if (!r || r.panelServidor !== true) {
        throw crearErrorServicio('funcion-vieja', 'Supabase');
      }
      return r;
    });
  }
  function aplicarEstadoPanelServidor(meta, fichas) {
    panelServidor.aplicando = true;
    estado.fichas = A.fusionarFichas(fichas || [], []);
    estado.listas = A.listasPanelGuardadas(meta.listas);
    reconstruirIndice();
    cerrarEditor();
    mostradas = 30;
    var ajustes = A.ajustesPanelGuardados(meta.ajustes);
    try {
      localStorage.setItem(CLAVES.autoTendencia,
        ajustes.autoTendencia ? '1' : '0');
      if (ajustes.authRequerida) {
        localStorage.setItem(CLAVES.authRequerida, '1');
      } else {
        localStorage.removeItem(CLAVES.authRequerida);
      }
      if (ajustes.ultimoPublicado) {
        localStorage.setItem(CLAVES.ultimoPublicado,
          JSON.stringify(ajustes.ultimoPublicado));
      }
    } catch (e) { /* sin guardar ajustes locales */ }
    pintarInterruptorAuto();
    pintarEstadoSesion();
    adoptarMetaPanelServidor(meta);
    panelServidor.conflicto = null;
    return cargarMemoriaLocal().then(function () {
      A.aplicarMemoriaMetadatos(estado.fichas, estado.memoria);
      return guardarEstado();
    }).then(function () {
      panelServidor.aplicando = false;
      renderTodo();
      pintarEstadoPanelServidor(
        'Guardado en el servidor: este panel se ve igual en ' +
        'cualquier dispositivo (' +
        estado.fichas.length.toLocaleString('es-PE') + ' fichas).');
      return true;
    }).catch(function () {
      panelServidor.aplicando = false;
      renderTodo();
      return true;
    });
  }
  function descargarEstadoPanelServidor(datos, token, meta) {
    var partes = Array.isArray(meta.partes) ? meta.partes : [];
    var fichasPorParte = new Array(partes.length);
    var siguiente = 0;
    function bajarUna() {
      if (siguiente >= partes.length) return Promise.resolve();
      var i = siguiente++;
      var ref = partes[i];
      return pedirFuncionPanel(datos, token, {
        accion: 'panel-estado-obtener-parte',
        sesion: ref.sesion, parte: ref.parte
      }).then(function (r) {
        if (!r || !Array.isArray(r.fichas) ||
            A.firmaCatalogo(r.fichas) !== ref.hash) {
          throw crearErrorServicio('verificacion', 'Supabase');
        }
        fichasPorParte[i] = r.fichas;
        return bajarUna();
      });
    }
    var hilos = [];
    for (var h = 0; h < Math.min(6, partes.length); h++) {
      hilos.push(bajarUna());
    }
    return Promise.all(hilos).then(function () {
      var fichas = [];
      fichasPorParte.forEach(function (parte) {
        fichas.push.apply(fichas, parte || []);
      });
      if (fichas.length !== Number(meta.cantidad) ||
          A.firmaCatalogo(fichas) !== meta.hashFichas) {
        throw crearErrorServicio('verificacion', 'Supabase');
      }
      return aplicarEstadoPanelServidor(meta, fichas);
    });
  }
  // Dispositivo nuevo y todavía sin estado del panel en el
  // servidor: se siembra desde lo ya publicado en la app, para
  // que se vea todo lo importado sin volver a poner la lista.
  function sembrarPanelDesdePublicado(datos, token, publicado) {
    return fetchConTimeout(datos.url +
      '/rest/v1/catalogo?id=eq.1&select=' +
      encodeURIComponent('datos'),
      { headers: cabecerasSupabase(datos) }, 120000, 'Supabase'
    ).then(function (r) {
      if (!r.ok) throw crearErrorServicio('lectura', 'Supabase',
        r.status);
      return r.json();
    }).then(function (filas) {
      var catalogo = filas && filas[0] && filas[0].datos;
      if (!catalogo || !Array.isArray(catalogo.fichas) ||
          !catalogo.fichas.length) return false;
      var fichas = A.fichasPanelDesdePublicado(catalogo.fichas);
      var entradas = 0;
      fichas.forEach(function (f) {
        entradas += A.contarVersiones(f);
      });
      panelServidor.aplicando = true;
      estado.fichas = A.fusionarFichas(fichas, []);
      estado.listas = [{
        id: 'servidor',
        nombre: 'Lista guardada en el servidor',
        fecha: catalogo.actualizado ||
          (publicado && publicado.actualizado) || '',
        entradas: entradas
      }];
      reconstruirIndice();
      try {
        localStorage.setItem(CLAVES.ultimoPublicado, JSON.stringify({
          cantidad: catalogo.fichas.length,
          fecha: catalogo.actualizado || '',
          hash: catalogo.hash || (publicado && publicado.hash) || '',
          semana: semanaActual()
        }));
      } catch (e) { /* sin guardar */ }
      return cargarMemoriaLocal().then(function () {
        A.aplicarMemoriaMetadatos(estado.fichas, estado.memoria);
        return guardarEstado();
      }).then(function () {
        panelServidor.aplicando = false;
        renderTodo();
        pintarEstadoPanelServidor(
          'Traje tu catálogo guardado en el servidor (' +
          estado.fichas.length.toLocaleString('es-PE') +
          ' fichas). Se ve igual en cualquier dispositivo.');
        // Queda guardado como estado del panel para la próxima.
        return subirEstadoPanelServidor(datos, token, true);
      });
    });
  }
  function subirEstadoPanelServidor(datos, token, forzar) {
    if (panelServidor.sincronizando) {
      panelServidor.pendiente = true;
      return Promise.resolve(false);
    }
    var foto = fotoPanelActual();
    if (!forzar && panelServidor.hashBase &&
        foto.hash === panelServidor.hashBase) {
      pintarEstadoPanelServidor(
        'Guardado en el servidor: este panel se ve igual en ' +
        'cualquier dispositivo (' +
        estado.fichas.length.toLocaleString('es-PE') + ' fichas).');
      return Promise.resolve(true);
    }
    panelServidor.sincronizando = true;
    pintarEstadoPanelServidor(
      'Guardando tu panel en el servidor para cualquier dispositivo…');
    var sesionPanel = 'panel-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 10);
    var refs = foto.partes.map(function (parte, i) {
      var anterior = panelServidor.partes[i];
      if (anterior && anterior.hash === parte.hash &&
          anterior.sesion != null) {
        return {
          sesion: anterior.sesion, parte: anterior.parte,
          hash: parte.hash, cantidad: parte.cantidad
        };
      }
      return {
        sesion: sesionPanel, parte: i,
        hash: parte.hash, cantidad: parte.cantidad,
        _subir: parte.fichas
      };
    });
    // v41: partes cambiadas en paralelo (4 hilos), igual que
    // publicar; antes iban una por una y competían con la subida.
    var porSubir = refs.filter(function (ref) { return ref._subir; });
    var siguienteParte = 0;
    function hiloPanel() {
      if (siguienteParte >= porSubir.length) return Promise.resolve();
      var ref = porSubir[siguienteParte++];
      return pedirFuncionPanel(datos, token, {
        accion: 'panel-estado-parte',
        sesion: sesionPanel, parte: ref.parte,
        totalPartes: refs.length,
        hash: ref.hash, fichas: ref._subir
      }).then(hiloPanel);
    }
    var hilosPanel = [];
    for (var hp = 0; hp < Math.min(4, porSubir.length); hp++) {
      hilosPanel.push(hiloPanel());
    }
    return Promise.all(hilosPanel).then(function () {
      return pedirFuncionPanel(datos, token, {
        accion: 'panel-estado-finalizar',
        baseRevision: panelServidor.revision,
        estado: {
          version: 1,
          actualizado: foto.actualizado,
          cantidad: foto.cantidad,
          hash: foto.hash,
          hashFichas: foto.hashFichas,
          hashPublicado: foto.hashPublicado,
          listas: foto.listas,
          ajustes: foto.ajustes,
          partes: refs.map(function (ref) {
            return {
              sesion: ref.sesion, parte: ref.parte,
              hash: ref.hash, cantidad: ref.cantidad
            };
          })
        }
      });
    }).then(function (r) {
      if (!r || !r.estado || r.estado.hash !== foto.hash) {
        throw crearErrorServicio('verificacion', 'Supabase');
      }
      adoptarMetaPanelServidor(r.estado);
      panelServidor.fallosSync = 0;
      panelServidor.hashFallido = '';
      panelServidor.conflicto = null;
      panelServidor.ultimoError = '';
      var hora = new Date().toLocaleTimeString('es-PE',
        { hour: '2-digit', minute: '2-digit' });
      pintarEstadoPanelServidor(
        'Guardado en el servidor · ' + hora +
        ': ábrelo en cualquier dispositivo y se ve igual.');
      $('estado-guardado').innerHTML = icono('check') +
        '<span>Guardado en el servidor · ' + hora +
        ' · igual en cualquier dispositivo</span>';
      return guardarEstado().then(function () { return true; });
    }).catch(function (error) {
      if (error.codigo === 'conflicto-panel') {
        panelServidor.conflicto = error.respuesta &&
          error.respuesta.estado || true;
        pintarEstadoPanelServidor(
          'Otro dispositivo guardó cambios distintos. ' +
          'No se pisó nada: elige en la sección 5 · Guardado.');
        avisoAutomatico(
          'Otro dispositivo guardó cambios en el panel. ' +
          'No se pisó nada: elige en 5 · Guardado.', 'error');
        return false;
      }
      panelServidor.ultimoError = error.codigo || 'error';
      pintarEstadoPanelServidor(
        error.codigo === 'funcion-vieja'
          ? 'Falta actualizar la función de Supabase a la v41 ' +
            'para guardar el panel en el servidor.'
          : error.codigo === 'sin-sesion'
            ? 'Inicia sesión en la sección 6 para guardar tu ' +
              'panel en el servidor.'
            : 'Guardado en este navegador. No se pudo guardar ' +
              'en el servidor todavía: reintento solo.');
      if (error.codigo !== 'funcion-vieja' &&
          error.codigo !== 'sin-sesion') {
        // v52 anti-atasco: mismo estado fallando = backoff
        // 30 s → 10 min, tope 12; un cambio nuevo reintenta ya.
        if (panelServidor.hashFallido !== foto.hash) {
          panelServidor.hashFallido = foto.hash;
          panelServidor.fallosSync = 0;
        }
        panelServidor.fallosSync++;
        if (panelServidor.fallosSync <= 12) {
          programarSincronizacionPanelServidor(Math.min(
            30000 * Math.pow(2, panelServidor.fallosSync - 1),
            600000));
        } else {
          pintarEstadoPanelServidor(
            'Guardado en este navegador. No se pudo guardar en ' +
            'el servidor tras varios intentos: revisa tu sesión ' +
            'en la sección 6 y toca Guardado otra vez.');
        }
      }
      return false;
    }).then(function (ok) {
      panelServidor.sincronizando = false;
      if (panelServidor.pendiente) {
        panelServidor.pendiente = false;
        programarSincronizacionPanelServidor(800);
      }
      return ok;
    });
  }
  function programarSincronizacionPanelServidor(espera) {
    if (!panelServidor.listo || panelServidor.conflicto) return;
    clearTimeout(panelServidor.temporizador);
    panelServidor.temporizador = setTimeout(function () {
      sincronizarPanelServidor(false);
    }, espera == null ? 2500 : espera);
    if (panelServidor.temporizador &&
        panelServidor.temporizador.unref) {
      panelServidor.temporizador.unref();
    }
  }
  // Al abrir (y al reintentar): decide bajar, subir, sembrar
  // desde lo publicado o avisar conflicto, sin pisar nada.
  function sincronizarPanelServidor(esInicio) {
    var datos = conexionPanelServidor();
    if (!datos) {
      panelServidor.listo = true;
      pintarEstadoPanelServidor(
        'Sin conexión de Supabase: se guarda solo en este navegador.');
      return Promise.resolve(false);
    }
    if (panelServidor.sincronizando) {
      panelServidor.pendiente = true;
      return Promise.resolve(false);
    }
    return tokenPanelServidor(datos).then(function (token) {
      return obtenerMetaPanelServidor(datos, token)
        .then(function (r) {
          var servidor = r.estado || null;
          panelServidor.listo = true;
          if (servidor && !panelServidor.sucio &&
              panelServidor.revision ===
                Number(servidor.revision) &&
              panelServidor.hashBase === servidor.hash) {
            pintarEstadoPanelServidor(
              'Guardado en el servidor: este panel se ve igual ' +
              'en cualquier dispositivo (' +
              estado.fichas.length.toLocaleString('es-PE') +
              ' fichas).');
            return true;
          }
          var foto = fotoPanelActual();
          var ultimo = ultimoPublicado();
          var decision = A.decisionSincronizacionPanel({
            cantidad: estado.fichas.length,
            revision: panelServidor.revision,
            hash: foto.hash,
            hashPublicado: foto.hashPublicado,
            hashBase: panelServidor.hashBase,
            hashPublicadoBase: ultimo && ultimo.hash || '',
            listasGenericas:
              A.listasGenericasServidor(estado.listas),
            borradoPendiente: borradoPendienteVigente(),
            sucio: panelServidor.sucio
          }, servidor, r.publicado || null);
          if (decision.accion === 'descargar' && servidor) {
            pintarEstadoPanelServidor(
              'Trayendo tu panel guardado en el servidor…');
            return descargarEstadoPanelServidor(
              datos, token, servidor);
          }
          if (decision.accion === 'sembrar-publicado') {
            pintarEstadoPanelServidor(
              'Trayendo tu catálogo guardado en el servidor…');
            return sembrarPanelDesdePublicado(
              datos, token, r.publicado);
          }
          if (decision.accion === 'igual' && servidor) {
            adoptarMetaPanelServidor(servidor);
            pintarEstadoPanelServidor(
              'Guardado en el servidor: este panel se ve igual ' +
              'en cualquier dispositivo (' +
              estado.fichas.length.toLocaleString('es-PE') +
              ' fichas).');
            return true;
          }
          if (decision.accion === 'conflicto') {
            panelServidor.conflicto = servidor || true;
            pintarEstadoPanelServidor(
              'Otro dispositivo guardó cambios distintos. ' +
              'No se pisó nada: elige en la sección 5 · Guardado.');
            if (esInicio) {
              avisoAutomatico(
                'Hay cambios del panel en dos dispositivos. ' +
                'Elige cuál queda en 5 · Guardado.', 'error');
            }
            return false;
          }
          if (decision.accion === 'subir') {
            if (servidor && panelServidor.revision !==
                Number(servidor.revision)) {
              // Subir sobre la revisión nueva del servidor solo
              // cuando la decisión ya comprobó que lo local manda
              // (listas de verdad / cambios sin publicar).
              panelServidor.revision = Number(servidor.revision) || 0;
              panelServidor.partes = Array.isArray(servidor.partes)
                ? servidor.partes : panelServidor.partes;
            }
            return subirEstadoPanelServidor(datos, token, false);
          }
          pintarEstadoPanelServidor(
            'Tu panel se guardará solo en el servidor al importar tu lista.');
          return true;
        });
    }).catch(function (error) {
      panelServidor.listo = true;
      panelServidor.ultimoError = error.codigo || 'error';
      pintarEstadoPanelServidor(
        error.codigo === 'funcion-vieja'
          ? 'Falta actualizar la función de Supabase a la v41 ' +
            'para guardar el panel en el servidor.'
          : error.codigo === 'sin-sesion'
            ? 'Inicia sesión en la sección 6 para traer tu ' +
              'panel guardado en el servidor.'
            : 'No se pudo revisar el servidor todavía. ' +
              'Tu panel sigue guardado en este navegador.');
      return false;
    });
  }
  function resolverConflictoPanelServidor(traerServidor) {
    var datos = conexionPanelServidor();
    if (!datos) return Promise.resolve(false);
    return tokenPanelServidor(datos).then(function (token) {
      return obtenerMetaPanelServidor(datos, token)
        .then(function (r) {
          var servidor = r.estado || null;
          panelServidor.conflicto = null;
          pintarEstadoPanelServidor('');
          if (traerServidor && servidor) {
            return descargarEstadoPanelServidor(
              datos, token, servidor);
          }
          if (servidor) {
            panelServidor.revision =
              Number(servidor.revision) || 0;
            panelServidor.partes = Array.isArray(servidor.partes)
              ? servidor.partes : [];
          }
          panelServidor.hashBase = '';
          return subirEstadoPanelServidor(datos, token, true);
        });
    }).catch(function () {
      aviso('aviso-listas',
        'No se pudo resolver todavía. Revisa tu conexión e inténtalo otra vez.',
        'error');
      return false;
    });
  }

  // v32: estado del automático de Supabase. Mientras trabaja, el
  // panel no publica ni arranca su automático local encima: eso
  // chocaba con las tandas del servidor y salía error 500.
  var estadoAutomaticoServidor = null;
  var estadoAutomaticoServidorEn = 0;
  var promesaEstadoAutomaticoServidor = null;
  var ultimaPublicacionOmitidaServidor = false;
  function servidorCompletandoSolo() {
    return A.automaticoServidorTrabajando(estadoAutomaticoServidor);
  }
  function mensajeServidorCompletando() {
    var faltan = estadoAutomaticoServidor
      ? Number(estadoAutomaticoServidor.faltan || 0) : 0;
    return 'Supabase está completando solo' +
      (faltan > 0
        ? ' (faltan ' + faltan.toLocaleString('es-PE') + ' fichas)'
        : '') +
      '. No publico encima para no chocar: puedes cerrar el panel.';
  }
  // v33: barra en tiempo real: % hecho, cuánto falta para la
  // próxima publicación en la app y para terminar todo, con
  // cuenta regresiva de la siguiente tanda (cada 15 min).
  function pintarProgresoAutomaticoServidor() {
    var cajaBarra = $('automatico-progreso-caja');
    if (!cajaBarra) return;
    var p = A.progresoAutomaticoServidor(
      estadoAutomaticoServidor, Date.now());
    if (!p || (!p.total && !p.terminado)) {
      cajaBarra.hidden = true;
      return;
    }
    cajaBarra.hidden = false;
    var relleno = $('automatico-progreso-relleno');
    if (relleno) relleno.style.transform = 'scaleX(' + (p.porcentaje / 100) + ')'; // v42
    var barra = $('automatico-progreso-barra');
    if (barra) barra.setAttribute('aria-valuenow',
      String(Math.round(p.porcentaje)));
    var texto = $('automatico-progreso-texto');
    if (texto) {
      texto.textContent = p.terminado
        ? (cambiosSinPublicar
            ? 'Catálogo anterior completo en tu app · ' +
              'tus cambios del panel aún NO se publicaron.'
            : '100% · Todo completado y publicado en tu app.')
        : p.porcentaje.toLocaleString('es-PE') + '% · ' +
          p.hechas.toLocaleString('es-PE') + ' de ' +
          p.total.toLocaleString('es-PE') + ' fichas · faltan ' +
          p.faltan.toLocaleString('es-PE') + '.';
    }
    var tiempo = $('automatico-progreso-tiempo');
    if (tiempo) {
      if (p.terminado) {
        tiempo.textContent = '';
      } else {
        var siguiente = p.tandaEnCurso
          ? 'Tanda en curso ahora.'
          : (p.segundosSiguienteTanda > 0
              ? 'Siguiente tanda en ' +
                Math.floor(p.segundosSiguienteTanda / 60) + ':' +
                ('0' + (p.segundosSiguienteTanda % 60)).slice(-2) + '.'
              : 'Siguiente tanda en cualquier momento.');
        tiempo.textContent =
          'Próxima publicación en tu app: en aprox. ' +
          A.formatoDuracionAprox(p.minutosParaPublicar) +
          (p.publicaAlTerminar ? ' (al terminar)' : '') +
          ' · Todo listo en aprox. ' +
          A.formatoDuracionAprox(p.minutosRestantes) +
          '. ' + siguiente;
      }
    }
  }
  function registrarEstadoAutomaticoServidor(e) {
    var estaba = servidorCompletandoSolo();
    estadoAutomaticoServidor = e || null;
    estadoAutomaticoServidorEn = Date.now();
    var caja = $('estado-automatico-servidor');
    if (caja) {
      // v56 paso 1: si la copia rápida (CDN) quedó atrasada se
      // dice claro y sin marcas internas; se reintenta sola.
      var mensajeLimpio = e && e.mensaje
        ? String(e.mensaje)
          .replace(/ · cdn-atrasado · cdn-reintentar-despues:\d+/g, '')
          .replace(/ · detenido-sin-bloquear · reintentar-despues:\d+/g, '')
          .replace(/ · fallos-seguidos:\d+/g, '')
          .replace(/ · tanda-actual:\d+/g, '')
          .replace(/ · promover-siguiente:\d+/g, '')
          .replace(/ · memoria-siguiente:\d+/g, '')
          .replace(/ · memoria-publicar:\d+/g, '')
        : '';
      var cdnAtrasado = !!(e && String(e.mensaje || '')
        .includes('cdn-atrasado'));
      caja.textContent = cambiosSinPublicar
        ? 'Tu último cambio del panel no se publicó. ' +
          'Tu app sigue con el catálogo anterior completo.'
        : e
        ? ((mensajeLimpio || (e.pendiente
            ? 'Completando solo, sin el panel: faltan ' +
              Number(e.faltan || 0).toLocaleString('es-PE') + ' fichas.'
            : 'Listo: todo completado y publicado solo, sin el panel.')) +
          (cdnAtrasado
            ? ' La copia rápida para tus amigos quedó atrasada: ' +
              'se reintenta sola en unos minutos, no tienes ' +
              'que hacer nada.'
            : ''))
        : 'Todavía no activado: sigue «Activarlo una sola vez».';
    }
    pintarProgresoAutomaticoServidor();
    if (servidorCompletandoSolo()) {
      // Fuera reintentos y error viejo (el 500): no hay nada que
      // reintentar desde el panel mientras el servidor trabaja.
      limpiarErrorAuto();
      if (secuenciaEnCurso ||
          (trabajoTmdb && trabajoTmdb.automatico)) {
        detenerAutomatico();
      }
      avisoAutomatico(mensajeServidorCompletando(), 'info');
    }
    return estaba;
  }
  function leerEstadoAutomaticoServidor(forzar) {
    if (!forzar && estadoAutomaticoServidorEn &&
        Date.now() - estadoAutomaticoServidorEn < 30000) {
      return Promise.resolve(estadoAutomaticoServidor);
    }
    if (promesaEstadoAutomaticoServidor) {
      return promesaEstadoAutomaticoServidor;
    }
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) return Promise.resolve(null);
    promesaEstadoAutomaticoServidor = fetchConTimeout(valida.url +
      '/rest/v1/completado_estado?id=eq.1&select=' +
      encodeURIComponent(
        'pendiente,faltan,hechas,hechas_promovidas,mensaje,actualizado,en_curso'),
      { headers: cabecerasSupabase(datos) }, 15000, 'Supabase'
    ).then(function (r) {
      if (!r.ok) throw new Error('sin-estado');
      return r.json();
    }).then(function (filas) {
      promesaEstadoAutomaticoServidor = null;
      var e = (filas && filas[0]) || null;
      registrarEstadoAutomaticoServidor(e);
      return e;
    }).catch(function () {
      promesaEstadoAutomaticoServidor = null;
      // Sin tabla/estado (todavía no activado) no se bloquea el
      // panel: sigue como antes.
      if (!estadoAutomaticoServidorEn) {
        registrarEstadoAutomaticoServidor(null);
      }
      return estadoAutomaticoServidor;
    });
    return promesaEstadoAutomaticoServidor;
  }
  function pintarEstadoAutomaticoServidor() {
    return leerEstadoAutomaticoServidor(false).then(function () {
      return servidorCompletandoSolo();
    });
  }
  function sincronizarCompletadoServidor() {
    if (!estado.fichas.length) return Promise.resolve(false);
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) return Promise.resolve(false);
    var ultimo = ultimoPublicado();
    var cambiosLocales = hayCambiosSinPublicar();
    datos.url = valida.url;
    // v63: meta chica vía función (extraer el hash del JSON
    // gigante id=1 daba statement timeout 500).
    return tokenPanelServidor(datos).then(function (token) {
      return obtenerMetaPanelServidor(datos, token);
    }).then(function (r) {
      var fila = r && r.publicado;
      // Sin cambio de hash no se baja nada (cuota).
      if (!fila || !fila.hash || (ultimo && ultimo.hash === fila.hash)) {
        return false;
      }
      return fetchConTimeout(valida.url +
        '/rest/v1/catalogo?id=eq.1&select=' +
        encodeURIComponent('datos'),
        { headers: cabecerasSupabase(datos) }, 120000, 'Supabase'
      ).then(function (r) {
        if (!r.ok) throw new Error('lectura');
        return r.json();
      }).then(function (filas2) {
        var catalogo = filas2 && filas2[0] && filas2[0].datos;
        if (!catalogo || !Array.isArray(catalogo.fichas)) return false;
        var cambiadas = A.fusionarCompletadoServidor(
          estado.fichas, catalogo.fichas);
        if (!cambiosLocales) {
          // Lo local ya era lo publicado: tras fusionar, el
          // panel queda igual que la app y no vuelve a subir
          // las 11 mil fichas.
          try {
            localStorage.setItem(CLAVES.ultimoPublicado, JSON.stringify({
              cantidad: catalogo.fichas.length,
              fecha: catalogo.actualizado,
              hash: A.crearCatalogo(estado.fichas).hash,
              semana: semanaActual()
            }));
          } catch (e) { /* sin guardar */ }
        }
        if (cambiadas) {
          avisoAutomatico('Supabase completó ' +
            cambiadas.toLocaleString('es-PE') +
            ' fichas mientras el panel estaba cerrado. Ya están en tu app.',
            'ok');
        }
        return guardarEstado().then(function () {
          renderTodo();
          return cambiadas > 0;
        });
      });
    }).catch(function () { return false; });
  }

  function conectarEventos() {
    conectarSubtabsYChips();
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
          mostradas = 30;
          renderFichas();
        }, 180);
      });
      $(id).addEventListener('change', function () {
        clearTimeout(temporizadorBuscador);
        mostradas = 30;
        renderFichas();
      });
    });
    $('btn-ver-mas').addEventListener('click', function () {
      mostradas += 30;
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
          var r = ficha._destacadaManual
            ? A.quitarDestacadaManual(estado.fichas, id, anioManual())
            : A.elegirDestacadaManual(estado.fichas, id, anioManual());
          if (r.ok) {
            marcarCambioCatalogo();
            guardarEstado();
            avisoAutomatico(ficha._destacadaManual
              ? '«' + ficha.titulo + '» quedó destacada a mano. ' +
                'Ordénala en la sección 4 y publica.'
              : '«' + ficha.titulo + '» salió de destacadas a mano.', 'ok');
          } else if (r.motivo === 'otro-anio') {
            avisoAutomatico(ficha.anio
              ? 'No se puede: «' + ficha.titulo + '» no es de ' +
                anioManual() + '. Solo destacadas de este año.'
              : 'No se puede: «' + ficha.titulo +
                '» no tiene año. Ponle el año en Corregir.', 'error');
          } else if (r.motivo === 'lleno') {
            avisoAutomatico('Ya tienes 3 ' +
              (ficha.tipo === 'serie' ? 'series' : 'películas') +
              ' elegidas. Quita una en la sección 4.', 'error');
          }
          renderTodo();
        }
      }
    });

    $('btn-guardar-ficha').addEventListener('click', function () {
      guardarFichaEditor();
    });
    // v45: editar portada, logo, fondo, tráiler, título, año,
    // categoría, sinopsis o destacada guarda solo (espera a que
    // deje de escribir) y se sube solo a la app.
    ['editor-titulo', 'editor-anio', 'editor-categoria',
     'editor-portada', 'editor-fondo-destacada',
     'editor-fondo-detalle', 'editor-logo',
     'editor-trailer', 'editor-sinopsis'].forEach(function (id) {
      $(id).addEventListener('input', programarGuardadoCorreccion);
    });
    $('editor-destacada').addEventListener('change',
      programarGuardadoCorreccion);
    $('editor-tipo').addEventListener('change', function () {
      guardarFichaEditor();
    });
    $('btn-cerrar-editor').addEventListener('click', cerrarEditor);
    $('btn-eliminar-ficha').addEventListener('click', function () {
      if (editorId) eliminarFicha(editorId);
    });
    $('editor-portada').addEventListener('input', function () {
      pintarPortadaEditor($('editor-portada').value.trim());
    });
    $('editor-fondo-destacada').addEventListener('input', function () {
      fondoDestacadaSinTextoPendiente = null;
    });
    $('editor-fondo-detalle').addEventListener('input', function () {
      fondoDetalleSinTextoPendiente = null;
    });
    $('editor-contenido').addEventListener('click', function (evento) {
      var ver = evento.target.closest('button[data-ver-imagenes]');
      if (ver) {
        verImagenesDeEstaFicha(ver.getAttribute('data-ver-imagenes'));
        return;
      }
      var siempre = evento.target.closest('button[data-usar-siempre]');
      if (siempre) {
        var uso = siempre.getAttribute('data-usar-siempre');
        if (uso === 'destacada') {
          $('editor-fondo-destacada').value = '';
          fondoDestacadaSinTextoPendiente = null;
        } else {
          $('editor-fondo-detalle').value = '';
          fondoDetalleSinTextoPendiente = null;
        }
        aviso('aviso-editor',
          'Vuelve el fondo de siempre. Guardando y subiendo solo…',
          'info');
        guardarFichaEditor();
      }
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
    $('btn-portadas-tmdb-ficha').addEventListener('click',
      verPortadasDeEstaFicha);
    $('resultados-tmdb').addEventListener('click', function (evento) {
      var botonPortadas = evento.target.closest(
        'button[data-portadas-resultado]');
      if (botonPortadas) {
        verPortadasResultado(parseInt(
          botonPortadas.getAttribute('data-portadas-resultado'), 10));
        return;
      }
      var botonFondos = evento.target.closest(
        'button[data-fondos-resultado]');
      if (botonFondos) {
        var partes = botonFondos.getAttribute(
          'data-fondos-resultado').split('|');
        verPortadasResultado(parseInt(partes[0], 10), partes[1]);
        return;
      }
      var boton = evento.target.closest('button[data-resultado]');
      if (boton) aplicarResultadoManual(parseInt(boton.getAttribute('data-resultado'), 10));
    });
    $('galeria-portadas-tmdb').addEventListener('click', function (evento) {
      if (evento.target.closest('button[data-ver-mas-portadas]')) {
        portadasVisibles += 60;
        pintarGaleriaPortadas();
        return;
      }
      var boton = evento.target.closest('button[data-portada-tmdb]');
      if (boton) {
        elegirPortadaTmdb(parseInt(
          boton.getAttribute('data-portada-tmdb'), 10));
      }
    });
    $('galeria-portadas-tmdb').addEventListener('change', function (evento) {
      if (evento.target.id !== 'filtro-idioma-portadas') return;
      portadasFiltroIdioma = evento.target.value;
      portadasVisibles = 60;
      pintarGaleriaPortadas();
    });

    $('btn-guardar-clave').addEventListener('click', function () {
      var clave = $('clave-tmdb').value.trim();
      if (!clave) {
        aviso('aviso-tmdb', 'Pega primero tu clave API de TMDb.', 'error');
        return;
      }
      $('clave-tmdb').value = '';
      var botonGuardar = $('btn-guardar-clave');
      var botonBorrar = $('btn-borrar-clave');
      botonGuardar.disabled = true;
      botonBorrar.disabled = true;
      aviso('aviso-tmdb',
        'Probando tu clave y guardándola oculta en el servidor…',
        'info');
      pedirAccionClaveTmdb({
        accion: 'tmdb-clave-guardar', clave: clave
      }).then(function (r) {
        clave = '';
        if (!adoptarEstadoClaveTmdb(r)) {
          throw crearErrorServicio('funcion-vieja', 'Supabase');
        }
        var arranco = arrancarTmdbAutomatico();
        aviso('aviso-tmdb',
          arranco
            ? 'Clave guardada oculta en el servidor. Todo se está actualizando solo.'
            : (ultimoMotivoAutoNoArranca === 'servidor'
              ? 'Clave guardada oculta en el servidor. ' +
                mensajeServidorCompletando()
              : 'Clave guardada oculta en el servidor: funciona ' +
                'en cualquier dispositivo y no se muestra.'),
          'ok');
      }).catch(function (error) {
        clave = '';
        aviso('aviso-tmdb',
          error.codigo === 'clave-mala'
            ? 'TMDb rechazó esa clave: no se guardó y la anterior sigue igual.'
            : error.codigo === 'funcion-vieja'
              ? 'Falta actualizar la función de Supabase a la v41 para guardar la clave en el servidor.'
              : A.detalleErrorReal(error, 'Supabase').mensaje,
          'error');
      }).then(function () {
        botonGuardar.disabled = false;
        botonBorrar.disabled = false;
        pintarEstadoClave();
      });
    });
    $('btn-borrar-clave').addEventListener('click', function () {
      if (!window.confirm(
        '¿Borrar tu clave TMDb del servidor?\n' +
        'Dejará de funcionar en todos tus dispositivos hasta ' +
        'que guardes una nueva.')) return;
      var botonGuardar = $('btn-guardar-clave');
      var botonBorrar = $('btn-borrar-clave');
      botonGuardar.disabled = true;
      botonBorrar.disabled = true;
      pedirAccionClaveTmdb({ accion: 'tmdb-clave-borrar' })
        .then(function (r) {
          if (!adoptarEstadoClaveTmdb(r)) {
            throw crearErrorServicio('funcion-vieja', 'Supabase');
          }
          $('clave-tmdb').value = '';
          aviso('aviso-tmdb',
            'Clave borrada del servidor en todos tus dispositivos.',
            'info');
        }).catch(function (error) {
          // Sin servidor no se afirma el borrado: solo se quita
          // la copia local si nunca hubo clave en el servidor.
          if (!claveTmdbServidor.guardada && claveTmdb()) {
            try { localStorage.removeItem(CLAVES.tmdb); } catch (e) {}
            $('clave-tmdb').value = '';
            aviso('aviso-tmdb',
              'Clave borrada de este navegador.', 'info');
          } else {
            aviso('aviso-tmdb',
              'No se pudo borrar del servidor todavía: ' +
              A.detalleErrorReal(error, 'Supabase').mensaje,
              'error');
          }
        }).then(function () {
          botonGuardar.disabled = false;
          botonBorrar.disabled = false;
          pintarEstadoClave();
        });
    });
    $('btn-tmdb-buscar').addEventListener('click', buscarPortadas);
    $('btn-tmdb-logo-trailer').addEventListener('click', buscarLogoTrailer);
    $('btn-tmdb-tendencias').addEventListener('click', function () {
      if (secuenciaEnCurso) {
        aviso('aviso-tmdb', 'El automático está trabajando. Espera a que termine.', 'info');
        return;
      }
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
      panelServidor.sucio = true;
      programarSincronizacionPanelServidor(1200);
      if (encendido) {
        avisoAutomatico('Actualización automática encendida.', 'ok');
        intentarAutoTendenciaAlAbrir();
      } else {
        autoPublicarAlTerminarTmdb = false;
        detenerAutomatico(); // se apaga a mitad: para y no publica
        avisoAutomatico('Automático apagado. Se detuvo lo que estaba haciendo.', 'info');
      }
    });
    $('btn-tmdb-pausa').addEventListener('click', alternarPausaTmdb);
    $('btn-tmdb-pausa-mini').addEventListener('click', alternarPausaTmdb);

    var temporizadorManual = null;
    $('manual-buscar').addEventListener('input', function () {
      clearTimeout(temporizadorManual);
      temporizadorManual = setTimeout(renderManuales, 160);
    });
    $('destacadas-manuales').addEventListener('click', function (evento) {
      var boton = evento.target.closest('button[data-manual-accion]');
      if (boton && !boton.disabled) {
        accionManual(boton.getAttribute('data-manual-accion'),
          boton.getAttribute('data-id'));
      }
    });
    $('btn-publicar-manuales').addEventListener('click', function () {
      aviso('aviso-manual', 'Publicando tu catálogo con tus destacadas…', 'info');
      publicarSupabase({}).then(function (ok) {
        aviso('aviso-manual', ok
          ? 'Listo: publicado. Tus destacadas a mano salen primero en la app.'
          : (ultimaPublicacionOmitidaServidor
            ? mensajeServidorCompletando()
            : 'No se publicó. Revisa el aviso de la sección 6 e inténtalo otra vez.'),
          ok ? 'ok' : (ultimaPublicacionOmitidaServidor ? 'info' : 'error'));
      });
    });

    $('lista-origenes').addEventListener('click', function (evento) {
      var boton = evento.target.closest('button[data-eliminar-lista]');
      if (boton) eliminarLista(boton.getAttribute('data-eliminar-lista'));
    });
    $('btn-borrar-todo').addEventListener('click', borrarTodo);
    $('btn-panel-traer-servidor').addEventListener('click', function () {
      resolverConflictoPanelServidor(true);
    });
    $('btn-panel-guardar-este').addEventListener('click', function () {
      resolverConflictoPanelServidor(false);
    });

    $('btn-descargar').addEventListener('click', descargarCatalogo);
    $('btn-descargar-tendencias').addEventListener('click', descargarTendencias);
    $('btn-iniciar-sesion').addEventListener('click', iniciarSesionSupabase);
    $('auth-requerida').addEventListener('change', function () {
      var activada = $('auth-requerida').checked;
      try {
        if (activada) localStorage.setItem(CLAVES.authRequerida, '1');
        else localStorage.removeItem(CLAVES.authRequerida);
      } catch (e) { /* sin guardar */ }
      pintarEstadoSesion();
      panelServidor.sucio = true;
      programarSincronizacionPanelServidor(1200);
      aviso('aviso-publicar', activada
        ? 'Listo: sin tu sesión ya no se publica desde este navegador.'
        : 'Modo compatible: sin sesión se publica con anon, como antes.',
        'info');
    });
    $('btn-cerrar-sesion').addEventListener('click', cerrarSesionSupabase);
    $('btn-importar-catalogo').addEventListener('click', importarCatalogo);
    $('btn-guardar-supabase').addEventListener('click', guardarDatosSupabase);
    $('btn-publicar').addEventListener('click', function () {
      publicarSupabase(borradoPendienteVigente()
        ? { borradoConfirmado: true } : {});
    });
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
    // Al volver internet, el panel se guarda en el servidor y el
    // reintento pendiente sale ya, sin esperar el temporizador.
    if (panelServidor.listo && !panelServidor.conflicto) {
      sincronizarPanelServidor(false);
    }
    if (!autoTendenciaActiva()) return;
    if (temporizadorReintentoAuto || reintentoAutoVenceEn) {
      ejecutarReintentoAuto(true);
    } else {
      intentarAutoTendenciaAlAbrir();
    }
  });

  // Brave puede pausar temporizadores en segundo plano: al
  // volver a la pestaña, si el reintento ya venció sale ahora.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && estado.fichas.length) {
      guardarEstado(); // todo guardado de una vez al salir
    }
    if (!document.hidden && panelServidor.listo &&
        !panelServidor.conflicto && !importando && !publicando) {
      // Volver a esta pestaña: si otro dispositivo guardó, se
      // refleja aquí igual (solo baja si aquí no se tocó nada).
      sincronizarPanelServidor(false);
    }
    if (!document.hidden && reintentoAutoVenceEn &&
        Date.now() >= reintentoAutoVenceEn) {
      ejecutarReintentoAuto(false);
    }
  });
  window.addEventListener('pagehide', function () {
    if (estado.fichas.length) guardarEstado();
  });
  window.addEventListener('focus', function () {
    if (reintentoAutoVenceEn &&
        Date.now() >= reintentoAutoVenceEn) {
      ejecutarReintentoAuto(false);
    }
  });


  /* v67: "Usando ahora" en tiempo real, SOLO en este panel.
   * Se une al mismo canal de presencia que la app celular,
   * pero NO se registra (no track): el panel no se cuenta.
   * La app manda solo un id aleatorio, sin cuentas ni datos. */
  var presenciaPanelWs = null;
  var presenciaPanelRef = 0;
  var presenciaPanelLatido = null;
  var presenciaPanelReintento = null;
  var presenciaPanelEspera = 5000;
  var presenciaPanelClaves = {};
  var presenciaPanelRefUnion = '';
  function pintarPresenciaPanel() {
    var el = $('presencia-panel');
    if (!el) return;
    var n = Object.keys(presenciaPanelClaves).length;
    el.textContent = 'Usando ahora: ' + n
      + (n === 1 ? ' persona' : ' personas');
  }
  function enviarPresenciaPanel(topic, event, payload, ref) {
    try {
      if (presenciaPanelWs && presenciaPanelWs.readyState === 1) {
        presenciaPanelWs.send(JSON.stringify(
          { topic: topic, event: event, payload: payload || {},
            ref: ref || null }));
      }
    } catch (e) { /* se reintenta solo */ }
  }
  function conectarPresenciaPanel() {
    if (presenciaPanelWs || document.hidden) return;
    var datos = datosSupabase();
    var valida = A.validarConexionSupabase(datos.url, datos.anon);
    if (!valida.ok) return;
    try {
      var base = valida.url.replace(/^https:/, 'wss:')
        .replace(/\/+$/, '');
      var ws = new WebSocket(base
        + '/realtime/v1/websocket?apikey='
        + encodeURIComponent(datos.anon) + '&vsn=1.0.0');
      presenciaPanelWs = ws;
      ws.onopen = function () {
        presenciaPanelEspera = 5000;
        enviarPresenciaPanel('realtime:razer-max-usando-ahora',
          'phx_join', {
            config: { broadcast: { self: false },
              presence: { key: 'panel-observador' },
              private: false },
            access_token: datos.anon
          }, presenciaPanelRefUnion = String(++presenciaPanelRef));
        if (presenciaPanelLatido) {
          clearInterval(presenciaPanelLatido);
        }
        presenciaPanelLatido = setInterval(function () {
          enviarPresenciaPanel('phoenix', 'heartbeat', {},
            String(++presenciaPanelRef));
        }, 30000);
        if (presenciaPanelLatido.unref) {
          presenciaPanelLatido.unref();
        }
      };
      ws.onmessage = function (ev) {
        try {
          var m = JSON.parse(ev.data);
          if (m.event === 'phx_reply'
              && m.ref === presenciaPanelRefUnion) {
            pintarPresenciaPanel();
          } else if (m.event === 'presence_state') {
            presenciaPanelClaves = {};
            Object.keys(m.payload || {}).forEach(function (k) {
              presenciaPanelClaves[k] = true;
            });
            pintarPresenciaPanel();
          } else if (m.event === 'presence_diff') {
            var joins = (m.payload && m.payload.joins) || {};
            var leaves = (m.payload && m.payload.leaves) || {};
            Object.keys(joins).forEach(function (k) {
              presenciaPanelClaves[k] = true;
            });
            Object.keys(leaves).forEach(function (k) {
              delete presenciaPanelClaves[k];
            });
            pintarPresenciaPanel();
          }
        } catch (e) { /* mensaje ajeno: se ignora */ }
      };
      ws.onerror = function () {
        try { ws.close(); } catch (e) { /* nada */ }
      };
      ws.onclose = function () {
        if (presenciaPanelWs === ws) presenciaPanelWs = null;
        if (presenciaPanelLatido) {
          clearInterval(presenciaPanelLatido);
        }
        presenciaPanelLatido = null;
        if (document.hidden) return;
        var espera = presenciaPanelEspera + Math.random() * 3000;
        presenciaPanelEspera = Math.min(
          presenciaPanelEspera * 2, 60000);
        presenciaPanelReintento = setTimeout(
          conectarPresenciaPanel, espera);
        if (presenciaPanelReintento.unref) {
          presenciaPanelReintento.unref();
        }
      };
    } catch (e) { presenciaPanelWs = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) conectarPresenciaPanel();
  });

  /* ---------------- Inicio ---------------- */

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
    conectarPresenciaPanel();
    revisarClaveTmdbServidor();
    pintarInterruptorAuto();
    var vigilanciaServidor = setInterval(function () {
      var estaba = servidorCompletandoSolo();
      leerEstadoAutomaticoServidor(true).then(function () {
        if (!servidorCompletandoSolo() &&
            !secuenciaEnCurso && !trabajoTmdb && !publicando &&
            !importando && borradoPendienteVigente() &&
            Date.now() - borradoPendienteEn > 60000) {
          borradoPendienteEn = Date.now();
          publicarBorradoLista('Borrado pendiente.');
        } else if (estaba && !servidorCompletandoSolo() &&
            !secuenciaEnCurso && !trabajoTmdb && !publicando &&
            !importando) {
          sincronizarCompletadoServidor().then(function () {
            // v45: la corrección que esperaba al servidor se
            // publica sola apenas termina de completar.
            if (correccionPendientePublicar) {
              publicarCorreccionAutomatica();
            } else {
              intentarAutoTendenciaAlAbrir();
            }
          });
        }
      });
    }, 15000);
    if (vigilanciaServidor && vigilanciaServidor.unref) {
      vigilanciaServidor.unref();
    }
    // v33: cuenta regresiva en vivo, sin gastar red: solo
    // repinta la barra con la hora actual cada segundo.
    var relojProgreso = setInterval(function () {
      if (estadoAutomaticoServidor &&
          estadoAutomaticoServidor.pendiente) {
        pintarProgresoAutomaticoServidor();
      }
    }, 1000);
    if (relojProgreso && relojProgreso.unref) relojProgreso.unref();
    // v38: cada minuto se revisa si otro dispositivo guardó el
    // panel (meta chica; solo baja si cambió y aquí no se tocó).
    var vigilanciaPanel = setInterval(function () {
      if (panelServidor.listo && !panelServidor.conflicto &&
          !panelServidor.sincronizando && !importando &&
          !publicando && !secuenciaEnCurso && !trabajoTmdb) {
        sincronizarPanelServidor(false);
      }
    }, 60000);
    if (vigilanciaPanel && vigilanciaPanel.unref) {
      vigilanciaPanel.unref();
    }
    pintarEstadoSesion();
    mostrarDatosApp();

    // v38: meta de la última foto guardada en el servidor.
    try {
      var metaGuardada = JSON.parse(
        localStorage.getItem(CLAVES.panelServidor) || 'null');
      if (metaGuardada && metaGuardada.revision) {
        panelServidor.revision = Number(metaGuardada.revision) || 0;
        panelServidor.hash = metaGuardada.hash || '';
        panelServidor.hashBase = metaGuardada.hashBase ||
          metaGuardada.hash || '';
        panelServidor.partes = Array.isArray(metaGuardada.partes)
          ? metaGuardada.partes : [];
        panelServidor.actualizado = metaGuardada.actualizado || '';
      }
    } catch (e) { /* sin meta local: se decide por hash publicado */ }

    function despuesDeCargarLocal() {
      renderTodo();
      // Primero el panel guardado en el servidor (igual en
      // cualquier dispositivo); después el automático.
      return revisarClaveTmdbServidor().then(function () {
        return sincronizarPanelServidor(true);
      }).then(function () {
        return leerEstadoAutomaticoServidor(true);
      }).then(function () {
        if (servidorCompletandoSolo()) return null;
        return sincronizarCompletadoServidor().then(function () {
          intentarAutoTendenciaAlAbrir();
        });
      });
    }

    cargarMemoriaLocal();
    idbLeer().then(function (guardado) {
      if (guardado && Array.isArray(guardado.fichas)) {
        if (guardado.panelServidor &&
            guardado.panelServidor.revision) {
          panelServidor.revision =
            Number(guardado.panelServidor.revision) || 0;
          panelServidor.hash = guardado.panelServidor.hash || '';
          panelServidor.hashBase =
            guardado.panelServidor.hashBase ||
            guardado.panelServidor.hash || '';
          panelServidor.partes =
            Array.isArray(guardado.panelServidor.partes)
              ? guardado.panelServidor.partes : [];
          panelServidor.actualizado =
            guardado.panelServidor.actualizado || '';
        }
        var antes = guardado.fichas.length + '|' + guardado.fichas.map(function (f) {
          return f.tipo + ':' + f.titulo;
        }).join(',');
        estado.fichas = A.fusionarFichas(guardado.fichas, []);
        estado.fichas.forEach(function (f) {
          if (f.tmdb_id && A.esImagenTMDb(f.portada)) {
            f._tmdbRevisado = true;
            if (!f._completarRevisadoEn) f._completarRevisadoEn = Date.now();
            f._tmdbCompletoRevisado = true;
          }
          if (f._sinCoincidencia) f._tmdbRevisado = true;
        });
        estado.listas = Array.isArray(guardado.listas) ? guardado.listas : [];
        reconstruirIndice();
        // v37: lo guardado hereda la memoria permanente y la
        // memoria se siembra con lo ya completado.
        cargarMemoriaLocal().then(function () {
          var heredadas = A.aplicarMemoriaMetadatos(
            estado.fichas, estado.memoria);
          if (heredadas || memoriaSucia) {
            guardarEstado().then(function () { renderTodo(); });
          }
        });
        var despues = estado.fichas.length + '|' + estado.fichas.map(function (f) {
          return f.tipo + ':' + f.titulo;
        }).join(',');
        if (antes !== despues) guardarEstado();
        $('estado-guardado').innerHTML = icono('check') + '<span>' + (estado.fichas.length
          ? 'Se recuperó tu catálogo guardado (' +
            estado.fichas.length + ' fichas).'
          : 'Tu trabajo se guarda solo en el servidor.') + '</span>';
      }
      return despuesDeCargarLocal();
    }).catch(function () {
      $('estado-guardado').innerHTML = icono('alerta') +
        '<span>Este navegador no guarda el trabajo. Tu panel se trae del servidor.</span>';
      return despuesDeCargarLocal();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();
