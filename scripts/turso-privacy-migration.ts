import "dotenv/config";
import { createClient } from "@libsql/client";

async function main() {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;

  if (!url || !authToken) {
    throw new Error("Variáveis do Turso ausentes.");
  }

  const db = createClient({ url, authToken });

  try {
    const userTable = await db.execute('PRAGMA table_info("User")');
    if (userTable.rows.length === 0) {
      throw new Error('Tabela "User" não encontrada. Migração interrompida.');
    }

    const columns = new Set(userTable.rows.map(row => String(row.name)));
    const commands: string[] = [];

    if (!columns.has("birthDate")) {
      commands.push('ALTER TABLE "User" ADD COLUMN "birthDate" DATETIME');
    }

    commands.push(`
      CREATE TABLE IF NOT EXISTS "PrivacyConsentEvent" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "type" TEXT NOT NULL,
        "action" TEXT NOT NULL,
        "version" TEXT NOT NULL,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE
      )
    `);

    commands.push(`
      CREATE INDEX IF NOT EXISTS "PrivacyConsentEvent_userId_type_createdAt_idx"
      ON "PrivacyConsentEvent" ("userId", "type", "createdAt")
    `);

    commands.push(`
      CREATE INDEX IF NOT EXISTS "PrivacyConsentEvent_type_createdAt_idx"
      ON "PrivacyConsentEvent" ("type", "createdAt")
    `);

    console.log("=== PLANO DE MIGRACAO ===");
    commands.forEach((sql, index) => {
      console.log(`${index + 1}. ${sql.trim()}`);
    });

    console.log("\nEste script ainda não foi executado.");

    if (process.env.CONFIRMAR_MIGRACAO_TURSO !== "SIM") {
      console.log("Execução bloqueada: falta confirmação explícita.");
      return;
    }

    await db.batch(commands, "write");

    const finalColumns = await db.execute('PRAGMA table_info("User")');
    const finalNames = new Set(finalColumns.rows.map(row => String(row.name)));

    const eventTable = await db.execute(
      'PRAGMA table_info("PrivacyConsentEvent")'
    );
    const eventNames = new Set(eventTable.rows.map(row => String(row.name)));

    const required = ["id", "userId", "type", "action", "version", "createdAt"];
    const missing = required.filter(name => !eventNames.has(name));

    if (!finalNames.has("birthDate") || missing.length > 0) {
      throw new Error("A verificação final encontrou estruturas ausentes.");
    }

    console.log("\nMIGRACAO VALIDADA COM SUCESSO.");
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error("\nERRO NA MIGRACAO:", error);
  process.exitCode = 1;
});