import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RAW_WEBHOOK_RETENTION_DAYS, RAW_WEBHOOK_PURGE_BATCH } from "@/lib/constants";

/**
 * Retención de la bitácora de ingreso — guard estático.
 *
 * Lo que protege ya costó una caída: `whaapy_raw_webhooks` creció 206 días sin
 * caducidad hasta ser ~630 MB de una base de 821 MB, Supabase restringió el
 * proyecto y durante 46 h nadie pudo entrar ni entró un solo webhook.
 *
 * Los dos fallos posibles son silenciosos en direcciones opuestas: que el cron
 * se desconecte (la tabla vuelve a crecer sin que nada truene) o que la purga
 * pierda su filtro de fecha (se lleva eventos recientes y el diagnóstico de
 * ingreso deja de existir justo cuando se necesita).
 */

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.resolve(ROOT, rel), "utf8");
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("el cron está cableado", () => {
  it("se registra en allFunctions", () => {
    // Sin esto Inngest no lo conoce y la tabla crece de nuevo, en silencio.
    const index = code(read("lib/inngest/functions/index.ts"));
    expect(index).toContain("rawWebhookRetentionFunctions");
    expect(index).toContain("./raw-webhook-retention");
  });

  it("corre a diario, no cada hora", () => {
    const src = code(read("lib/inngest/functions/raw-webhook-retention.ts"));
    const cron = /cron:\s*"TZ=America\/Mexico_City\s+(\d+)\s+(\d+)\s+\*\s+\*\s+\*"/.exec(src);
    expect(cron, "la expresión cron debe fijar minuto y hora").not.toBeNull();
    // Minuto distinto de 0/15/30: esos los ocupan los crons que recorren orgs.
    expect(["0", "15", "30"]).not.toContain(cron![1]);
  });
});

describe("la purga no puede alcanzar lo reciente", () => {
  const src = code(read("lib/db/webhook-ingress.ts"));

  it("el DELETE re-filtra por fecha, no solo por id", () => {
    // Seleccionar ids y borrarlos por id basta en el camino feliz; el filtro
    // de fecha en el propio DELETE es lo que hace imposible barrer de más.
    const borrado = src.slice(src.indexOf(".delete()"));
    expect(borrado).toContain('.lt("received_at", cutoffIso)');
  });

  it("borra por lotes acotados", () => {
    expect(src).toContain("maxBatches");
    expect(src).toContain("RAW_WEBHOOK_PURGE_BATCH");
  });
});

describe("la ventana es razonable", () => {
  it("conserva más que las 24 h que mira Admin → Integraciones", () => {
    expect(RAW_WEBHOOK_RETENTION_DAYS).toBeGreaterThanOrEqual(7);
  });

  it("no guarda meses: eso es lo que tiró el proyecto", () => {
    expect(RAW_WEBHOOK_RETENTION_DAYS).toBeLessThanOrEqual(45);
  });

  it("el lote no es tan grande que un DELETE se vuelva gigante", () => {
    expect(RAW_WEBHOOK_PURGE_BATCH).toBeLessThanOrEqual(1000);
  });
});
