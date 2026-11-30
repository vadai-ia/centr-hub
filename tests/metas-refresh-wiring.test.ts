import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { METAS_REFETCH_MIN_GAP_MS } from "@/lib/constants";
import { PIPELINE_POLLING_FALLBACK_MS } from "@/lib/constants";

/**
 * Admin → Metas — guard estático del refresco.
 *
 * Los dos fallos que protege son silenciosos, y uno ya ocurrió:
 *
 *  1. Sin refresco, la pantalla se queda con el número del momento en que se
 *     abrió mientras "Ver pedidos" consulta en vivo. La MISMA pantalla se
 *     contradice y se reporta como "no actualiza los porcentajes" (caso real:
 *     la barra marcaba 67% con $5,971,498 y el total decía $6,278,292.50 — dos
 *     números correctos de momentos distintos).
 *  2. Resolverlo con un `setInterval` sobre una server action es exactamente
 *     lo que agotó el CPU del plan de Vercel y pausó el proyecto entero.
 */

const ROOT = path.resolve(__dirname, "..");
const SCREEN = "app/(dashboard)/admin/metas/metas-screen.tsx";
const read = (rel: string) => readFileSync(path.resolve(ROOT, rel), "utf8");

/**
 * Quita comentarios antes de buscar llamadas. Sin esto el guard se dispara
 * con el comentario que EXPLICA por qué no hay temporizador — y un guard que
 * grita por su propia documentación acaba borrándose.
 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("el logrado se vuelve a pedir al volver a la pestaña", () => {
  const src = read(SCREEN);

  it("escucha visibilidad y foco", () => {
    expect(src).toContain('addEventListener("visibilitychange"');
    expect(src).toContain('addEventListener("focus"');
  });

  it("no pide nada con la pestaña oculta", () => {
    expect(src).toContain('document.visibilityState !== "visible"');
  });

  it("respeta un hueco mínimo entre dos recálculos", () => {
    expect(src).toContain("METAS_REFETCH_MIN_GAP_MS");
  });

  it("NO usa temporizadores: es lo que tumbó el proyecto en Vercel", () => {
    expect(code(src)).not.toContain("setInterval(");
  });

  it("muestra cuándo se trajo el número", () => {
    // Un número viejo tiene que leerse viejo; si no, parece un error del
    // sistema en vez de un dato de hace rato.
    expect(src).toContain("Actualizado");
    expect(src).toContain("formatClock");
  });
});

describe("el hueco mínimo es coherente", () => {
  it("no es tan corto como para volverse un sondeo", () => {
    // Al volver a la pestaña cada minuto se pide una vez, no en cada foco.
    expect(METAS_REFETCH_MIN_GAP_MS).toBeGreaterThanOrEqual(PIPELINE_POLLING_FALLBACK_MS);
  });
});
