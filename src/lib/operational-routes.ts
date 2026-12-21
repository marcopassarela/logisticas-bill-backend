import { prisma } from "@/lib/prisma";
import { publishDataChanged } from "@/lib/realtime";

export type OperationalPoint = {
  id: string;
  ordem: number;
  nome: string;
  lat: number | null;
  lng: number | null;
  endereco: string | null;
  mapaUrl: string | null;
  mapaUrl2: string | null;
  status: string;
  rotaIniciadaEm: Date | null;
  rotaCanceladaEm: Date | null;
  rotaConcluidaEm: Date | null;
  rotaEtaMin: number | null;
  entregue: boolean;
};

const NUM = "(-?\\d{1,3}\\.\\d+)";
// A ordem importa: primeiro o PINO do local; "@lat,lng" é só o centro da tela.
const URL_PATTERNS = [
  new RegExp(`!3d${NUM}!4d${NUM}`),
  new RegExp(`/(?:search|place|dir)/${NUM},[\\s+]*${NUM}`),
  new RegExp(`[?&](?:q|query|ll|destination)=(?:loc:)?${NUM}[,\\s+]+${NUM}`),
  new RegExp(`@${NUM},${NUM}`),
];
const PLAIN_PATTERN = /^(-?\d{1,3}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/;

function safeDecode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function parseCoordinatesFromLocation(value: string | null | undefined) {
  if (!value) return null;
  const input = safeDecode(value.trim());
  for (const pattern of [...URL_PATTERNS, PLAIN_PATTERN]) {
    const match = input.match(pattern);
    if (!match) continue;
    const lat = Number(match[1].replace(",", "."));
    const lng = Number(match[2].replace(",", "."));
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  return null;
}

const GOOGLE_HOST = /(^|\.)(goo\.gl|google\.com|google\.com\.br)$/i;
const resolvedCache = new Map<string, { lat: number; lng: number }>();

/** Segue o link do Google Maps (inclusive o curto) até achar o pino. */
export async function resolveCoordinatesFromLocation(value: string | null | undefined) {
  const direct = parseCoordinatesFromLocation(value);
  const input = value?.trim();
  if (!input || !/^https?:\/\//i.test(input)) return direct;
  // Link longo com o pino já resolve sem consultar a internet.
  if (direct && /!3d|\/search\/|[?&](q|query)=/.test(input)) return direct;
  const cached = resolvedCache.get(input);
  if (cached) return cached;

  let current = input;
  let found = direct;
  try {
    for (let hop = 0; hop < 6; hop++) {
      if (!GOOGLE_HOST.test(new URL(current).hostname)) break;
      const response = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(6000), headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "pt-BR" } });
      const location = response.headers.get("location");
      if (location) {
        current = new URL(location, current).toString();
        found = parseCoordinatesFromLocation(current) ?? found;
        if (/!3d/.test(safeDecode(current))) break;
        continue;
      }
      const pin = (await response.text()).match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
      if (pin) found = { lat: Number(pin[1]), lng: Number(pin[2]) };
      break;
    }
  } catch (error) {
    console.error("Falha ao resolver link do mapa:", error);
  }
  if (found) resolvedCache.set(input, found);
  return found;
}

function dateKeyBrazil(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export async function ensureOperationalRoute(carregamentoId: string) {
  const carregamento = await prisma.carregamento.findUnique({
    where: { id: carregamentoId },
    select: {
      id: true, data: true, origem: true, destino: true, status: true, caminhaoId: true,
      caminhao: { select: { placa: true } },
      motorista: { select: { id: true, nome: true } },
      itens: { orderBy: { ordem: "asc" }, select: { id: true, clienteNome: true, clienteCidade: true, clienteBairro: true, mapaUrl: true, mapaUrl2: true } },
      rota: { select: { id: true } },
    },
  });
  if (!carregamento) return null;
  if (carregamento.rota) return carregamento.rota.id;

  const rota = await prisma.rota.create({
    data: {
      nome: `Rota ${carregamento.caminhao.placa} — ${carregamento.motorista?.nome ?? "Motorista não informado"}`,
      origem: carregamento.origem || "Origem não informada",
      destino: carregamento.destino || "Destino não informado",
      caminhaoId: carregamento.caminhaoId,
      carregamentoId: carregamento.id,
      status: carregamento.status === "EM_ROTA" ? "EM_ANDAMENTO" : "PLANEJADA",
      dataProgramada: dateKeyBrazil(carregamento.data),
    },
    select: { id: true },
  });
  await publishDataChanged("rotas", "carregamentos", "caminhoes");
  return rota.id;
}

export function itemToOperationalPoint(item: {
  id: string; ordem: number; clienteNome: string | null; clienteCidade: string | null; clienteBairro: string | null;
  mapaUrl: string | null; mapaUrl2: string | null; rotaStatus: string; rotaIniciadaEm: Date | null;
  rotaCanceladaEm: Date | null; rotaConcluidaEm: Date | null; rotaEtaMin: number | null; entregue: boolean;
}): OperationalPoint {
  const primary = parseCoordinatesFromLocation(item.mapaUrl) ?? parseCoordinatesFromLocation(item.mapaUrl2);
  const endereco = [item.clienteBairro, item.clienteCidade].filter(Boolean).join(", ") || item.mapaUrl || item.mapaUrl2 || null;
  return {
    id: item.id,
    ordem: item.ordem,
    nome: item.clienteNome || `Parada ${item.ordem + 1}`,
    lat: primary?.lat ?? null,
    lng: primary?.lng ?? null,
    endereco,
    mapaUrl: item.mapaUrl,
    mapaUrl2: item.mapaUrl2,
    status: item.entregue ? "CONCLUIDA" : item.rotaStatus,
    rotaIniciadaEm: item.rotaIniciadaEm,
    rotaCanceladaEm: item.rotaCanceladaEm,
    rotaConcluidaEm: item.rotaConcluidaEm,
    rotaEtaMin: item.rotaEtaMin,
    entregue: item.entregue,
  };
}
