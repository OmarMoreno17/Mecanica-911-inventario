import type { Config } from "@netlify/functions";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { parts } from "../../db/schema.js";

const DEMO_ITEMS = [
  { name: "Aceite sintético 5W-30 (Litro)", qty: 18 },
  { name: "Amortiguador delantero gas", qty: 4 },
  { name: "Anticongelante concentrado 50/50", qty: 9 },
  { name: "Balatas delanteras cerámicas", qty: 6 },
  { name: "Batería 12V 650 CCA", qty: 3 },
  { name: "Bujías de iridio (Juego 4 pzas)", qty: 12 },
  { name: "Filtro de aceite universal", qty: 15 },
  { name: "Filtro de aire de motor", qty: 7 },
  { name: "Líquido de frenos DOT 4", qty: 0 },
];

const MAX_NAME_LENGTH = 200;
const MAX_QTY = 1_000_000;

function normalizeName(name: string) {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ");
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ").slice(0, MAX_NAME_LENGTH);
  if (!trimmed) return null;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function cleanQty(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, MAX_QTY);
}

const columns = { id: parts.id, name: parts.name, qty: parts.qty };

function toItem(row: { id: number; name: string; qty: number }) {
  return { id: String(row.id), name: row.name, qty: row.qty };
}

async function listItems() {
  const rows = await db.select(columns).from(parts).orderBy(asc(parts.name));
  return rows.map(toItem);
}

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

export default async (req: Request) => {
  const url = new URL(req.url);
  const subpath = url.pathname.replace(/^\/api\/inventory\/?/, "").replace(/\/$/, "");

  try {
    // GET /api/inventory → lista completa
    if (req.method === "GET" && subpath === "") {
      return Response.json(
        { items: await listItems() },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // POST /api/inventory → agrega una refacción o suma a la existente
    if (req.method === "POST" && subpath === "") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return jsonError("El nombre es obligatorio.", 400);
      const qty = cleanQty(body.qty);

      const [row] = await db
        .insert(parts)
        .values({ name, nameKey: normalizeName(name), qty })
        .onConflictDoUpdate({
          target: parts.nameKey,
          set: {
            qty: sql`least(${parts.qty} + excluded.qty, ${MAX_QTY})`,
            updatedAt: sql`now()`,
          },
        })
        .returning({ ...columns, inserted: sql<boolean>`(xmax = 0)` });

      return Response.json(
        { item: toItem(row), created: Boolean(row.inserted), added: qty },
        { status: row.inserted ? 201 : 200 },
      );
    }

    // POST /api/inventory/import → sube datos guardados localmente sin duplicar
    if (req.method === "POST" && subpath === "import") {
      const body = await readJson(req);
      const incoming = Array.isArray(body.items) ? body.items.slice(0, 1000) : [];
      const seen = new Set<string>();
      const values: { name: string; nameKey: string; qty: number }[] = [];
      for (const entry of incoming) {
        const name = cleanName(entry?.name);
        if (!name) continue;
        const nameKey = normalizeName(name);
        if (seen.has(nameKey)) continue;
        seen.add(nameKey);
        values.push({ name, nameKey, qty: cleanQty(entry?.qty) });
      }
      let imported = 0;
      if (values.length > 0) {
        const inserted = await db
          .insert(parts)
          .values(values)
          .onConflictDoNothing({ target: parts.nameKey })
          .returning({ id: parts.id });
        imported = inserted.length;
      }
      return Response.json({ imported, items: await listItems() });
    }

    // POST /api/inventory/reset → restaura la lista de ejemplo
    if (req.method === "POST" && subpath === "reset") {
      await db.transaction(async (tx) => {
        await tx.delete(parts);
        await tx.insert(parts).values(
          DEMO_ITEMS.map((item) => ({ ...item, nameKey: normalizeName(item.name) })),
        );
      });
      return Response.json({ items: await listItems() });
    }

    // PATCH / DELETE /api/inventory/:id
    if (/^\d+$/.test(subpath)) {
      const id = Number(subpath);

      if (req.method === "PATCH") {
        const body = await readJson(req);
        let qtyExpr;
        if (body.delta !== undefined) {
          const delta = Math.trunc(Number(body.delta));
          if (!Number.isFinite(delta)) return jsonError("Cantidad inválida.", 400);
          qtyExpr = sql`least(greatest(${parts.qty} + ${delta}, 0), ${MAX_QTY})`;
        } else if (body.qty !== undefined) {
          qtyExpr = sql`${cleanQty(body.qty)}`;
        } else {
          return jsonError("Falta la cantidad.", 400);
        }

        const [row] = await db
          .update(parts)
          .set({ qty: qtyExpr, updatedAt: sql`now()` })
          .where(eq(parts.id, id))
          .returning(columns);
        if (!row) return jsonError("La refacción ya no existe.", 404);
        return Response.json({ item: toItem(row) });
      }

      if (req.method === "DELETE") {
        const [row] = await db.delete(parts).where(eq(parts.id, id)).returning(columns);
        if (!row) return jsonError("La refacción ya no existe.", 404);
        return Response.json({ item: toItem(row) });
      }
    }

    return jsonError("Ruta no encontrada.", 404);
  } catch (err) {
    console.error("Error en la API de inventario:", err);
    return jsonError("Error del servidor.", 500);
  }
};

export const config: Config = {
  path: ["/api/inventory", "/api/inventory/*"],
};
