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
  descricaoLivre?: string | null;
  ordemServico?: string | null;
  clienteTelefone?: string | null;
  adicionais?: { id: string; descricao: string }[];
};

export function parseCoordinatesFromLocation(value: string | null | undefined) {
  if (!value) return null;
  const input = value.trim();
  const patterns = [
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?)[,%20]+(-?\d+(?:\.\d+)?)/,
    /^(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)$/,
  ];
  for (const pattern of patterns) {
    const match = input.match(pattern);
    if (!match) continue;
    const lat = Number(match[1].replace(",", "."));
    const lng = Number(match[2].replace(",", "."));
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }
  return null;
}

export async function resolveCoordinatesFromLocation(value: string | null | undefined) {
  const direct = parseCoordinatesFromLocation(value);
  if (direct || !value || !/^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl)\//i.test(value.trim())) return direct;
  try {
    const response = await fetch(value.trim(), { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(5000) });
    return parseCoordinatesFromLocation(response.url) ?? parseCoordinatesFromLocation(response.headers.get("location"));
  } catch {
    return null;
  }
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
  descricaoLivre?: string | null; ordemServico?: string | null; clienteTelefone?: string | null;
  adicionais?: { id: string; descricao: string }[];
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
    descricaoLivre: item.descricaoLivre ?? null,
    ordemServico: item.ordemServico ?? null,
    clienteTelefone: item.clienteTelefone ?? null,
    adicionais: item.adicionais ?? [],
  };
}
