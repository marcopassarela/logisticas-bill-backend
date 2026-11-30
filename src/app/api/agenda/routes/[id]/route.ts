import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const updateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  regionCode: z.string().trim().min(1).max(30).optional(),
  routeLabel: z.string().trim().max(100).nullable().optional(),
  totalSlots: z.number().int().min(0).max(500).optional(),
  driverId: z.string().min(1).nullable().optional(),
  secondDriverId: z.string().min(1).nullable().optional(),
  vehicleId: z.string().min(1).nullable().optional(),
  closed: z.boolean().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

function isValidDate(value: string) {
  const date = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isWeekdayInWeek(dateValue: string, startValue: string) {
  const date = new Date(`${dateValue}T12:00:00.000Z`);
  const start = new Date(`${startValue}T12:00:00.000Z`);
  const difference = Math.round((date.getTime() - start.getTime()) / 86400000);
  return difference >= 0 && difference <= 4 && date.getUTCDay() >= 1 && date.getUTCDay() <= 5;
}

export async function PATCH(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.editar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      return NextResponse.json({ error: "Dados inválidos ou nenhuma alteração informada." }, { status: 400 });
    }

    const { id } = await params;
    const existing = await prisma.agendaRoute.findUnique({
      where: { id },
      include: { week: { select: { startDate: true, archived: true } } },
    });

    if (!existing) {
      return NextResponse.json({ error: "Rota não encontrada." }, { status: 404 });
    }
    if (existing.week.archived) {
      return NextResponse.json({ error: "Não é possível editar rotas de uma semana arquivada." }, { status: 409 });
    }

    const data = parsed.data;

    if (data.totalSlots !== undefined) {
      const occupied = await prisma.agendaEntry.aggregate({
        where: { routeId: id },
        _sum: { slotsConsumed: true },
      });

      const usedSlots = occupied._sum.slotsConsumed ?? 0;

      if (data.totalSlots < usedSlots) {
        return NextResponse.json(
          { error: `A rota já possui ${usedSlots} vagas ocupadas. A capacidade não pode ser menor que essa quantidade.` },
          { status: 409 }
        );
      }
    }

    const date = data.date ?? existing.date;

    if (!isValidDate(date) || !isWeekdayInWeek(date, existing.week.startDate)) {
      return NextResponse.json({ error: "A rota precisa estar entre segunda e sexta-feira da semana selecionada." }, { status: 400 });
    }

    const driverId = data.driverId !== undefined ? data.driverId : existing.driverId;
    const secondDriverId = data.secondDriverId !== undefined ? data.secondDriverId : existing.secondDriverId;

    if (driverId && driverId === secondDriverId) {
      return NextResponse.json({ error: "Motorista e segundo motorista precisam ser pessoas diferentes." }, { status: 400 });
    }

    const employeeIds = [driverId, secondDriverId].filter((value): value is string => Boolean(value));

    if (employeeIds.length) {
      const employees = await prisma.funcionario.findMany({
        where: { id: { in: employeeIds }, status: "ATIVO" },
        select: { id: true },
      });
      if (employees.length !== employeeIds.length) {
        return NextResponse.json({ error: "Um dos funcionários selecionados não existe ou não está ativo." }, { status: 400 });
      }
    }

    const vehicleId = data.vehicleId !== undefined ? data.vehicleId : existing.vehicleId;
    if (vehicleId) {
      const vehicle = await prisma.caminhao.findUnique({
        where: { id: vehicleId },
        select: { id: true },
      });
      if (!vehicle) {
        return NextResponse.json({ error: "Caminhão não encontrado." }, { status: 404 });
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const occupiedNow = await tx.agendaEntry.aggregate({
        where: { routeId: id },
        _sum: { slotsConsumed: true },
      });
      const usedSlotsNow = occupiedNow._sum.slotsConsumed ?? 0;
      const finalCapacity = data.totalSlots ?? existing.totalSlots;
      const reachedCapacity = finalCapacity > 0 && usedSlotsNow >= finalCapacity;

      const route = await tx.agendaRoute.update({
        where: { id },
        data: {
          ...(data.date !== undefined ? { date: data.date } : {}),
          ...(data.regionCode !== undefined ? { regionCode: data.regionCode.toUpperCase() } : {}),
          ...(data.routeLabel !== undefined ? { routeLabel: data.routeLabel || null } : {}),
          ...(data.totalSlots !== undefined ? { totalSlots: data.totalSlots } : {}),
          ...(data.driverId !== undefined ? { driverId: data.driverId } : {}),
          ...(data.secondDriverId !== undefined ? { secondDriverId: data.secondDriverId } : {}),
          ...(data.vehicleId !== undefined ? { vehicleId: data.vehicleId } : {}),
          closed: reachedCapacity
            ? true
            : data.closed !== undefined
              ? data.closed
              : existing.closed,
          ...(data.notes !== undefined ? { notes: data.notes || null } : {}),
        },
        include: {
          driver: { select: { id: true, nome: true } },
          secondDriver: { select: { id: true, nome: true } },
          vehicle: { select: { id: true, placa: true, marca: true, modelo: true } },
          entries: { orderBy: { position: "asc" } },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_ROTA_EDITADA",
          entity: "AgendaRoute",
          entityId: id,
          details: data,
        },
      });

      return route;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(updated);
  } catch (error) {
    console.error("Erro ao editar rota da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível editar a rota." }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.excluir");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const { id } = await params;
    const existing = await prisma.agendaRoute.findUnique({
      where: { id },
      include: {
        week: { select: { archived: true } },
        _count: { select: { entries: true } },
      },
    });

    if (!existing) {
      return NextResponse.json({ error: "Rota não encontrada." }, { status: 404 });
    }
    if (existing.week.archived) {
      return NextResponse.json({ error: "A semana está arquivada." }, { status: 409 });
    }
    if (existing._count.entries > 0) {
      return NextResponse.json(
        { error: "Esta rota possui clientes cadastrados. Transfira ou remova os clientes antes de excluí-la." },
        { status: 409 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.agendaRoute.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_ROTA_EXCLUIDA",
          entity: "AgendaRoute",
          entityId: id,
          details: {
            date: existing.date,
            regionCode: existing.regionCode,
            routeLabel: existing.routeLabel,
          },
        },
      });
    });

    await publishDataChanged("agenda");
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Erro ao excluir rota da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível excluir a rota." }, { status: 500 });
  }
}