/* eslint-disable no-console */
/**
 * Purga la bitácora de ingreso (`whaapy_raw_webhooks`) anterior a la ventana
 * de retención. Mismo corte y misma función que el cron diario
 * `raw-webhook-retention-daily` — lo que este script borra es bit a bit lo que
 * el cron borrará solo.
 *
 * Existe para la PRIMERA corrida: cuando se instaló la retención la tabla
 * arrastraba 206 días (~630 MB de una base de 821 MB), y eso es lo que dejó al
 * proyecto restringido 46 h en Supabase. El cron mantiene; esto desatasca.
 *
 * La tabla NO tiene `organization_id` (es la única bitácora de ingreso que no
 * depende de resolver el tenant), así que la purga es global y no lleva
 * `--org-slug`.
 *
 * Uso:
 *   npm run maintenance:purge-raw-webhooks                 # dry-run
 *   npm run maintenance:purge-raw-webhooks -- --apply
 *   npm run maintenance:purge-raw-webhooks -- --days 30 --apply
 */
import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import { DateTime } from "luxon";
import { RAW_WEBHOOK_RETENTION_DAYS } from "@/lib/constants";
import {
  countRawWebhooksOlderThan,
  purgeRawWebhooksOlderThan,
} from "@/lib/db/webhook-ingress";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

loadDotenv({ path: resolve(process.cwd(), ".env.local") });

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(0) + " MB";

async function main() {
  const apply = process.argv.includes("--apply");
  const days = Number(arg("days") ?? RAW_WEBHOOK_RETENTION_DAYS);
  if (!Number.isFinite(days) || days < 1) throw new Error("--days inválido");

  const cutoff = DateTime.utc().minus({ days }).toISO()!;
  const db = getSupabaseAdminClient();

  const { count: total } = await db
    .from("whaapy_raw_webhooks")
    .select("id", { count: "exact", head: true });
  const viejas = await countRawWebhooksOlderThan(cutoff);

  // Peso medio real de una fila, para estimar lo que se libera. Muestra
  // pequeña a propósito: leer la tabla entera para medirla sería, justamente,
  // el tipo de consulta que infló la transferencia.
  const { data: muestra } = await db
    .from("whaapy_raw_webhooks")
    .select("headers, body, raw_body")
    .lt("received_at", cutoff)
    .limit(40);
  const filas = (muestra ?? []) as Array<Record<string, unknown>>;
  const prom = filas.length
    ? filas.reduce((a, r) => a + JSON.stringify(r).length, 0) / filas.length
    : 0;

  console.log(`Retención: ${days} días (corte ${cutoff.slice(0, 10)})`);
  console.log(`  filas en la tabla:        ${(total ?? 0).toLocaleString("es-MX")}`);
  console.log(`  más viejas que el corte:  ${viejas.toLocaleString("es-MX")}`);
  console.log(`  se conservarían:          ${((total ?? 0) - viejas).toLocaleString("es-MX")}`);
  if (prom > 0) console.log(`  espacio estimado a liberar: ~${mb(viejas * prom)}`);

  if (viejas === 0) {
    console.log("\nNada que purgar.");
    return;
  }
  if (!apply) {
    console.log("\n(dry-run — no se borró nada). Repite con --apply.");
    return;
  }

  // maxBatches alto: esta corrida es la que desatasca y puede tardar.
  const res = await purgeRawWebhooksOlderThan(cutoff, { maxBatches: 2000 });
  console.log(`\nBorradas: ${res.deleted.toLocaleString("es-MX")}`);
  if (res.truncated) {
    console.log("Quedaron más (se alcanzó el tope de lotes). Vuelve a correrlo.");
  }
  console.log(
    "\nOJO: Postgres NO devuelve el espacio al disco con un DELETE — lo deja" +
      "\nreutilizable. El tamaño que reporta Supabase baja hasta correr, en el" +
      "\nSQL Editor y en hora tranquila (toma un lock breve sobre la tabla):" +
      "\n    VACUUM (FULL, ANALYZE) public.whaapy_raw_webhooks;",
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
