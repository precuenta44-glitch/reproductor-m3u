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
    cacheTmdb: 'panel-m3u.cache-tmdb'
  };

  function $(id) { return document.getElementById(id); }

  function esc(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function aviso(id, mensaje, tipo) {
    var caja = $(id);
    caja.textContent = mensaje || '';
    caja.className = 'aviso' + (mensaje ? ' ' + (tipo || 'info') : '');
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
        $('estado-guardado').textContent =
          '💾 Tu trabajo está guardado en este navegador (último guardado ' + hora + '). Puedes cerrar y volver.';
        return true;
      }).catch(function (error) {
        var sinEspacio = error && (error.name === 'QuotaExceededError' ||
          /quota|espacio/i.test(String(error.message || '')));
        $('estado-guardado').textContent = sinEspacio
          ? '⚠️ El navegador se quedó sin espacio para guardar tu catálogo aquí. Tu catálogo sigue en pantalla: publícalo en la sección 6 o descarga el catalogo.json como respaldo.'
          : '⚠️ No se pudo guardar en este navegador. Tu catálogo sigue en pantalla: publícalo en la sección 6 o descarga el catalogo.json como respaldo.';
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

  /* ---------------- Resumen y lista de fichas ---------------- */

  function renderResumen() {
    var r = A.resumen(estado.fichas);
    $('resumen-general').innerHTML =
      '<span class="dato">🎞️ ' + r.peliculas + ' películas</span>' +
      '<span class="dato">📺 ' + r.series + ' series</span>' +
      '<span class="dato">▶️ ' + r.versiones + ' versiones</span>' +
      '<span class="dato">🖼️ ' + r.sinPortada + ' sin portada</span>' +
      '<span class="dato">🏷️ ' + r.conLogo + ' con logo · ' + r.sinLogo + ' sin logo</span>' +
      '<span class="dato">🎬 ' + r.conTrailer + ' con tráiler · ' + r.sinTrailer + ' sin tráiler</span>';

    var tarjetas = [
      [r.peliculas, 'Películas únicas'],
      [r.series, 'Series'],
      [r.episodios, 'Episodios'],
      [r.versiones, 'Versiones en total'],
      [r.agrupadas, 'Versiones repetidas agrupadas'],
      [r.sinPortada, 'Sin portada'],
      [r.conLogo, 'Con logo del título'],
      [r.sinLogo, 'Sin logo'],
      [r.conTrailer, 'Con tráiler'],
      [r.sinTrailer, 'Sin tráiler'],
      [r.sinCoincidencia, 'Sin coincidencia TMDb'],
      [r.destacadas, 'Destacadas ★']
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

    $('lista-fichas').innerHTML = visibles.map(function (f) {
      var portada = f.portada
        ? '<img class="portada" src="' + esc(f.portada) + '" alt="" loading="lazy" onerror="this.outerHTML=\'<div class=&quot;sin-portada&quot;>Portada no cargó</div>\'">'
        : '<div class="sin-portada">Sin portada</div>';
      var insignias =
        '<span class="insignia">' + (f.tipo === 'serie' ? '📺 Serie' : '🎞️ Película') + '</span>' +
        (f.destacada ? '<span class="insignia destacada">★ Destacada</span>' : '') +
        (f.tmdb_id ? '<span class="insignia ok">TMDb ✓</span>' : '') +
        (f._sinCoincidencia ? '<span class="insignia alerta">Sin coincidencia</span>' : '') +
        (!f.portada ? '<span class="insignia alerta">Sin portada</span>' : '') +
        (f.logo ? '<span class="insignia ok">Logo ✓</span>'
          : '<span class="insignia alerta">Sin logo</span>') +
        (f.trailer ? '<span class="insignia ok">Tráiler ✓</span>'
          : '<span class="insignia alerta">Sin tráiler</span>');
      return '<article class="ficha">' + portada +
        '<div class="datos">' +
          '<p class="titulo">' + esc(f.titulo) + (f.anio ? ' (' + f.anio + ')' : '') + '</p>' +
          '<p class="meta">' + esc(f.categoria || '') + ' · ' + detalleFicha(f) + '</p>' +
          '<div class="insignias">' + insignias + '</div>' +
          '<div class="acciones">' +
            '<button type="button" class="boton chico" data-accion="corregir" data-id="' + esc(f.id) + '">Corregir</button>' +
            '<button type="button" class="boton chico" data-accion="destacar" data-id="' + esc(f.id) + '">' +
              (f.destacada ? 'Quitar ★' : 'Destacar ★') + '</button>' +
            '<button type="button" class="boton chico peligro" data-accion="eliminar" data-id="' + esc(f.id) + '">Eliminar</button>' +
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
      if (fase === 'leyendo') pintarProgresoImportar('📖 Leyendo tu lista…', hechas, total);
      else if (fase === 'agrupando') pintarProgresoImportar('🎞️ Agrupando películas y versiones…', hechas, total);
      else if (fase === 'ordenando') pintarProgresoImportar('🔤 Ordenando el catálogo…', 1, 1);
      else if (fase === 'fusionando') pintarProgresoImportar('🧩 Sumando a tu catálogo…', hechas, total);
    }

    return Promise.resolve().then(function () {
      if (A.pareceBinario(texto)) {
        aviso('aviso-importar',
          'Ese archivo no se puede leer como lista: parece binario o encriptado. ' +
          'Sube el archivo .m3u/.m3u8/.m3u8.cac tal cual te lo dieron, o pega el link de la lista en la Forma A.', 'error');
        return false;
      }
      if (A.esManifiestoHLS(texto)) {
        aviso('aviso-importar',
          'Eso que subiste es el manifiesto de UNA sola película partida en pedacitos (.ts), no una lista de películas. ' +
          'Sube la lista completa (la que trae líneas #EXTINF con los títulos), o pega su link en la Forma A.', 'error');
        return false;
      }
      pintarProgresoImportar('📖 Leyendo tu lista…', 0, 1);
      return A.parsearM3UEnTandas(texto, progreso).then(function (leidas) {
        entradas = leidas;
        texto = null; // soltar el texto gigante cuanto antes
        if (!entradas.length) {
          aviso('aviso-importar',
            'No encontré ninguna película o serie en eso. Revisa que sea el contenido de la lista ' +
            '(debe traer líneas #EXTINF y links). Si el link abre una página web en vez de la lista, ' +
            'sube el archivo o pega el texto de la lista.', 'error');
          return false;
        }
        var origen = 'lista-' + Date.now().toString(36) + '-' +
          Math.random().toString(36).slice(2, 7);
        pintarProgresoImportar('🎞️ Agrupando películas y versiones…', 0, entradas.length);
        return A.agruparEnTandas(entradas, { origen: origen }, progreso)
          .then(function (agrupadas) {
            nuevas = agrupadas;
            resumenNuevas = A.resumen(nuevas);
            pintarProgresoImportar('🧩 Sumando a tu catálogo…', 0, nuevas.length);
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
            pintarProgresoImportar('💾 Guardando tu catálogo en este navegador…', 1, 1);
            return guardarEstado();
          })
          .then(function (guardado) {
            var total = A.resumen(estado.fichas);
            aviso('aviso-importar',
              '✅ Lista importada: ' + entradas.length.toLocaleString('es-PE') + ' entradas.\n' +
              'Quedaron en ' + resumenNuevas.peliculas.toLocaleString('es-PE') + ' películas únicas y ' +
              resumenNuevas.series.toLocaleString('es-PE') + ' series, con ' +
              resumenNuevas.agrupadas.toLocaleString('es-PE') + ' versiones repetidas agrupadas adentro.\n' +
              'Catálogo total ahora: ' + total.peliculas.toLocaleString('es-PE') + ' películas, ' +
              total.series.toLocaleString('es-PE') + ' series, ' +
              total.versiones.toLocaleString('es-PE') + ' versiones y ' +
              total.sinPortada.toLocaleString('es-PE') + ' sin portada.\n' +
              (guardado
                ? 'Sigue con la sección 4 para buscar las portadas.'
                : '⚠️ Ojo: no se pudo guardar en este navegador (arriba te dice por qué). ' +
                  'Tu catálogo está en pantalla: publícalo en la sección 6 o descarga el catalogo.json antes de cerrar.'),
              guardado ? 'ok' : 'error');
            return true;
          });
      });
    }).catch(function (error) {
      if (window.console) console.error('Error importando la lista:', error);
      aviso('aviso-importar',
        '❌ Algo falló importando tu lista y no se terminó de importar. ' +
        'Tu catálogo anterior sigue como estaba. Inténtalo otra vez; ' +
        'si vuelve a pasar, mándame una captura de este aviso.', 'error');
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
    pintarProgresoImportar('⬇️ Descargando tu lista…', 0, 1);

    fetch(link).then(function (respuesta) {
      if (!respuesta.ok) throw new Error('HTTP ' + respuesta.status);
      return respuesta.text();
    }).then(function (texto) {
      if (!A.pareceListaM3U(texto)) {
        ocultarProgresoImportar();
        aviso('aviso-importar',
          'Ese link no devolvió una lista M3U (parece una página web). ' +
          'Abre el link, descarga el archivo de la lista y súbelo en la Forma B, ' +
          'o pega su texto en la Forma C.', 'error');
        return null;
      }
      return procesarTextoLista(texto, 'Lista de ' + (A.hostnameDe(link) || 'link'));
    }).catch(function () {
      ocultarProgresoImportar();
      aviso('aviso-importar',
        'No pude descargar la lista desde ese link. Muchos servidores bloquean la descarga ' +
        'desde el navegador (CORS) o el link es http y el panel está en https.\n' +
        'No pasa nada: descarga el archivo de tu lista y súbelo en la Forma B, ' +
        'o pega su texto en la Forma C.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Importar desde el link';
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
    pintarProgresoImportar('📖 Leyendo tu archivo…', 0, 1);
    leerArchivo(archivo).then(function (texto) {
      return procesarTextoLista(texto, nombreLimpio(archivo.name));
    }).catch(function () {
      ocultarProgresoImportar();
      aviso('aviso-importar', 'No pude leer ese archivo. Intenta de nuevo o pega el texto en la Forma C.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Importar el archivo';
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
    $('editor-logo').value = ficha.logo || '';
    $('editor-trailer').value = ficha.trailer || '';
    $('editor-sinopsis').value = ficha.sinopsis || '';
    $('editor-destacada').checked = !!ficha.destacada;
    $('resultados-tmdb').innerHTML = '';
    aviso('aviso-editor', '');
    pintarPortadaEditor(ficha.portada);
    pintarLogoEditor(ficha.logo);
    renderVersionesEditor(ficha);
    $('seccion-corregir').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
        $('editor-sin-portada').textContent = 'La portada no cargó (revisa el link)';
      };
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      $('editor-sin-portada').hidden = false;
      $('editor-sin-portada').textContent = 'Sin portada todavía';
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
        $('editor-sin-logo').textContent = 'El logo no cargó (revisa el link). En la app sale el nombre en texto.';
      };
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      $('editor-sin-logo').hidden = false;
      $('editor-sin-logo').textContent = 'Sin logo del título: en la app sale el nombre en texto.';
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
    ficha.portada = $('editor-portada').value.trim();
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
    ficha.destacada = $('editor-destacada').checked;

    guardarEstado();
    renderTodo();
    pintarPortadaEditor(ficha.portada);
    pintarLogoEditor(ficha.logo);
    renderVersionesEditor(ficha);
    aviso('aviso-editor', '✅ Cambios guardados.', 'ok');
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
      ? '🔑 Clave guardada en este navegador. Ya puedes buscar portadas.'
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
    }).then(function (respuesta) {
      if (respuesta.status === 401) {
        var e401 = new Error('clave-mala'); e401.codigo = 'clave-mala'; throw e401;
      }
      if (respuesta.status === 429) {
        var e429 = new Error('limite'); e429.codigo = 'limite'; throw e429;
      }
      if (!respuesta.ok) throw new Error('TMDb respondió ' + respuesta.status);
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

  // Detalle con videos e imágenes: de ahí salen el logo del título
  // (es > en > sin idioma) y el tráiler de YouTube.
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
    ['tmdb_id', 'titulo', 'anio', 'portada', 'fondo', 'sinopsis'].forEach(function (campo) {
      if (detalle[campo]) datos[campo] = detalle[campo];
    });
    if (detalle.generos && detalle.generos.length) datos.generos = detalle.generos;
    // Logo y tráiler: el detalle manda, incluso si viene vacío
    // (significa que TMDb no tiene y queda el título en texto).
    datos.logo = detalle.logo || '';
    datos.trailer = detalle.trailer || '';
    return datos;
  }

  // Si los datos vienen de una caché vieja sin logo/tráiler, se completa
  // con el detalle. Si ya traen los campos (aunque vacíos), no se repite.
  function enriquecerDatosTmdb(ficha, datos) {
    if (!datos || !datos.tmdb_id) return Promise.resolve(datos);
    if (datos.logo !== undefined && datos.trailer !== undefined) {
      return Promise.resolve(datos);
    }
    return pedirDetalleTmdb(ficha.tipo, datos.tmdb_id).then(function (detalle) {
      return fusionarDatosTmdb(datos, detalle);
    });
  }

  function aplicarLogoTrailer(ficha, datos) {
    if (!datos) return;
    if (!ficha._logoManual) {
      if (datos.logo || !ficha.logo) ficha.logo = datos.logo || '';
      ficha._sinLogoTmdb = !ficha.logo;
    }
    if (!ficha._trailerManual) {
      if (datos.trailer || !ficha.trailer) ficha.trailer = datos.trailer || '';
      ficha._sinTrailerTmdb = !ficha.trailer;
    }
  }

  function aplicarDatosTmdb(ficha, datos) {
    if (!datos) {
      ficha._sinCoincidencia = true;
      return false;
    }
    ficha.tmdb_id = datos.tmdb_id;
    if (datos.portada) ficha.portada = datos.portada;
    if (datos.fondo) ficha.fondo = datos.fondo;
    aplicarLogoTrailer(ficha, datos);
    if (datos.sinopsis) ficha.sinopsis = datos.sinopsis;
    if (datos.generos && datos.generos.length) ficha.generos = datos.generos;
    if (!ficha.anio && datos.anio) ficha.anio = datos.anio;
    ficha._sinCoincidencia = false;
    return true;
  }

  var trabajoTmdb = null; // { cola, indice, pausado, encontradas, sinCoincidencia, errores }

  function pintarProgresoTmdb(textoExtra) {
    if (!trabajoTmdb) return;
    var total = trabajoTmdb.cola.length;
    var hechas = trabajoTmdb.indice;
    var porcentaje = total ? Math.round((hechas / total) * 100) : 100;
    $('tmdb-progreso-caja').hidden = false;
    $('tmdb-progreso-relleno').style.width = porcentaje + '%';
    $('tmdb-progreso-texto').textContent =
      hechas + ' de ' + total + ' fichas (' + porcentaje + '%) · ' +
      (trabajoTmdb.modo === 'logo-trailer'
        ? trabajoTmdb.encontradas + ' revisadas'
        : trabajoTmdb.encontradas + ' con portada · ' +
          trabajoTmdb.sinCoincidencia + ' sin coincidencia') +
      ' · ' + trabajoTmdb.conLogo + ' con logo · ' +
      trabajoTmdb.conTrailer + ' con tráiler · ' +
      trabajoTmdb.errores + ' con error' +
      (trabajoTmdb.pausado ? ' · ⏸️ PAUSADO' : '') +
      (textoExtra ? ' · ' + textoExtra : '');
  }

  function botonesTmdbTrabajando(modo) {
    $('btn-tmdb-buscar').disabled = true;
    $('btn-tmdb-logo-trailer').disabled = true;
    $('btn-tmdb-buscar').textContent = modo === 'portadas'
      ? 'Buscando portadas, logos y tráilers…' : 'Buscar portadas';
    $('btn-tmdb-logo-trailer').textContent = modo === 'logo-trailer'
      ? 'Buscando logo y tráiler…' : 'Buscar logo y tráiler que faltan';
    $('btn-tmdb-pausa').hidden = false;
    $('btn-tmdb-pausa').textContent = 'Pausar';
  }

  function botonesTmdbLibres() {
    $('btn-tmdb-buscar').disabled = false;
    $('btn-tmdb-logo-trailer').disabled = false;
    $('btn-tmdb-buscar').textContent = 'Buscar portadas';
    $('btn-tmdb-logo-trailer').textContent = 'Buscar logo y tráiler que faltan';
    $('btn-tmdb-pausa').hidden = true;
  }

  function reanudarTmdbSiPausado() {
    if (!trabajoTmdb) return false;
    if (trabajoTmdb.pausado) {
      trabajoTmdb.pausado = false;
      trabajoTmdb.yaGuardoPausa = false;
      botonesTmdbTrabajando(trabajoTmdb.modo);
      pintarProgresoTmdb('seguimos…');
    }
    return true;
  }

  function buscarPortadas() {
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('portadas');
  }

  function buscarLogoTrailer() {
    if (reanudarTmdbSiPausado()) return;
    iniciarTrabajoTmdb('logo-trailer');
  }

  function iniciarTrabajoTmdb(modo) {
    if (!claveTmdb()) {
      aviso('aviso-tmdb', 'Primero pega tu clave API de TMDb y toca «Guardar clave en este navegador».', 'error');
      $('clave-tmdb').focus();
      return;
    }
    var reintentar = $('tmdb-reintentar').checked;
    var cola;
    if (modo === 'logo-trailer') {
      // Solo completar logo/tráiler de fichas que ya tienen TMDb,
      // sin rehacer portadas ni pisar links puestos a mano.
      cola = estado.fichas.filter(function (f) {
        return f.tmdb_id && (
          (!f.logo && (reintentar || !f._sinLogoTmdb)) ||
          (!f.trailer && (reintentar || !f._sinTrailerTmdb)));
      });
      if (!cola.length) {
        var r = A.resumen(estado.fichas);
        aviso('aviso-tmdb',
          estado.fichas.length
            ? 'No queda logo ni tráiler por buscar. En tu catálogo hay ' +
              r.conLogo + ' con logo, ' + r.sinLogo + ' sin logo, ' +
              r.conTrailer + ' con tráiler y ' + r.sinTrailer + ' sin tráiler. ' +
              'Las que TMDb no tiene quedan con el nombre en texto; puedes pegar ' +
              'sus links a mano en la sección 3' +
              (reintentar ? '.' : ', o marca la casilla de reintentar para volver a preguntar a TMDb.')
            : 'Todavía no hay fichas. Importa tu lista en la sección 1.', 'info');
        return;
      }
    } else {
      cola = estado.fichas.filter(function (f) {
        return !f.tmdb_id && (reintentar || !f._sinCoincidencia);
      });
      if (!cola.length) {
        aviso('aviso-tmdb',
          estado.fichas.length
            ? 'No queda ninguna ficha por buscar: todas tienen datos de TMDb' +
              (reintentar ? '.' : ' o están marcadas sin coincidencia (marca la casilla para reintentarlas).') +
              ' Si te faltan logos o tráilers, toca «Buscar logo y tráiler que faltan».'
            : 'Todavía no hay fichas. Importa tu lista en la sección 1.', 'info');
        return;
      }
    }

    trabajoTmdb = {
      modo: modo, cola: cola, indice: 0, pausado: false,
      encontradas: 0, sinCoincidencia: 0, errores: 0,
      conLogo: 0, conTrailer: 0, sinLogo: 0, sinTrailer: 0
    };
    botonesTmdbTrabajando(modo);
    aviso('aviso-tmdb', '');
    pintarProgresoTmdb('empezando…');

    var cache = leerCacheTmdb();

    function terminar(mensaje, tipo) {
      guardarCacheTmdb(cache);
      guardarEstado();
      renderTodo();
      aviso('aviso-tmdb', mensaje, tipo);
      trabajoTmdb = null;
      botonesTmdbLibres();
    }

    function contarLogoTrailer(ficha) {
      if (ficha.logo) trabajoTmdb.conLogo++; else trabajoTmdb.sinLogo++;
      if (ficha.trailer) trabajoTmdb.conTrailer++; else trabajoTmdb.sinTrailer++;
    }

    function guardarCadaTanto() {
      if (trabajoTmdb.indice % 50 === 0) {
        guardarCacheTmdb(cache);
        guardarEstado();
        renderTodo();
      }
    }

    function manejarError(error) {
      if (error.codigo === 'clave-mala') {
        terminar('❌ TMDb rechazó la clave. Revisa que la pegaste completa, sin espacios, y vuelve a guardarla.', 'error');
        return;
      }
      if (error.codigo === 'limite') {
        pintarProgresoTmdb('TMDb pidió esperar un poco, seguimos en 5 segundos…');
        return dormir(5000).then(paso); // reintenta la misma ficha
      }
      trabajoTmdb.errores++;
      trabajoTmdb.indice++;
      pintarProgresoTmdb();
      return dormir(260).then(paso);
    }

    function paso() {
      if (!trabajoTmdb) return;
      if (trabajoTmdb.pausado) {
        if (!trabajoTmdb.yaGuardoPausa) {
          trabajoTmdb.yaGuardoPausa = true;
          guardarCacheTmdb(cache);
          guardarEstado();
          renderTodo();
          pintarProgresoTmdb();
        }
        setTimeout(paso, 400);
        return;
      }
      if (trabajoTmdb.indice >= trabajoTmdb.cola.length) {
        var t = trabajoTmdb;
        var total = A.resumen(estado.fichas);
        pintarProgresoTmdb('terminado');
        terminar(
          (t.modo === 'logo-trailer'
            ? '✅ Logo y tráiler revisados en ' + t.encontradas + ' fichas. '
            : '✅ Búsqueda terminada: ' + t.encontradas +
              ' fichas con portada, logo y tráiler de TMDb, ' +
              t.sinCoincidencia + ' sin coincidencia (corrige esas a mano en la sección 3). ') +
          'En esta búsqueda: ' + t.conLogo + ' con logo, ' + t.sinLogo + ' sin logo, ' +
          t.conTrailer + ' con tráiler y ' + t.sinTrailer + ' sin tráiler. ' +
          'Catálogo total: ' + total.conLogo + ' con logo · ' + total.sinLogo +
          ' sin logo · ' + total.conTrailer + ' con tráiler · ' + total.sinTrailer +
          ' sin tráiler.' +
          (t.sinLogo || t.sinTrailer
            ? ' Las que TMDb no tiene quedan con el nombre en texto; puedes pegar sus links a mano en la sección 3.'
            : '') +
          (t.errores ? ' Hubo ' + t.errores + ' con error (puedes volver a tocar el botón).' : '') +
          ' Ahora publica en la sección 6 para que tu app lo vea.',
          'ok');
        return;
      }

      var ficha = trabajoTmdb.cola[trabajoTmdb.indice];
      if (!buscarFicha(ficha.id)) { // la eliminaron mientras buscaba
        trabajoTmdb.indice++;
        paso();
        return;
      }
      pintarProgresoTmdb('buscando «' + ficha.titulo + '»');

      if (trabajoTmdb.modo === 'logo-trailer') {
        pedirDetalleTmdb(ficha.tipo, ficha.tmdb_id).then(function (datos) {
          aplicarLogoTrailer(ficha, datos);
          trabajoTmdb.encontradas++;
          contarLogoTrailer(ficha);
          // Actualizar también la caché para no repetir este pedido.
          var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
          if (cache[claveCache]) cache[claveCache] = fusionarDatosTmdb(cache[claveCache], datos);
          trabajoTmdb.indice++;
          guardarCadaTanto();
          pintarProgresoTmdb();
          return dormir(260).then(paso);
        }).catch(manejarError);
        return;
      }

      var claveCache = A.claveCacheTMDb(ficha.tipo, ficha.titulo, ficha.anio);
      var enCache = Object.prototype.hasOwnProperty.call(cache, claveCache);
      if (enCache && (!cache[claveCache] ||
          (cache[claveCache].logo !== undefined &&
           cache[claveCache].trailer !== undefined))) {
        // Ya se buscó antes, con logo y tráiler: sin gastar pedidos.
        if (aplicarDatosTmdb(ficha, cache[claveCache])) {
          trabajoTmdb.encontradas++;
          contarLogoTrailer(ficha);
        } else {
          trabajoTmdb.sinCoincidencia++;
        }
        trabajoTmdb.indice++;
        if (trabajoTmdb.indice % 200 === 0) { guardarEstado(); renderTodo(); }
        // De a 200 para no recursar miles de veces con todo en caché.
        if (trabajoTmdb.indice % 200 === 0) setTimeout(paso, 0);
        else paso();
        return;
      }

      var promesaDatos = enCache
        ? enriquecerDatosTmdb(ficha, cache[claveCache])
        : pedirResultadosTmdb(ficha).then(function (resultados) {
            var elegido = A.elegirMejorTMDb(resultados, ficha.titulo, ficha.anio);
            var datos = elegido ? A.datosDesdeTMDb(elegido) : null;
            // El resultado de búsqueda no trae logo/tráiler: se pide el
            // detalle con videos,images antes de guardar en caché.
            return datos
              ? pedirDetalleTmdb(ficha.tipo, datos.tmdb_id).then(function (detalle) {
                  return fusionarDatosTmdb(datos, detalle);
                })
              : null;
          });

      promesaDatos.then(function (datos) {
        cache[claveCache] = datos;
        if (aplicarDatosTmdb(ficha, datos)) {
          trabajoTmdb.encontradas++;
          contarLogoTrailer(ficha);
        } else {
          trabajoTmdb.sinCoincidencia++;
        }
        trabajoTmdb.indice++;
        guardarCadaTanto();
        pintarProgresoTmdb();
        // Pausa corta entre pedidos para respetar el límite de TMDb.
        return dormir(260).then(paso);
      }).catch(manejarError);
    }

    paso();
  }

  function buscarTmdbManual() {
    var ficha = buscarFicha(editorId);
    if (!ficha) return;
    if (!claveTmdb()) {
      aviso('aviso-editor', 'Primero guarda tu clave TMDb en la sección 4.', 'error');
      $('seccion-tmdb').scrollIntoView({ behavior: 'smooth' });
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
      aviso('aviso-editor', 'Toca el resultado correcto para aplicar su portada, logo, tráiler y datos.', 'info');
    }).catch(function (error) {
      aviso('aviso-editor',
        error.codigo === 'clave-mala'
          ? '❌ TMDb rechazó la clave. Revisa la clave en la sección 4.'
          : 'No pude buscar en TMDb (revisa tu internet) e intenta de nuevo.', 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Buscar en TMDb';
    });
  }

  function aplicarResultadoManual(indice) {
    var ficha = buscarFicha(editorId);
    var resultado = resultadosManuales[indice];
    if (!ficha || !resultado) return;
    var datos = A.datosDesdeTMDb(resultado);
    aviso('aviso-editor', 'Buscando también el logo del título y el tráiler…', 'info');
    pedirDetalleTmdb($('editor-tipo').value, datos.tmdb_id).then(function (detalle) {
      return fusionarDatosTmdb(datos, detalle);
    }).catch(function (error) {
      if (error.codigo === 'clave-mala' || error.codigo === 'limite') throw error;
      // Si el detalle falla, igual se aplica la portada encontrada.
      datos.logo = '';
      datos.trailer = '';
      return datos;
    }).then(function (datosCompletos) {
      aplicarDatosTmdb(ficha, datosCompletos);
      // Reflejar en el editor sin pisar el título que Erick escribió.
      $('editor-portada').value = ficha.portada || '';
      $('editor-logo').value = ficha.logo || '';
      $('editor-trailer').value = ficha.trailer || '';
      $('editor-sinopsis').value = ficha.sinopsis || '';
      if (ficha.anio) $('editor-anio').value = ficha.anio;
      pintarPortadaEditor(ficha.portada);
      pintarLogoEditor(ficha.logo);
      guardarEstado();
      renderTodo();
      aviso('aviso-editor',
        '✅ Portada y datos de TMDb aplicados a «' + ficha.titulo + '»: ' +
        (ficha.logo ? 'con logo del título' : 'sin logo en TMDb (sale el nombre en texto)') +
        ' y ' +
        (ficha.trailer ? 'con tráiler.' : 'sin tráiler en TMDb.') +
        ' Si quieres, pega los links a mano arriba, ajusta el título y toca Guardar cambios.', 'ok');
    }).catch(function (error) {
      aviso('aviso-editor',
        error.codigo === 'clave-mala'
          ? '❌ TMDb rechazó la clave. Revisa la clave en la sección 4.'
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
    aviso('aviso-listas', '✅ Lista «' + lista.nombre + '» eliminada.', 'ok');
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
    var blob = new Blob([JSON.stringify(catalogo, null, 2)], { type: 'application/json' });
    var enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(blob);
    enlace.download = 'catalogo.json';
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(function () { URL.revokeObjectURL(enlace.href); }, 4000);
    aviso('aviso-publicar',
      '✅ catalogo.json descargado con ' + catalogo.fichas.length + ' fichas.', 'ok');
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
      _logoManual: !!f.logo,
      _trailerManual: !!f.trailer,
      sinopsis: f.sinopsis || '',
      generos: Array.isArray(f.generos) ? f.generos : [],
      categoria: f.categoria || '',
      tmdb_id: f.tmdb_id || null,
      destacada: !!f.destacada,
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
    return ficha;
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
      estado.fichas = datos.fichas.map(function (f) {
        return normalizarFichaImportada(f, origen);
      });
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
          '✅ Catálogo importado: ' + estado.fichas.length.toLocaleString('es-PE') + ' fichas.' +
          (guardado ? '' : ' ⚠️ No se pudo guardar en este navegador; publícalo o descarga el respaldo antes de cerrar.'),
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
    aviso('aviso-publicar', '✅ Datos de Supabase guardados en este navegador.', 'ok');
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

  function publicarSupabase() {
    var datos = datosSupabase();
    if (!/^https?:\/\//i.test(datos.url) || !datos.anon) {
      aviso('aviso-publicar',
        'Faltan los datos de Supabase. Normalmente ya salen puestos solos; ' +
        'si los borraste, vuelve a pegar la URL del proyecto y la clave anon.', 'error');
      return;
    }
    if (!estado.fichas.length) {
      aviso('aviso-publicar', 'Todavía no hay fichas para publicar. Importa tu lista en la sección 1.', 'error');
      return;
    }
    localStorage.setItem(CLAVES.supabaseUrl, datos.url);
    localStorage.setItem(CLAVES.supabaseAnon, datos.anon);

    var catalogo = A.crearCatalogo(estado.fichas);
    var boton = $('btn-publicar');
    boton.disabled = true;
    boton.textContent = 'Publicando…';
    aviso('aviso-publicar', 'Subiendo el catálogo a Supabase…', 'info');

    fetch(datos.url + '/rest/v1/catalogo?on_conflict=id', {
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
    }).then(function (respuesta) {
      if (!respuesta.ok) {
        return respuesta.text().then(function (detalle) {
          throw new Error('Supabase respondió ' + respuesta.status + ': ' +
            detalle.slice(0, 300));
        });
      }
      mostrarDatosApp();
      var conLogo = catalogo.fichas.filter(function (f) { return f.logo; }).length;
      var conTrailer = catalogo.fichas.filter(function (f) { return f.trailer; }).length;
      aviso('aviso-publicar',
        '✅ Actualizado desde el panel. Catálogo publicado en Supabase con ' + catalogo.fichas.length + ' fichas: ' +
        conLogo + ' con logo del título, ' + (catalogo.fichas.length - conLogo) + ' sin logo, ' +
        conTrailer + ' con tráiler y ' + (catalogo.fichas.length - conTrailer) + ' sin tráiler.\n' +
        'Tu app ya puede leerlo sola al abrir (datos para conectar la app, abajo).\n' +
        'Recuerda: la clave anon es pública y va en la app; tu clave TMDb nunca salió de este navegador.',
        'ok');
    }).catch(function (error) {
      aviso('aviso-publicar',
        '❌ No se pudo publicar. Revisa tu internet e inténtalo otra vez. ' +
        'Tu proyecto y la tabla ya están creados, no tienes que crear nada.\n' +
        'Detalle: ' + error.message, 'error');
    }).then(function () {
      boton.disabled = false;
      boton.textContent = 'Publicar catálogo ahora';
    });
  }

  /* ---------------- Eventos ---------------- */

  function conectarEventos() {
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
          ficha.destacada = !ficha.destacada;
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
      aviso('aviso-tmdb',
        '✅ Clave guardada solo en este navegador. No se publica ni va a la app.', 'ok');
    });
    $('btn-borrar-clave').addEventListener('click', function () {
      localStorage.removeItem(CLAVES.tmdb);
      $('clave-tmdb').value = '';
      pintarEstadoClave();
      aviso('aviso-tmdb', 'Clave borrada de este navegador.', 'info');
    });
    $('btn-tmdb-buscar').addEventListener('click', buscarPortadas);
    $('btn-tmdb-logo-trailer').addEventListener('click', buscarLogoTrailer);
    $('btn-tmdb-pausa').addEventListener('click', function () {
      if (!trabajoTmdb) return;
      trabajoTmdb.pausado = !trabajoTmdb.pausado;
      if (!trabajoTmdb.pausado) trabajoTmdb.yaGuardoPausa = false;
      this.textContent = trabajoTmdb.pausado ? 'Reanudar' : 'Pausar';
      if (trabajoTmdb.pausado) {
        $('btn-tmdb-buscar').disabled = false;
        $('btn-tmdb-logo-trailer').disabled = false;
        $('btn-tmdb-buscar').textContent = trabajoTmdb.modo === 'portadas'
          ? 'Buscar portadas (reanudar)' : 'Buscar portadas';
        $('btn-tmdb-logo-trailer').textContent = trabajoTmdb.modo === 'logo-trailer'
          ? 'Buscar logo y tráiler (reanudar)' : 'Buscar logo y tráiler que faltan';
      } else {
        botonesTmdbTrabajando(trabajoTmdb.modo);
      }
      pintarProgresoTmdb();
    });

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
        aviso('aviso-publicar', '✅ Datos copiados. Pégalos donde configures la app.', 'ok');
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
    // config.js (cargado en index.html) trae el proyecto ya creado:
    // la sección 6 sale conectada sin pegar datos a mano. Lo guardado
    // en este navegador manda si Erick cambió de proyecto.
    var configPanel = window.CONFIG_PANEL || {};
    $('supabase-url').value = localStorage.getItem(CLAVES.supabaseUrl)
      || configPanel.supabaseUrl || '';
    $('supabase-anon').value = localStorage.getItem(CLAVES.supabaseAnon)
      || configPanel.supabaseAnonKey || '';
    pintarEstadoClave();
    mostrarDatosApp();
    cargarConfigOpcional();

    idbLeer().then(function (guardado) {
      if (guardado && Array.isArray(guardado.fichas)) {
        estado.fichas = guardado.fichas;
        estado.listas = Array.isArray(guardado.listas) ? guardado.listas : [];
        reconstruirIndice();
        $('estado-guardado').textContent = estado.fichas.length
          ? '💾 Se recuperó tu catálogo guardado en este navegador (' +
            estado.fichas.length + ' fichas).'
          : '💾 Tu trabajo se guarda solo en este navegador.';
      }
      renderTodo();
    }).catch(function () {
      $('estado-guardado').textContent =
        '⚠️ Este navegador no dejó guardar el trabajo (IndexedDB). ' +
        'Descarga el catalogo.json como respaldo al terminar.';
      renderTodo();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();
