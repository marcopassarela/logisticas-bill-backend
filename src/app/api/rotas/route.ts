import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { publishDataChanged } from "@/lib/realtime";
import { ensureOperationalRoute, itemToOperationalPoint, resolveCoordinatesFromLocation } from "@/lib/operational-routes";
import { z } from "zod";

const pontoSchema = z.object({ ordem: z.number().int().min(0), nome: z.string().optional().nullable(), lat: z.number(), lng: z.number(), endereco: z.string().optional().nullable() });
const createSchema = z.object({ nome: z.string().min(2), origem: z.string().min(1), destino: z.string().min(1), origemLat: z.number().optional().nullable(), origemLng: z.number().optional().nullable(), destinoLat: z.number().optional().nullable(), destinoLng: z.number().optional().nullable(), distanciaKm: z.number().optional().nullable(), caminhaoId: z.string().optional().nullable(), observacoes: z.string().optional().nullable(), status: z.enum(["PLANEJADA", "EM_ANDAMENTO", "CONCLUIDA", "CANCELADA"]).default("PLANEJADA"), dataProgramada: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), pontos: z.array(pontoSchema).min(2) });

function dateKeyBrazil(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function getMonitoramento(user: Awaited<ReturnType<typeof getCurrentUser>>, carregamentoId: string | null) {
  if (!user) return null;
  const isDriver = user.role !== "ADMIN";
  const where: Record<string, unknown> = {
    // Mantém FINALIZADO/CANCELADO se ainda houver GPS recente (até 6h)
    OR: [
      { status: { in: ["EM_ANDAMENTO", "EM_ROTA"] }, data: { lte: new Date() } },
      {
        status: { in: ["FINALIZADO", "CANCELADO", "EM_ANDAMENTO", "EM_ROTA"] },
        rota: { locationUpdatedAt: { gte: new Date(Date.now() - 6 * 60 * 60 * 1000) }, currentLat: { not: null } },
      },
    ],
  };
  if (isDriver) where.motoristaId = user.funcionarioId || "__sem_motorista__";
  if (carregamentoId) where.id = carregamentoId;
  const carregamentos = await prisma.carregamento.findMany({
    where, orderBy: [{ data: "asc" }, { updatedAt: "desc" }], take: 100,
    select: {
      id: true, data: true, origem: true, destino: true, status: true,
      caminhao: { select: { id: true, placa: true, marca: true, modelo: true } },
      motorista: { select: { id: true, nome: true } },
      itens: { orderBy: { ordem: "asc" }, select: { id: true, ordem: true, clienteNome: true, clienteCidade: true, clienteBairro: true, mapaUrl: true, mapaUrl2: true, rotaStatus: true, rotaIniciadaEm: true, rotaCanceladaEm: true, rotaConcluidaEm: true, rotaEtaMin: true, entregue: true } },
      rota: { select: { id: true, status: true, currentLat: true, currentLng: true, currentSpeedKmh: true, locationUpdatedAt: true, activeItemId: true } },
    },
  });
  const result = [];
  for (const carregamento of carregamentos) {
    const rotaId = carregamento.rota?.id ?? await ensureOperationalRoute(carregamento.id);
    const rota = carregamento.rota ?? (rotaId ? await prisma.rota.findUnique({ where: { id: rotaId }, select: { id: true, status: true, currentLat: true, currentLng: true, currentSpeedKmh: true, locationUpdatedAt: true, activeItemId: true } }) : null);
    const pontos = await Promise.all(carregamento.itens.map(async (item) => {
      const point = itemToOperationalPoint(item);
      const coordinates = await resolveCoordinatesFromLocation(item.mapaUrl) ?? await resolveCoordinatesFromLocation(item.mapaUrl2);
      return coordinates ? { ...point, lat: coordinates.lat, lng: coordinates.lng } : point;
    }));
    result.push({ id: rota?.id ?? `carregamento-${carregamento.id}`, carregamentoId: carregamento.id, nome: `Rota ${carregamento.caminhao.placa}`, data: carregamento.data, origem: carregamento.origem, destino: carregamento.destino, status: rota?.status ?? "EM_ANDAMENTO", caminhao: carregamento.caminhao, motorista: carregamento.motorista, currentLat: rota?.currentLat ?? null, currentLng: rota?.currentLng ?? null, currentSpeedKmh: (rota as { currentSpeedKmh?: number | null })?.currentSpeedKmh ?? null, locationUpdatedAt: rota?.locationUpdatedAt ?? null, activeItemId: rota?.activeItemId ?? null, pontos });
  }
  return result;
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  if (searchParams.get("monitoramento") === "true") return NextResponse.json(await getMonitoramento(user, searchParams.get("carregamentoId")) ?? [], { headers: { "Cache-Control": "no-store" } });
  const caminhaoId = searchParams.get("caminhaoId"); const status = searchParams.get("status"); const data = searchParams.get("data");
  if (data && !/^\d{4}-\d{2}-\d{2}$/.test(data)) return NextResponse.json({ error: "Data inválida." }, { status: 400 });
  const where: Record<string, unknown> = {}; if (status) where.status = status;
  if (data) { const inicioDia = new Date(`${data}T03:00:00.000Z`); const fimDia = new Date(inicioDia); fimDia.setUTCDate(fimDia.getUTCDate() + 1); where.AND = [{ OR: [{ dataProgramada: data }, { dataProgramada: null, createdAt: { gte: inicioDia, lt: fimDia } }] }]; }
  const isDriver = user.role !== "ADMIN";
  if (isDriver) {
    if (!user.funcionarioId) return NextResponse.json([]);
    const cargas = await prisma.carregamento.findMany({ where: { motoristaId: user.funcionarioId, data: { lte: new Date() }, status: { not: "CANCELADO" } }, select: { caminhaoId: true, data: true } });
    if (!cargas.length) return NextResponse.json([]);
    const combinacoes = cargas.map((carga) => ({ caminhaoId: carga.caminhaoId, dataProgramada: dateKeyBrazil(carga.data) }));
    where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: combinacoes }]; where.caminhaoId = caminhaoId ? caminhaoId : { in: [...new Set(cargas.map((carga) => carga.caminhaoId))] };
  } else if (caminhaoId) where.caminhaoId = caminhaoId;
  return NextResponse.json(await prisma.rota.findMany({ where, include: { caminhao: { select: { id: true, placa: true, marca: true, modelo: true } }, pontos: { orderBy: { ordem: "asc" } } }, orderBy: { createdAt: "desc" }, take: 100 }));
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser(); if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const parsed = createSchema.safeParse(await req.json().catch(() => null)); if (!parsed.success) return NextResponse.json({ error: "Dados inválidos", details: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;
  try {
    const created = await prisma.rota.create({ data: { nome: d.nome, origem: d.origem, destino: d.destino, origemLat: d.origemLat ?? null, origemLng: d.origemLng ?? null, destinoLat: d.destinoLat ?? null, destinoLng: d.destinoLng ?? null, distanciaKm: d.distanciaKm ?? null, caminhaoId: d.caminhaoId || null, observacoes: d.observacoes || null, status: d.status, dataProgramada: d.dataProgramada ?? null, pontos: { create: d.pontos.map((p) => ({ ordem: p.ordem, nome: p.nome || null, lat: p.lat, lng: p.lng, endereco: p.endereco || null })) } }, include: { caminhao: { select: { placa: true } }, pontos: { orderBy: { ordem: "asc" } } } });
    if (d.caminhaoId && d.status === "EM_ANDAMENTO") await prisma.caminhao.update({ where: { id: d.caminhaoId }, data: { status: "EM_ROTA" } });
    await publishDataChanged("rotas", "caminhoes"); return NextResponse.json(created, { status: 201 });
  } catch (error) { console.error(error); return NextResponse.json({ error: "Erro ao criar rota" }, { status: 500 }); }
}
