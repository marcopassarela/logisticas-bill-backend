import "dotenv/config";
import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;

async function main() {
  if (!url || !authToken) {
    throw new Error("TURSO_DATABASE_URL e TURSO_AUTH_TOKEN devem estar configurados.");
  }

  const client = createClient({ url, authToken });

  try {
    const result = await client.execute(`PRAGMA table_info("AgendaEntry")`);
    const exists = result.rows.some((row) => row.name === "phoneSecondary");

    if (exists) {
      console.log("A coluna phoneSecondary ja existe. Nenhuma alteracao necessaria.");
      return;
    }

    await client.execute(
      `ALTER TABLE "AgendaEntry" ADD COLUMN "phoneSecondary" TEXT`
    );

    console.log("Coluna phoneSecondary criada com sucesso no Turso.");
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error("Falha na migracao do telefone secundario:", error);
  process.exitCode = 1;
});