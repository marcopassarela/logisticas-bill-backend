import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const schema = z.object({
  concluido: z.boolean().optional(),
  action: z.enum(["iniciar", "cancelar", "concluir"]).optional(),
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
  const isAdmin = user.role === "ADMIN" || user.role === "MANAGER";
  if (!isAdmin && rota.carregamento?.motoristaId !== user.funcionarioId) return NextResponse.json({ error: "Você não pode operar esta rota." }, { status: 403 });
  if (!rota.carregamentoId) return NextResponse.json({ error: "Esta rota não está vinculada a um carregamento operacional." }, { status: 409 });
  const item = await prisma.carregamentoItem.findFirst({ where: { id: pontoId, carregamentoId: rota.carregamentoId }, select: { id: true, entregue: true } });
  if (!item) return NextResponse.json({ error: "Cliente não encontrado nesta rota." }, { status: 404 });

  const action = parsed.data.action ?? (parsed.data.concluido === true ? "concluir" : parsed.data.concluido === false ? "iniciar" : undefined);
  if (!action) return NextResponse.json({ error: "Informe iniciar, cancelar ou concluir." }, { status: 400 });
  const now = new Date();
  const itemData = action === "iniciar"
    ? { rotaStatus: "EM_ANDAMENTO" as const, rotaIniciadaEm: now, rotaCanceladaEm: null, rotaConcluidaEm: null, rotaEtaMin: parsed.data.etaMin ?? null }
    : action === "cancelar"
      ? { rotaStatus: "CANCELADA" as const, rotaCanceladaEm: now, rotaEtaMin: null }
      : { rotaStatus: "CONCLUIDA" as const, rotaConcluidaEm: now, rotaEtaMin: 0 };
  const atualizado = await prisma.$transaction(async (tx) => {
    const updatedItem = await tx.carregamentoItem.update({ where: { id: item.id }, data: itemData, select: { id: true, rotaStatus: true, rotaIniciadaEm: true, rotaCanceladaEm: true, rotaConcluidaEm: true, rotaEtaMin: true, entregue: true } });
    await tx.rota.update({ where: { id }, data: { activeItemId: action === "iniciar" ? item.id : null, status: action === "concluir" ? "EM_ANDAMENTO" : "EM_ANDAMENTO" } });
    return updatedItem;
  });
  await publishDataChanged("rotas", "carregamentos");
  return NextResponse.json(atualizado);
}
