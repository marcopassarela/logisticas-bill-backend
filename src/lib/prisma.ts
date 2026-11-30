import { PrismaClient } from "@prisma/client";
import { PrismaLibSQL } from "@prisma/adapter-libsql";
import { clearSessionCache } from "./session-cache";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const READ_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);

// Models que influenciam a validação de sessão: qualquer escrita neles
// invalida o cache de sessões (logout, revogação de dispositivo, troca de
// senha, alteração de permissões, desativação de usuário etc.).
const SESSION_RELATED_MODELS = new Set(["Session", "User", "DeviceAuthorization"]);

function createPrismaClient(): PrismaClient {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  const isProductionBuild = process.env.NEXT_PHASE === "phase-production-build";

  if (!url || !authToken) {
    if (isProductionBuild) {
      return new PrismaClient({
        adapter: new PrismaLibSQL({
          url: "file:./build-placeholder.db",
        }),
        log: ["error"],
      });
    }
    throw new Error("TURSO_DATABASE_URL e TURSO_AUTH_TOKEN devem estar configurados.");
  }

  const base = new PrismaClient({
    adapter: new PrismaLibSQL({ url, authToken }),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

  const extended = base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const affectsSessions =
            SESSION_RELATED_MODELS.has(model) && !READ_OPERATIONS.has(operation);

          if (affectsSessions) clearSessionCache();
          const result = await query(args);
          if (affectsSessions) clearSessionCache();
          return result;
        },
      },
    },
  });

  // O restante do código continua tipando como PrismaClient normal.
  return extended as unknown as PrismaClient;
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

// Reutiliza o cliente quando a instância é reaproveitada, inclusive em produção.
globalForPrisma.prisma = prisma;
