/**
 * Constantes centralizadas del proyecto (Sección 3.2).
 * ENUMs, defaults, umbrales y configuración base viven aquí —
 * no esparcidos por el código.
 */

export const TIMEZONE = "America/Mexico_City" as const;

// Orden lógico del pipeline: Outbound (SDR) → Venta → Post-venta. El
// dominio vive aquí como fuente ÚNICA (runtime + tipo); `lib/types/database`
// re-exporta el tipo `Funnel` para no duplicar la definición.
export const FUNNELS = ["outbound", "venta", "post_venta"] as const;
export type Funnel = (typeof FUNNELS)[number];

/** Etiquetas visibles (español) de cada funnel — fuente única para UI. */
export const FUNNEL_LABELS: Record<Funnel, string> = {
  outbound: "Funnel Outbound",
  venta: "Funnel Venta",
  post_venta: "Funnel Post-venta",
};

export const ROLES = ["superadmin", "admin", "vendedor"] as const;
export type Role = (typeof ROLES)[number];

export const NOTIFICATION_STATUSES = [
  "pending",
  "completed",
  "snoozed",
  "dismissed",
] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const TASK_STATUSES = ["pending", "completed", "snoozed"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const NOTIFICATION_ORIGINS = ["rule", "manual", "system"] as const;
export type NotificationOrigin = (typeof NOTIFICATION_ORIGINS)[number];

export const RULE_EXECUTION_STATUSES = [
  "success",
  "failed",
  "skipped",
] as const;
export type RuleExecutionStatus = (typeof RULE_EXECUTION_STATUSES)[number];

export const STAGE_HISTORY_CONTEXTS = [
  "manual",
  "webhook",
  "automation",
  "trigger_f1_f2",
  "seed",
  "backfill",
] as const;
export type StageHistoryContext = (typeof STAGE_HISTORY_CONTEXTS)[number];

export const RULE_TRIGGER_TYPES = [
  "stage_aging",
  "no_activity",
  "created",
  "stage_changed",
  "won",
  "lost",
  "contact.created",
  "contact.no_activity",
] as const;
export type RuleTriggerType = (typeof RULE_TRIGGER_TYPES)[number];

export const TAG_CLASSIFICATIONS = ["vendor", "informational"] as const;
export type TagClassification = (typeof TAG_CLASSIFICATIONS)[number];

export const DEFAULT_CURRENCY = "MXN" as const;

/**
 * Default thresholds for new orgs (mirrored in
 * `organizations.config` default at the SQL layer).
 */
export const DEFAULT_THRESHOLDS = {
  coverage_green_pct: 300,
  coverage_yellow_pct: 200,
  compliance_green_pct: 100,
  compliance_yellow_pct: 90,
  win_rate_min_sample: 10,
} as const;

/** Postgres session setting name used by the tenant wrapper. */
export const PG_TENANT_SETTING = "app.current_organization_id" as const;

/** Marker for outbound writes — used by R11 sync-loop defense (option A). */
export const PLATFORM_ORIGIN_MARKER = "centrhub" as const;

/**
 * Tag aplicado al customer de Shopify cuando el contacto se archiva por
 * borrado en Whaapy (Fix A — propagación del archivado). NO se borra el
 * customer (Shopify bloquea borrar customers con órdenes + doctrina
 * "nunca borrado físico"): se etiqueta de forma reversible y no
 * destructiva. La escritura saliente lleva marca R11 (markOutboundWrite),
 * así el `customers/update` resultante se descarta como eco propio.
 */
export const WHAAPY_DELETED_SHOPIFY_TAG = "Eliminado en Whaapy" as const;

/**
 * Pipeline kanban (M5).
 *
 * `PIPELINE_PAGE_SIZE`     — número de cards traídas por columna en
 *                            cada page del scroll server-side. 50
 *                            cubre la mayoría de etapas sin saturar
 *                            la primera transferencia.
 *
 * `PIPELINE_VIRTUALIZATION_THRESHOLD` — a partir de cuántas cards
 *                            por columna se activa virtualización con
 *                            `@tanstack/react-virtual`. 50 = el page
 *                            size: si una columna trae al menos un
 *                            page completo, asumimos que puede crecer.
 *
 * `PIPELINE_REALTIME_DEBOUNCE_MS` — debounce para coalescer múltiples
 *                            updates del mismo opportunity en cluster
 *                            corto (ej. webhook + lww + last_modified).
 *
 * `PIPELINE_POLLING_FALLBACK_MS` — periodo del polling fallback que
 *                            se activa cuando Supabase Realtime emite
 *                            'CHANNEL_ERROR' o queda 'TIMED_OUT' tras
 *                            varios intentos. Más alto que el de
 *                            realtime puro porque solo cubre el peor
 *                            caso operativo.
 *
 * `PIPELINE_REALTIME_RECONNECT_TIMEOUT_MS` — periodo tras el cual,
 *                            si la reconexión no se ha establecido,
 *                            se muestra al usuario el mensaje sugiriendo
 *                            reload manual.
 */
export const PIPELINE_PAGE_SIZE = 50 as const;
export const PIPELINE_VIRTUALIZATION_THRESHOLD = 50 as const;
export const PIPELINE_REALTIME_DEBOUNCE_MS = 150 as const;
export const PIPELINE_POLLING_FALLBACK_MS = 30_000 as const;
export const PIPELINE_REALTIME_RECONNECT_TIMEOUT_MS = 30_000 as const;

/**
 * Recarga de respaldo ADAPTATIVA (Pipeline y Mi Día). Antes se recargaba el
 * tablero completo cada 30 s siempre —pestaña oculta o no, Realtime
 * conectado o no— y eso agotó el CPU del plan de Vercel (proyecto pausado).
 * Ver `lib/services/realtime-refresh-policy.ts`.
 *
 * `REALTIME_SAFETY_POLL_MS` — con Realtime CONECTADO los cambios ya llegan
 *   al instante; la recarga solo cubre un evento perdido en silencio. Es el
 *   peor caso de retraso de ese evento, no el de los cambios normales.
 * `REALTIME_POLL_CHECK_MS` — cada cuánto se evalúa la regla (barato: no
 *   llama al servidor salvo que toque recargar).
 * `REALTIME_BURST_WINDOW_MS` — ventana para juntar una ráfaga de cambios.
 * `REALTIME_BURST_FULL_RELOAD_THRESHOLD` — a partir de cuántas tarjetas en
 *   una ráfaga sale más barato UNA recarga completa que N lecturas sueltas.
 */
export const REALTIME_SAFETY_POLL_MS = 5 * 60_000;
export const REALTIME_POLL_CHECK_MS = 15_000;
export const REALTIME_BURST_WINDOW_MS = 1_000;
export const REALTIME_BURST_FULL_RELOAD_THRESHOLD = 8;

/**
 * Admin → Metas: hueco mínimo entre dos recálculos del logrado al VOLVER a
 * la pestaña. La pantalla se arma una sola vez al abrirla, así que con la
 * pestaña abierta toda la mañana la barra se queda con el número de esa hora
 * mientras "Ver pedidos" sigue consultando en vivo — la misma pantalla se
 * contradecía sola, que es justo lo que esa sección promete que no pasa.
 *
 * NO hay temporizador: solo `visibilitychange`/`focus`. Un `setInterval`
 * sobre una server action es lo que agotó el CPU de Vercel (ver
 * `realtime-refresh-policy`), y aquí ni siquiera haría falta: nadie mira una
 * meta mensual segundo a segundo.
 */
export const METAS_REFETCH_MIN_GAP_MS = 60_000 as const;

/**
 * Retención de `whaapy_raw_webhooks`, la bitácora de ingreso que guarda el
 * cuerpo crudo de CADA webhook de Shopify y Whaapy.
 *
 * Nació como herramienta de diagnóstico (M4) y nadie le puso caducidad: en 206
 * días acumuló 26,114 filas de ~25 KB — **~630 MB de una base de 821 MB**, tres
 * cuartas partes del total. Eso rebasó el tamaño del plan de Supabase y el
 * proyecto quedó restringido 46 h: nadie podía entrar y los webhooks entrantes
 * se perdían.
 *
 * 15 días: la tarjeta de Admin → Integraciones mira las últimas 24 h, y los
 * diagnósticos reales (secret HMAC desactualizado, el etiquetado masivo de
 * clientes que Shopify no notifica) se hicieron sobre eventos de esa misma
 * semana. Guardar medio año no sirvió para nada que no sirviera una quincena.
 *
 * NO se borra la tabla: es la única bitácora de ingreso que no depende de
 * resolver el tenant, y por eso es lo único que ve los rechazos que ocurren
 * ANTES de saber de qué organización es el evento.
 */
export const RAW_WEBHOOK_RETENTION_DAYS = 15 as const;

/** Filas por lote al purgar la bitácora de ingreso (evita un DELETE gigante). */
export const RAW_WEBHOOK_PURGE_BATCH = 500 as const;

/**
 * Auto-ocultar cerradas (anti-ruido — Fix de pipeline).
 *
 * `DEFAULT_HIDE_CLOSED_AFTER_DAYS` — umbral global por defecto: una opp
 *   en etapa Ganada/Perdida se oculta del kanban tras este número de
 *   días desde su cierre (won_at/lost_at). Editable por el admin desde
 *   el propio pipeline; vive en `organizations.config.pipeline.
 *   hide_closed_after_days`. Es SOLO visualización del kanban — NO
 *   afecta KPIs, no borra, no cambia etapa, no cancela.
 *
 * `HIDE_CLOSED_DAYS_MIN/MAX` — límites de saneamiento del valor
 *   configurable (0 = ocultar apenas se cierra; tope alto evita errores
 *   de captura). El admin puede poner 0 para ocultar de inmediato.
 */
export const DEFAULT_HIDE_CLOSED_AFTER_DAYS = 7 as const;
export const HIDE_CLOSED_DAYS_MIN = 0 as const;
export const HIDE_CLOSED_DAYS_MAX = 365 as const;

/**
 * Piso de visibilidad del pipeline (cutoff de arranque operativo). El kanban
 * muestra SOLO oportunidades con `effective_created_at >= este día` O que
 * sigan trabajándose (`last_modified_at >= este día` por una fuente NO
 * automática). Vive en `organizations.config.pipeline.min_effective_date`
 * (formato 'YYYY-MM-DD', interpretado como inicio de día en CDMX); este
 * default aplica cuando la org no lo sobreescribe. Es SOLO visualización del
 * kanban — dashboard/búsqueda/KPIs intactos; nada se borra ni se archiva.
 */
export const DEFAULT_PIPELINE_MIN_DATE = "2026-06-01" as const;

/**
 * Fuentes de `last_modified_at` que NO cuentan como "sigue trabajándose"
 * para el piso de visibilidad: son escrituras internas sintéticas (cron de
 * transiciones de Post-venta, trigger F1→F2, seeds/backfill). Un toque de
 * estas fuentes sobre una opp vieja NO la resucita en el kanban. Las fuentes
 * humanas ('platform') y externas reales ('shopify'/'whaapy') sí la conservan.
 */
export const PIPELINE_FLOOR_AUTOMATED_SOURCES = [
  "automation",
  "trigger_f1_f2",
  "system",
] as const;

/**
 * `CLOSED_LIST_RETENTION_DAYS` (M4v2) — segunda barrera de visualización
 * por ENCIMA del auto-ocultar. Una oportunidad cerrada (Ganada/Perdida/
 * Caso cerrado) deja de listarse en "Ver cerradas" cuando cumple este
 * número de días ARCHIVADA (contado desde su `won_at`/`lost_at`); los
 * casos resueltos de Post-venta usan el mismo umbral sobre `resolved_at`.
 * Ventana móvil POR oportunidad (no corte de mes calendario), en TZ CDMX.
 * Es SOLO visualización — NO borra de la BD; histórico/reportes/métricas
 * quedan intactos. Fijo (no configurable) por decisión de M4v2.
 *
 * Modelo de dos umbrales: 0–N días → en el activo; N–30 días → solo en
 * "Ver cerradas"; >30 días → fuera de ambas vistas, vivo en la BD.
 */
export const CLOSED_LIST_RETENTION_DAYS = 30 as const;

/** Cookie de preferencia del funnel activo del usuario en M5. */
export const PIPELINE_FUNNEL_COOKIE = "centr_pipeline_funnel" as const;
/** Cookie de preferencia del filtro admin "Sin asignar" en M5. */
export const PIPELINE_UNASSIGNED_COOKIE = "centr_pipeline_unassigned" as const;

/**
 * Listado de Contactos (M6).
 *
 * `CONTACTS_PAGE_SIZE` — número de contactos por page del listado
 *                       paginado. 50 = ~3 viewports en desktop sin
 *                       saturar la primera transferencia.
 * `CONTACT_SEARCH_DEBOUNCE_MS` — debounce del input de búsqueda. 300ms
 *                       cubre tipeo humano normal sin saturar la BD.
 * `TIMELINE_DEFAULT_LIMIT` — eventos por fuente al construir el
 *                       timeline unificado (contacto y oportunidad).
 *                       Cada fuente trae N; el merger ordena por ts
 *                       y deja los más recientes. Default conservador.
 */
export const CONTACTS_PAGE_SIZE = 50 as const;
export const CONTACT_SEARCH_DEBOUNCE_MS = 300 as const;
export const TIMELINE_DEFAULT_LIMIT = 50 as const;

/**
 * Dashboard descriptivo (M8.2).
 *
 * `DASHBOARD_STAGE_WINRATE_MIN_SAMPLE` — umbral FIJO de muestra para
 *   el KPI "Win rate por etapa": si una etapa tiene menos de N opps
 *   en el periodo, se muestra "Muestra pequeña" en vez del %. Fijo en
 *   V1, no configurable (las metas/umbrales configurables son V2).
 *   Es deliberadamente independiente de `DEFAULT_THRESHOLDS.
 *   win_rate_min_sample` (config V2) para no acoplar el dashboard
 *   descriptivo a la maquinaria de cumplimiento futura.
 *
 * `DASHBOARD_REPURCHASE_WINDOW_MONTHS` — ventana del KPI "Tasa de
 *   recompra" (clientes con >1 order en los últimos N meses).
 *
 * `DASHBOARD_EXPORT_MAX_ROWS` — tope defensivo de filas por tabla en
 *   los exports (drilldown por vendedor, pérdidas por motivo). Los
 *   KPIs son agregados, no volcados de filas, así que este límite no
 *   debería alcanzarse en una org del MVP; actúa como circuit breaker.
 */
export const DASHBOARD_STAGE_WINRATE_MIN_SAMPLE = 10 as const;
export const DASHBOARD_REPURCHASE_WINDOW_MONTHS = 12 as const;
export const DASHBOARD_EXPORT_MAX_ROWS = 5000 as const;

/**
 * Valor de `orders.source` (el `source_name` de Shopify) que identifica la
 * venta ORGÁNICA: la que entra sola por la tienda online, sin vendedor.
 *
 * NO usar "sin asesor asignado" como criterio equivalente. Medido en Centr:
 * de 947 pedidos, 578 no tienen asesor pero solo 287 son 'web' — los otros
 * 291 son cotizaciones donde el vendedor no puso su etiqueta. Confundirlos
 * infla el canal orgánico a costa de las metas individuales.
 *
 * Vive acá y no en `dashboard-metrics` (que es `server-only`) porque la card
 * del kanban es `'use client'` y necesita el mismo criterio para el
 * distintivo "Online". Una constante duplicada es una divergencia esperando.
 */
export const ONLINE_ORDER_SOURCE = "web";

/**
 * `cancellation_source` de una oportunidad-lead archivada porque el mismo
 * contacto avanzó a cotización (lib/services/opportunity-absorption.ts).
 *
 * NO es una baja: el Dashboard la sigue contando como lead
 * (listAbsorbedLeadEntriesInPeriod). Compartida para que quien cancela y quien
 * cuenta no puedan divergir — si este string cambiara de un solo lado, los
 * leads que avanzaron volverían a desaparecer del conteo sin ningún error.
 */
export const ABSORPTION_CANCELLATION_SOURCE = "absorbed_by_advanced_opportunity" as const;

/**
 * Audit de "al borrador le cambiaron el CLIENTE en Shopify y la tarjeta lo
 * siguió". El vendedor duplica una cotización y le pone otra persona; sin
 * re-apuntar el contacto, la tarjeta se queda con el cliente anterior.
 *
 * Compartida entre el worker de `draft_orders/update` (en vivo) y el
 * correctivo `maintenance:rebind-draft-contacts`: los dos caminos tienen que
 * quedar indistinguibles en la bitácora.
 */
export const DRAFT_CONTACT_REBOUND_EVENT = "opportunity_contact_rebound_from_draft" as const;

// ---------------------------------------------------------------------------
// Presencia de usuarios (0057) — "¿está conectado ahora?" + historial corto
// ---------------------------------------------------------------------------

/** Cada cuánto late el navegador. Una fila por TRAMO, no por latido. */
export const PRESENCE_HEARTBEAT_MS = 120_000 as const;

/**
 * Hueco sin latidos que corta el tramo y abre uno nuevo. Más holgado que el
 * intervalo del latido a propósito: un par de latidos perdidos (pestaña en
 * segundo plano, red intermitente, equipo que se durmió un momento) no deben
 * partir en dos lo que fue una sola sesión de trabajo.
 */
export const PRESENCE_SESSION_GAP_MINUTES = 10 as const;

/**
 * Ventana de "en línea". Debe ser MAYOR que el intervalo del latido, o la
 * persona parpadearía a "desconectada" entre un latido y el siguiente.
 */
export const PRESENCE_ONLINE_WINDOW_MINUTES = 5 as const;

/** Hasta dónde mira atrás la columna "última vez". Más allá: "sin actividad". */
export const PRESENCE_LOOKBACK_DAYS = 90 as const;

/** Tramos que lista el historial de una persona. */
export const PRESENCE_HISTORY_LIMIT = 60 as const;

/** Cada cuánto la pantalla de Usuarios re-pide la presencia (no la página). */
export const PRESENCE_REFRESH_MS = 45_000 as const;

/**
 * Cada cuánto la campanita del navbar re-pide los avisos. Más espaciado que
 * la presencia: un aviso que tarda un minuto en aparecer no cambia nada, y la
 * campanita vive en TODAS las pantallas.
 */
export const NOTIFICATIONS_REFRESH_MS = 60_000 as const;

/**
 * Cuánto dura en pantalla un aviso emergente antes de irse solo. Los avisos
 * de tipo `alert` NO se van solos — son los que el admin tiene que ver sí o
 * sí, y un emergente que se desvanece es un aviso que no se vio.
 */
export const NOTIFICATION_TOAST_MS = 10_000 as const;

/**
 * Cuántos emergentes se apilan a la vez. Sin tope, el primer tick tras una
 * tanda de recordatorios taparía la pantalla entera; el resto sigue en la
 * campanita, que es donde vive el pendiente.
 */
export const NOTIFICATION_TOAST_MAX = 3 as const;

// ---------------------------------------------------------------------------
// Recordatorios de tareas — "aviso el mismo día a primera hora, insistiendo"
// ---------------------------------------------------------------------------

/**
 * Tipo de aviso del recordatorio. Es el ancla que une el cron que lo crea,
 * el cierre al completar la tarea y la lectura de la campanita: cambiarlo en
 * un solo lado deja recordatorios huérfanos que nadie cierra.
 */
export const TASK_REMINDER_NOTIFICATION_TYPE = "task_due_reminder" as const;

/**
 * "Primera hora" por defecto, en la zona de la ORGANIZACIÓN. Configurable
 * por organización en `config.defaults.task_reminder_hour`.
 */
export const DEFAULT_TASK_REMINDER_HOUR = 8 as const;

/**
 * Cuánto espera el sistema antes de volver a insistir con una tarea que
 * sigue pendiente y cuyo recordatorio la persona descartó sin completarla.
 *
 * Es la pieza que hace "insiste hasta que lo marquen" sin inundar: mientras
 * el recordatorio esté ABIERTO no se crea otro (sería el mismo aviso dos
 * veces); descartarlo sin completar la tarea solo compra un día.
 */
export const TASK_REMINDER_REINSIST_HOURS = 24 as const;
