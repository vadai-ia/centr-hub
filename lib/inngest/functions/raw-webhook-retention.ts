import "server-only";
import { DateTime } from "luxon";
import { getInngestClient } from "@/lib/inngest/client";
import { RAW_WEBHOOK_RETENTION_DAYS } from "@/lib/constants";
import {
  countRawWebhooksOlderThan,
  purgeRawWebhooksOlderThan,
} from "@/lib/db/webhook-ingress";

/**
 * Retención de la bitácora de ingreso (`whaapy_raw_webhooks`).
 *
 * POR QUÉ EXISTE: la tabla guarda el cuerpo crudo de cada webhook y nació sin
 * caducidad. En 206 días llegó a ~630 MB de una base de 821 MB — rebasó el
 * tamaño del plan y **Supabase restringió el proyecto 46 h**: nadie podía
 * entrar y los webhooks entrantes se perdían. Una tabla de diagnóstico sin
 * retención no es deuda técnica, es una caída programada.
 *
 * DIARIO, no horario: lo que se corrige es crecimiento medido en meses. A las
 * 03:45 porque a esa hora no hay nadie dentro y no compite con los crons que
 * recorren organizaciones (minutos 0, 15 y 30 de cada hora).
 *
 * Sin kill switch de env, a diferencia del motor de Post-venta: no mueve
 * etapas, no manda mensajes y no toca una sola fila de negocio. Lo único que
 * borra son eventos de observabilidad más viejos que la ventana, y lo hace con
 * el corte calculado en el momento — nunca puede alcanzar algo reciente.
 *
 * NO vacía la tabla: los últimos `RAW_WEBHOOK_RETENTION_DAYS` días siguen ahí,
 * que es lo que mira Admin → Integraciones (24 h) y lo que han necesitado los
 * diagnósticos reales.
 */

const inngest = getInngestClient();

export const rawWebhookRetentionCron = inngest.createFunction(
  {
    id: "raw-webhook-retention-daily",
    retries: 2,
    triggers: [{ cron: "TZ=America/Mexico_City 45 3 * * *" }],
  },
  async ({ step }) => {
    const cutoff = DateTime.utc()
      .minus({ days: RAW_WEBHOOK_RETENTION_DAYS })
      .toISO();
    if (!cutoff) throw new Error("no se pudo calcular el corte de retención");

    const pending = await step.run("contar-viejas", () =>
      countRawWebhooksOlderThan(cutoff),
    );
    if (pending === 0) {
      return { cutoff, pending: 0, deleted: 0, truncated: false };
    }

    const result = await step.run("purgar", () => purgeRawWebhooksOlderThan(cutoff));
    return { cutoff, pending, ...result };
  },
);

export const rawWebhookRetentionFunctions = [rawWebhookRetentionCron];
