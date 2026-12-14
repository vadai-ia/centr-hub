/* eslint-disable no-console */
/**
 * Re-procesa en la plataforma lo que cambió en Shopify desde una fecha.
 *
 * POR QUÉ EXISTE: cuando el endpoint no puede responder (Supabase restringido,
 * deploy caído, red), Shopify reintenta unas horas y después **descarta** el
 * aviso. Esos webhooks no se recuperan. Lo que sí se recupera es el ESTADO:
 * Shopify no perdió nada, así que rellenar el hueco es volver a leerle los
 * pedidos, borradores y clientes que cambiaron y procesarlos otra vez.
 *
 * CÓMO, y es la decisión que importa: **no reimplementa el procesamiento**.
 * Pide cada registro por REST —que devuelve la MISMA forma que manda el
 * webhook— y lo re-inyecta en la MISMA cola de Inngest que atiende el tráfico
 * en vivo. Así corre el worker de siempre: la atribución por etiqueta, el LWW,
 * la absorción de leads, el trigger F1→F2. Una ruta paralela "de
 * reconciliación" produciría datos distintos a los del día a día, que es
 * justo la divergencia que alimenta la queja de que los números no cuadran.
 *
 * Es seguro re-inyectar algo que SÍ había llegado: es el mismo camino que
 * procesa los reintentos de Shopify todos los días, y los workers son
 * idempotentes (LWW descarta lo más viejo que lo guardado).
 *
 * NO toca Whaapy: sus eventos de mensajes y asignación no se pueden releer.
 *
 * Uso:
 *   npm run maintenance:resync-shopify-since -- --org-slug centr --from 2026-12-12
 *   npm run maintenance:resync-shopify-since -- --org-slug centr --from 2026-12-12 --apply
 *   … --only orders|drafts|customers   (por defecto los tres)
 */
import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import { DateTime } from "luxon";
import { getOrganizationBySlug } from "@/lib/db/organizations";
import { shopifyGraphql, shopifyRest } from "@/lib/shopify/admin-client";
import { getInngestClient, SHOPIFY_TOPIC_TO_INNGEST } from "@/lib/inngest/client";
import type { UUID } from "@/lib/types/database";

loadDotenv({ path: resolve(process.cwd(), ".env.local") });

/**
 * Algo que el OPERADOR tiene que arreglar (una variable sin valor, una fecha
 * mal escrita), no un bug del script. Se imprime como mensaje limpio y sin
 * stack: el stack esconde la línea que importa justo cuando quien lee la
 * terminal no es quien escribió el código.
 */
class ErrorDeConfiguracion extends Error {}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

/** Cada clase de registro: cómo se lista, cómo se lee y con qué topic se re-inyecta. */
const RECURSOS = {
  orders: { gql: "orders", rest: "/orders", key: "order", topic: "orders/updated" },
  drafts: { gql: "draftOrders", rest: "/draft_orders", key: "draft_order", topic: "draft_orders/update" },
  customers: { gql: "customers", rest: "/customers", key: "customer", topic: "customers/update" },
} as const;
type Recurso = keyof typeof RECURSOS;

const LISTA = (tipo: string) => /* GraphQL */ `
  query Cambiados($q: String!, $cursor: String) {
    ${tipo}(first: 100, after: $cursor, query: $q) {
      pageInfo { hasNextPage endCursor }
      nodes { id updatedAt }
    }
  }
`;

const numericId = (gid: string) => gid.split("/").pop() ?? gid;

async function listarCambiados(
  opts: { organizationId: UUID; shopDomain: string },
  tipo: string,
  desdeIso: string,
): Promise<Array<{ id: string; updatedAt: string }>> {
  const out: Array<{ id: string; updatedAt: string }> = [];
  let cursor: string | null = null;
  for (;;) {
    const data: Record<
      string,
      { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ id: string; updatedAt: string }> }
    > = await shopifyGraphql(opts, LISTA(tipo), { q: `updated_at:>='${desdeIso}'`, cursor });
    const page = data[tipo];
    out.push(...page.nodes.map((n) => ({ id: numericId(n.id), updatedAt: n.updatedAt })));
    if (!page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
  }
  return out;
}

async function main() {
  const slug = arg("org-slug") ?? "centr";
  const from = arg("from");
  const only = arg("only") as Recurso | null;
  const apply = process.argv.includes("--apply");
  if (!from) throw new ErrorDeConfiguracion("Falta --from (ej. --from 2026-12-12 o una fecha ISO completa)");

  const desde = DateTime.fromISO(from, { zone: "utc" });
  if (!desde.isValid) throw new Error(`--from inválido: ${from}`);
  const desdeIso = desde.toISO()!;

  // El envío a Inngest necesita la clave de eventos, que vive en Vercel y NO
  // en `.env.local`. Sin esto el script falla UNA vez por registro con el
  // mismo error: ruido que esconde que no se procesó nada.
  // `.trim()` a propósito: una línea `INNGEST_EVENT_KEY=` (presente pero
  // vacía) es el caso real que ocurrió, y sin esto pasaría el guard para ir a
  // fallar 33 veces contra Inngest sin decir por qué.
  if (apply && !(process.env.INNGEST_EVENT_KEY ?? "").trim()) {
    throw new ErrorDeConfiguracion(
      "INNGEST_EVENT_KEY está vacía o no existe en .env.local — sin ella no se encola nada.\n" +
        "Cópiala de Inngest → Settings → Event Keys (o de las variables de Vercel)\n" +
        "y pégala como  INNGEST_EVENT_KEY=xxxxx  (sin comillas).\n" +
        "El dry-run funciona sin ella.",
    );
  }

  const org = await getOrganizationBySlug(slug);
  if (!org?.shopify_store_domain) throw new Error(`${slug} no tiene dominio de Shopify configurado`);
  const opts = { organizationId: org.id as UUID, shopDomain: org.shopify_store_domain };

  const recursos: Recurso[] = only ? [only] : (Object.keys(RECURSOS) as Recurso[]);
  console.log(`Organización: ${slug}   desde: ${desdeIso}`);
  console.log(apply ? "modo: APLICAR\n" : "modo: dry-run\n");

  const inngest = getInngestClient();
  let reinyectados = 0;
  const fallos: string[] = [];

  for (const r of recursos) {
    const def = RECURSOS[r];
    const cambiados = await listarCambiados(opts, def.gql, desdeIso);
    console.log(`${r}: ${cambiados.length} cambiados en Shopify`);
    if (cambiados.length === 0) continue;

    const evento = SHOPIFY_TOPIC_TO_INNGEST[def.topic];
    if (!evento) throw new Error(`topic sin evento Inngest: ${def.topic}`);

    for (const c of cambiados) {
      if (!apply) {
        console.log(`   · ${c.id}   (modificado ${c.updatedAt})`);
        continue;
      }
      try {
        // REST devuelve la misma forma que el webhook: por eso el worker no
        // nota la diferencia entre esto y un aviso real de Shopify.
        const body = await shopifyRest<Record<string, unknown>>(
          opts,
          "GET",
          `${def.rest}/${c.id}.json`,
        );
        const payload = body[def.key];
        if (!payload) throw new Error(`respuesta REST sin '${def.key}'`);

        await inngest.send({
          name: evento,
          data: {
            organizationId: org.id as UUID,
            shopDomain: org.shopify_store_domain,
            // Marcado como resync a propósito: en la traza se distingue de un
            // webhook real sin que el worker se comporte distinto.
            eventId: `resync-${r}-${c.id}-${DateTime.utc().toMillis()}`,
            topic: def.topic,
            triggeredAt: c.updatedAt,
            payload,
          },
        });
        reinyectados += 1;
        console.log(`   ✓ ${c.id}`);
      } catch (err) {
        const msg = `${r} ${c.id}: ${(err as Error).message}`;
        fallos.push(msg);
        console.log(`   ! ${msg}`);
      }
    }
  }

  if (!apply) {
    console.log("\n(dry-run — no se encoló nada). Repite con --apply.");
    return;
  }
  console.log(`\nRe-inyectados: ${reinyectados}`);
  if (fallos.length) {
    console.log(`Fallaron ${fallos.length}:`);
    fallos.forEach((f) => console.log(`   ${f}`));
  }
  console.log("Los workers procesan en segundo plano; revisa Inngest para el resultado.");
}

main().catch((e) => {
  if (e instanceof ErrorDeConfiguracion) {
    console.error(`\n${e.message}\n`);
  } else {
    console.error(e);
  }
  process.exit(1);
});
