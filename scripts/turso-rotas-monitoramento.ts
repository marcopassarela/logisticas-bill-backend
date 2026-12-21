import "dotenv/config";
import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL?.trim();
const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
if (!url || !authToken) throw new Error("TURSO_DATABASE_URL e TURSO_AUTH_TOKEN devem estar configurados.");
const db = createClient({ url, authToken });

async function columns(table: string) {
  const result = await db.execute(`PRAGMA table_info("${table}")`);
  return new Set(result.rows.map((row) => String(row.name)));
}

async function addColumn(table: string, name: string, definition: string) {
  const existing = await columns(table);
  if (!existing.has(name)) {
    await db.execute(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`);
    console.log(`Coluna adicionada: ${table}.${name}`);
  }
}

async function main() {
  await addColumn("CarregamentoItem", "rotaStatus", "TEXT NOT NULL DEFAULT 'PENDENTE'");
  await addColumn("CarregamentoItem", "rotaIniciadaEm", "DATETIME");
  await addColumn("CarregamentoItem", "rotaCanceladaEm", "DATETIME");
  await addColumn("CarregamentoItem", "rotaConcluidaEm", "DATETIME");
  await addColumn("CarregamentoItem", "rotaEtaMin", "INTEGER");
  await addColumn("Rota", "carregamentoId", "TEXT");
  await addColumn("Rota", "currentLat", "REAL");
  await addColumn("Rota", "currentLng", "REAL");
  await addColumn("Rota", "locationUpdatedAt", "DATETIME");
  await addColumn("Rota", "activeItemId", "TEXT");
  await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "Rota_carregamentoId_key" ON "Rota"("carregamentoId")');
  await db.execute('CREATE INDEX IF NOT EXISTS "Rota_status_locationUpdatedAt_idx" ON "Rota"("status", "locationUpdatedAt")');
  await db.execute('CREATE INDEX IF NOT EXISTS "CarregamentoItem_carregamentoId_rotaStatus_idx" ON "CarregamentoItem"("carregamentoId", "rotaStatus")');
  console.log("Migração de monitoramento de rotas aplicada ao Turso.");
}

main().catch((error) => { console.error("Falha ao migrar o monitoramento de rotas:", error); process.exitCode = 1; }).finally(() => db.close());
