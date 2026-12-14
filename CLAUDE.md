# CLAUDE.md — Reglas del proyecto Centr Hub

> Documento operativo. Léeme al inicio de CADA sesión de Claude Code en Antigravity.

## Stack y versiones

Stack base: Next.js 14.2.x + Supabase + **Vercel free** + Tailwind + shadcn/ui + Inngest + Upstash Redis.

**Decisión Vercel free (no PRO):** validada en proyectos previos del operador (FindMed, Kibah). Implica:
- **Repo público en GitHub obligatorio** (limitación del tier free). Sin secrets ni credenciales en código — la regla general se refuerza por la visibilidad pública.
- **Crons del proyecto viven en Inngest, no en Vercel.** El tier free de Vercel limita crons y la decisión arquitectónica es independiente: todos los crons del proyecto se ejecutan desde Inngest (cada hora — ver más abajo).
- **Funciones largas (>10s) viven en Inngest también.** Tier free de Vercel limita funciones serverless en duración. El endpoint inicia el job, Inngest lo procesa, el cliente espera con polling o long-running. Aplica principalmente a exports de PDF visual pesados.
- Si en el futuro se justifica migrar a Vercel PRO, se hace entonces — el patrón "crons + jobs pesados en Inngest" se mantiene como decisión arquitectónica.

Las versiones exactas viven en `package.json`. No actualizar versiones de dependencias sin aprobación explícita del operador. Lección Kibah: una actualización aparentemente menor de `@supabase/ssr` rompió flujos de auth durante 3 horas de debugging.

**Credenciales server-side en Supabase Vault:** **Shopify (Client ID + Client Secret + access_token derivado vía client_credentials grant, cacheado)** Y **Whaapy api_key**, todos cifrados por organización. Whaapy api_key entró a Vault con el Ajuste post-Discovery 2 #14 (sincronización de contactos con asimetría en creación y bidireccional en updates requiere llamadas salientes server-side a Whaapy — crear/actualizar/asignar contactos). El iframe de la pestaña Whaapy sigue usando sesión nativa del navegador para operación conversacional; la api_key cubre exclusivamente APIs salientes server-side.

**Modelo de contactos y pipeline post v5.1 de doctrina (mayo 2026):** la doctrina v5.1 introduce cuatro cambios estructurales que sustituyen al modelo v5.0. Sin entenderlos, M3/M4/M5/M6 no pueden cerrar correctamente. Resumen:

- **Clasificación lead vs cliente derivada** — un contacto es **lead** si vive solo en Whaapy (sin `shopify_customer_id`), **cliente** si tiene identidad Shopify enlazada. Propiedad derivada en runtime, no campo manual. Materialización (columna calculada, vista, derivación in-app) queda delegada a Claude Code en M1.
- **Sincronización asimétrica en creación, simétrica en updates** — Shopify → Whaapy creación automática; Whaapy → Shopify creación manual on-demand vía botón "Crear contacto en Shopify" en M6 (modal con campos editables + match defensivo por teléfono normalizado para no duplicar customer Shopify existente). Updates de campos en contactos con ambas identidades enlazadas se propagan automáticamente bidireccional (LWW por campo — R3).
- **Pipeline Funnel Venta de 9 etapas** (reemplaza las 7 del v5.0): Lead nuevo → Contactado asesor → Contacto calificado → Reunión agendada → Diseño de espacios → Cotización → Seguimiento para cierre → Ganada → Perdida. Funnel Post-venta queda intacto.
- **Auto-creación C2 — Modelo C2 (R12)** — POST-backfill, dos disparadores crean automáticamente oportunidad en etapa "Lead nuevo" del Funnel Venta: (a) contacto nuevo entra a Whaapy; (b) contacto existente vuelve a interactuar en Whaapy después de N días sin actividad (default N=30, configurable por admin desde Reglas). Asesor heredado del `assigned_advisor_id` del contacto. Durante el backfill de M11 esta auto-creación se suprime vía flag `backfill_in_progress`. Botón manual "Crear oportunidad nueva" en detalle de contacto sigue existiendo para casos especiales.

Detalle completo en doctrina v5.1: Sección 2.1 (alcance), Sección 3.3.3 (Contacto), Sección 3.3.4 (Oportunidad), Sección 3.3.9 (seeds — 9 etapas), Sección 3.3.10 (R11 + R12), Sección 3.3.11 (O11 + O12), Sección 3.6 (integraciones), Sección 4.2 (flujo operativo).

Stack documentado en detalle en Sección 3.1 de la doctrina (`CENTR-DOCTRINE-v5.md`).

## Setup post-M2: flujo nuevo de Shopify (Dev Dashboard) y scopes de Whaapy

Documentado durante el setup de credenciales reales tras cerrar M2 (mayo 2026). El flujo nuevo de Shopify quedó integrado a la doctrina v5.1 (Secciones 3.1 y 3.6). Esta sección complementa la doctrina con el detalle operativo concreto que aplica al setup local (variables de entorno, scopes activados de Whaapy) y permanece como referencia rápida para el operador.

### Shopify: Custom Apps clásicas no existen tras 1-ene-2026

La doctrina v5.1 (Sección 3.6) documenta el modelo nuevo. Esta subsección reitera el contexto operativo. **El flujo previo donde el merchant creaba una Custom App en `admin.shopify.com` y obtenía un Admin API access token directamente fue retirado por Shopify el 1 de enero de 2026.** Tras esa fecha, toda integración pasa por el **Shopify Dev Dashboard** (`partners.shopify.com` → app creada por VADAI, instalada en cada tienda).

Implicaciones operativas (resumen — doctrina 3.6 documenta el modelo completo):

- **Credenciales entregadas por Shopify cambian.** Antes: un único `access_token` del Custom App. Ahora: par **Client ID + Client Secret** de la app del Dev Dashboard. El `access_token` por tienda se obtiene en runtime con un intercambio **client_credentials grant** contra Shopify.
- **Webhook signing secret = Client Secret.** En el flujo nuevo, Shopify firma los webhooks con el mismo Client Secret. No hay un valor separado para webhooks — se reusa el mismo string.
- **Lo que vive en Vault por organización** ahora son tres valores: `client_id`, `client_secret`, y el `access_token` derivado (cacheado con refresh cuando expire). El SOP de rotación 90 días aplica al Client Secret; el access_token rota por contrato del grant.
- **Para M3:** el cliente outbound de Shopify Admin API debe obtener access_token vía client_credentials grant antes de la primera llamada (o tomarlo del cache en Vault si está vigente). HMAC de webhooks: verificar contra Client Secret.

### Variables nuevas en `.env.local`

La doctrina v5 sólo asumía `SHOPIFY_WEBHOOK_SECRET`. El flujo nuevo requiere tres variables (todas server-side, ninguna `NEXT_PUBLIC_`):

- `SHOPIFY_API_KEY` — Client ID de la app en Dev Dashboard.
- `SHOPIFY_API_SECRET` — Client Secret de la app.
- `SHOPIFY_WEBHOOK_SECRET` — **mismo valor que `SHOPIFY_API_SECRET`** en este flujo. Se mantiene como variable separada por claridad de uso (HMAC verification vs cliente API) y futuro-proofing por si Shopify vuelve a separarlos.

Las tres están en `.env.local` (local) y deben estar en Vercel env (producción). Repo público — nunca commitear `.env.local`.

### Scopes protegidos de Shopify — Custom Apps tienen acceso automático

La app de Centr Hub en el Shopify Dev Dashboard es una **Custom App** (instalada por organización vía flujo OAuth, no publicada en el Shopify App Store). Para esta categoría, los scopes protegidos están **operativos automáticamente al instalar la app** — el consentimiento del merchant se otorga al aprobar los scopes durante la instalación. No hay trámite externo:

- **`read_customers`, `write_customers`** — pertenecen a Protected Customer Data Levels 1 y 2. Custom Apps tienen acceso automático a ambos niveles. **No hay Protected Customer Data Form que llenar.**
- **`read_all_orders`** — mismo modelo. En Custom Apps este scope se aprueba en la instalación. **No requiere request manual en Partner Dashboard.**

**Diferencia con apps públicas del App Store:** los formularios de Protected Customer Data y el request manual de `read_all_orders` aplican **únicamente a apps publicadas en el Shopify App Store** (distribución masiva). Centr Hub no entra en esa categoría — es una integración 1-a-1 por organización en el modelo SaaS multi-tenant. Ver entrada en `ERRORES.md` ("Protected Customer Data malinterpretado") para el malentendido inicial y la regla general.

**Implicación operativa para M3 y M11:**

- Una vez que Centr instala la app en su tienda y aprueba los scopes solicitados, todos están vigentes.
- Si la query de customers o orders devuelve vacío en producción, **es bug** — investigar token mal obtenido, scope omitido en la lista solicitada, o rechazo silencioso en la instalación. NO asumir restricción regulatoria.
- M11 puede ejecutar el backfill completo desde apertura de la tienda Shopify sin bloqueo externo.

### Whaapy: scopes elegidos al generar la API key

Whaapy expone una matriz de scopes al crear la api_key. La doctrina v5 (Sección 3.6) describe el uso conceptual (crear/actualizar/asignar contactos, leer conversaciones para el iframe contextual) pero no fija scopes específicos. **Scopes activados en mayo 2026 para la api_key server-side**:

- `contacts:*` — crear, leer, actualizar contactos. Núcleo del Ajuste post-Discovery 2 #14.
- `conversations:read`, `conversations:write` — lectura para audit/contexto; write para acciones server-side cuando se requiera.
- `team:*` — leer/gestionar la lista de agentes humanos (necesario para mapeo `whaapy_agent_id` ↔ vendedor de la plataforma).
- `funnels:*` — leer/operar funnels (referencia operativa de Whaapy, mapeable a etapas si V2 lo requiere).
- `agent:write` — **latente, no se usa en MVP**. En Whaapy `agent` se refiere al **AI agent** automático, no a asesores humanos. Se marcó por si V2 introduce flujos automatizados; M3/M4/M6 no lo invocan.

**Scopes NO marcados** (decisión consciente para minimizar superficie):

- ~~`messages`~~ — **ACTIVADO (sep-2026) en las DOS instancias**, junto con `templates`. La plataforma SÍ envía server-side: el mensaje de confirmación de entrega manda la plantilla con sus parámetros ya resueltos (`sendVentaTemplate`, [lib/whaapy/send-template.ts](lib/whaapy/send-template.ts)). Fue obligado, no una ampliación oportunista: Whaapy **no resuelve campos personalizados como variables de plantilla**, así que la vía indirecta (escribir el folio en un `custom_field` + mover de etapa para que su Automation enviara) no podía funcionar nunca. Ver `ERRORES.md` ("Whaapy no resuelve `custom_fields`…"). En Post-venta el flujo normal de los 7 días lo sigue mandando su Automation (su plantilla solo usa `{{1}}` = nombre, que Whaapy sí resuelve); el scope ahí cubre los envíos que origina la plataforma, como el correctivo `maintenance:send-postventa-survey`. La conversación del día a día sigue en el iframe.
- `templates`, `broadcasts` — mismo razonamiento que `messages`.
- `media` — la plataforma no descarga ni sube media. Los archivos viven en Whaapy y se ven vía iframe.

Si un milestone futuro requiere alguno de los scopes no marcados, **regenerar la api_key con scopes ampliados y rotar en Vault** — no asumir que está disponible.

### Operativa Whaapy — rotación de secret HMAC del webhook

Documentado tras el cierre M4 inbound (22-may-2026) — ver entrada `ERRORES.md` "Secret HMAC de Whaapy desactualizado en Vault tras recrear el webhook" para el contexto del bug que lo originó.

**Contexto:** Whaapy NO permite editar el webhook in-place desde el dashboard. Cualquier cambio (URL, eventos suscritos, scopes) obliga a **borrar + crear** el webhook. Cada creación genera un secret HMAC nuevo que se muestra UNA SOLA VEZ en el alert post-creación — no se puede consultar después. Esto significa que la rotación del secret ocurre silenciosamente desde la perspectiva del operador cada vez que se toca la configuración del webhook.

**Sin rotar Vault tras recrear el webhook**, todos los eventos entrantes fallan HMAC verification y se descartan con `exit_reason: "invalid_hmac"`. El síntoma es indistinguible de "endpoint funciona, problema downstream" — HTTP 200 al proveedor, pero ningún contact aterriza en BD. Diagnóstico del bug consumió 8+ iteraciones de debugging hasta que la instrumentación de exit_reason lo expuso.

**SOP de rotación — ejecutar como acción atómica, no como pasos independientes:**

1. **Borrar webhook actual en Whaapy.** Dashboard → Settings → Webhooks → seleccionar webhook → Delete. Whaapy NO permite editar — borrar es el único path para cambiar cualquier configuración.

2. **Crear webhook nuevo y copiar secret del alert.** Dashboard → Settings → Webhooks → Create webhook → configurar URL (`https://<dominio>/api/webhooks/whaapy`) + eventos (`contact.created`, `contact.updated`, `contact.deleted`, `conversation.created`, `conversation.assigned`, `conversation.closed`, `conversation.reopened`) → Save. El alert post-creación muestra el secret en formato `<32 chars hex>`. **Copiar inmediatamente** — el alert solo aparece una vez y no se puede recuperar.

3. **Actualizar Vault con SQL** (Supabase SQL Editor, no migration):
   ```sql
   UPDATE organizations
   SET vault_keys = jsonb_set(
     vault_keys,
     '{whaapy,webhook_secret}',
     to_jsonb('<nuevo_secret_del_alert>'::text)
   )
   WHERE id = '<org_id>';
   ```
   Verificar con:
   ```sql
   SELECT vault_keys->'whaapy'->>'webhook_secret' FROM organizations WHERE id = '<org_id>';
   ```

4. **Disparar webhook test y validar exit_reason.** Desde el dashboard de Whaapy → Test webhook (o re-crear un contacto manualmente). Validar en Supabase:
   ```sql
   -- La columna de fecha es `received_at` (0015), NO `created_at`.
   SELECT endpoint, exit_reason, received_at
   FROM whaapy_raw_webhooks
   ORDER BY received_at DESC
   LIMIT 5;
   ```
   Esperar `exit_reason = 'enqueue_succeeded'` en el último insert. Si aparece `invalid_hmac`, el secret en Vault NO matchea con el del webhook activo — repetir paso 3.

**Cuándo aplicar este SOP:**
- Cambio de URL del webhook (ej. mover de URL temporal de tunnel a URL de producción).
- Cambio de eventos suscritos (agregar o quitar eventos).
- Cambio del owner del webhook en Whaapy.
- Rotación periódica del secret por SOP de seguridad (90 días — alineado con rotación de api_key).
- Sospecha de filtración del secret.

**Anti-patrón a evitar:** recrear el webhook en Whaapy sin actualizar Vault en la misma ventana de trabajo. El sistema entra en estado "endpoint silencioso" que es muy costoso de diagnosticar a posteriori. La actualización a Vault y la validación con `whaapy_raw_webhooks` son OBLIGATORIAS — no opcionales.

## Skills aplicables y cuándo invocarlas

| Skill | Cuándo invocarla |
|---|---|
| **GSD** | Al inicio de cada milestone para descomponer en tareas. Siempre. |
| **Supabase Developer** | Milestones que tocan BD: M1 (schema base), M3-M4 (sincronizaciones), M5+ (queries de pipeline, motor de reglas, dashboard). |
| **Next.js Supabase Auth** | M2 (auth flow + layout autenticado). M1 (middleware de tenant context que reusa patterns de auth). M11 (flujo final de invitación de usuarios). |
| **Vercel React Best Practices** | Milestones con UI sustantiva: M2 (layout autenticado), M5 (kanban con drag-and-drop), M6 (detalle con iframe), M7 (admin de etapas/motivos/tags), M8 (wizard de reglas), M9 (Mi Día), M10 (dashboard + exportación). |
| **Vercel Composition Patterns** | Mismos milestones que Vercel React Best Practices. Foco en separación Server/Client Components y composición de UI compleja. |
| **UI/UX Pro Max** | SOLO en F7 (sesión dedicada de diseño post-M10). NO usar antes — el polish prematuro encarece milestones sin acelerar entrega. |

**Stripe Upgrade NO aplica** — sin Stripe en MVP.

## Flujo operativo del operador al abrir sesión de milestone

Cada milestone es una sesión nueva de Claude Code en Antigravity — NO se encadenan milestones en la misma sesión. Razón: contexto limpio reduce ruido y errores; cada milestone tiene su scope cerrado.

Procedimiento de apertura de sesión:

1. Abrir sesión NUEVA de Claude Code en Antigravity.
2. Verificar que `CENTR-DOCTRINE-v5.md` está adjunto al proyecto (referencia permanente). El archivo de milestones (`CENTR-MILESTONES-v5.md`) NO se adjunta — solo se copia el prompt específico del milestone que se va a ejecutar.
3. Verificar que `CLAUDE.md`, `ERRORES.md` y `UX-FIXES.md` existen en el repo (desde M0 deben estar).
4. Pegar el prompt del milestone correspondiente (vive en `CENTR-MILESTONES-v5.md`, Sección 11).
5. Ejecutar el milestone. Claude Code ejecuta los pasos siguiendo el prompt + el contexto de la doctrina.
6. Al terminar, validar el checklist de éxito antes de commit final.
7. Cerrar sesión.
8. Abrir nueva sesión para el siguiente milestone.

Si en algún milestone Claude Code parece operar sin contexto de la doctrina, abortar la sesión y volver al paso 2.

## Principios de organización del código

Documentados en Sección 3.2 de la doctrina (`CENTR-DOCTRINE-v5.md`). Resumen:

- Separación capa de datos / negocio / presentación.
- Validación con Zod obligatoria en cada API route, server action y servicio que reciba input externo.
- Constantes centralizadas, no esparcidas.
- Server Components por default; `'use client'` solo cuando se requiera interactividad.
- Archivos <300 líneas.
- Tipos generados desde la BD con tipos custom encima.
- `service_role_key` nunca llega al navegador.

## Patrones operativos críticos

**Multi-tenant defensivo (Sección 3.7):**
- RLS habilitado en toda tabla con `organization_id`.
- Wrapper de contexto de tenant en todo lado donde RLS no aplica nativamente (workers, scripts, edge cases).
- Operar sin contexto explícito = error inmediato.

**Webhooks de Shopify y Whaapy (M3 y M4):**
- HMAC/firma verificada con comparación constant-time ANTES de parsear JSON.
- Dedup atómico en Upstash Redis con `SET NX EX` (TTL 24h).
- Encolado a Inngest para procesamiento async.
- Respuesta 200 al proveedor en <5s.
- Last-write-wins por timestamp del payload contra registro local.
- Idempotencia obligatoria en cada worker.
- NO loguear payloads completos (contienen data sensible).

**Last-write-wins y orden cronológico:**
- Comparar `updated_at` del payload contra el del registro local antes de aplicar.
- Si el del payload es más viejo, descartar y loguear "evento fuera de orden ignorado".
- Granularidad por defecto a nivel registro completo (Draft Orders, Orders).
- **Excepción — datos de contacto** (Ajuste post-Discovery 2 #14, refinado en v5.1): granularidad **por campo individual**, no por registro. Cada campo del contact lleva metadata de su última actualización (timestamp + fuente); update con valor más viejo en un campo específico no lo sobrescribe aunque el resto del payload sea más reciente. Ver R3 en Sección 3.3.10 para detalle completo.
- **Borrados intencionales propagados:** si un campo viene vacío en un update reciente, el vacío **SÍ sobrescribe** el valor existente. El usuario pudo haber borrado el dato deliberadamente; preservar el valor antiguo contradice la intención. Aplica a campos editables (nombre, email, teléfono, dirección, notas); NO aplica a identificadores externos (`shopify_customer_id`, `whaapy_contact_id`).
- **Excepción del match inicial (ajustada en v5.1 al flujo asimétrico):** el "match inicial" ocurre en tres situaciones — (a) Shopify → Whaapy automático: customer nuevo de Shopify dispara creación en Whaapy con los campos del customer; no hay conflicto porque el contacto se crea allá; (b) Whaapy → Shopify manual vía botón "Crear contacto en Shopify": el modal pre-llena con campos del maestro y el vendedor decide los valores finales — NO aplica regla automática "Shopify gana"; (c) match defensivo durante enlace manual: si el modal detecta customer Shopify pre-existente por teléfono normalizado, no duplica, enlaza identidad faltante, y los campos del customer Shopify pre-existente tienen prioridad sobre los del maestro (pero valores vacíos en Shopify NO borran valores existentes en Whaapy/maestro). Después del enlace, LWW por campo universal con borrados propagados.

**Sincronización de contactos con asimetría en creación, simétrica en updates (Ajuste post-Discovery 2 #14 + revisión v5.1 — O11):**
- La base maestra de contactos en la plataforma es la **fuente única de verdad**. Shopify y Whaapy son espejos sincronizados.
- **Direcciones de propagación (modelo asimétrico v5.1):**
  - **Shopify → Whaapy: creación automática.** Customer nuevo en Shopify que no tiene contraparte Whaapy dispara creación en Whaapy vía API saliente (si `missing_phone = false`).
  - **Whaapy → Shopify: creación manual on-demand.** Contacto nacido en Whaapy queda como **lead** en el maestro sin propagación automática a Shopify. El vendedor/admin lo convierte a cliente Shopify explícitamente desde el botón "Crear contacto en Shopify" en M6 (detalle de contacto u oportunidad). Modal con campos editables + match defensivo por teléfono normalizado: si el customer Shopify ya existe, NO se duplica, solo se enlaza la identidad faltante al maestro.
  - **Updates de campos en contactos con ambas identidades enlazadas: bidireccional automático.** Cambios en cualquier sistema (Shopify, Whaapy, M6 edición manual) propagan a los otros dos con LWW por campo (R3).
- **Razón de la asimetría en creación:** la mayoría de contactos que entran a Whaapy sin contraparte Shopify son leads no calificados; crear cada uno automáticamente en Shopify satura el customer base con leads que distorsionan reportes y consumen cuotas. La asimetría refleja la lógica comercial: un lead se vuelve cliente cuando el vendedor decide trabajarlo seriamente.
- **Defensa anti-bucle obligatoria desde el primer commit (R11):** las llamadas salientes se marcan con identificador de origen "plataforma" (mecánica concreta — propiedad custom, header, comparación de timestamps — la decide Claude Code en M3 y M4 según lo que cada API permita). Webhooks entrantes que reflejen un cambio propio se descartan + audit log `sync_loop_prevented`. **Sin esta defensa, el primer edit de cualquier contacto genera loop infinito con cuotas de API consumidas en minutos** — no es optimización, es requerimiento operativo.
- API saliente falla → Inngest reintenta con backoff. Tras N retries fallidos → DLQ + notificación al admin. El maestro queda en estado correcto (escritura local persistió antes de invocar saliente); solo propagación al externo está pendiente.
- Contacto sin teléfono que llega desde Shopify → flag `missing_phone = true` + NO crear en Whaapy (Whaapy requiere teléfono). Indicador visible al vendedor en M6 detalle. Cuando vendedor agrega teléfono via M6, M6 dispara creación en Whaapy.

**Auto-creación de oportunidades en "Lead nuevo" — Modelo C2 (R12, v5.1):**
- POST-backfill, dos disparadores generan oportunidad automática en la etapa marcada como `is_initial = true` del Funnel Venta (semánticamente "Lead nuevo" en el catálogo pre-cargado):
  - Contacto nuevo entra a Whaapy (primera vez en la base maestra de la organización).
  - Contacto existente vuelve a interactuar en Whaapy después de N días sin actividad (default N=30, configurable por el admin desde Reglas).
- Asesor: heredado del `assigned_advisor_id` del contacto (asignación nativa Whaapy). Si el contacto no tiene asesor, la oportunidad queda sin asignar.
- **Pre-condiciones obligatorias:** el Funnel Venta debe tener etapa con `is_initial = true`; el contacto NO debe tener ya oportunidad activa (no terminal) en Funnel Venta; el flag `backfill_in_progress` debe estar en false.
- **Durante el backfill de M11 esta auto-creación está suprimida** vía flag `backfill_in_progress`. Sin esta supresión, cada contacto histórico leído generaría oportunidad sintética que no refleja la realidad comercial.
- Audit log obligatorio `c2_opportunity_auto_created` con disparador (`new_contact_in_whaapy` o `reactivity_after_n_days`), contacto, oportunidad creada, asesor heredado.
- **Botón manual "Crear oportunidad nueva"** en M6 detalle de contacto sigue existiendo para casos donde la auto-creación no aplica (lead capturado fuera de Whaapy, oportunidad adicional sobre contacto activo, corrección de oportunidad eliminada).
- **Materialización delegada a Claude Code:** regla del motor con nuevo tipo de acción `create_opportunity`, servicio dedicado escuchando eventos de M4, worker Inngest con scheduler — Claude Code decide en M4 o M8 según convenga.

**Botón "Crear contacto en Shopify" (M6 — visible en detalle de oportunidad y detalle de contacto):**
- Permitido al asesor asignado del contacto o al admin.
- Modal con campos editables (nombre, email, teléfono, dirección) pre-llenados desde el maestro; el vendedor confirma o ajusta antes de invocar API saliente.
- Al confirmar, la plataforma llama Shopify Admin API `POST /admin/api/.../customers.json` y enlaza el `shopify_customer_id` retornado al maestro.
- **Match defensivo por teléfono normalizado:** si el teléfono ya existe como customer Shopify, NO se duplica — se enlaza la identidad Shopify existente al maestro y se muestra mensaje al vendedor indicando que el customer ya existía.
- Al enlazar `shopify_customer_id`, el contacto transita automáticamente de **lead** a **cliente** (derivación O12).
- Sin teléfono en el maestro: el botón queda deshabilitado con tooltip "Agrega teléfono al contacto antes de crear en Shopify" — Shopify customer requiere teléfono o email mínimo, y Centr opera con teléfono como identidad primaria.

**Clasificación lead vs cliente — derivada, no campo editable (O12):**
- **Lead:** contacto sin `shopify_customer_id` (vive solo en Whaapy o solo en la plataforma). Aún no enlazado a Shopify.
- **Cliente:** contacto con `shopify_customer_id` enlazado.
- Pestaña Contactos (M6) consume esta clasificación para badge visual y filtros (toggle solo-leads/solo-clientes/todos, búsqueda por nombre/teléfono/email, filtro por asesor, filtro por sin-actividad-X-días).
- Transición lead → cliente ocurre automáticamente al enlazar identidad Shopify (sea por sincronización automática Shopify → maestro o por uso del botón "Crear contacto en Shopify").
- **Materialización delegada a Claude Code en M1:** columna calculada (`type` = CASE WHEN shopify_customer_id IS NOT NULL THEN 'cliente' ELSE 'lead' END), vista derivada, o derivación en capa de servicio — cualquiera es válida.

**Pipeline Funnel Venta — 9 etapas pre-cargadas (v5.1, reemplaza las 7 de v5.0):**
1. Lead nuevo (inicial — recibe auto-creación C2 por R12)
2. Contactado asesor
3. Contacto calificado
4. Reunión agendada
5. Diseño de espacios
6. Cotización (llegada automática desde Shopify Draft Order vía webhook `draft_orders/create`)
7. Seguimiento para cierre
8. Ganada (automática al recibir webhook `orders/paid`)
9. Perdida (requiere motivo)

Funnel Post-venta queda intacto (6 etapas). Todas las etapas son editables por el admin desde M7 (nombre, orden, color, flags, probabilidad inicial). Lo único estructural no eliminable: cada Funnel Venta debe tener al menos una etapa inicial, una ganada y una perdida.

**Cancelación de oportunidades — modelo independiente de etapa (migración 0014, M3):**

Una oportunidad cancelada NO es lo mismo que una oportunidad perdida. "Perdida" es una transición real del pipeline (vendedor compitió y perdió contra precio/competencia/ghosting → requiere motivo, impacta win rate). "Cancelada" es un side-flag administrativo (Draft Order borrado por error, duplicado, prueba, o auto-borrado de Shopify tras 1 año → NO impacta win rate, NO requiere motivo).

Modelo en BD: `opportunities.cancelled_at` + `cancellation_source` + `cancellation_note` (columnas agregadas por migración 0014). `cancelled_at IS NULL` = activa. La etapa se PRESERVA al cancelar (auditoría: "esta opp estaba en X etapa cuando se canceló"). NO se inserta entrada en `opportunity_stage_history` al cancelar — no hubo cambio de etapa.

**Disparadores de cancelación cubiertos hoy (M3):**
- Webhook `draft_orders/delete` → worker marca `cancellation_source = 'shopify_draft_deleted'`.

**Disparadores futuros (no implementados todavía):**
- Acción manual del admin desde M6 detalle → `cancellation_source = 'admin_manual'`.
- Limpieza automática del sistema (ej. opp huérfana detectada por job) → `cancellation_source = 'system_other'`.

**Reglas obligatorias para queries de M5/M6/M10:**
- **M5 (kanban del pipeline):** debe usar `listOpportunities(...)` SIN `includeCancelled` ni `onlyCancelled` — el default excluye canceladas. Una opp cancelada NUNCA debe aparecer como card en el kanban activo.
- **M6 (detalle de contacto — lista de oportunidades del contacto):** mismo default. Si el detalle quiere mostrar "ver canceladas históricas" como sub-vista explícita, pasar `onlyCancelled: true`.
- **M10 (dashboard — win rate):** denominador debe ser `Ganadas + Perdidas` SIN incluir canceladas. Si el query usa `listOpportunities` o equivalente, NO pasar `includeCancelled`. Si la consulta es SQL directa, agregar `cancelled_at IS NULL`.
- **M10 (revenue):** revenue viene de `orders` (R5), no de opportunities. La cancelación de opportunity NO afecta revenue — la orden asociada (si existe) sigue contando. Esto es correcto operativamente: si una opp se canceló pero su orden ya estaba paid, el revenue ya entró.
- **Reportes de auditoría / admin debugging:** pueden usar `includeCancelled: true` o `onlyCancelled: true` según necesidad. Documentar explícitamente en cada query por qué se incluye o se filtra.

**Razón operativa:** sin esta separación, métricas de win rate del vendedor quedan contaminadas por cancelaciones administrativas que no son culpa ni mérito del vendedor. El vendedor que tiene muchas Draft Orders auto-borradas por Shopify (porque trabaja oportunidades de ciclo largo > 1 año) recibiría pérdidas falsas; el admin que limpia DOs duplicados generaría pérdidas falsas masivas. Ver entrada en `ERRORES.md` ("Cancelado ≠ Perdido").

**Trigger F1→F2 atómico (M7):**
- Solo desde webhook `orders/paid`, NO desde movimiento manual.
- Operación atómica con rollback completo si falla cualquier paso.
- Pre-condiciones validadas antes de ejecutar; si fallan, continúa procesamiento normal del webhook sin trigger.

## Procedimiento de testing local con webhooks

Para testing local de webhooks (M3 y M4), exponer `localhost:3000` a internet con `ngrok` o `cloudflared`:

1. Levantar el dev server: `npm run dev`.
2. En otra terminal, levantar el túnel: `ngrok http 3000` (o `cloudflared tunnel --url http://localhost:3000`).
3. Tomar la URL pública generada y configurar webhooks de prueba de Shopify/Whaapy apuntando a ella.
4. Probar el flujo end-to-end localmente.
5. Al cerrar la sesión, limpiar los webhooks de prueba apuntando a la URL temporal (que dejará de funcionar).

## Timezone

Toda la lógica de fechas usa **America/Mexico_City** vía `luxon`. NUNCA usar `new Date()` directo en lógica de negocio sin pasar por luxon — produce bugs sutiles cuando el servidor está en UTC y la operación es "hoy" en zona horaria del cliente.

**Crons operativos cada hora:** los crons del proyecto (evaluación de reglas de tiempo, reactivación de snoozes) se ejecutan **cada hora**, no cada 15 minutos. Razón: Centr opera con dolores medidos en días, no minutos. Una hora es resolución suficiente operacionalmente y reduce carga de infraestructura. Implicación visible al usuario: un snooze "hasta mañana 9 AM" puede reactivar la card entre 9:00 y 9:59 — aceptable y comunicado.

**Futureproofing DST:** Centr opera en México que no usa DST desde 2022. Si en V2 la plataforma se expande a países con DST (Argentina, Chile), luxon con la zona horaria correspondiente lo maneja automáticamente sin acción adicional. No bloqueante para MVP.

## Hook de claim `organization_id` en JWT (M5-DT-01)

Documentado tras el cierre M5-DT-01 (mayo 2026). Cierra la deuda registrada en `ERRORES.md` ("Supabase Realtime no entrega eventos al browser sin claim organization_id en el JWT").

### Qué resuelve

Sin este hook, `public.current_organization_id()` (migración 0001) devuelve NULL en sesiones de navegador porque el JWT estándar de Supabase Auth NO trae `organization_id` en el nivel raíz. Resultado: todas las RLS policies tenant-aware (migración 0009) se cierran, y Supabase Realtime descarta silenciosamente cada evento `postgres_changes` hacia el browser. El polling fallback de M5 (`PIPELINE_POLLING_FALLBACK_MS`, 30s) cubría el camino feliz pero no es real-time real — el hook lo es.

### Cómo funciona

- **Función SQL:** `public.custom_access_token_hook(event jsonb) returns jsonb` (migración 0017). Resuelve la org activa por precedencia: (1) `auth.users.raw_app_meta_data->>'active_organization_id'` validado contra `public.memberships` (debe ser una membership activa del usuario); (2) fallback a la membership activa más antigua del usuario (`ORDER BY created_at ASC LIMIT 1`); (3) sin membership activa → claims sin tocar (RLS bloquea, correcto).
- **Claim emitido en RAÍZ del JWT**, no dentro de `app_metadata` ni `user_metadata`. La función SQL lee con `auth.jwt() ->> 'organization_id'` (mig. 0001 línea 59).
- **Sincronización con switchOrganization:** `lib/actions/auth.ts` espeja `active_organization_id` en `auth.users.app_metadata` vía `admin.auth.admin.updateUserById()` y fuerza `auth.refreshSession()` para que el JWT se re-emita en el acto. El cookie SSR `centr_active_org` queda en sync (fast-path para `getSession()` server-side).
- **Permisos:** la función es SECURITY DEFINER + EXECUTE concedido sólo a `supabase_auth_admin` (rol que invoca GoTrue). Revocado de public/anon/authenticated — NO es una RPC pública.

### Paso operativo obligatorio post-deploy del hook (NO es código del repo)

Tras aplicar la migración 0017, el hook debe **habilitarse manualmente en el Dashboard de Supabase** — sin este paso la función existe pero NO se invoca al emitir JWT:

1. Supabase Dashboard → Authentication → Hooks → "Customize Access Token (JWT) Claims".
2. Habilitar el hook (toggle).
3. Seleccionar la función: schema `public`, función `custom_access_token_hook`.
4. Guardar.

A partir de ese momento cada nuevo JWT emitido por Supabase Auth lleva el claim `organization_id` en la raíz.

### Invalidación de sesiones existentes

JWT cacheado en navegadores con sesión activa NO recoge el claim hasta que se renueve el access_token (TTL configurable en Supabase, default ~1h) o el usuario haga logout/login. Para forzar la invalidación inmediata en el entorno actual (sin usuarios productivos — Centr no ha sido entregado todavía):

```sql
-- Invalida todos los refresh_tokens activos. Próxima request del navegador
-- falla con 401, middleware redirige a /login, próximo login emite JWT con claim.
DELETE FROM auth.refresh_tokens;
```

Si en futuras rotaciones del hook (cambio de lógica de resolución) hay usuarios productivos, este SQL es destructivo — usar en su lugar un flow de re-login coordinado o esperar a la rotación natural del TTL.

### Validación end-to-end

Una vez habilitado el hook + invalidadas las sesiones:

1. **Login nuevo:** abrir `/login`, autenticarse. Verificar en Supabase Dashboard → Authentication → Users → ver el usuario → "View access token" (o decodificar el JWT del cookie sb-* en DevTools del navegador): el claim `organization_id` debe aparecer en la raíz.
2. **Function SQL desde el browser context:** desde SQL Editor de Supabase, abrir como rol `authenticated` con el JWT del user → `SELECT public.current_organization_id();` → debe devolver la org del user, no NULL.
3. **Realtime delivery:** dos navegadores con users de la misma org → drag manual de una card del pipeline en navegador A → navegador B refleja el cambio en <2s SIN esperar el polling fallback (30s). Es el test que M5-CHK-01 documenta.
4. **Switch de org (sólo users multi-org):** desde el OrgSelector cambiar de org → recargar el pipeline → confirmar que se ven oportunidades de la nueva org y no de la anterior.
5. **User sin membership activa:** crear un user sintético sin filas en `memberships`, intentar acceder al pipeline → RLS debe devolver vacío (no es bug, es comportamiento correcto).

### Anti-patrón a evitar

- **NO** modificar `current_organization_id()` para leer de `app_metadata.organization_id`. La función espera el claim en la raíz; cualquier cambio rompe la consistencia entre Barrera 1 (JWT) y Barrera 2 (setting de sesión server-side, que ya escribe a la raíz vía `set_config`). Si la lógica del hook necesita evolucionar, se cambia el hook, no la función de resolución.
- **NO** retirar del todo la recarga de fondo hasta validar empíricamente que Realtime entrega eventos consistentemente (M5-DT-03). Desde nov-2026 ya NO es incondicional: ver "Recarga de fondo adaptativa" abajo.

## Recarga de fondo adaptativa (Pipeline y Mi Día)

El Pipeline y Mi Día se recargaban **completos cada 30 s, siempre** —pestaña oculta o no, Realtime conectado o no—. Con pestañas abiertas todo el día eso agotó el Active CPU del plan Hobby de Vercel y **el proyecto quedó pausado** (todo respondía `402 DEPLOYMENT_DISABLED`, incluidos los webhooks). El 90% de las peticiones las disparaba la app sola.

La regla ahora vive en `shouldBackgroundRefresh` ([lib/services/realtime-refresh-policy.ts](lib/services/realtime-refresh-policy.ts), puro) y la cablea `useBackgroundRefresh` ([lib/realtime/use-background-refresh.ts](lib/realtime/use-background-refresh.ts)):
- **Pestaña oculta → nada.** Los eventos de Realtime tampoco llaman al servidor: marcan una recarga pendiente que se hace UNA vez al volver.
- **Realtime conectado →** respaldo cada `REALTIME_SAFETY_POLL_MS` (5 min). Los cambios normales siguen llegando al instante; esto solo cubre un evento perdido en silencio.
- **Realtime caído →** cada `PIPELINE_POLLING_FALLBACK_MS` (30 s), como antes.
- **Ráfagas (Pipeline):** los cambios se juntan `REALTIME_BURST_WINDOW_MS`; desde `REALTIME_BURST_FULL_RELOAD_THRESHOLD` tarjetas se hace una recarga completa en vez de N lecturas sueltas.

**Al agregar una pantalla con refresco automático, usar `useBackgroundRefresh` — nunca un `setInterval` incondicional que llame a una server action.** Cada tick es una función de Vercel facturada en CPU. Guard: `tests/realtime-refresh-policy.test.ts` (falla si los hooks vuelven a tener `setInterval`).

## Setup M9.2 — gestión de usuarios, invitaciones y vínculo de login

Documentado al cerrar M9.2 (junio 2026). La pantalla **Admin → Usuarios** gestiona el equipo (roles admin/vendedor, color, estado), invita vendedores nuevos por email, vincula login a asesores existentes (Gina/Pepe) sin duplicarlos, y desactiva con reasignación previa. Modelo: un **asesor ES un `membership` con `role='vendedor'`** (no hay tabla `advisors`); `assigned_advisor_id` de opps/contactos/órdenes apunta a `memberships.id`. El usuario sistema "Histórico" (`is_system_user=true`) nunca se lista.

### Pasos operativos obligatorios (NO son código)

1. **Aplicar la migración 0028** (`repair_auth_user_tokens`) a la BD (SQL Editor / `supabase db push`). Sin ella, "Vincular login" para Gina/Pepe falla con mensaje accionable. Razón completa: ver `ERRORES.md` → "Filas auth.users insertadas por SQL crudo…".

2. **Email de invitaciones (Supabase built-in — decisión del operador en M9.2):** el flujo usa `inviteUserByEmail` (vendedor nuevo) y `resetPasswordForEmail` (vincular login / reenviar). Ambos aterrizan en `/auth/confirm` (página que YA maneja `type=invite|recovery` desde M2). En el Dashboard de Supabase:
   - **Authentication → URL Configuration:** `Site URL` apuntando al dominio de producción; agregar `https://<dominio>/auth/confirm` (y `http://localhost:3000/auth/confirm` para pruebas locales) a **Redirect URLs**.
   - **Authentication → Emails:** confirmar que las plantillas "Invite user" y "Reset password" están habilitadas. El SMTP built-in de Supabase Free tiene rate limits bajos (suficiente para Gina/Pepe/Prueba); si en V2 sube el volumen, configurar SMTP propio o evaluar Resend (requiere aprobación de stack).
   - **Vercel env:** `NEXT_PUBLIC_SITE_URL` con el dominio de producción (el código cae a `http://localhost:3000` si falta — correcto en local, NO en prod).

3. **Vendedor de prueba (validación del milestone):** `npm run maintenance:seed-test-vendor -- --org-slug centr --email vendedor.prueba@centr.test --password '<clave>'`. Crea "Vendedor Prueba" con login inmediato (sin depender de email) para validar la vista de vendedor, reasignación y desactivación SIN tocar a Gina/Pepe. Idempotente.

### Vínculo de login = repair-in-place (no duplicar asesores)

Gina y Pepe ya existen como `memberships` con atribuciones reales pero su fila `auth.users` es un placeholder insertado por SQL crudo. "Vincular login" (1) repara la fila vía el RPC 0028, (2) le fija el email real con `updateUserById` (mismo `user_id`), (3) envía el link de definir contraseña. Como las FKs cuelgan de `membership.id`/`user_id` (que NO cambian), las opps/órdenes atribuidas quedan intactas. **NUNCA** se invita a Gina/Pepe como usuario nuevo (crearía un asesor duplicado y huérfanaría sus atribuciones).

### Correo de vendedor — campo editable permanente (fix junio 2026)

El correo **no es un campo de perfil** — vive solo en `auth.users.email` (es la credencial de login); no hay columna de email en `memberships`/`user_profiles`. El modal Editar usuario lo muestra **siempre visible y editable**, vía `updateUserEmailAction` ([lib/actions/admin-users.ts](lib/actions/admin-users.ts)) que ramifica por estado de la fila auth y SIN tocar el `user_id` (atribución intacta):
- **placeholder** (fila cruda no cargable): repara con el RPC 0028 y fija el email → pasa a "pendiente". Es la misma mecánica que "Vincular login".
- **pending/active**: `updateUserById({ email, email_confirm: true })` (cambio inmediato, sin doble confirmación). Un usuario YA activo iniciará sesión con el correo nuevo — no se invalida su sesión (el RLS depende de `organization_id`, no del email); el admin le comunica el correo nuevo (operativo, no técnico).
- Valida formato (Zod `.email()`) y rechaza **duplicados** (otro `auth.user` con ese correo) por el error de GoTrue. El correo no puede quedar vacío.
- **No envía email automáticamente:** el envío del acceso queda como acción explícita ("Reenviar"/"Invitar"). Flujo del cliente: el admin escribe el correo real cuando Centr lo entregue, guarda, y desde ahí manda la invitación. Audit `user_email_updated`.

### Reasignación manual de oportunidades marcada como manual (no la pisan los hooks)

La reasignación manual (detalle de opp, y el flujo de desactivación) pasa por el núcleo compartido `lib/services/opportunity-reassignment.ts`, que emite el audit `opportunity_reassigned` con `actor_user_id` no nulo — exactamente lo que la guarda del hook `reattribute_postventa_child_advisor` (0022) detecta para NO pisar. La F1 de Venta además está protegida por la regla "solo NULL" (0023): un valor no-NULL (incluida la reasignación manual) nunca se sobrescribe, ni por los hooks de `orders/*` ni por la reconciliación horaria. El guard estático `tests/manual-reassignment-guard-contract.test.ts` asierta que ambos lados (TS que emite, SQL que detecta) siguen hablando el mismo evento — si alguien cambia un string sin el otro, CI falla. **NO** cambiar el string del evento en un lado sin el otro.

### Vista de vendedor — scoping a nivel data (no solo UI)

Un `vendedor` ve solo lo suyo y eso está forzado en la **capa de datos**, no solo ocultando en UI: las actions de pipeline/contactos/dashboard fuerzan `effectiveAdvisorId = membership.id` para no-admins, y los loaders de detalle (`loadOpportunityDetailForDialog`, `loadContactDetail`) verifican que `assigned_advisor_id` coincide con el membership del vendedor antes de devolver datos (si no, audit `*_access_forbidden` + `not_found`, sin filtrar IDs). El layout `app/(dashboard)/admin/*` redirige a no-admins. **NO** exponer una nueva lectura alcanzable por vendedor sin aplicar el mismo scope por asesor.

## Motor de transiciones automáticas de Post-venta (M3v2)

El motor mueve solo las oportunidades de Post-venta por sus 4 primeras etapas según el estado del pedido en Shopify, **leyendo la fila `orders` ya persistida** (hereda LWW). Mapeo confirmado por Centr (no cambiar): pago pendiente→Cotización completada, pago pagado→Pago confirmado, **entrega en curso ("Seguimiento añadido" / en tránsito)→Envío en curso, entrega entregada→Entregado**. **Precedencia entrega > pago**; `partially_paid` = pendiente; `cancelled`/`refunded`/`partially_refunded` → **Caso problemático** (one-way).

**Cambio 0036 — Envío/Entregado por estado de ENTREGA, no preparación:** las etapas 3 y 4 ya NO se rigen por `orders.fulfillment_status` (preparación: ¿se despacharon los ítems?), sino por `orders.delivery_status` (estado de ENTREGA real al cliente, derivado de los fulfillments: `delivered` / `in_progress` / null). Captura **solo-lectura con el scope `read_orders` que ya tenemos** — el cron horario hace **pull** GraphQL del estado de entrega (`fetchOrderDeliveryStatus`) y lo persiste; NO se suscribe el webhook `fulfillments/*` (eso exigiría `read_fulfillments` + re-instalación de la app, innecesario). `fulfillment_status` ya no participa en la decisión. **Anti-retroceso:** dentro de la zona el motor solo AVANZA (nunca baja de posición); el problem-exit queda exento. Detalle e invariantes en `ERRORES.md` ("Motor de transiciones de Post-venta" + "Envío/Entregado por estado de ENTREGA").

### Pasos operativos obligatorios (NO son código del repo)

1. **Aplicar la migración 0032** (`postventa_case_resolution`) a la BD — agrega `resolved_at`/`resolved_by_user_id`/`resolution_note` a `opportunities` (cierre de "Caso problemático"). **Aplicar también la migración 0036** (`orders_delivery_status`) — agrega `orders.delivery_status` (cambio del criterio de envío/entrega).

2. **Poblar `delivery_status` histórico (cambio 0036) ANTES del dry-run del motor.** Las opps históricas no tienen el estado de entrega poblado; sin esto el dry-run del motor las vería sin señal de entrega. Read-only con `--dry-run` primero:
   ```
   npm run maintenance:backfill-order-delivery-status -- --org-slug centr --dry-run
   npm run maintenance:backfill-order-delivery-status -- --org-slug centr
   ```
   Hace pull del estado de entrega vía `read_orders` y persiste `orders.delivery_status` (NO mueve etapas). Idempotente.

3. **Dry-run del motor ANTES del primer backfill real.** La primera corrida del cron mueve TODAS las opps históricas a la vez sobre datos de producción. Revisar primero, sin mover nada:
   ```
   npm run maintenance:preview-postventa-transitions -- --org-slug centr
   ```
   El preview es read-only y comparte la función de decisión (`decidePostventaStageMove`) con el run real → lo que lista es bit-a-bit lo que ejecutaría. La línea de estado muestra `del=` (delivery_status, el criterio nuevo) y `ful=` (preparación, solo contexto). Validar que cada opp caiga en la etapa correcta según su entrega.

4. **Kill switch — habilitar SOLO tras revisar el dry-run.** Los dos puntos de entrada automáticos (cron `postventa-transition-engine-hourly` + hook inline en `orders.ts`) están gateados por `POSTVENTA_ENGINE_ENABLED` (default OFF). Sin `POSTVENTA_ENGINE_ENABLED=true` en Vercel env, el motor no mueve nada — el deploy es seguro. Tras el sign-off del dry-run, setear `POSTVENTA_ENGINE_ENABLED=true` en Vercel y el motor se activa en el siguiente tick. El preview dry-run y el cierre manual de casos NO se gatean (funcionan con el flag en OFF). Durante el backfill de M11 el motor además se suprime por `organizations.backfill_in_progress`.

### Cierre de casos ("Caso problemático" → archivado)

Un caso cancelado/reembolsado aterriza en "Caso problemático" (sumidero del motor). Una persona lo resuelve desde el detalle de la opp (botón "Marcar caso como resuelto", visible solo ahí, para asesor asignado o admin): setea `resolved_at` **sin cambiar la etapa** (flag ortogonal, patrón "cancelado ≠ perdido"). El caso se archiva de las vistas activas pero sigue consultable en la vista "Casos resueltos" (toggle del toolbar, solo Post-venta) y por búsqueda de orden/contacto. Sin reopen en MVP — el flag permite des-setear en V2 si Centr lo pide.

## Customer Success en Post-venta — segunda ranura de asignación (migración 0047)

Una oportunidad de Post-venta tiene **dos personas**, no una: el **asesor** (`assigned_advisor_id`, el vendedor que cerró la venta — se hereda de la F1 y NO se toca) y el **Customer Success** (`customer_success_membership_id`, quien atiende el caso). Son ejes independientes: el CS se **suma**, nunca reemplaza al asesor.

**Un solo Customer Success por oportunidad es estructural**, no una regla a hacer cumplir: la ranura es UNA columna, así que asignar otro sustituye al anterior por construcción. Semántica exclusiva de Post-venta — en Venta y Outbound la columna queda NULL y el servicio rechaza la asignación (`not_postventa`).

**Un Customer Success NO es un asesor.** Las dos ranuras son independientes: un CS NUNCA entra al selector de asesor, al round-robin de leads, al mapeo de tags ni al mapeo de agentes de Whaapy. El catálogo de CS es `listActiveCustomerSuccess`, cableado al rol `customer-success`; el de asesores filtra por `is_advisor`. (0050 cambió ese filtro, que antes era `role='vendedor'` — la separación con CS no cambió: el rol `customer-success` nace con la ranura de asesor apagada. Ver "La ranura de ASESOR es independiente del rol".)

**Auto-asignación — vive en un trigger de BD a propósito.** Las opps de Post-venta nacen por cuatro vías y una es SQL puro (el trigger F1→F2 de 0027, al pagarse la orden); las otras tres son el webhook de Whaapy Post-venta, la reapertura de casos y el backfill. `tg_opportunity_default_customer_success` (BEFORE INSERT OR UPDATE OF funnel) las cubre todas con una sola regla, y **solo rellena cuando la columna viene NULL** — jamás pisa una asignación manual ni el CS que hereda una reapertura.

**Quién es el CS por defecto:** se ancla por `membership_id` estable en `organizations.config.postventa.customer_success_membership_id` (mismo patrón que `postventa.resolver_user_id`). Editar nombre o email de la persona NO cambia el ancla. Precedencia de `default_customer_success_membership_id(org)`: ancla válida (membership activo con `role='customer-success'`) → CS activo más antiguo de la org → NULL (una org sin el rol, como Rustr, no recibe nada). **Cambiar de persona es un UPDATE, no un deploy:**

```sql
UPDATE organizations
SET config = jsonb_set(config, '{postventa,customer_success_membership_id}',
                       to_jsonb('<membership_id>'::text))
WHERE slug = 'centr';
```

**Permisos:** asignan/cambian el CS los roles con `data_scope='all'` (admin/superadmin/SDR) y el propio rol `customer-success` (`canAssignCustomerSuccess` en `lib/auth/capabilities.ts`). Un vendedor lo VE en la card y en el detalle, pero no lo cambia. Audit obligatorio `opportunity_customer_success_assigned`. **NO** reusar `opportunity_reassigned`: ese evento es el contrato "reasignación manual del asesor" que los hooks 0022/0023 leen para no pisar la atribución.

**Dónde se ve:** badge "CS" en la card del kanban (todos los roles), línea en el header del detalle de la oportunidad, botón "Asignar/Cambiar Customer Success" en el pie del detalle, y filtro "Todos los Customer Success" en la barra del pipeline (solo en Post-venta y para roles que ven toda la org). El filtro se limpia al cambiar de funnel — si no, quedaría un filtro activo invisible que vacía el tablero.

**Acoplamiento a vigilar:** la key `'customer-success'` está hardcodeada en TS (`CUSTOMER_SUCCESS_ROLE_KEY`) y en SQL (0047). Renombrar el rol de un solo lado desconecta la feature en silencio; lo cubre el guard `tests/customer-success-sql-contract.test.ts`.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0047.** Además de crear la columna, el trigger y la función, la migración **siembra el ancla** con el Customer Success activo más antiguo de cada org (en Centr, Elías) y **backfillea todas las opps de Post-venta existentes** que no tengan CS. No requiere script aparte ni pasos manuales posteriores. Es idempotente y no destructivo: nunca pisa un ancla ya puesto ni un CS ya asignado.

## La ranura de ASESOR es independiente del rol (migración 0050)

Una persona tiene **dos ejes**, no uno: el **rol** dice qué ve y qué alcanza (`allowed_tabs` + `data_scope`, 0039), y la ranura **`memberships.is_advisor`** dice si **opera cartera comercial** (aparece en el selector de asesor, el mapeo de tags de Shopify, el mapeo de agentes de Whaapy, el desglose por vendedor del dashboard y las metas).

**Por qué existe:** hasta 0050 ambas cosas eran la misma — todo el sistema listaba asesores con `role='vendedor'`. Ese atajo asumía que el rol es el puesto ÚNICO de la persona, y se rompe con el primer ascenso real: una vendedora con cartera viva que pasa a líder/admin y **sigue vendiendo**. Al cambiarle el rol desaparecía en silencio de todo lo anterior. La cartera nunca se perdió (las FK cuelgan de `membership.id`, que no cambia), pero dejaba de ser asignable y sus ventas nuevas dejaban de atribuírsele. Cubre también a una dirección que cotiza sin ser vendedora de planta.

**Invariantes (trigger `memberships_sync_is_advisor`, BEFORE INSERT OR UPDATE OF role):**
- **Vendedor ⇒ asesor.** El rol `vendedor` fuerza la ranura encendida; no es un toggle para él (la action rechaza apagarla y la UI no la ofrece).
- **Salir de vendedor NO apaga la ranura.** Es exactamente el ascenso. Solo el admin la apaga a mano desde Admin → Usuarios, y la action lo **bloquea si quedan oportunidades activas** sin reasignar.
- **Ningún otro rol la enciende solo.** Un Customer Success, un SDR o un admin nacen con `is_advisor = false` — 0047 sigue intacto: ser CS no es ser asesor (son dos ranuras distintas sobre la misma opp de Post-venta). Encenderla es una acción explícita.

**Dónde se opera:** Admin → Usuarios → Editar usuario, casilla "Opera oportunidades como asesor" (visible solo para roles distintos de vendedor). El listado marca a esas personas con el badge "También asesor". El toggle de reparto round-robin ahora depende de la ranura, no del rol. Audit `user_advisor_slot_updated`.

**Acoplamiento a vigilar:** las cuatro lecturas de asesores de [lib/db/users.ts](lib/db/users.ts) (`listActiveRealVendors`, `listRealVendorsForMapping`, `listRotationEligibleVendors`, `findActiveMembershipIdByWhaapyAgentId`) y el RPC `handoff_outbound_opportunity` filtran por `is_advisor`. **Al agregar cualquier lectura de "quién puede recibir u operar oportunidades", filtrar por la ranura — nunca por `role`.** Reintroducir el filtro por rol es invisible para `tsc` y para la suite mockeada; lo cubre el guard `tests/advisor-slot-contract.test.ts`.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0050.** Además de crear la columna, el trigger y re-CREAR el RPC de handoff, hace **dos backfills**: (a) todo `role='vendedor'` queda con la ranura encendida — cero cambio de comportamiento; (b) **quien YA tiene cartera queda como asesor aunque su rol ya no sea vendedor** (existen filas suyas en `opportunities`, `orders`, `contacts`, `goals` o `tag_mappings`). El backfill (b) es el correctivo de quien fue ascendido ANTES de la migración.

Está **dirigido por datos a propósito: no nombra ninguna organización.** Corrige cada tenant donde la persona tenga historia (Centr y Rustr) y deja intacto aquel donde nunca ha operado — una membresía recién creada en un tenant nuevo (p. ej. Centr Colombia) NO se enciende sola. Es idempotente y no destructivo: no toca ni una fila de negocio, solo vuelve visible a quien ya era dueño de ella. Tras aplicarla, verificar en Admin → Usuarios que quien deba operar cartera trae el badge "También asesor", y en el Dashboard que reaparece en el desglose por vendedor.

## Ranura de atribución: un "vendedor" que no es una persona (Dirección)

En Centr existe la membresía **"Dirección"**: rol `vendedor`, `is_advisor = true`, activa, **sin login** (auth user sin contraseña, correo interno `direccion@centr.centrhub.local`). No es una persona — es el **canal de venta de la dirección**, que la dirección pidió medir junto a los vendedores aunque no tenga meta propia.

**Por qué una membresía y no un campo nuevo:** toda la atribución del sistema cuelga de `memberships.id` (pedidos, oportunidades, contactos, metas, desglose del dashboard). Un canal que quiere verse "como un vendedor más" ES una membresía; cualquier otra forma obligaría a ensanchar cada una de esas lecturas.

**NO es usuario sistema.** `is_system_user = true` (el usuario "Histórico") queda FUERA del selector de asesor, del mapeo de tags y de las metas — exactamente lo contrario de lo que se busca aquí. La ranura es un usuario normal cuyo login simplemente nunca se activó; si algún día esa persona necesita entrar, se le cambia el correo desde Admin → Usuarios (repair-in-place, mismo `user_id`) y **la atribución acumulada se conserva**.

**Etiquetas mapeadas a la ranura:** `Dirección`, `VentaDirección` y `Fer` (el histórico personal de la misma persona). Al mapearlas como `vendor` se corrió el re-proceso retroactivo: 80 pedidos, $11.3M que estaban **sin asesor** pasaron a Dirección.

**Guarda del re-proceso:** `reattributeOrders` ([lib/db/tag-aggregation.ts](lib/db/tag-aggregation.ts)) **PISA** el asesor actual — no es "solo NULL" como los hooks 0022/0023. Por eso `maintenance:seed-attribution-slot` **se niega a re-procesar una tag si alguna de sus órdenes ya tiene otro asesor** y la lista para decidir a mano (en Centr quedó fuera un pedido con doble etiqueta). Al re-procesar desde Admin → Mapeo de tags esa guarda NO existe: la pantalla re-atribuye todo lo que lleve la tag.

**Consecuencia a comunicar:** esos pedidos no tienen oportunidad ligada, así que Dirección aparece con **monto vendido pero con cero cotizaciones y cero ganadas** (y sin % de cierre). Es correcto: es venta directa etiquetada, no pipeline trabajado.

### Paso operativo (NO es código del repo)

Para replicarlo en otra organización:
```
npm run maintenance:seed-attribution-slot -- --org-slug <slug> --name "Dirección" --email direccion@<slug>.centrhub.local
npm run maintenance:seed-attribution-slot -- --org-slug <slug> --name "Dirección" --email direccion@<slug>.centrhub.local --apply --reprocess
```
El primer comando es dry-run (imprime qué crearía y cuántos pedidos movería). Idempotente: si la membresía ya existe, solo asegura los mapeos.

## Metas: el SUJETO es explícito, y la venta orgánica es una cubeta más (migración 0051)

Una meta tiene un **sujeto** (`goals.subject`): `team` (toda la organización), `advisor` (un vendedor) u `organic` (la venta que entra sola por la tienda online). Antes el sujeto se INFERÍA de `advisor_membership_id IS NULL` = equipo; ese truco alcanzaba para dos sujetos y se rompió con el tercero, que también va sin vendedor.

**Por qué existe:** la dirección reparte la meta mensual en cubetas — "de los 7 millones, 1 es orgánico y el resto se divide entre los vendedores". Sin poder expresar la cubeta orgánica, el desglose no cuadra contra el total.

### "Orgánica" es el ORIGEN del pedido, NUNCA la ausencia de asesor

Shopify marca el origen en `source_name`, que la plataforma persiste en `orders.source`. En Centr solo aparecen dos valores: `web` (tienda online) y `shopify_draft_order` (cotización de un vendedor). La constante es `ONLINE_ORDER_SOURCE` en [lib/services/dashboard-metrics.ts](lib/services/dashboard-metrics.ts).

**Medido en producción: de 947 pedidos, 578 no tienen asesor pero solo 287 son `web`.** Los otros 291 son cotizaciones donde el vendedor no puso su etiqueta. Usar "sin asesor" como criterio metería esa venta en la cubeta orgánica e inflaría el canal a costa de las metas individuales. Guard: `tests/goal-organic-subject.test.ts` asierta que `tallyOrganic` NO menciona `assigned_advisor_id`.

**Métrica única:** la meta orgánica solo admite `amount`. Una venta orgánica no lleva cotización enviada ni oportunidad trabajada, así que `quotes` y `won` marcarían cero por definición. Está bloqueado en tres capas: CHECK `goals_organic_amount_only` (0051), `goalInputSchema`, y la celda deshabilitada en Admin → Metas.

**Un vendedor NO ve la meta orgánica** (ni la de equipo): no es de nadie en particular. El scoping vive en `loadVendorGoalProgress`, no en la UI.

**`GoalScope` es un tipo APARTE de `Scope`** a propósito. `Scope` gobierna el dashboard entero (KPIs, breakdown, filtros); ensancharlo para un caso exclusivo de metas arrastraría `organic` a rutas donde no significa nada.

**El histórico también lleva el sujeto.** `goal_results` heredaba la misma inferencia y su índice único de equipo era `(org, metric, month) WHERE advisor IS NULL`. Con una meta de equipo Y una orgánica del mismo monto, el cron mensual habría intentado insertar dos filas en ese índice y **el snapshot del mes entero habría fallado** por violación de unicidad.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0051.** Agrega `subject` a `goals` y a `goal_results`, backfillea (`advisor_membership_id IS NULL` → `team`, si no `advisor` — cero cambio de comportamiento), instala los CHECK del sujeto y reemplaza los índices únicos por unos separados por sujeto. Es idempotente y no destructivo.

Después, el admin captura el reparto en Admin → Metas: un renglón por vendedor, uno de equipo y el de "Venta orgánica (tienda online)".

## Dashboard y Metas: mes en curso, % de cierre y leads que compraron (migración 0053)

**Metas en vivo.** Admin → Metas → "Avance por mes" muestra el **mes en curso calculado en vivo** (etiqueta "· en curso", abierto por defecto) además de los meses cerrados. El snapshot mensual (`goal_results`) solo se escribe al CERRAR el mes, así que sin esto el único mes que todavía se puede corregir nunca aparecía. Usa `loadAdminGoalProgress` — la misma definición que la tarjeta "Metas del mes" del Dashboard — para que ambas pantallas no diverjan. La tarjeta del Dashboard sigue sin responder al filtro de periodo (siempre mes en curso).

**Un mes CERRADO también se recalcula — el snapshot ya no decide lo que se muestra.** `goal_results` se congela el día 1 a primera hora, y para entonces hay ventas del mes que todavía no terminan de pagarse: su `paid_at` cae dentro del mes pero se liquidan días después. **Medido en Centr: 68 pedidos liquidados después de cerrar su mes.** Solo en octubre eso dejaba al equipo **$2.05M por debajo de lo real** — $5,144,534 congelados contra $7,194,193 reales (a Pepe le faltaban dos pedidos del día 30 por $1,186,950; septiembre $366k, agosto $955k, julio $156k). Y la MISMA pantalla se contradecía: "Ver pedidos" siempre recalculó, así que la tabla no cuadraba con su propia barra — exactamente lo que esa sección promete que no puede pasar.

Hoy `MonthHistory` pide el logrado recalculado (`loadGoalAchievementsForMonth`, lazy al abrir el mes, mismo patrón que el % de cierre) y sustituye solo ese número. **La META sí se queda congelada**: es el objetivo que estaba puesto al cerrar, y recalcularlo con el objetivo de hoy reescribiría el pasado. Si el recálculo falla, la barra se queda con lo congelado — vaciarla sería peor. `goal_results` sigue escribiéndose: es el registro de auditoría del cierre, ya no la fuente de la pantalla.

**Consecuencia a comunicar:** un mes cerrado puede SUBIR cuando alguien liquida tarde. Es correcto —la venta fue de ese mes— pero sin avisarlo se lee como otra inconsistencia del tablero.

**Quien VENDIÓ sin tener meta también aparece, y sin barra.** Los renglones de "Avance por mes" salen de las metas capturadas, así que un sujeto con venta y sin objetivo era invisible en esta pantalla aunque su monto sí sumara al equipo — el caso concreto es la ranura de atribución **Dirección**, que la dirección pidió medir pero a la que nunca se le pone meta. Hoy se sintetiza un renglón con su monto (del mismo recálculo que las barras) y su "Ver pedidos", marcado **"Sin meta asignada"**: sin barra ni porcentaje, porque **pintar una barra al 0% contra un objetivo que nadie puso sería mentir** — es la misma razón por la que el % de cierre no usa el semáforo. Solo se sintetiza cuando el logrado es > 0 (un renglón en ceros para quien no vendió es ruido) y solo para `amount` (es la única métrica donde una venta sin meta significa algo). Aplica también al mes en curso: por eso el recálculo se pide para TODOS los meses, no solo los cerrados.

**% de cierre de cotizaciones — AUTOMÁTICO, sin objetivo.** Nació en 0053 como métrica de meta capturada (`close_rate`), pero la dirección pidió no poner el número: ahora **se calcula solo** para el equipo y cada asesor —cotizaciones del mes, cuántas ya se ganaron/pagaron y el % (100 cotizaciones y 30 pagadas = 30%)— y la meta de **cotizaciones enviadas** también se retiró por lo mismo. Solo `won` y `amount` llevan objetivo (`EDITABLE_GOAL_METRICS` en `lib/metas/schema.ts`); el schema rechaza capturar las otras dos, y el avance en vivo y el snapshot mensual ignoran las filas viejas de `quotes`/`close_rate` que sigan en `goals` (no hace falta borrarlas). Se ve en la tarjeta "Metas del mes" (columna "% cierre"), en Mi Día y en Admin → Metas → "Avance por mes", que ofrece los últimos 6 meses aunque no tengan metas: el % de un mes cerrado **no se congela**, se recalcula de los datos (`loadCloseRatesForMonth`), porque una cotización de julio pagada en septiembre sí mejora el cierre de julio. Su barra (`CloseRateBar`) **no usa el semáforo**: rojo/amarillo/verde miden avance contra un objetivo y aquí no lo hay. Es **por cohorte**: de las cotizaciones CREADAS en el mes, cuántas ya se ganaron (`opportunities.won_at` sobre la misma opp de la cotización). NO es "ganadas del mes ÷ cotizaciones del mes", que mezcla cierres de cotizaciones de meses anteriores y puede pasar de 100%. **Consecuencia a comunicar:** en el mes en curso arranca bajo y sube conforme cierran (medido en Centr: jul 51%, ago 53%, sep 38% a mitad de mes). La venta orgánica no lo tiene (no cotiza). La definición única vive en `lib/metas/achievement.ts` (`closeRateOf`), módulo puro que sale del mismo tally por cohorte que el desglose del Dashboard.

**"Tasa de éxito" ≠ "% de cierre".** El KPI del Dashboard antes llamado "Win rate" es ganadas ÷ (ganadas + perdidas) y hoy marca ~93% porque el equipo casi no mueve oportunidades a "Perdida" — el denominador está vacío. Se renombró a **Tasa de éxito** justamente para que no se confunda con el % de cierre de cotizaciones, que es el indicador que sí mide efectividad.

**Leads que compraron.** De los leads que entraron en el periodo, cuántos corresponden a una persona con al menos un pedido pagado desde el inicio del periodo. Se liga **por contacto, no por oportunidad**: el lead vive en una opp "Lead nuevo" y la venta se cierra en OTRA (la de la cotización de Shopify). **Los leads archivados por absorción SÍ cuentan** (`ABSORPTION_CANCELLATION_SOURCE` en `lib/constants`, compartida con `opportunity-absorption`): un lead que avanza a cotización se cancela, y excluir canceladas borraba justo a los que avanzaron — en agosto 2026, 9 de 23 leads y 3 de las 4 compras. Esto también corrige el KPI "Leads" (antes 14, real 23). **Límite conocido:** si la persona quedó como dos contactos distintos (ver duplicados en `ERRORES.md`), su compra no se liga al lead.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0053 ANTES de desplegar.** Amplía el CHECK de `metric` en `goals` y `goal_results` a `close_rate` y acota su objetivo a 0–100. Hoy ya no se capturan metas de `close_rate` (el % es automático), pero las filas guardadas antes del cambio siguen en BD y dependen de ese CHECK. Localiza los CHECK viejos de 0031 por definición (se crearon sin nombre) y nunca toca el invariante de orgánica de 0051. Idempotente.

## Montos de venta: subtotal, no total

**Toda métrica de venta se mide por el SUBTOTAL de Shopify** — Venta cobrada, serie por mes, metas de monto (asesor, equipo y orgánica), Leads que compraron, indicadores del contacto — y el monto de la oportunidad (`actual_amount`, que alimenta Pipeline $ y pérdidas por motivo) nace del subtotal de la cotización o del pedido. Pedido de la dirección: el envío no es venta del vendedor.

El `subtotal_price` de Shopify **ya viene con los descuentos restados** y sin envío (verificado en pedidos y borradores reales: productos − descuento = subtotal). **NO restar `discount_amount` encima** — se contaría dos veces. Centr maneja precios con IVA incluido, así que el subtotal lleva IVA, igual que antes el total. `orders.total_amount` se sigue guardando y solo se muestra como dato del pedido (timeline). Guard: `tests/amount-subtotal-contract.test.ts`.

### Paso operativo obligatorio (NO es código del repo)

**Corregir el monto de las oportunidades existentes**, dry-run primero:
```
npm run maintenance:recompute-opportunity-amounts-subtotal -- --org-slug centr
npm run maintenance:recompute-opportunity-amounts-subtotal -- --org-slug centr --apply
```
Toma el subtotal del pedido local si existe; si no, del borrador vía Shopify (read-only). Borradores que ya no existen en Shopify se reportan y no se tocan. Idempotente, con audit `opportunity_amount_recomputed_to_subtotal`. Las métricas que salen de `orders` NO necesitan correctivo: `orders.subtotal` ya estaba poblado. Los snapshots de `goal_results` de meses ya cerrados quedan con el criterio anterior.

## Anticipos: cada mitad se registra en SU mes (migración 0055)

Centr cobra una parte por adelantado y el resto después, y lo marca con una etiqueta de Shopify. **Regla confirmada por la dirección: el anticipo cuenta en el mes en que entró y el resto en el mes en que el pedido se finaliza.**

**El porcentaje sale del NOMBRE de la etiqueta** (`Anticipo50%`, `Anticipo60%`, `anticipo 40 %`…), no de una configuración: crear una etiqueta nueva en Shopify basta para que el sistema la respete, sin deploy ni captura. La definición vive en `lib/services/revenue-recognition.ts` (módulo PURO): `advancePercentFromTags` + `recognitionSlices`.

**`settled_at` (0055) es la pieza que faltaba.** `paid_at` guarda el `processed_at` de Shopify —cuándo se PROCESÓ el pedido— y **un pedido `pending` ya lo trae**, así que no sirve para fechar la segunda mitad. `settled_at` se sella cuando `financial_status` pasa a `paid`, **solo si está NULL**: un cambio de nota dispara `orders/updated` y no debe correr esa fecha.

**Un pedido `pending` CON etiqueta de anticipo sí cuenta su anticipo** (antes marcaba cero, y eso era lo que la dirección quería corregir). Por eso las consultas de venta ya **no filtran por estado**: traen candidatos por dos ventanas (`paid_at` o `settled_at` dentro del periodo, sin cancelados) y es `recognitionSlices` quien decide qué aporta cada pedido. Estados fuera de `paid`/`pending`/`partially_paid` (reembolsado, anulado) no aportan nada.

**La unidad que suman las métricas ya no es el pedido sino la PORCIÓN reconocida** (`loadRevenueEntries` en dashboard-metrics): cada porción viaja con la atribución del pedido y con la fecha que decide su mes, de modo que el KPI, la serie por mes, el desglose por vendedor, las metas de monto y la venta orgánica siguen sumando igual. El desglose "Ver pedidos" aplica el MISMO reparto y marca la fila con "anticipo 50%" / "liquidación 50%" — si divergieran, la tabla no cuadraría con su propia barra.

**Límite conocido:** "Leads que compraron" sigue contando por pedido pagado, no por porción — un lead con solo el anticipo entregado todavía no figura como compra.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0055 ANTES de desplegar.** El código selecciona `settled_at`; sin la columna, las consultas del Dashboard fallan. La migración backfillea `settled_at = paid_at` en lo ya pagado, así que **ningún número histórico se mueve**: las dos mitades de un pedido viejo caen en el mismo mes. El criterio nuevo aplica de aquí en adelante.

## Un pedido CANCELADO no es venta (aunque siga "pagado")

**Shopify permite cancelar un pedido SIN reembolsarlo, y en ese caso `financial_status` se queda en `paid`.** Filtrar solo por `financial_status = 'paid'` deja entrar ventas revocadas. Medido en Centr: **18 pedidos cancelados sumaban $5,214,312** al KPI de venta — entre ellos uno de $1.88M y el par de un cliente al que se le rehizo el pedido (se canceló el de julio y se creó otro en septiembre por el mismo monto, así que la venta se contaba dos veces).

La regla ya existía en `sumPaidOrdersForContact` (indicadores del contacto, con su comentario R5) pero **faltaba en las consultas que alimentan los números de la dirección**. Hoy la aplican las cinco: `listPaidOrdersInPeriod` (KPI de venta, serie por mes, desglose por vendedor y metas de monto), `listPaidOrdersForContactsSince` ("Leads que compraron"), `listPaidOrderDetailsInPeriod` (exportación), `sumPaidOrdersForContact` y `sumPaidRevenueBetween`.

**Al agregar cualquier consulta de venta, filtrar `cancelled_at IS NULL` junto con `financial_status`.** Es invisible para `tsc` y para la suite mockeada; lo cubre el guard `tests/revenue-excludes-cancelled-orders.test.ts`.

**NO confundir con la cancelación de OPORTUNIDADES** (migración 0014, "Cancelado ≠ Perdido"): ahí la regla es la contraria — cancelar una opp NO quita el revenue, porque el pedido sí se cobró. Son dos cancelaciones distintas: la de la opp es administrativa; la del PEDIDO significa que Shopify revocó la venta.

**Consecuencia a comunicar:** al corregirlo, los meses ya reportados BAJAN (en Centr: abril −$2.69M, julio −$1.09M, mayo −$523k, marzo −$434k). No es que el sistema "pierda" venta: es venta que nunca debió contarse.

## Contactos duplicados: fusión automática lead → cliente (migración 0054)

**El problema.** El vendedor crea el cliente en Shopify al vuelo —al cotizar— solo con nombre o correo, y le agrega el teléfono minutos después. `customers/create` llega sin teléfono, no empata con el lead que ya existía (WhatsApp o formulario) y nace una segunda tarjeta. Cuando el teléfono llega por `customers/update`, el contacto ya existe por su `shopify_customer_id` y nadie vuelve a buscar coincidencias. Verificado en los webhooks crudos.

**La corrección.** El worker de `customers/update`, cuando el cliente RECIBE o cambia teléfono, llama a `mergeDuplicateLeadIntoClient` ([lib/services/contact-lead-merge.ts](lib/services/contact-lead-merge.ts)). La decisión (`decideLeadClientMerge`, pura y testeada) fusiona solo si:
- el cliente tiene Shopify y el otro contacto NO — **dos clientes de Shopify nunca se fusionan** (un contacto no puede ligarse a dos customers; esos se unen primero en Shopify);
- son **exactamente dos** contactos con ese teléfono;
- no chocan identidades de Whaapy;
- los **nombres son compatibles** (el nombre de pila de uno aparece en el otro). No es opcional: en Centr hay pares con el mismo teléfono que son personas distintas, incluso con el mismo apellido.

La parte atómica vive en el RPC `merge_lead_contact_into_client`: revalida todo bajo lock (incluido que el lead no tenga pedidos), mueve las **seis** tablas que apuntan al contacto, libera el id de Whaapy del lead antes de dárselo al cliente, completa los datos del cliente solo donde le faltan (nunca pisa) y borra el lead. Después el servicio guarda la foto completa del lead en el audit `contact_lead_merged_into_client` y archiva su "Lead nuevo" frente a la cotización del cliente con la absorción existente (trigger `contact_merge`). Si la fusión falla, el webhook NO falla: queda audit `contact_lead_merge_failed`.

**`activities` sigue inmutable.** Su bloqueo impedía mover el historial y también borrar el lead (la cascada lo disparaba). 0054 lo reemplaza por `tg_activities_guard`: DELETE bloqueado siempre; UPDATE solo re-apunta `contact_id` y solo con la bandera transaccional `centr.contact_merge`, que el RPC enciende únicamente alrededor de ese update.

**Acoplamiento a vigilar:** si una migración nueva agrega una columna con `references public.contacts`, la fusión TIENE que moverla. `tests/contact-lead-merge-sql-contract.test.ts` descubre esas tablas leyendo las migraciones y falla si el RPC no las re-apunta.

### Pasos operativos obligatorios (NO son código del repo)

1. **Aplicar la migración 0054 ANTES de desplegar.** Sin ella el worker intentaría llamar un RPC inexistente (no tumba el webhook, pero ninguna fusión ocurre y se llena el audit de `contact_lead_merge_failed`).
2. **Correctivo de los duplicados que ya existen**, dry-run primero:
   ```
   npm run maintenance:merge-duplicate-leads -- --org-slug centr
   npm run maintenance:merge-duplicate-leads -- --org-slug centr --apply
   ```
   Aplica la misma decisión y el mismo RPC que el worker. Medido antes de 0054: en Centr fusionaría exactamente 3 pares (cada lead con 0 pedidos y 1 oportunidad); en Rustr, ninguno.
3. Verificar con `npm run maintenance:inspect-duplicate-contacts -- --org-slug centr`: los grupos `cliente+lead` deben bajar a 0. Los `cliente+cliente` NO cambian (son de Shopify).

## Admin → Integraciones (migración 0046)

Pantalla admin-only que gestiona las TRES conexiones externas —**Shopify**, **Whaapy Venta** y **Whaapy Post-venta**— sin tocar código, `.env.local`, Vercel env ni SQL: capturar/rotar credenciales, editar el identificador de cada sistema, probar la conexión, desconectar y reemplazar. Los dos Whaapy siguen siendo proveedores **separados** (namespace de Vault, discriminador y endpoint propios).

**Dónde vive cada cosa (sin cambios de fondo):** las credenciales siguen en `organizations.vault_keys` (solo `service_role`); los discriminadores siguen en `organizations` (`shopify_store_domain`, `whaapy_business_id`, `whaapy_postventa_business_id`). Lo nuevo es `integration_connections`: **una fila por (org, proveedor) con metadata NO secreta** — estado, últimos 4 de cada credencial, callback, resultado del último test y `generation`. La pantalla lee SOLO esa tabla, así que ningún bug de presentación puede filtrar un secreto. Los campos de credencial son **write-only**: no existe getter que devuelva un valor guardado.

### Fail-closed: el env ya NO es respaldo de credenciales

Los getters del Vault (`getShopifyClientId`, `getWhaapyApiKey`, …) **ya no caen a variables de entorno**. Una organización sin credenciales propias antes autenticaba en silencio con las de la primera; ahora lanza `VaultMissingCredentialError`. Detalle y guard en `ERRORES.md` ("El fallback a env de las credenciales era un fallo de aislamiento multi-tenant").

### Pasos operativos obligatorios (NO son código del repo)

1. **Materializar env → Vault ANTES de desplegar.** Medido en producción antes del cambio, Centr tenía `vault_keys.shopify` VACÍO y `whaapy.api_key` ausente: operaba por env. Sin este paso, Shopify y Whaapy Venta quedan mudos al desplegar.
   ```
   npm run maintenance:adopt-env-credentials -- --org-slug centr --dry-run
   npm run maintenance:adopt-env-credentials -- --org-slug centr
   ```
   Idempotente y no destructivo (nunca pisa lo que ya está en Vault). Es seguro correrlo **antes** del deploy: el código vigente ya prefiere Vault sobre env, así que copiar los mismos valores no cambia comportamiento. El `--dry-run` imprime el estado del Vault (solo nombres de credencial, nunca valores) — es el chequeo previo.

2. **Aplicar la migración 0046.** Crea `integration_connections` + RLS, backfillea una fila por proveedor con el estado real, agrega los RPC `count_integration_linked_rows` y `replace_integration_connection`, siembra la pestaña `admin-integraciones` en los roles admin/superadmin existentes y re-CREA `bootstrap_organization` (desde la VIGENTE 0041) para que las orgs nuevas nazcan con la pestaña y sus filas de conexión.

3. **Capturar en la pantalla lo que el script no puede recuperar.** Whaapy muestra sus secretos una sola vez: `whaapy.webhook_secret` (si se recreó el webhook) y, en Post-venta, `webhook_secret`/`inbound_token`. Verificar el estado final en Admin → Integraciones y usar **Probar conexión** en las tres tarjetas.

### Qué pasa con los datos al cambiar una conexión

- **Rotar una credencial del mismo sistema:** sin impacto en datos. Cambiar el Client Secret invalida además el `access_token` cacheado (se re-obtiene con el secret nuevo).
- **Desconectar:** borra credenciales y **nada más**. Ningún id externo se toca, ninguna fila de negocio cambia; reconectar el mismo sistema restaura el enlace tal cual.
- **Reemplazar (sistema externo DISTINTO):** bloqueado mientras existan filas enlazadas, salvo por el flujo explícito con dry-run + palabra de confirmación (`reemplazar`) + **reconocimiento de respaldo**; las dos últimas se revalidan en backend (un gate de UI no es una garantía) y el rechazo NUNCA llega a invocar el RPC. Ejecuta el RPC atómico que desenlaza toda identidad externa del proveedor. **Desenlazar no es borrar:** oportunidades, pedidos, montos, etapas, historial y asesores quedan intactos. Tras un reemplazo hay que rehacer el mapeo de Admin → Agentes Whaapy (Venta) y volver a capturar credenciales.

  **Es la ÚNICA acción de la pantalla que un rollback de código NO deshace** y esta base **no tiene respaldos automáticos** (Supabase Free — ver "Backups"). El modal lo dice explícitamente y exige marcar "tengo un respaldo reciente" antes de habilitar el botón; queda audit `integration_replace_backup_acknowledged` (quién lo declaró) ANTES de tocar nada, de modo que el intento queda registrado aunque el RPC reviente y revierta. **Tomar `pg_dump` antes del primer uso.** Guard: `tests/admin-integrations-replace-guards.test.ts`.

### Observabilidad del ingreso

El endpoint de Shopify ahora persiste cada request en `whaapy_raw_webhooks` (`endpoint='shopify'`) con `exit_reason` por cada camino de salida, igual que Whaapy desde M4. La tarjeta de cada proveedor muestra eventos recibidos y rechazados de las últimas 24 h — un dominio mal escrito deja de ser un 200 silencioso. Los headers con credencial se redactan al persistir.

## Admin → Organizaciones (migración 0048)

Pantalla admin que **da de alta una organización nueva** (una tienda más) y **cambia el nombre visible** de una existente, sin SQL. Hasta 0048, `bootstrap_organization` existía desde M0 pero **no tenía ni un solo caller**: crear un tenant era una llamada RPC manual.

**Qué se crea:** la organización con todos sus seeds (4 roles — superadmin/admin/vendedor/SDR —, las 3 filas de `integration_connections` en `not_configured`, el usuario sistema "Histórico", 9 etapas de Venta + 7 de Post-venta + 3 de Outbound, 6 motivos de pérdida, 6 reglas plantilla) **más la membresía admin de quien la crea**, todo en una transacción. Nace **sin conectar** a Shopify ni a Whaapy: las credenciales y los discriminadores se capturan después en Admin → Integraciones, que ya tiene sus propias guardas (0046). El rol `customer-success` no se siembra (se crea desde Admin → Roles, igual que hoy).

**El `slug` es inmutable — renombrar cambia SOLO `organizations.name`.** El slug es el discriminador que la automation del Whaapy de Post-venta manda en el body (`{"org": "<slug>"}`), el `--org-slug` de todos los scripts y el que congela el email del usuario "Histórico". Se elige una única vez al crear (derivado del nombre por `lib/services/organization-slug.ts`, módulo PURO compartido por el modal y la server action) y desde ahí se muestra como solo-lectura. Renombrar **no mueve ningún dato de negocio**: oportunidades, pedidos, contactos, usuarios y atribución quedan intactos. Ver `ERRORES.md` ("El `slug` de una organización no es un nombre").

**Autorización por-organización, no por org activa.** Es la única pantalla que opera cruzando tenants, así que NO usa `resolveAdminContext` (que resuelve contra la org ACTIVA): `authorizedOrgs()` resuelve las capacidades de CADA membresía del usuario y solo lista/permite tocar aquellas cuyo rol incluye la pestaña `admin-organizaciones`. Ser admin en Centr no autoriza a renombrar Rustr si ahí no eres nada. La pestaña la tienen admin y superadmin. Audits: `organization_created` (en la org nueva) y `organization_renamed`.

**Lo que la pantalla deliberadamente NO hace:** borrar organizaciones (un tenant con datos no se borra desde una UI), editar el slug, ni capturar credenciales o ids externos.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0048.** Agrega la pestaña `admin-organizaciones` a los roles admin/superadmin **existentes** (sin este backfill, Centr y Rustr nunca la ven), re-CREA `bootstrap_organization` desde la VIGENTE (0046) con esa key añadida, y crea `bootstrap_organization_with_owner`. Es idempotente y no destructivo.

## Presencia de usuarios: "¿estuvo conectado?" (migración 0057)

Lo que la dirección pidió es deliberadamente angosto: saber si una persona **está usando la plataforma ahora** y tener un **historial corto** ("estuvo conectado de tal hora a tal hora, tal día"). NO es auditoría de acciones —eso ya lo cubre `audit_log`— ni telemetría de pantallas.

**Se ve en Admin → Usuarios**, no en una pestaña nueva: la pantalla ya lista al equipo. Cada fila trae el distintivo de presencia (punto verde "En línea", o "hace 30 min" / "ayer 10:00" / "Sin actividad") y un botón **"Actividad"** que abre el historial por día con los tramos y su duración. El distintivo se refresca solo cada 45 s pidiendo únicamente la presencia (`loadTeamPresenceAction`), no recargando la página: recargar cerraría cualquier modal abierto y perdería el aviso en pantalla.

**El modelo es UNA fila por TRAMO de uso continuo, no por latido.** El navegador late cada 2 min desde el layout autenticado (`PresenceHeartbeat`); el latido **extiende** el tramo vigente (`last_seen_at`) y solo abre uno nuevo cuando pasaron más de 10 min sin señal. En un día de trabajo normal son una o dos filas por persona.

**No hay `ended_at` y es a propósito:** el fin de sesión no llega de forma fiable —la gente cierra la pestaña, se le duerme el equipo, se cae la red—, así que el fin del tramo ES su último latido. Cualquier intento de detectar el cierre (`beforeunload`, o leer `visibilitychange` como "se fue") produciría tramos truncados y cierres falsos.

**Las tres ventanas están escalonadas y el orden es el invariante:** latido (2 min) < ventana de "en línea" (5 min) < corte de tramo (10 min). Si la ventana de en línea no fuera mayor que el latido, la persona parpadearía a "desconectada" en cada hueco normal entre latidos; si el corte no fuera mayor que la ventana, un par de latidos perdidos partiría en dos una sola sesión de trabajo. Lo fija el guard `tests/presence-display.test.ts`.

**Solo late con la pestaña visible.** Una pestaña olvidada en segundo plano reportaría a alguien "conectado" todo el fin de semana — exactamente lo contrario de lo que se quiere saber. Al volver a la pestaña late de inmediato, sin esperar el intervalo.

**El `userId` sale de la sesión, nunca del cliente:** `presenceHeartbeatAction()` no recibe parámetros, así que no hay forma de latir por otra persona. El historial se pide por `membershipId`, y resolverlo contra `listManageableMemberships` ES la autorización (un id de otro tenant no resuelve y no hay nada que filtrar).

**El día del historial se cuenta en la zona de la ORGANIZACIÓN** (`readOrganizationTimezone`), no en la de México: con una tienda en Bogotá el día saldría corrido respecto a lo que esa persona vivió. Un tramo que cruza la medianoche se reporta en el día en que **empezó** — es como lo cuenta quien trabajó ("me quedé hasta la una").

**El latido es atómico en BD a propósito.** "Buscar el tramo vigente y, si no hay, crearlo" es leer-y-luego-escribir: dos pestañas de la misma persona latiendo a la vez abrirían dos tramos para una sola sesión, y el historial mostraría conexiones simultáneas que nunca existieron. El RPC `record_user_presence` lo serializa con `pg_advisory_xact_lock` por (org, persona). **Un índice único NO sirve aquí:** la unicidad depende del TIEMPO (hay varios tramos legítimos por persona y día).

**Acoplamiento a vigilar:** el nombre y los parámetros del RPC viven en SQL y en `lib/db/presence.ts`, y el latido vive montado en el layout autenticado. Romper cualquiera de los dos deja de registrar presencia **en silencio** — el síntoma es "nadie aparece conectado", indistinguible de "nadie entró". Lo cubre `tests/presence-sql-contract.test.ts`.

### Paso operativo obligatorio (NO es código del repo)

**Aplicar la migración 0057 ANTES de desplegar.** Crea `user_activity_sessions` con sus 4 tenant policies y el RPC `record_user_presence`. Sin ella el latido falla en cada request (silencioso: no tumba ninguna pantalla) y Admin → Usuarios muestra a todos como "Sin actividad". Es aditiva y no destructiva: no toca ninguna tabla existente.

El historial arranca VACÍO y se llena de aquí en adelante — no hay forma de reconstruir hacia atrás quién estuvo conectado antes del deploy. Vale comunicarlo para que nadie lo lea como un error.

## Recordatorios de tareas: aviso el mismo día, insistiendo hasta que la marquen

Punto 13 de la junta. El cron `task-due-reminders-hourly` pone un **aviso en la campanita de Mi Día** el día en que una tarea vence, **a primera hora**, y lo vuelve a poner cada día mientras siga pendiente.

**El canal es la plataforma, no el correo.** En la misma junta se descartó la integración de mail porque satura (punto 14): la decisión fue resolverlo con notificación dentro de la plataforma. Consecuencia a comunicar: **quien no abre Centr Hub ese día no ve el aviso.** No es un despiste, es el canal acordado.

**La hora de arranque y la zona son de CADA organización** — `config.defaults.task_reminder_hour` (default 8, validado 0–23 entero) y la zona de `readOrganizationTimezone`. La expresión cron está en horario de México: sin leer la zona de la organización, una tienda en Bogotá recibiría su aviso una hora corrida. Cambiar la hora es un UPDATE, no un deploy:

```sql
UPDATE organizations
SET config = jsonb_set(config, '{defaults,task_reminder_hour}', to_jsonb(7))
WHERE slug = 'centr';
```

Una hora imposible (25, 8.5, texto) vuelve al default a propósito: desplazaría el aviso a un momento que nunca llega, y el síntoma sería "no salen los recordatorios" sin ningún error.

**"A primera hora" es un PISO, no una ventana.** El tick de las 8 avisa; los de las 7 y antes no. Una tarea creada hoy a las 11 la toma el tick de las 11 — no espera a mañana.

**Cómo insiste sin inundar:** hay **como máximo UN recordatorio abierto por tarea**. Mientras esté en la campanita no se crea otro (sería el mismo aviso dos veces). Si la persona lo descarta **sin** marcar la tarea, vuelve pasadas `TASK_REMINDER_REINSIST_HOURS` (24 h) — descartar solo compra un día. El título cambia con el estado ("Tarea para hoy" → "Tarea vencida ayer" → "Tarea vencida hace 4 días"): un aviso que se lee igual el día uno y el día cuatro es el que se aprende a ignorar.

**El apagado importa tanto como el encendido, y va por DOS caminos.** Marcar la tarea cierra su recordatorio **en el acto** (`closeOpenRemindersForTask` dentro de `toggleTaskCompletedAction`); el cron hace lo mismo como red de seguridad para cualquier otro camino. Sin el cierre inmediato el aviso seguiría puesto hasta una hora después de completar, y una campanita que miente es una campanita que se ignora. **Borrar la tarea también lo cierra**: el aviso cuelga de `origin_reference.task_id`, NO de una FK, así que borrar la tarea no se lo lleva — quedaría insistiendo por algo que ya no existe y que nadie puede marcar.

**Al reasignar una tarea el recordatorio cambia de dueño:** el del asesor anterior se cierra (`reassigned`) y el nuevo lo recibe en el mismo tick, sin esperar la ventana de insistencia. Un aviso colgado de quien ya no es responsable no lo puede resolver nadie.

**No tiene kill switch de env, a diferencia de los mensajes de WhatsApp.** Solo escribe avisos dentro de la plataforma: no manda WhatsApp ni correo, no mueve etapas, no toca dinero. Lo más que puede hacer de más es poner un aviso en la campanita de alguien. **Sí se calla durante el backfill** (`backfill_in_progress`): importar el histórico puede traer tareas con fechas viejas y el primer tick las convertiría todas en avisos.

**Corre en el minuto 30** para no solaparse con el motor de reglas (minuto 0) ni con el seguimiento de Post-venta (minuto 15) — los tres recorren todas las organizaciones.

**La decisión es un módulo PURO** (`lib/services/task-reminders.ts`, `decideTaskReminders`): el "ahora", la zona y la hora entran como parámetros. Todo lo que importa aquí es lógica temporal, y probarla contra una BD sería probar Postgres en vez de la regla. La lectura/escritura vive en `task-reminder-run.ts`.

**Acoplamientos a vigilar** — los tres fallan EN SILENCIO (nada truena, `tsc` contento, simplemente los avisos dejan de salir o de apagarse): el cron tiene que estar en `allFunctions`; el cierre tiene que estar en los caminos de completar y borrar tarea; y el tipo de aviso tiene que salir siempre de `TASK_REMINDER_NOTIFICATION_TYPE`, nunca escrito a mano. Guards: `tests/task-reminders.test.ts` y `tests/task-reminder-wiring.test.ts`.

**No requiere migración:** `tasks` y `notifications` ya existían.

## Embudo de leads: leads → calificados → cotización → ganada (punto 9)

Tarjeta en el Dashboard de Venta. De las **personas** que entraron como lead en el periodo, cuántas llegaron a cada etapa, con la conversión de paso a paso. Responde a la pregunta de la que cuelgan las demás gráficas: *¿dónde se cae el proceso?* Medido en Centr (ago–sep 2026): 102 leads → 86 contactados (84%) → 70 calificados → 63 cotizaron (62%) → **17 ganadas (17%)**.

### Las tres decisiones que lo hacen correcto

**1. La cohorte es de PERSONAS, no de oportunidades.** El viaje de alguien se parte en dos filas: su lead vive en una oportunidad y la venta se cierra en OTRA (la de la cotización de Shopify), y al avanzar el lead se archiva por absorción. Un embudo por oportunidad apila dos poblaciones distintas: los leads por un lado y, por otro, cotizaciones que "nacieron" ya cotizando. Mismo criterio que "Leads que compraron", y comparte con él `scopedLeadContacts` para que el tope del embudo y el KPI de leads no puedan divergir.

**2. Es MONOTÓNICO — "llegó al menos hasta aquí".** Los webhooks de Shopify saltan etapas (un Draft Order manda la tarjeta de "Lead nuevo" directo a "Cotización"), así que contar solo las etapas que el historial registra deja el embudo lleno de agujeros. Lo que un embudo mide es profundidad de avance: la posición MÁXIMA alcanzada, sobre el historial de TODAS las oportunidades de Venta de esa persona.

**3. El embudo TERMINA en la etapa ganada.** Una etapa posterior a la ganada es un sumidero, no un paso más profundo. En Centr "Cold" vive en la posición 10, **después** de "Ganada" (9), y no está marcada como perdida: sin este corte su posición supera la de la ganada y el monotónico cuenta como cerrado a quien se enfrió. **Medido en producción: "Ganada" marcaba 19 cuando eran 17.** El corte se deriva de la bandera `is_won`, nunca de nombres de etapa — nombres y posiciones los edita el admin. Esas personas se reportan aparte (`parked`), no como avance.

### El número del embudo NO es el KPI de Ganadas, y hay que decirlo

El tablero muestra "Ganadas" (todas las cerradas en el periodo, vengan de leads de cualquier mes: 181 en ago–sep) y el embudo cierra en 17. Las dos son correctas y miden cosas distintas —cohorte vs periodo—, pero puestas una sobre otra se leen como que los datos no cuadran, que es **la queja que ya existe sobre el dashboard** (punto 12 de su lista). La tarjeta lo explica en una línea fija al pie, y el tooltip lo repite. **No quitar esa línea.**

### Qué queda fuera a propósito

- **Canceladas**, como el resto de las métricas (CLAUDE.md "Cancelado ≠ Perdido"). Consecuencia conocida: una cotización cuyo Draft Order Shopify auto-borró al año deja de contar como "llegó a Cotización". La pertenencia a la cohorte NO depende de esto — los leads archivados por absorción entran por su propio camino (`listAbsorbedLeadEntriesInPeriod`).
- **"Perdida" no es un paso**: se ve en la caída entre renglones, no como renglón propio.

### Dónde vive

La decisión es un módulo PURO: `computeLeadFunnel` en [lib/services/lead-funnel.ts](lib/services/lead-funnel.ts). La lectura es `listVentaStageHistoryForContacts` (por persona, chunked, excluye canceladas) y se dispara en paralelo con las compras de la cohorte, reusando el mismo `leadContactIds`. **El historial se trae SIN filtro de asesor** (el scope se aplica al computar, como el resto del bundle), así que la función ignora el historial de quien no esté en la cohorte — sin esa guarda, el embudo de un vendedor mostraría el avance de personas ajenas. Guard: `tests/lead-funnel.test.ts`, con el caso de "Cold" que se midió en producción.

**No requiere migración:** `opportunity_stage_history` ya existía.

## Bitácora del cliente (punto 24, primera mitad)

Lo que se pidió en la junta: "cualquier cosita que sucede queda anotada en el registro del cliente" y, encima, "saber exactamente dónde está el cliente" sin leerla. Vive en el detalle del contacto: un **resumen de entrada** arriba y la **bitácora** filtrable debajo.

### La lista blanca NO contradice "bitácora completa"

Medido en producción: de **18,857 filas de auditoría solo el 10% son hechos del negocio**. El resto es plomería — `shopify_webhook_received` (5,553 filas), `sync_loop_prevented` (604), intentos de sincronización, reintentos. Una bitácora literal sepultaría "le mandamos la encuesta" bajo cinco mil recibos de webhook. Lo que entra lo decide [lib/services/timeline-catalog.ts](lib/services/timeline-catalog.ts), **un solo archivo**: un `event_type` ausente del catálogo no entra, y nunca se pinta con su nombre técnico crudo (el mapeo anterior caía a `return eventType`, así que un evento sin traducir se mostraba como `postventa_whaapy_push_skipped`).

### El hueco que tenía: la mitad de los hechos cuelga de la OPORTUNIDAD

`fetchAuditEvents` para un contacto solo miraba `entity_type = 'contact'`. Pero la confirmación de entrega enviada, la encuesta, el caso resuelto, el lead absorbido, el handoff y la reasignación se registran contra la **oportunidad**. Medido: **844 eventos de negocio — el 43% del total — que la bitácora del contacto nunca mostró.** Ahora el timeline resuelve las oportunidades del sujeto UNA vez (`resolveScopeOpportunityIds`, compartido con el historial de etapas) y la auditoría hace dos lecturas: la del contacto y la de sus oportunidades.

**Al agregar un evento nuevo que merezca verse, agregarlo al catálogo. Si se registra contra la oportunidad, ya queda cubierto.**

### Mensajes: solo los que la plataforma ENVIÓ

La bitácora muestra la confirmación de entrega y la encuesta de los 7 días, incluidos los **no enviados** con su motivo (`venta_delivery_push_skipped` → "no tiene teléfono"). **La conversación de WhatsApp NO está** y no puede estar: vive en el iframe de Whaapy y la plataforma no la descarga. Contar "cuántos mensajes escribió el cliente" —lo que Alex describió en la junta— exige suscribir los webhooks de mensajes de Whaapy, una tabla nueva y **recrear el webhook con su rotación de secret HMAC** (ver el SOP de rotación). Es una decisión aparte, no un pendiente de esta entrega. El resumen lo dice en pantalla para que nadie lo lea como un hueco.

### Resumen de entrada

[lib/services/contact-journey.ts](lib/services/contact-journey.ts) (PURO): canal de entrada, días con nosotros, **días hasta el primer avance** y días desde el último movimiento. Se calcula en el SERVIDOR con la zona de la organización — un "hace 3 días" calculado en el navegador se corre de día a primera hora.

- **La precedencia del canal no es arbitraria:** `is_outbound` es la marca declarada (0040) y gana sobre cualquier inferencia; después manda la bitácora, que es un hecho fechado; y solo al final se infiere de las identidades externas, que es lo más débil — *un lead de WhatsApp acaba con identidad de Shopify en cuanto alguien le cotiza*, así que inferir del estado actual diría "Shopify" y sería falso. Con las dos identidades y sin bitácora dice "Sin determinar": mejor que inventar un canal.
- **El primer avance NO cuenta el movimiento de nacimiento.** La tarjeta aterriza en su etapa inicial en el mismo instante en que el contacto entra; contarlo daría "0 días" a todo el mundo. **"Sin avanzar" es un dato, no un hueco**: es lo que delata al lead olvidado, y se pinta en ámbar pasados dos días.

### El filtro por categoría es del lado del cliente, y eso tiene un límite

Seis categorías (identidad, asignación, pipeline, cotizaciones, mensajes, tareas) y solo se ofrecen las que ESE cliente tiene. Filtra en el navegador porque la bitácora entera ya viene en la respuesta: medido, un contacto tiene **3 hechos de negocio en la mediana y 13 el que más**. Si algún día un contacto acumulara cientos, el filtro tendría que irse al servidor — filtrar en el navegador sobre una lista truncada mostraría "0 mensajes" cuando sí los hay, más abajo del corte.

### Acoplamiento a vigilar

Las keys del catálogo son `event_type` del audit log, strings que se escriben en otro archivo. Renombrar el evento en el emisor y no aquí saca el hecho de la bitácora **en silencio**: nada truena y el cliente simplemente parece no tener historia. El guard `tests/timeline-catalog.test.ts` recorre `lib`, `app`, `scripts` y las migraciones y falla si alguna key quedó huérfana (ya cazó un caso: el envío correctivo de la encuesta se emite desde `scripts/maintenance`). `KIND_CONFIG` de los íconos pasó a `Partial` a propósito — con un Record exhaustivo, agregar un evento a la bitácora rompía la compilación de un componente sin relación.

**No requiere migración:** `audit_log`, `activities` y `opportunity_stage_history` ya existían.

## Tiempos y origen de los leads (punto 24, segunda mitad)

El dashboard ejecutivo que se pidió: "algo más de toma de decisiones basado en lo sucedido con cada uno de los clientes". Tarjeta en el Dashboard de Venta, **pegada al embudo y sobre la MISMA cohorte de personas**. El embudo dice DÓNDE se cae el proceso; esto dice CUÁNTO tarda y POR DÓNDE entra la gente.

Medido en Centr (ago–sep 2026): **mediana 41 h al primer avance, promedio 5 días**, 101 de 102 avanzaron, 1 sin tocar. Origen: 57% formulario web, 26% WhatsApp, 7% sin determinar, 7% captura manual, 3% outbound.

### Mediana Y promedio, los dos, a propósito

El promedio de 5 días contra una mediana de 41 h es el ejemplo: **un solo lead olvidado arrastra el promedio y hace parecer lento a todo el equipo.** La mediana dice qué pasa en el caso típico, que es lo que se puede corregir; el promedio delata que hay cola larga. Mostrar solo uno de los dos miente de un modo distinto cada vez.

### El primer avance no cuenta el movimiento de nacimiento

La tarjeta aterriza en su etapa inicial en el mismo instante en que el lead entra, y eso es una fila de `opportunity_stage_history` como cualquier otra. Se mide el primer movimiento **a una posición mayor que la inicial y posterior a la entrada**. "Sin avanzar" es información —el lead olvidado—, no un hueco que rellenar con cero. Un avance fechado ANTES de la entrada (re-fechas de Shopify, migración 0025) se trata como inmediato, nunca como horas negativas que rompan la media.

### El canal sale de la BITÁCORA, no del estado del contacto

`listLeadEntryEventsForContacts` lee los eventos `lead_created` y `whaapy_contact_created_from_conversation` del audit log, y toma **el más viejo de cada persona**: quien entró por formulario y meses después vuelve por WhatsApp sigue habiendo entrado por formulario. Precedencia: `is_outbound` declarado (0040) → la bitácora → "Sin determinar". **Nunca se infiere de las identidades ligadas**: un lead de WhatsApp adquiere identidad de Shopify en cuanto alguien le cotiza, así que la inferencia por estado actual diría "Shopify" de casi todos y el reparto quedaría inservible. Este reparto es, además, el número propio contra el que ClickRoot puede cuadrar Analytics (punto 19).

### Comparte la cohorte con el embudo, y eso es el invariante

Las dos tarjetas salen de `leadEntryByContact`, derivado de las mismas `stageEntries` + `absorbedLeadEntries`. **No es ahorro: si cada tarjeta armara su cohorte, el embudo y los tiempos hablarían de grupos distintos y nadie podría cruzarlos** — justo la clase de divergencia que alimenta la queja "la data no coincide". El guard verifica que `cohortSize` de las dos coincida.

### Lo que esto NO es

- No es un SLA: no hay objetivo configurado contra el que comparar (eso sigue esperando los tiempos por etapa de Fer, pendiente de la lista).
- No mide "tiempo de primera respuesta al cliente" sino **tiempo al primer movimiento en el CRM**. Si el asesor contestó por WhatsApp y no movió la tarjeta, aquí no se ve. Medir la respuesta real exige los mensajes de Whaapy, que no se descargan — la misma frontera que la bitácora.

`effective_event_at` (migración 0025) se agregó a `StageEntryRow` como `occurred_at`: es el eje temporal real (la fecha del evento de Shopify cuando la hay, si no la del cambio), el mismo que ya usaba el resto del dashboard para filtrar por periodo.

**No requiere migración.**

## Lead → Oportunidad → Cliente: la etiqueta es de la TARJETA, no de la persona

Corrección pedida por la dirección sobre el punto 10, que se había implementado mal. Las tres etiquetas y su disparador:

| Etiqueta | Cuándo |
|---|---|
| **Lead** | De "Lead nuevo" hasta "Reunión": todavía no hay nada en Shopify |
| **Oportunidad** | "Al momento de ser cargado a Shopify" — existe el borrador (`shopify_draft_order_id`) |
| **Cliente** | "Al pasar ganado" — existe el PEDIDO (`shopify_order_id`) |

**El error que se corrigió:** la primera versión usó "ya compró" como criterio de cliente, leyendo el CONTACTO. Como la etiqueta era de la persona y no de la tarjeta, cualquiera con una compra vieja aparecía como CLIENTE también en su tarjeta de "Lead nuevo", y la columna de leads volvía a mentir — el mismo síntoma que se quería arreglar, por la otra punta. **La escalera es de la tarjeta: la misma persona puede tener una cotización abierta (Oportunidad) y un pedido viejo (Cliente), y cada tarjeta debe decir en qué punto está ELLA.**

**Se deriva de los enlaces de la propia oportunidad, no de la etapa.** Ni por nombre ni por posición: los dos los edita el admin desde M7, y "cargado a Shopify" es literalmente tener el borrador. De paso cubre Post-venta sin regla aparte — esas tarjetas nacen de un pedido, así que salen como Cliente, que es lo correcto. `deriveContactCardStatus` en [app/(dashboard)/pipeline/utils.ts](app/(dashboard)/pipeline/utils.ts), módulo compartido con Contactos para que las pantallas no diverjan.

**En Contactos la pregunta es por la PERSONA**, que no tiene tarjeta: Cliente si ya compró, Oportunidad si tiene alguna cotización viva (`listContactsWithQuotes`), Lead si ninguna. Dos lecturas en lote por página, nunca una por fila.

### "1ª compra" — la traza de que era lead y lo ganamos

La dirección pidió que en ganado quedara "algo que nos permita medir que era Lead y logramos ganarlo", **y solo en esa primera compra**. La tarjeta Cliente lleva el distintivo **"1ª compra"** cuando su pedido es el primero de esa persona (`listFirstPaidOrderByContact`). En la segunda venta no convertimos a nadie: le vendimos otra vez a un cliente, y marcarla igual inflaría la conversión de leads.

"Primero" se decide por `paid_at` y **se desempata por `shopify_order_id`**: dos pedidos pueden compartir timestamp (importación, mismo minuto) y sin desempate la marca saltaría de un pedido a otro entre recargas. Un pedido sin `paid_at` se manda al final — no debe desplazar al que sí tiene fecha.

`contact_has_paid_order` sigue existiendo pero **ya NO decide el badge**; solo alimenta esta marca.

## Si al borrador le cambian el CLIENTE en Shopify, la tarjeta lo sigue

El vendedor duplica una cotización y le pone otra persona. **Shopify SÍ manda `draft_orders/update` con el cliente nuevo** (verificado en los webhooks crudos: `draft_orders/create` con una persona y, dos minutos después, `update` con otra), pero el worker solo parcheaba montos, nota, dirección y referencia. `buildOpportunityPatchFromDraftOrder` **nunca incluyó `contact_id`**, así que la tarjeta se quedaba con el cliente ANTERIOR mientras Shopify mostraba al correcto — y la misma cotización aparecía a nombre de quien ya no era. Medido en Centr: 4 cotizaciones activas con el cliente equivocado.

**El path de `orders/*` NO tenía el bug** (su patch siempre incluyó `contact_id`): era exclusivo de los borradores.

Al re-apuntar, el worker **absorbe el "Lead nuevo" del contacto que RECIBE la cotización**, igual que cuando la cotización nace: esa persona puede traer su propio lead abierto. El canal (`is_outbound`) NO se re-estampa — es birth-stamp (0040).

**Lo que deliberadamente NO se toca:**
- **Oportunidades con pedido ligado:** ahí manda la orden, cuyo worker ya re-apunta el contacto; mover la cotización rompería esa cadena.
- **Cuando el cliente nuevo todavía no existe en el CRM:** crearlo desde el correctivo lo dejaría a medias (sin teléfono ni identidades). Eso es trabajo del webhook de `customers/*`; el script lo reporta y sigue.

**Acoplamiento a vigilar:** el evento `DRAFT_CONTACT_REBOUND_EVENT` vive en [lib/constants](lib/constants/index.ts) y lo emiten los DOS caminos (worker en vivo y correctivo), para que en la bitácora queden indistinguibles. El patch es un `Record<string, unknown>`, así que quitar `contact_id` de ahí es invisible para `tsc` y para la suite mockeada: lo cubre `tests/draft-contact-rebind.test.ts`.

### Paso operativo (NO es código del repo)

Correctivo de las que ya quedaron mal, dry-run primero:
```
npm run maintenance:rebind-draft-contacts -- --org-slug centr
npm run maintenance:rebind-draft-contacts -- --org-slug centr --apply
```
Pregunta a Shopify el cliente ACTUAL de cada borrador (read-only, en lotes de 25) y re-apunta solo las que no coinciden. Idempotente: al segundo run ya no hay nada que mover.

## Venta por etiqueta de Shopify (Evento)

Tarjeta en el Dashboard de Venta, pegada a "Venta por mes": cuánto se vendió con una etiqueta concreta, mes por mes, y el total del periodo. Lo pidió la dirección para la etiqueta **Evento**.

**Es un DESGLOSE transversal, no un canal.** Esa venta YA está contada en "Venta cobrada" y en la meta de quien la hizo — sumarla encima sería contarla dos veces. La tarjeta lo dice en una línea fija al pie, por la misma razón que el embudo: dos números correctos puestos uno sobre otro se leen como que la data no cuadra. **No quitar esa línea.**

**Qué etiquetas se muestran es CONFIGURACIÓN, no código** (`config.dashboard.highlight_tags`): la dirección inventa etiquetas nuevas sin avisar y cada una no puede costar un deploy. Lista vacía = la tarjeta no se renderiza (una tarjeta en ceros para algo que nadie usa es ruido). El lector tolera basura —ignora lo que no sea texto, deduplica sin importar mayúsculas y corta en 6— porque un config mal escrito no debe tumbar el Dashboard entero.

**Se mide con el mismo criterio que todo lo demás**: subtotal, sin cancelados, con el reparto de anticipos (`recognitionSlices`) y respetando el filtro de periodo, de vendedor y de canal. Las etiquetas viajan en la PORCIÓN reconocida, así que un pedido con anticipo aporta a los dos meses. El empate de etiqueta es case-insensitive, igual que el parser de tags.

**Una etiqueta sin ventas sale en CERO, no desaparece**: el cero dice "este mes no se vendió"; una fila que falta se lee como que la tarjeta está rota.

**Se identifica vendedor por vendedor, en los DOS lugares donde la dirección lo busca:** la tarjeta del Dashboard abre un renglón por vendedor con su monto (solo quienes vendieron con la etiqueta — una lista de ceros alarga la tarjeta sin decir nada), y en **Admin → Metas → "Ver pedidos"** cada pedido con etiqueta destacada sale marcado con su distintivo. Ahí se contesta "¿cuánto de la meta de Gina fue de Evento?" sin salir de Metas. **Solo se marcan las DESTACADAS**: meter todas llenaría la tabla con las de facturación y proceso.

La decisión es un módulo PURO: [lib/services/tagged-revenue.ts](lib/services/tagged-revenue.ts). Guards: `tests/tagged-revenue.test.ts` y `tests/goal-amount-breakdown.test.ts`.

### Paso operativo (NO es código del repo)

Activar o cambiar las etiquetas es un UPDATE, no un deploy:
```sql
UPDATE organizations
SET config = jsonb_set(config, '{dashboard,highlight_tags}', '["Evento"]'::jsonb, true)
WHERE slug = 'centr';
```
En Centr ya está puesta `Evento`. **No requiere migración.**

## El pipeline de Outbound nacía sin dueño

Las dos vías de creación —"Meter a Outbound" desde el contacto y "Crear lead en Outbound" desde el formulario— pasaban `advisorId: null` **cableado**. Medido en producción: **85 de 90 oportunidades de Outbound activas sin asesor**. Una tarjeta sin dueño no la trabaja nadie y no se mide contra nadie.

`resolveOutboundOwner` ([lib/services/outbound-owner.ts](lib/services/outbound-owner.ts)) lo resuelve en UN solo lugar —arreglarlo en una sola de las dos vías habría dejado la mitad huérfana igual— con esta precedencia:

1. El dueño configurado: `organizations.config.outbound.default_owner_membership_id`. Cambiar de persona es un UPDATE, no un deploy (mismo patrón que el Customer Success de 0047).
2. Quien la crea, si opera cartera. Cubre el caso normal: el SDR mete el contacto a su propio pipeline.
3. NULL — sigue siendo válido, pero ya es la excepción.

**Los dos escalones se validan contra los asesores ACTIVOS.** Un ancla que apunta a alguien dado de baja no debe tumbar la creación del lead: cae al siguiente escalón. `createLead` rechaza un asesor no elegible con `LeadValidationError`, así que sin esa validación un ancla vieja rompería el botón entero.

**Para que un SDR pueda ser dueño necesita la ranura `is_advisor` encendida** (Admin → Usuarios → "Opera oportunidades como asesor"). Es exactamente el mecanismo de 0050 para "opera cartera sin ser vendedor de planta"; **filtrar por `role` aquí rompería ese invariante**. Efecto lateral a vigilar: con la ranura encendida la persona aparece también en el selector de asesor de Venta y en el desglose del dashboard; si no debe recibir leads de Venta por reparto automático, apagarle `in_lead_rotation` (toggle aparte en la misma pantalla).

### Pasos operativos (NO son código del repo)

1. **Encender la ranura de asesor** del SDR en Admin → Usuarios, y apagarle el reparto round-robin si no debe recibir leads de Venta.
2. **Anclar el dueño** de Outbound:
   ```sql
   UPDATE organizations
   SET config = jsonb_set(config, '{outbound,default_owner_membership_id}',
                          to_jsonb('<membership_id>'::text))
   WHERE slug = 'centr';
   ```
3. **Correctivo de las que ya nacieron sin dueño**, dry-run primero:
   ```
   npm run maintenance:assign-outbound-owner -- --org-slug centr
   npm run maintenance:assign-outbound-owner -- --org-slug centr --apply
   ```
   **Solo toca lo que está SIN asesor** (`assigned_advisor_id IS NULL`, re-filtrado en el propio UPDATE por si alguien asignó a mano entre la lectura y la escritura): jamás pisa una asignación existente. Idempotente, con audit `outbound_opportunity_owner_backfilled`.

## Teléfonos con la lada de otro país (correctivo de los ya guardados)

Cambiar el país por defecto a `organizations.config.defaults.phone_country` arregló los leads NUEVOS, pero **no los ya guardados**: en Centr Colombia 70 de 159 contactos tenían un móvil colombiano normalizado con la lada de México (`300 325 4649` guardado como `+523003254649` en vez de `+573003254649`). Con ese número no se le puede escribir por WhatsApp y el cruce por teléfono no empata, así que la misma persona entraba dos veces.

**Corregir un prefijo de país NO se puede decidir por validez.** `libphonenumber` da por válidos en México los 70 — su patrón para móvil mexicano acepta casi cualquier 10 dígitos. Lo que sí distingue es el **patrón de móvil REAL del país destino**: los 70 empezaban con un prefijo de operador colombiano asignado (300-305, 310-324, 350-351). La prueba definitiva fueron 4 pares con el mismo nombre creados el mismo día, uno con `+52` y otro con `+57`.

`maintenance:fix-phone-country-prefix` aplica esa regla y **separa tres casos que NO se tocan**:

- **Colisión** — el número corregido ya existe como otro contacto. Son dos fichas de la misma persona: renumerar crearía un duplicado exacto en vez de arreglar nada. Se listan para fusionar con `maintenance:merge-duplicate-leads`.
- **Enlazado a Shopify o Whaapy** — cambiarle el teléfono aquí deja el externo desincronizado. El script NO propaga; se decide a mano.
- **Sin patrón del país destino** — se reporta y no se toca.

El UPDATE re-filtra por el teléfono leído: si alguien lo editó entre la lectura y la escritura, su edición manda. Audit `contact_phone_country_prefix_fixed` con el valor anterior, así que es reversible.

Para agregar otro país basta una entrada en el mapa `PAIS` del script (lada + patrón de móvil).

### Estado en producción

Corregidos 65 en `centr-colombia`. Quedan pendientes de decisión: **4 duplicados** (fusionar) y **1 enlazado a Shopify** (propagar o no).

## Tiempo de respuesta del asesor (migración 0058)

Lo que la dirección preguntó: *"¿cuánto tarda cada comercial en contestar?"*. Hasta ahora el tablero solo sabía decir cuánto tardaba en **mover la tarjeta** ("Tiempos y origen", punto 24) — un asesor puede responder por WhatsApp en dos minutos y no tocar el CRM en dos días. Ahora se mide la respuesta real: tarjeta **"Tiempo de respuesta"** en el Dashboard de Venta, pegada a la de tiempos del CRM a propósito, porque son la pregunta parecida con la respuesta distinta y separadas se vuelven a confundir.

**Se mide del mensaje del cliente a la primera respuesta HUMANA.** Varios mensajes seguidos del cliente son **una sola espera** (contarlos aparte triplicaría el peso de quien escribe mucho). Un saliente sin pregunta previa no es una respuesta: el asesor inició la conversación. Mediana **y** promedio, misma razón que en los tiempos de lead: la mediana dice el caso típico, el promedio delata la cola larga.

### El agente de IA de Whaapy es el detalle que hace que el número signifique algo

`message.sent` se emite igual para el humano y para el bot, y el bot contesta **en segundos**. Sin distinguirlos, todos los asesores marcarían respuesta instantánea. El payload trae `sent_by_ai` y **solo un saliente con `sent_by_ai = false` cierra el turno** — el bot contestando NO salva una conversación de contar como "sin contestar".

### Quién contestó: se CONGELA al ingestar

`message.sent` **no identifica al humano que escribió** (lo confirma la doc de Whaapy: trae `conversation_id`, `to`, `type`, `sent_by_ai` y nada más). Lo más cercano es el `assigned_advisor_id` del contacto, y se guarda en la fila al momento del mensaje: resolverlo por join al consultar reportaría las respuestas de ayer a cargo del asesor de hoy. **Límite a comunicar:** una respuesta ANTERIOR a la asignación queda a nombre de quien tuviera la conversación en ese instante.

El **entrante también guarda asesor**, y no es simetría decorativa: es de quién era el cliente que escribió. De ahí salen dos cosas — que un vendedor vea solo lo suyo, y poder decir a quién le quedó una conversación sin responder.

### No se guarda el contenido del mensaje

La tabla `whaapy_messages` almacena cuándo, en qué sentido, si fue el bot y de quién era el contacto. El texto es PII y la métrica no lo necesita; es la misma regla que "NO loguear payloads completos" de los webhooks. **Consecuencia:** esto NO trae la conversación a la plataforma. El día a día sigue en el iframe, y la bitácora del contacto sigue mostrando solo los mensajes que ORIGINA la plataforma.

### Dos relojes, dos formatos

`message.received` reenvía el objeto de Meta tal cual (epoch en **segundos**, como string) y `message.sent` usa ISO propio de Whaapy. Tratar el epoch como ISO daría fecha inválida y el mensaje aterrizaría con la hora de recepción. Además, con resolución de segundos una respuesta instantánea puede **empatar** con la pregunta: al ordenar, el entrante gana el desempate — una respuesta no puede preceder a lo que contesta, y sin eso el orden queda al azar y la respuesta inmediata se reporta como conversación sin contestar.

### El margen hacia atrás, y por qué no cuela respuestas de más

La lectura trae **7 días antes** del periodo: una conversación que abre un viernes y se contesta el lunes es una espera real, y sin margen esa respuesta sería "una respuesta sin pregunta" que se descarta en silencio. El recorte lo hace la decisión, no la consulta: solo cuentan las respuestas **cuya marca cae dentro del periodo**. Una respuesta anterior a la ventana no se cuenta pero **sí cierra su turno** — si no, la siguiente respuesta del hilo se mediría contra un mensaje ya atendido y daría días en vez de minutos.

### Un vendedor ve solo lo suyo, y el recorte va en la decisión

El emparejamiento de turnos usa **todos** los mensajes del hilo (recortar la entrada partiría turnos cuya respuesta la dio alguien más); el `scope` se aplica sobre los resultados. `ResponseScope` es un tipo APARTE del `Scope` del dashboard por eso mismo.

### Empieza vacío, y la tarjeta lo dice

La tabla se puebla desde que se conecta el webhook y **no hay forma de reconstruir hacia atrás**. Sin declararlo, un periodo anterior se leería como "nadie escribió" en vez de "no se medía": la tarjeta muestra desde cuándo mide (`messagesSince`).

**Acoplamientos a vigilar** — los tres fallan EN SILENCIO (`tsc` contento, suite verde, simplemente no entra nada): los dos topics tienen que estar en `WHAAPY_TOPIC_TO_INNGEST` (un topic ausente se descarta con 200 + `unhandled_whaapy_event`), los workers en `allFunctions`, y la lectura **paginada** (PostgREST corta en 1000 filas sin error y la mediana saldría de una muestra arbitraria). Guards: `tests/response-times.test.ts` y `tests/whaapy-messages-wiring.test.ts`.

### Pasos operativos obligatorios (NO son código del repo)

1. **Aplicar la migración 0058.** Crea `whaapy_messages` con sus 4 tenant policies y **re-CREA `merge_lead_contact_into_client`** desde la VIGENTE (0054) para que la fusión de duplicados se lleve también los mensajes: la FK es `ON DELETE SET NULL`, así que sin esto no reventaría nada — los mensajes solo perderían la liga en silencio.

2. **Suscribir los eventos en Whaapy — SOLO en la instancia de VENTA.** Agregar `message.received` y `message.sent` al webhook, en la MISMA URL que ya tiene (`https://<dominio>/api/webhooks/whaapy`).

   **NO en Post-venta.** Los dos Whaapy están aislados estructuralmente: `/api/webhooks/whaapy` resuelve la organización por `whaapy_business_id` (la columna de Venta), así que un webhook de Post-venta apuntado ahí NO resuelve tenant y se descarta con 200 — silencio total, sin error visible. Y `/api/webhooks/whaapy-postventa` no es un webhook nativo: es un endpoint con token compartido para la Automation de cierre de casos, con otro cuerpo. Medir Post-venta exigiría que el endpoint caiga a `getOrganizationByWhaapyPostventaBusinessId` cuando no empate por Venta; no está hecho y no hace falta para lo que se pidió (la conversación comercial vive en Venta). **Whaapy no permite editar: hay que borrar y recrear, y eso ROTA el secret HMAC.** Ejecutar el SOP de rotación de este documento en la MISMA ventana de trabajo — sin actualizar Vault, TODO el inbound de Whaapy queda mudo, no solo los mensajes. Validar con `exit_reason = 'enqueue_succeeded'` en `whaapy_raw_webhooks`.

3. **No requiere scope nuevo de api_key:** `messages` ya está activado (sep-2026). La suscripción del webhook es independiente del scope.

## Avisos: campanita en el navbar y emergentes en todas las vistas

La campanita está junto al nombre de usuario, así que se ve desde **cualquier** pantalla, y los avisos nuevos además **emergen** en la esquina inferior derecha como una notificación del sistema. Antes la campanita existía solo dentro de Mi Día: un aviso no aparecía hasta entrar a esa pantalla, que es justo lo contrario de para qué sirve — y los recordatorios de tareas salen a primera hora, cuando nadie está necesariamente ahí.

**Hay UNA sola campanita en toda la aplicación.** La de Mi Día se retiró, no se duplicó: dos campanitas con dos fuentes de datos acaban mostrando conteos distintos en la misma pantalla y el usuario no sabe a cuál creerle. Por lo mismo **los emergentes salen de la MISMA consulta** que la campanita, no de una propia — un emergente que anuncia algo que la campanita no muestra es peor que no tener emergentes.

**Lectura propia y mínima** (`loadMyNotificationsAction`), no `loadMiDiaAction`: ese arma el tablero entero (tareas, tarjetas, clientes callados, histograma de la semana). Esto se refresca solo cada minuto en todas las pantallas, así que pagar ese bundle en cada tick sería caro y además ataría el navbar a una pantalla concreta.

**El `userId` sale de la sesión y la action no recibe parámetros** — nadie puede pedir los avisos de otra persona. La lectura va envuelta en `try/catch` que devuelve "sin datos": se pinta en TODAS las pantallas, así que una lectura que lance se llevaría por delante la aplicación entera; prefiere quedarse con lo que ya tenía y reintentar.

**Solo consulta con la pestaña visible** (`document.hidden` + `visibilitychange`), igual que el latido de presencia.

### Las tres reglas de los emergentes

- **La primera consulta de la pestaña NO hace emerger nada.** Lo que ya estaba pendiente no es noticia, es trabajo acumulado: entrar por la mañana con cinco recordatorios taparía la pantalla entera. Se siembra el set de "ya anunciados" con lo que había y de ahí en adelante solo emerge lo que llega nuevo.
- **Cerrar el emergente NO descarta el aviso**, solo lo quita de la pantalla; sigue pendiente en la campanita. Es la diferencia entre "ya lo vi" y "ya lo atendí", y confundirlas haría desaparecer pendientes sin que nadie los atienda.
- **Los `alert` no se van solos.** El resto se desvanece a los 10 s; una alerta es justo la que el admin tiene que ver sí o sí, y un emergente que se desvanece es un aviso que no se vio. Se apilan como máximo tres — el resto espera en la campanita, que es donde vive el pendiente.

El contenedor de emergentes lleva `pointer-events-none` (y `auto` en cada tarjeta): ocupa una esquina entera de la pantalla y sin eso se tragaría los clicks de lo que haya debajo aunque esté vacío. Guard: `tests/notifications-bell-wiring.test.ts`.

## Cambios al stack

Cualquier modificación al stack documentado en `package.json` (agregar dependencia, subir versión mayor, cambiar provider externo) requiere aprobación explícita del operador antes de comitearse. Razón: el stack está fijado por experiencias previas (Kibah, FindMed, Hemenesy) y cualquier desviación inesperada introduce riesgo operacional.

Lo que NO requiere aprobación:
- Agregar componentes nuevos de shadcn/ui (es copia local, no es dependencia).
- Crear módulos internos del repo.
- Pequeños patches del stack actual.

## Convenciones del proyecto

- Idioma del código y comentarios: español para mensajes a usuarios; inglés para nombres de variables/funciones (convención técnica).
- Commits siguiendo el patrón `M{N}: descripción concisa`.
- Tests con Vitest (no Jest — Vitest se integra mejor con Vite y el stack actual).
- TypeScript strict en `tsconfig.json`, `noImplicitAny: true`.

## SOPs operativos

**Rotación de secretos:**
Credenciales server-side de proveedores externos (**Shopify Client Secret y Whaapy api_key**) se rotan cada 90 días. Procedimiento documentado en password manager de VADAI. Credenciales viven cifradas en Supabase Vault, asociadas a la organización. **Whaapy api_key entra de nuevo a este SOP** tras el Ajuste post-Discovery 2 #14 — la sincronización de contactos con propagación bidireccional en updates requiere llamadas salientes desde código (crear/actualizar/asignar contactos vía API saliente). El iframe sigue usando sesión nativa del navegador para operación conversacional; la api_key cubre exclusivamente las APIs salientes server-side.

**Para Shopify en el flujo nuevo (post 1-ene-2026):** lo que se rota cada 90 días es el **Client Secret** (regenerable desde Dev Dashboard). El `access_token` per-tienda rota por contrato del client_credentials grant, no manualmente. Ver sección "Setup post-M2" arriba.

**Backups:**
Supabase Free NO incluye backups automáticos diarios. Backups manuales vía `pg_dump` quedan
como responsabilidad operativa del operador antes de cambios estructurales mayores
(migraciones de schema, cleanups de data). Si el proyecto se mueve a Supabase Pro en V2,
los backups diarios automáticos pasan a ser cobertura nativa.

**Monitoreo:**
- Vercel reporta deploys y errors de frontend.
- Inngest reporta workers fallidos y crons.
- Errores críticos del sistema (RLS violations, tokens expirados, webhooks consistently failing) emiten notificaciones tipo `alert` al admin de la org afectada vía el sistema interno de notificaciones.

## Supuestos operativos del flujo de venta

Documentados aquí porque no son hechos confirmados con prueba mecánica, sino inferencias razonables del operador con base en lógica operativa. Si datos reales durante M3+ revelan otro comportamiento, se actualizan estos supuestos y se ajusta el código.

- **El vendedor pone la tag de identificación al crear el Draft Order en Shopify** (Ajuste post-Discovery 2 #10). Es la primera acción del flujo donde el vendedor ya sabe que es su cliente. Sin cambio estructural en M3 — el parser ya lee tags de Customer, Draft Order y Order, así que cualquier momento de aplicación queda cubierto. Si datos reales revelan que se pone al cobrar o al facturar (no al crear el Draft Order), no es bug; solo se documenta el cambio de supuesto.
- **El vendedor cierra el ciclo de venta con `orders/paid`** (no movimiento manual a "Ganada"). El movimiento manual a etapa ganada es operación administrativa de corrección, no flujo normal.
- **Centr usa tags de Shopify para múltiples propósitos** (Discovery 2 respuesta 1.5): tags de vendedor + tags operacionales (`"Anticipo 50%"`, `"C2"`, `"Factura"`, `"Facturado"`). El parser distingue entre tags clasificadas como `vendor` por el admin (atribución) vs `informational` (informativas, default).

## Alcance del backfill inicial

**Centr Hub backfilea TODO el histórico desde apertura de la tienda Shopify** (Discovery 2 respuesta 2.0). NO es rango parametrizable de "últimos N meses". El scope `read_all_orders` solicitado en M0 es esencial — sin él, Shopify limita a últimos 60 días.

**Sobre la aprobación de `read_all_orders`:** en Custom Apps (modelo Centr Hub) este scope se aprueba en la instalación, sin trámite externo. Ver "Setup post-M2" arriba para detalle del modelo y la entrada en `ERRORES.md` sobre el malentendido inicial.

**Expectativa operativa para M11:** la ejecución del backfill puede tardar **varias horas** según volumen real de Centr (apertura hace varios años). Bulk Operations de Shopify procesa async — el operador lanza la operación, espera al callback de completado, y procesa el archivo de resultados por chunks vía Inngest.

**Si en el futuro se agregan otras organizaciones con rango de backfill distinto** (ej. Rustr quiere "últimos 6 meses"), ahí sí se parametriza el rango por organización en el script. Para Centr, completo desde apertura.

## Capacitación del admin para distinguir tags

El admin de Centr (Gina o quien sea) debe ser capacitado al usar la pantalla Mapeo de tags (M7) para distinguir:

- **Tags de vendedor** (nombres de personas): clasificar como `vendor` + mapear al vendedor correspondiente.
- **Tags operacionales** (`"Anticipo 50%"`, `"C2"`, `"Factura"`, `"Facturado"`, etc.): clasificar como `informational`. Son información del proceso (estado financiero, ubicación de almacén, producto especial) — NO asignan a nadie. Quedan visibles en la oportunidad como contexto útil para el vendedor, sin disparar lógica de atribución.

Este punto se incluye en la capacitación post-launch de Regina al admin de Centr (operativo, no responsabilidad de Claude Code en M11).

## Sincronización de contactos — modelo asimétrico (Ajuste post-Discovery 2 #14 + revisión v5.1)

**Lectura obligatoria antes del primer commit de M3, M4 y M6.** Esta sección documenta el modelo central de sincronización de contactos del MVP. Sin entenderla, M3/M4/M6 no pueden cerrar correctamente.

### Modelo central

La **base maestra de contactos vive en la BD de la plataforma** (entidad Contacto, Sección 3.3.3). Shopify y Whaapy son **espejos sincronizados** — la plataforma orquesta la sincronización para mantener los tres consistentes (Observación O11, refinada en v5.1).

Justificación operativa: hoy Centr edita el mismo dato manualmente en tres sistemas (Shopify para venta, Whaapy para mensajería, Excel para reportes). Es dolor operativo central. Centr Hub resuelve esto al ser fuente única — el vendedor edita en cualquiera de los tres y la sincronización propaga transparentemente a los otros dos.

### Flujo de propagación — asimétrico en creación, simétrico en updates (v5.1)

**Creación:**

1. **Shopify → Whaapy: automática.** Customer nuevo en Shopify dispara creación en Whaapy si no existe contraparte (si `missing_phone = false`). Webhook `customers/create` o `customers/update` llega a M3 → si el contacto no existe en Whaapy, M3 invoca creación vía worker M4 (cliente outbound Whaapy).
2. **Whaapy → Shopify: manual on-demand vía botón.** Contacto nuevo en Whaapy queda como **lead** en el maestro. NO se crea automáticamente en Shopify. El vendedor/admin lo convierte a cliente Shopify desde el botón "Crear contacto en Shopify" en M6 (detalle de oportunidad o contacto). Modal con campos editables + match defensivo por teléfono normalizado para no duplicar customer Shopify existente.

**Updates de campos:** propagación bidireccional automática cuando el contacto tiene ambas identidades enlazadas.

1. Webhook inbound de Shopify (`customers/update`) llega a M3 → si el contacto tiene `whaapy_contact_id`, M3 invoca update en Whaapy.
2. Webhook inbound de Whaapy (`contact.updated`, evento de asignación) llega a M4 → si el contacto tiene `shopify_customer_id`, M4 invoca update en Shopify. Si el contacto es lead (sin identidad Shopify), update se aplica solo en maestro — no hay nada que propagar a Shopify hasta que se enlace identidad.
3. Edición manual del contacto en M6 (vendedor o admin) → M6 actualiza maestro inmediatamente, encola propagación a los sistemas externos que tengan identidad enlazada. UX no bloquea al usuario (toast "Cambios guardados"; sincronización en background).

### Defensa anti-bucle (R11) — obligatoria desde el primer commit

La sincronización con propagación entre sistemas crea riesgo de loops infinitos: la plataforma edita → propaga a Shopify y/o Whaapy → uno o ambos disparan webhooks de vuelta → si la plataforma re-procesa, loop con cuotas de API consumidas en minutos.

**M3 y M4 deben implementar detección de origen antes de procesar updates de sus respectivos sistemas**. Dos opciones técnicas (Claude Code decide cuál según lo que cada API permita):

- **Opción A — Marcador en llamadas salientes:** al invocar API saliente, agregar metafield/propiedad custom o nota interna identificable (`centrhub_origin = "platform"` + timestamp). Webhook resultante con ese marcador → descartar + audit log `sync_loop_prevented`.
- **Opción B — Comparación de timestamps:** llevar registro local de "última escritura outbound por contact_id". Webhook entrante con `updated_at` ≤ última escritura propia → descartar.

**Sin esta defensa, el primer edit de cualquier contacto rompe el sistema en producción.** No es optimización — es requerimiento operativo. Los tests sintéticos de M3 y M4 deben validar explícitamente que el loop NO ocurre antes del commit final.

### Orden de operaciones del worker `whaapyContactUpdated` (M4 commit `e377e2f`)

La doctrina v5.1 y la sección R11 conceptual de arriba describen QUÉ tiene que pasar pero no fijan el ORDEN exacto entre el GET de reconciliación y las dos capas de R11. El worker `whaapyContactUpdated` quedó implementado con la siguiente secuencia, que reemplaza al orden propuesto inicialmente en el prompt de M4 (Claude Code lo razonó al revés durante implementación y la decisión se aceptó tras revisión del operador):

1. **GET reconcile** — `GET /contacts/v1/{id}` contra Whaapy para obtener snapshot completo. El payload `contact.updated` de Whaapy NO trae snapshot (solo `updated_fields` + `name` + `previous_name`), así que el GET es obligatorio antes de aplicar LWW. Fallo → audit `whaapy_reconciliation_failed` + throw → Inngest retry → DLQ. Maestro queda en estado pre-webhook hasta éxito.
2. **R11 opción B** — comparación de timestamps con `last_modified_source='platform'` y ventana echo 30s sobre el contact local. Si descarta: actualiza `last_whaapy_activity_at` + audit `sync_loop_prevented` + return.
3. **R11 opción A** — marker `custom_fields.last_platform_write_at` extraído del snapshot del GET. Ventana 5min hacia atrás (más amplia que la opción B porque cubre latencia del GET reconcile). Si descarta: actualiza `last_whaapy_activity_at` + audit `sync_loop_prevented` con `reason: "custom_field_marker_match"` + return.
4. **LWW por campo** — proposals construidos desde el snapshot reconciliado, reconciliación contra `field_metadata` local. `lwwChangedSomething = Object.keys(reconciled.patch).length > 0` captura si hubo cambios efectivos.
5. **Propagación condicional a Shopify** — `propagateUpdateToShopify(...)` se invoca **únicamente** si las tres condiciones se cumplen: (a) `lwwChangedSomething === true`, (b) el contact tiene `shopify_customer_id` enlazado, (c) `missing_phone === false`. Si LWW no aplicó ningún campo (todos los proposals quedaron `older_ignored`), no hay nada que propagar — se evita un PUT redundante a Shopify Admin API.

**Trade-off aceptado:** el GET corre ANTES de R11, por lo tanto cada webhook eco consume una API call a Whaapy. La alternativa (R11 timestamp primero, GET solo si pasa) ahorra la API call en echoes pero **pierde la posibilidad de cross-check con el marker custom_field**, que es más confiable que la comparación de timestamps (ver entrada en `ERRORES.md` "Falso positivo posible en R11 dentro de la ventana de 30s" — la opción B sola produce falsos positivos cuando un usuario edita el contacto en el sistema externo dentro de la ventana echo post-write outbound). El costo de una API call extra por eco se considera menor que el costo de descartar silenciosamente un edit legítimo del usuario.

**Si un milestone futuro propone reordenar para hacer R11 timestamp primero** (ahorrar la API call al GET para echoes detectables por timestamp), tiene que también re-evaluar la pérdida de precisión: sin el marker como segunda capa, la única defensa es la heurística temporal con sus falsos positivos conocidos. La decisión de M4 fue priorizar correctitud sobre eficiencia. Cualquier cambio futuro debe documentar explícitamente la nueva relación costo/beneficio.

`last_whaapy_activity_at` se actualiza en TODOS los caminos del worker (incluidos los discard paths de R11 B y A) excepto cuando el GET falla (throw para retry sin cambios parciales). Esto preserva la semántica "Whaapy emitió el webhook → registró actividad del lado conversacional, aunque el cambio en sí sea eco propio".

### Granularidad de last-write-wins refinada (R3)

- **Draft Orders y Orders:** LWW a nivel **registro entero** (fuente única Shopify).
- **Contacts:** LWW **por campo individual**. Cada campo del contact lleva metadata de última actualización (timestamp + fuente). Update con valor más viejo en un campo no lo sobrescribe aunque el resto del payload sea más reciente.
- **Borrados intencionales propagados:** campo vacío en update reciente SÍ sobrescribe (el usuario pudo haber borrado deliberadamente). Aplica a campos editables; NO aplica a identificadores externos.
- **Excepción del match inicial (v5.1):** ver sección "Last-write-wins y orden cronológico" arriba para las tres situaciones cubiertas en el flujo asimétrico.

### Auto-creación de oportunidades (R12 — Modelo C2, v5.1)

M4 dispara auto-creación de oportunidad en etapa "Lead nuevo" del Funnel Venta cuando:
- Contacto nuevo entra a Whaapy (primera vez en el maestro).
- Contacto existente registra actividad en Whaapy después de N días de silencio (default N=30, configurable desde Reglas).

Suprimido durante backfill (flag `backfill_in_progress`). Audit log `c2_opportunity_auto_created` obligatorio.

### Casos edge cubiertos

- **Contacto sin teléfono desde Shopify** → flag `missing_phone = true` en maestro. NO se crea en Whaapy (Whaapy requiere teléfono). Visible al vendedor en M6 detalle. Cuando vendedor agrega teléfono via M6, M6 dispara creación en Whaapy.
- **API saliente falla** (rate limit, red, token inválido) → Inngest reintenta con backoff. Tras retries → DLQ + notificación al admin. Maestro queda en estado correcto; solo propagación pendiente.
- **Backfill de M11** → la sincronización y la auto-creación C2 se **suprimen** durante el backfill vía flag `backfill_in_progress` que activa modo pasivo en M3/M4. Sin este aislamiento, cada customer leído generaría sync de vuelta innecesario + oportunidades sintéticas que no reflejan la realidad comercial.
- **Botón "Crear contacto en Shopify" con customer Shopify pre-existente** → match defensivo por teléfono normalizado evita duplicar; enlaza identidad faltante al maestro; mensaje al vendedor: "El customer ya existía en Shopify; se vinculó al contacto."

### Cómo se distribuye en el código

- **M3:** webhooks Shopify inbound + cliente outbound a Shopify Admin API + defensa anti-bucle del lado Shopify. Outbound de Shopify cubre updates a customers existentes + creación de customers via botón M6 + add/remove tags de vendedor (todo condicional a que el contacto tenga `shopify_customer_id`, excepto creación que es la que enlaza ese ID).
- **M4:** webhooks Whaapy inbound + cliente outbound a Whaapy + defensa anti-bucle del lado Whaapy + **auto-creación C2 de oportunidades (R12)**.
- **M6:** UI de edición de contacto + reasignación admin + **botón "Crear contacto en Shopify"** + invocación del flujo de propagación (no implementa el cliente outbound directamente — usa los clientes M3/M4 ya construidos).

## Deuda técnica aceptada

Warnings de Supabase Security Advisor documentados aquí como deuda aceptada. No requieren acción en milestones actuales.

**`citext` en el schema `public`:** Supabase recomienda instalar extensiones en un schema dedicado (ej. `extensions`) para aislarlas de `public`. Mover `citext` requeriría una migración destructiva de todos los tipos y columnas que la usan (tag_mappings.normalized_tag, organizations.slug, etc.), arriesgando ruptura de RLS y datos. **Deuda aceptada para MVP** — si en V2 hay un requerimiento de seguridad que lo justifique, se evalúa la migración completa.

**Leaked Password Protection:** Supabase Security Advisor reporta que esta protección está deshabilitada. Es una feature de **Supabase Pro** — compara passwords contra listas de credenciales filtradas (HaveIBeenPwned). No disponible en Free tier. **No hay acción posible en código** — cuando el proyecto suba a Pro, activar en Dashboard > Auth > Security.

**`is_member_of(uuid)` callable by anon/authenticated:** Supabase Security Advisor seguirá reportando que esta función SECURITY DEFINER es invocable por roles `anon` y `authenticated`. Esto es **intencional y necesario**: la función se usa en RLS policies (`organizations`, `memberships`, todas las tablas tenant). Si los roles autenticados no tienen EXECUTE, cualquier query bajo RLS falla con "permission denied for function". Alternativas evaluadas (SECURITY INVOKER, mover a schema privado) son invasivas y aportan poco — la función solo retorna boolean y consulta tablas con RLS propio. **Warning conscientemente ignorado** — registrado aquí para que aparezca en review futuro como decisión arquitectónica, no oversight.

## Para Claude Code: cuando estás trabajando en un milestone

1. Lee este `CLAUDE.md` primero.
2. Lee `ERRORES.md` para conocer los bugs y workarounds documentados de milestones anteriores.
3. El prompt del milestone correspondiente lo recibes del operador (proviene de `CENTR-MILESTONES-v5.md`, Sección 11). La doctrina del proyecto vive en `CENTR-DOCTRINE-v5.md` adjunto al proyecto — cuando el prompt referencie una sección de doctrina (ej. "Sección 3.2", "R3", "O11"), consulta ahí.
4. Sigue el scope cerrado y `do not modify` del prompt estrictamente.
5. Si encuentras un caso no contemplado en el prompt, **PREGUNTA al operador**, no asumas.
6. Cualquier error nuevo que descubras o workaround que aplique, agrégalo a `ERRORES.md` antes de cerrar el milestone. **Formato obligatorio (condensado):** cada entrada es `### Título` + bullets `Causa raíz:` y `Regla:` — **solo la lección accionable** (causa raíz + cómo evitarla). NO incluir narrativa de diagnóstico, fechas, hashes de commit, UUIDs/IDs de un solo uso, nombres de ejemplo, ni redundancia con entradas existentes (si la lección ya está, amplía esa entrada en vez de duplicar). SÍ preservar el invariante que protege el sistema (migración, tabla/columna/función, regla R#/O#) + referencia mínima al código. El estándar completo está en la cabecera de `ERRORES.md` ("Formato obligatorio de cada entrada").
7. Cualquier ajuste visual pendiente que detectes durante implementación, agrégalo a `UX-FIXES.md` para que F7 lo procese.
8. Al cerrar el milestone, valida el checklist del prompt antes de hacer el commit final.

### La pantalla de Metas se refresca al VOLVER a la pestaña, nunca con un temporizador

La pantalla se arma en el servidor **una sola vez, al abrirla**, mientras que "Ver pedidos" consulta la base **en el momento del clic**. Con la pestaña abierta toda la mañana la barra se quedaba con el número de esa hora y la tabla seguía viva: la MISMA pantalla se contradecía — exactamente lo que esa sección promete que no puede pasar. **Medido en Centr:** la barra marcaba 67% con $5,971,498 (el acumulado de primera hora) mientras el equipo ya iba en $6,278,292.50; los $311,025 de diferencia habían entrado esa mañana. Se reportó como "no está actualizando los porcentajes".

Hoy `MonthHistory` vuelve a pedir el logrado en `visibilitychange` y `focus`, con un hueco mínimo de `METAS_REFETCH_MIN_GAP_MS` (60 s) entre dos recálculos, y pinta **"· Actualizado 4:12 p.m."** junto al mes.

**NO hay `setInterval`, y es el invariante:** un temporizador sobre una server action es lo que agotó el Active CPU del plan de Vercel y **pausó el proyecto entero** (ver "Recarga de fondo adaptativa"). Aquí ni siquiera haría falta — nadie mira una meta mensual segundo a segundo. La hora se formatea con el reloj del NAVEGADOR a propósito: comunica "cuándo pedí yo este número", no cuándo ocurrió un hecho del negocio (que sí va en la zona de la organización). Guard: `tests/metas-refresh-wiring.test.ts`, que ignora comentarios para no dispararse con la explicación de por qué no hay temporizador.

**Sigue pendiente** la misma leyenda en la tarjeta "Metas del mes" del Dashboard: ahí el refresco no conviene (recalcular el tablero entero es caro), solo la hora.

**No requiere migración.**

## Retención de la bitácora de ingreso (`whaapy_raw_webhooks`)

La tabla que guarda el cuerpo crudo de cada webhook **nació sin caducidad** y creció 206 días hasta ser **~630 MB de una base de 821 MB**. Eso rebasó el plan de Supabase y el proyecto quedó **restringido 46 h** (12-dic 12:47 → 14-dic 10:58): nadie podía entrar y ningún webhook entrante se pudo escribir. No fue un pico de tráfico — fue crecimiento sin freno de una herramienta de diagnóstico.

Hoy la limpia el cron **`raw-webhook-retention-daily`** (03:45 MX, diario) conservando `RAW_WEBHOOK_RETENTION_DAYS` = **15 días**.

**Por qué 15 y no más:** la tarjeta de Admin → Integraciones mira las **últimas 24 h**, y los dos diagnósticos reales que justificaron la tabla —el secret HMAC desactualizado y el etiquetado masivo de clientes que Shopify no notifica— se hicieron sobre eventos de esa misma semana. Medio año guardado no sirvió para nada que no sirviera una quincena.

**La tabla NO se borra ni se toca su rol.** Es la única bitácora de ingreso **sin `organization_id`**, y por eso es lo único que ve los rechazos que ocurren ANTES de resolver el tenant (dominio desconocido, firma inválida). Por lo mismo la purga es **global**, sin contexto de tenant.

**La purga re-filtra la fecha en el propio DELETE**, no solo borra los ids que leyó: es lo que hace imposible que una corrida se lleve eventos recientes. Y va **por lotes** (`RAW_WEBHOOK_PURGE_BATCH`) porque la primera arrastraba 20,430 filas y un DELETE único arriesga topar el statement timeout y no borrar nada, corrida tras corrida.

**Diario y sin kill switch de env**, a diferencia del motor de Post-venta: no mueve etapas, no manda mensajes, no toca una fila de negocio.

**`audit_log` va en 50,695 filas** (el triple que en octubre). Pesa poco por fila, pero merece su propia retención antes de que sea el siguiente problema.

### Pasos operativos (NO son código del repo)

1. **Primera corrida ya ejecutada:** 20,430 filas borradas (quedaron 5,701).
   ```
   npm run maintenance:purge-raw-webhooks            # dry-run
   npm run maintenance:purge-raw-webhooks -- --apply
   ```
2. **`VACUUM` obligatorio para que el tamaño baje de verdad.** Postgres no devuelve el espacio al disco con un DELETE: lo deja reutilizable. Hasta correr esto, Supabase sigue reportando ~821 MB. En el SQL Editor, **en hora tranquila** (toma un lock breve sobre la tabla; un webhook que llegue justo entonces espera):
   ```sql
   VACUUM (FULL, ANALYZE) public.whaapy_raw_webhooks;
   ```
3. **Spend Cap encendido** en Supabase Pro: tras la limpieza quedamos muy por debajo de lo incluido (8 GB de base, 250 GB de salida), así que el cap no tira el servicio y sí protege de una factura desbocada.
