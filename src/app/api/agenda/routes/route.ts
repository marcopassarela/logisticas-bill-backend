import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createSchema = z.object({
  weekId: z.string().min(1),
  date: dateSchema,
  regionCode: z.string().trim().min(1).max(30),
  routeLabel: z.string().trim().max(100).optional().nullable(),
  totalSlots: z.number().int().min(0).max(500).default(6),
  driverId: z.string().min(1).nullable().optional(),
  secondDriverId: z.string().min(1).nullable().optional(),
  vehicleId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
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

export async function GET(req: NextRequest) {
  const { user, response } = await requirePermission("agenda.visualizar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const weekId = req.nextUrl.searchParams.get("weekId");
    if (!weekId) {
      return NextResponse.json({ error: "Informe a semana." }, { status: 400 });
    }

    const routes = await prisma.agendaRoute.findMany({
      where: { weekId },
      orderBy: [{ date: "asc" }, { position: "asc" }],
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

    return NextResponse.json(routes);
  } catch (error) {
    console.error("Erro ao listar rotas da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível carregar as rotas." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { user, response } = await requirePermission("agenda.criar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Dados inválidos.", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const data = parsed.data;
    if (!isValidDate(data.date)) {
      return NextResponse.json({ error: "Data inválida." }, { status: 400 });
    }

    const week = await prisma.agendaWeek.findUnique({
      where: { id: data.weekId },
      select: { id: true, startDate: true, archived: true },
    });

    if (!week) {
      return NextResponse.json({ error: "Semana não encontrada." }, { status: 404 });
    }
    if (week.archived) {
      return NextResponse.json({ error: "Não é possível adicionar rotas em uma semana arquivada." }, { status: 409 });
    }
    if (!isWeekdayInWeek(data.date, week.startDate)) {
      return NextResponse.json(
        { error: "A rota precisa estar entre segunda e sexta-feira da semana selecionada." },
        { status: 400 }
      );
    }

    const employeeIds = [data.driverId, data.secondDriverId].filter(
      (id): id is string => Boolean(id)
    );

    if (data.driverId && data.driverId === data.secondDriverId) {
      return NextResponse.json(
        { error: "Motorista e segundo motorista precisam ser pessoas diferentes." },
        { status: 400 }
      );
    }

    if (employeeIds.length) {
      const employees = await prisma.funcionario.findMany({
        where: { id: { in: employeeIds }, status: "ATIVO" },
        select: { id: true },
      });

      if (employees.length !== employeeIds.length) {
        return NextResponse.json(
          { error: "Um dos funcionários selecionados não existe ou não está ativo." },
          { status: 400 }
        );
      }
    }

    if (data.vehicleId) {
      const vehicle = await prisma.caminhao.findUnique({
        where: { id: data.vehicleId },
        select: { id: true },
      });
      if (!vehicle) {
        return NextResponse.json({ error: "Caminhão não encontrado." }, { status: 404 });
      }
    }

    const lastPosition = await prisma.agendaRoute.aggregate({
      where: { weekId: data.weekId, date: data.date },
      _max: { position: true },
    });

    const route = await prisma.$transaction(async (tx) => {
      const created = await tx.agendaRoute.create({
        data: {
          weekId: data.weekId,
          date: data.date,
          regionCode: data.regionCode.toUpperCase(),
          routeLabel: data.routeLabel || null,
          totalSlots: data.totalSlots,
          driverId: data.driverId || null,
          secondDriverId: data.secondDriverId || null,
          vehicleId: data.vehicleId || null,
          notes: data.notes || null,
          position: (lastPosition._max.position ?? -1) + 1,
        },
        include: {
          driver: { select: { id: true, nome: true } },
          secondDriver: { select: { id: true, nome: true } },
          vehicle: { select: { id: true, placa: true, marca: true, modelo: true } },
          entries: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_ROTA_CRIADA",
          entity: "AgendaRoute",
          entityId: created.id,
          details: {
            weekId: data.weekId,
            date: data.date,
            regionCode: data.regionCode.toUpperCase(),
            vehicleId: data.vehicleId || null,
          },
        },
      });

      return created;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(route, { status: 201 });
  } catch (error) {
    console.error("Erro ao criar rota da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível criar a rota." }, { status: 500 });
  }
}