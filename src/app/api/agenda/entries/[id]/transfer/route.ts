import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  targetRouteId: z.string().min(1),
});

export async function POST(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.transferir");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Rota de destino inválida." }, { status: 400 });

    const { id } = await params;
    const { targetRouteId } = parsed.data;

    const entry = await prisma.$transaction(async (tx) => {
      const source = await tx.agendaEntry.findUnique({
        where: { id },
        include: { route: { include: { week: { select: { archived: true } } } } },
      });

      if (!source) throw new Error("ENTRY_NOT_FOUND");
      if (source.route.week.archived) throw new Error("SOURCE_ARCHIVED");
      if (source.route.closed) throw new Error("SOURCE_CLOSED");
      if (source.routeId === targetRouteId) throw new Error("SAME_ROUTE");

      const target = await tx.agendaRoute.findUnique({
        where: { id: targetRouteId },
        include: { week: { select: { archived: true } } },
      });

      if (!target) throw new Error("TARGET_NOT_FOUND");
      if (target.week.archived) throw new Error("TARGET_ARCHIVED");
      if (target.closed) throw new Error("TARGET_CLOSED");

      const occupied = await tx.agendaEntry.aggregate({
        where: { routeId: target.id },
        _sum: { slotsConsumed: true },
      });

      const usedSlots = occupied._sum.slotsConsumed ?? 0;

      if (target.totalSlots > 0 && usedSlots >= target.totalSlots) {
        throw new Error("CAPACITY_FULL");
      }

      if (usedSlots + source.slotsConsumed > target.totalSlots) {
        throw new Error("CAPACITY_EXCEEDED");
      }

      const lastPosition = await tx.agendaEntry.aggregate({
        where: { routeId: target.id },
        _max: { position: true },
      });

      const moved = await tx.agendaEntry.update({
        where: { id },
        data: {
          routeId: target.id,
          position: (lastPosition._max.position ?? -1) + 1,
        },
        include: { extras: true },
      });

      if (target.totalSlots > 0 && usedSlots + source.slotsConsumed >= target.totalSlots) {
        await tx.agendaRoute.update({
          where: { id: target.id },
          data: { closed: true },
        });
      }

      const remaining = await tx.agendaEntry.findMany({
        where: { routeId: source.routeId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      });

      for (let i = 0; i < remaining.length; i++) {
        await tx.agendaEntry.update({
          where: { id: remaining[i].id },
          data: { position: i },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTE_TRANSFERIDO",
          entity: "AgendaEntry",
          entityId: id,
          details: {
            sourceRouteId: source.routeId,
            targetRouteId: target.id,
            slotsConsumed: source.slotsConsumed,
          },
        },
      });

      return moved;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(entry);
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ENTRY_NOT_FOUND: { error: "Cliente não encontrado.", status: 404 },
      SOURCE_ARCHIVED: { error: "A semana de origem está arquivada.", status: 409 },
      SOURCE_CLOSED: { error: "A rota de origem está fechada.", status: 409 },
      TARGET_NOT_FOUND: { error: "Rota de destino não encontrada.", status: 404 },
      TARGET_ARCHIVED: { error: "A semana de destino está arquivada.", status: 409 },
      TARGET_CLOSED: { error: "A rota de destino está fechada.", status: 409 },
      CAPACITY_FULL: { error: "A capacidade máxima da rota de destino já foi atingida.", status: 409 },
      SAME_ROUTE: { error: "O cliente já pertence a esta rota.", status: 400 },
      CAPACITY_EXCEEDED: { error: "A rota destino está fechada ou sem vagas suficientes.", status: 409 },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao transferir cliente:", error);
    return NextResponse.json({ error: "Não foi possível transferir o cliente." }, { status: 500 });
  }
}