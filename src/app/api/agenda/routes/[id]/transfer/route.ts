import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  targetWeekId: z.string().min(1),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

function isValidDate(value: string) {
  const date = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isWeekdayInWeek(dateValue: string, startValue: string) {
  const date = new Date(`${dateValue}T12:00:00.000Z`);
  const start = new Date(`${startValue}T12:00:00.000Z`);
  const difference = Math.round((date.getTime() - start.getTime()) / 86400000);

  return difference >= 0 && difference <= 4 &&
    date.getUTCDay() >= 1 && date.getUTCDay() <= 5;
}

export async function POST(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.transferir");
  if (response) return response;
  if (!user) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Semana ou data de destino inválida." }, { status: 400 });
    }

    const { id } = await params;
    const { targetWeekId, targetDate } = parsed.data;

    if (!isValidDate(targetDate)) {
      return NextResponse.json({ error: "Data inválida." }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.agendaRoute.findUnique({
        where: { id },
        include: {
          week: { select: { id: true, startDate: true, archived: true } },
          _count: { select: { entries: true } },
        },
      });

      if (!existing) throw new Error("ROUTE_NOT_FOUND");
      if (existing.week.archived) throw new Error("SOURCE_WEEK_ARCHIVED");

      const targetWeek = await tx.agendaWeek.findUnique({
        where: { id: targetWeekId },
        select: { id: true, startDate: true, archived: true },
      });

      if (!targetWeek) throw new Error("TARGET_WEEK_NOT_FOUND");
      if (targetWeek.archived) throw new Error("TARGET_WEEK_ARCHIVED");

      if (!isWeekdayInWeek(targetDate, targetWeek.startDate)) {
        throw new Error("INVALID_TARGET_DATE");
      }

      if (targetWeek.id === existing.weekId && targetDate === existing.date) {
        throw new Error("SAME_DESTINATION");
      }

      const lastPosition = await tx.agendaRoute.aggregate({
        where: { weekId: targetWeek.id, date: targetDate },
        _max: { position: true },
      });

      const updated = await tx.agendaRoute.update({
        where: { id },
        data: {
          weekId: targetWeek.id,
          date: targetDate,
          position: (lastPosition._max.position ?? -1) + 1,
        },
        include: {
          driver: { select: { id: true, nome: true } },
          secondDriver: { select: { id: true, nome: true } },
          vehicle: { select: { id: true, placa: true, marca: true, modelo: true } },
          entries: {
            orderBy: { position: "asc" },
            include: { extras: { orderBy: { createdAt: "asc" } } },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_ROTA_TRANSFERIDA",
          entity: "AgendaRoute",
          entityId: id,
          details: {
            sourceWeekId: existing.weekId,
            targetWeekId: targetWeek.id,
            sourceDate: existing.date,
            targetDate,
            entriesCount: existing._count.entries,
          },
        },
      });

      return updated;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(result);
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ROUTE_NOT_FOUND: { error: "Rota não encontrada.", status: 404 },
      SOURCE_WEEK_ARCHIVED: { error: "Não é possível transferir rotas de uma semana arquivada.", status: 409 },
      TARGET_WEEK_NOT_FOUND: { error: "A semana de destino não foi encontrada.", status: 404 },
      TARGET_WEEK_ARCHIVED: { error: "Não é possível transferir uma rota para uma semana arquivada.", status: 409 },
      INVALID_TARGET_DATE: { error: "A data precisa estar entre segunda e sexta-feira da semana de destino.", status: 400 },
      SAME_DESTINATION: { error: "A rota já está nessa semana e nesse dia.", status: 400 },
    };

    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) {
      return NextResponse.json({ error: known.error }, { status: known.status });
    }

    console.error("Erro ao transferir rota da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível transferir a rota." }, { status: 500 });
  }
}