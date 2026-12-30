/*
 * config.js — conexión por defecto del panel.
 *
 * El proyecto Supabase de Erick ya está creado, con la tabla
 * public.catalogo lista. Con este archivo la sección 6 del panel
 * ya sale conectada: Erick no tiene que pegar ningún dato, solo
 * importa su lista, busca portadas y toca «Publicar catálogo ahora».
 *
 * - La clave anon es pública por diseño (también va dentro de la app).
 * - La clave de TMDb NUNCA va en este archivo: se pega solo en la
 *   sección 4 del panel y queda en ese navegador.
 * - Quien tenga el link de este panel podría publicar cambios en el
 *   catálogo: el link del panel se guarda en privado, no se comparte.
 */
window.CONFIG_PANEL = {
  supabaseUrl: 'https://vctqsmkaweuxjnrrhwaf.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZjdHFzbWthd2V1eGpucnJod2FmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg2MDEwNDgsImV4cCI6MjExNDE3NzA0OH0.EAsoHaGuTSw2Yzb7NOa5IQ99kWewmi4rO9in2Fqlx5k'
};
