import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";

export const parts = pgTable("parts", {
  id: serial().primaryKey(),
  name: text().notNull(),
  // Nombre normalizado (minúsculas, sin acentos) para evitar duplicados
  nameKey: text("name_key").notNull().unique(),
  qty: integer().notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
