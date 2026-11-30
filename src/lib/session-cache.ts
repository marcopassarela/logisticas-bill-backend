// Cache em memória das sessões já validadas.
// Evita consultar o Turso (várias idas e voltas de rede) em TODA requisição.
// O Render roda uma única instância contínua, então o cache em processo é seguro.
// Qualquer escrita em Session, User ou DeviceAuthorization limpa o cache
// (ver src/lib/prisma.ts), e o TTL curto limita qualquer janela de defasagem.

const TTL_MS = 20_000;
const MAX_ENTRIES = 500;

type Entry<T> = {
  value: T;
  validUntil: number;
};

const globalForCache = globalThis as typeof globalThis & {
  __logisticaSessionCache?: Map<string, Entry<unknown>>;
};

const cache: Map<string, Entry<unknown>> =
  globalForCache.__logisticaSessionCache ?? new Map();
globalForCache.__logisticaSessionCache = cache;

export function getCachedSession<T>(sid: string): T | null {
  const entry = cache.get(sid);
  if (!entry) return null;
  if (entry.validUntil <= Date.now()) {
    cache.delete(sid);
    return null;
  }
  return entry.value as T;
}

/**
 * @param sessionExpiresAt expiração real da sessão; o cache nunca vive mais que ela.
 */
export function setCachedSession<T>(sid: string, value: T, sessionExpiresAt: Date) {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const validUntil = Math.min(Date.now() + TTL_MS, sessionExpiresAt.getTime());
  cache.set(sid, { value, validUntil });
}

export function clearSessionCache(sid?: string) {
  if (sid) cache.delete(sid);
  else cache.clear();
}
