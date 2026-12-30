/*
 * config.ejemplo.js — EJEMPLO sin claves reales.
 *
 * Normalmente NO necesitas este archivo: la URL de Supabase y la clave
 * anon se pegan en la sección 6 del panel y se guardan solo en ese
 * navegador.
 *
 * Solo si quieres que el panel ya venga con esos datos prellenados:
 *   1. Copia este archivo como "config.js" (mismo lugar que index.html).
 *   2. Pon ahí la URL de tu proyecto Supabase y su clave anon.
 *   3. El panel lo carga solo y prellena los campos si están vacíos.
 *
 * OJO:
 * - La clave anon es pública por diseño (también va dentro de la app).
 * - Tu clave de TMDb NUNCA va en este archivo ni en ningún archivo:
 *   se pega solo en la sección 4 del panel y queda en tu navegador.
 * - Si subes el panel a GitHub, config.js con la anon queda visible
 *   para quien tenga el link. Por eso el link del panel es privado.
 */
window.CONFIG_PANEL = {
  supabaseUrl: '',      // Ejemplo: 'https://tuproyecto.supabase.co'
  supabaseAnonKey: '',  // La clave "anon public" de Project Settings -> API
  // Pon true SOLO después de correr supabase-seguro.sql: desde
  // ahí el panel no publica sin la sesión de Erick. En false
  // sigue el modo compatible de siempre. Nunca pongas aquí la
  // clave secreta/service_role ni la clave de TMDb.
  supabaseAuthRequerida: false
};
