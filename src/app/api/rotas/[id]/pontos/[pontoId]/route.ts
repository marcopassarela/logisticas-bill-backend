import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { publishDataChanged } from "@/lib/realtime";
import { resolveCoordinatesFromLocation } from "@/lib/operational-routes";
import { z } from "zod";

const schema = z.object({
  concluido: z.boolean().optional(),
  action: z.enum(["iniciar", "cancelar", "concluir", "mover", "localizacao"]).optional(),
  direcao: z.union([z.literal(-1), z.literal(1)]).optional(),
  mapaUrl: z.string().trim().min(5).max(2000).optional(),
  etaMin: z.number().int().min(0).max(24 * 60).nullable().optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; pontoId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { id, pontoId } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Ação de parada inválida." }, { status: 400 });
  const rota = await prisma.rota.findUnique({ where: { id }, select: { id: true, carregamentoId: true, activeItemId: true, carregamento: { select: { motoristaId: true } } } });
  if (!rota) return NextResponse.json({ error: "Rota não encontrada." }, { status: 404 });
  const isAdmin = user.role === "ADMIN";
  if (!isAdmin && rota.carregamento?.motoristaId !== user.funcionarioId) return NextResponse.json({ error: "Você não pode operar esta rota." }, { status: 403 });
  if (!rota.carregamentoId) return NextResponse.json({ error: "Esta rota não está vinculada a um carregamento operacional." }, { status: 409 });
  const item = await prisma.carregamentoItem.findFirst({ where: { id: pontoId, carregamentoId: rota.carregamentoId }, select: { id: true, entregue: true } });
  if (!item) return NextResponse.json({ error: "Cliente não encontrado nesta rota." }, { status: 404 });

  const action = parsed.data.action ?? (parsed.data.concluido === true ? "concluir" : parsed.data.concluido === false ? "iniciar" : undefined);
  if (!action) return NextResponse.json({ error: "Informe iniciar, cancelar ou concluir." }, { status: 400 });
  if (action === "mover" || action === "localizacao") {
    if (!isAdmin) return NextResponse.json({ error: "Somente o administrador pode editar as paradas." }, { status: 403 });

    if (action === "mover") {
      const itens = await prisma.carregamentoItem.findMany({ where: { carregamentoId: rota.carregamentoId }, orderBy: [{ ordem: "asc" }, { id: "asc" }], select: { id: true } });
      const de = itens.findIndex((i) => i.id === item.id);
      const para = de + (parsed.data.direcao ?? 0);
      if (para < 0 || para >= itens.length || para === de) return NextResponse.json({ error: "Não é possível mover esta parada." }, { status: 400 });
      [itens[de], itens[para]] = [itens[para], itens[de]];
      await prisma.$transaction(itens.map((i, ordem) => prisma.carregamentoItem.update({ where: { id: i.id }, data: { ordem }, select: { id: true } })));
    } else {
      const mapaUrl = parsed.data.mapaUrl;
      if (!mapaUrl || !(await resolveCoordinatesFromLocation(mapaUrl))) {
        return NextResponse.json({ error: "Não encontrei as coordenadas. Cole o link do Google Maps ou latitude, longitude." }, { status: 422 });
      }
      await prisma.carregamentoItem.update({ where: { id: item.id }, data: { mapaUrl, mapaUrl2: null }, select: { id: true } });
    }
    await publishDataChanged("rotas", "carregamentos");
    return NextResponse.json({ ok: true });
  }
  if (item.entregue) return NextResponse.json({ error: "Esta entrega já foi concluída." }, { status: 409 });

  const now = new Date();
  const itemData = action === "iniciar"
    ? { rotaStatus: "EM_ANDAMENTO" as const, rotaIniciadaEm: now, rotaCanceladaEm: null, rotaConcluidaEm: null, rotaEtaMin: parsed.data.etaMin ?? null }
    : action === "cancelar"
      ? { rotaStatus: "CANCELADA" as const, rotaCanceladaEm: now, rotaEtaMin: null }
      : { rotaStatus: "CONCLUIDA" as const, rotaConcluidaEm: now, rotaEtaMin: 0 };
  const atualizado = await prisma.$transaction(async (tx) => {
    // Apenas uma parada em trajeto por vez.
    if (action === "iniciar") await tx.carregamentoItem.updateMany({ where: { carregamentoId: rota.carregamentoId!, id: { not: item.id }, rotaStatus: "EM_ANDAMENTO" }, data: { rotaStatus: "PENDENTE", rotaEtaMin: null } });
    const updatedItem = await tx.carregamentoItem.update({ where: { id: item.id }, data: itemData, select: { id: true, rotaStatus: true, rotaIniciadaEm: true, rotaCanceladaEm: true, rotaConcluidaEm: true, rotaEtaMin: true, entregue: true } });
    await tx.rota.update({ where: { id }, data: { activeItemId: action === "iniciar" ? item.id : rota.activeItemId === item.id ? null : rota.activeItemId, status: "EM_ANDAMENTO" } });
    return updatedItem;
  });
  await publishDataChanged("rotas", "carregamentos");
  return NextResponse.json(atualizado);
}
