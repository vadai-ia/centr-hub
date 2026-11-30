/* eslint-disable no-console */
/**
 * Re-sincroniza las ETIQUETAS de los clientes desde Shopify (solo lectura allá).
 *
 * POR QUÉ EXISTE: el "agregar etiquetas" MASIVO del listado de clientes de
 * Shopify **no dispara webhooks `customers/update`** (el "quitar" sí los
 * dispara — medido: 398 eventos con `tags: ""` y ni uno con la etiqueta nueva).
 * Resultado: Shopify queda con la etiqueta y nuestra copia sin ella, en
 * silencio. No rompe la atribución de venta —esa vive en la etiqueta del
 * PEDIDO— pero deja divergente el maestro de contactos, y el mapeo de tags
 * deja de encontrar a esa gente.
 *
 * QUÉ HACE: pregunta a Shopify qué clientes llevan una etiqueta
 * (`query: "tag:'...'"`, paginado) y refresca `contacts.shopify_tags` de los
 * que no coincidan. **Solo toca esa columna**: no mueve `last_modified_at` ni
 * `last_modified_source`, para no alterar el LWW por campo (R3) del resto del
 * contacto, y NO toca el asesor (la atribución no se decide aquí).
 *
 * Uso:
 *   npm run maintenance:resync-customer-tags -- --org-slug centr --tag "Gina Jiménez"
 *   npm run maintenance:resync-customer-tags -- --org-slug centr --tag "Gina Jiménez" --apply
 */
import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getOrganizationBySlug } from "@/lib/db/organizations";
import { withTenantContext } from "@/lib/tenant/context";
import { recordAuditEvent } from "@/lib/db/operational";
import { shopifyGraphql } from "@/lib/shopify/admin-client";
import type { UUID } from "@/lib/types/database";

loadDotenv({ path: resolve(process.cwd(), ".env.local") });

const CUSTOMERS_BY_TAG = /* GraphQL */ `
  query CustomersByTag($query: String!, $cursor: String) {
    customers(first: 100, after: $cursor, query: $query) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        tags
      }
    }
  }
`;

interface CustomersByTagResponse {
  customers: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{ id: string; tags: string[] }>;
  };
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

/** `gid://shopify/Customer/123` → `123`. */
function numericId(gid: string): string {
  return gid.split("/").pop() ?? gid;
}

/** Mismo orden y forma para poder comparar dos listas de etiquetas. */
function sameTags(a: string[] | null, b: string[]): boolean {
  const x = [...(a ?? [])].map((t) => t.trim()).sort();
  const y = [...b].map((t) => t.trim()).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

async function main() {
  const slug = arg("org-slug") ?? "centr";
  const tag = arg("tag");
  const apply = process.argv.includes("--apply");
  if (!tag) throw new Error('Falta --tag "Nombre De La Etiqueta"');

  const org = await getOrganizationBySlug(slug);
  if (!org) throw new Error(`organización no encontrada: ${slug}`);
  const shopDomain = org.shopify_store_domain;
  if (!shopDomain) throw new Error("la organización no tiene dominio de Shopify configurado");

  // 1. Qué dice Shopify.
  const enShopify = new Map<string, string[]>();
  let cursor: string | null = null;
  for (;;) {
    const data: CustomersByTagResponse = await shopifyGraphql<CustomersByTagResponse>(
      { organizationId: org.id as UUID, shopDomain },
      CUSTOMERS_BY_TAG,
      { query: `tag:'${tag.replace(/'/g, "\\'")}'`, cursor },
    );
    for (const n of data.customers.nodes) enShopify.set(numericId(n.id), n.tags ?? []);
    if (!data.customers.pageInfo.hasNextPage) break;
    cursor = data.customers.pageInfo.endCursor;
  }
  console.log(`Shopify reporta ${enShopify.size} clientes con la etiqueta "${tag}".`);

  // 2. Qué tenemos nosotros.
  const db = getSupabaseAdminClient();
  type C = { id: string; full_name: string | null; shopify_customer_id: string | null; shopify_tags: string[] | null };
  const locales: C[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db
      .from("contacts")
      .select("id, full_name, shopify_customer_id, shopify_tags")
      .eq("organization_id", org.id)
      .range(i, i + 999);
    if (error) throw error;
    const rows = (data ?? []) as C[];
    locales.push(...rows);
    if (rows.length < 1000) break;
  }
  const byShopifyId = new Map(
    locales.filter((c) => c.shopify_customer_id).map((c) => [String(c.shopify_customer_id), c]),
  );

  const desfasados: Array<{ c: C; tags: string[] }> = [];
  let sinContacto = 0;
  for (const [sid, tags] of Array.from(enShopify.entries())) {
    const c = byShopifyId.get(sid);
    if (!c) { sinContacto++; continue; }
    if (!sameTags(c.shopify_tags, tags)) desfasados.push({ c, tags });
  }

  console.log(`\nDesfasados (Shopify ≠ nuestra copia): ${desfasados.length}`);
  for (const d of desfasados.slice(0, 10)) {
    console.log(`   ${(d.c.full_name ?? "(sin nombre)").slice(0, 28).padEnd(30)} nuestro=${JSON.stringify(d.c.shopify_tags ?? [])} → shopify=${JSON.stringify(d.tags)}`);
  }
  if (desfasados.length > 10) console.log(`   … y ${desfasados.length - 10} más`);
  if (sinContacto > 0) console.log(`Clientes de Shopify sin contacto local: ${sinContacto} (no se tocan)`);

  if (!apply) {
    console.log(`\n(dry-run — no se tocó nada). Repite con --apply.`);
    return;
  }
  if (desfasados.length === 0) {
    console.log(`\nNada que hacer.`);
    return;
  }

  let hechos = 0;
  await withTenantContext(
    org.id as UUID,
    async () => {
      for (const d of desfasados) {
        const { data, error } = await db
          .from("contacts")
          .update({ shopify_tags: d.tags })
          .eq("id", d.c.id)
          .eq("organization_id", org.id)
          .select("id");
        if (error) throw error;
        hechos += (data ?? []).length;
      }
      await recordAuditEvent({
        actorUserId: null,
        eventType: "customer_tags_resynced_from_shopify",
        entityType: "organization",
        entityId: org.id as UUID,
        payload: { tag, contacts_updated: hechos, shopify_customers_with_tag: enShopify.size },
      });
    },
    { source: "script" },
  );
  console.log(`\nActualizados: ${hechos} contactos.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
