import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const createSchema = z.object({
  routeId: z.string().min(1),
  serviceDescription: z.string().trim().min(1).max(500),
  clientName: z.string().trim().min(1).max(150),
  budgetNumber: z.string().trim().max(100).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  locationLink: z.string().trim().max(2000).nullable().optional(),
  noComanda: z.boolean().default(false),
  comanda: z.string().trim().max(100).nullable().optional(),
  cooperativaNome: z.string().trim().max(100).nullable().optional(),
  pago: z.boolean().default(false),
  status: z.enum(["Normal", "Reagendamento", "Pendente", "Fechado"]).default("Normal"),
  observation: z.string().trim().max(2000).nullable().optional(),
});

function calculateSlots(description: string) {
  const match = description.trim().match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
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
    const slotsConsumed = calculateSlots(data.serviceDescription);

    if (slotsConsumed > 500) {
      return NextResponse.json({ error: "A quantidade de vagas informada é inválida." }, { status: 400 });
    }

    const entry = await prisma.$transaction(async (tx) => {
      const route = await tx.agendaRoute.findUnique({
        where: { id: data.routeId },
        include: { week: { select: { archived: true } } },
      });

      if (!route) throw new Error("ROUTE_NOT_FOUND");
      if (route.week.archived) throw new Error("WEEK_ARCHIVED");
      if (route.closed) throw new Error("ROUTE_CLOSED");

      const occupied = await tx.agendaEntry.aggregate({
        where: { routeId: route.id },
        _sum: { slotsConsumed: true },
      });

      const usedSlots = occupied._sum.slotsConsumed ?? 0;

      if (route.totalSlots > 0 && usedSlots >= route.totalSlots) {
        throw new Error("CAPACITY_FULL");
      }

      if (usedSlots + slotsConsumed > route.totalSlots) {
        throw new Error("CAPACITY_EXCEEDED");
      }

      const lastPosition = await tx.agendaEntry.aggregate({
        where: { routeId: route.id },
        _max: { position: true },
      });

      const created = await tx.agendaEntry.create({
        data: {
          routeId: route.id,
          serviceDescription: data.serviceDescription,
          clientName: data.clientName,
          budgetNumber: data.budgetNumber || null,
          phone: data.phone || null,
          locationLink: data.locationLink || null,
          noComanda: data.noComanda,
          comanda: data.comanda || null,
          cooperativaNome: data.cooperativaNome || null,
          pago: data.pago,
          status: data.status,
          observation: data.observation || null,
          slotsConsumed,
          position: (lastPosition._max.position ?? -1) + 1,
        },
        include: { extras: true },
      });

      if (route.totalSlots > 0 && usedSlots + slotsConsumed >= route.totalSlots) {
        await tx.agendaRoute.update({
          where: { id: route.id },
          data: { closed: true },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTE_CRIADO",
          entity: "AgendaEntry",
          entityId: created.id,
          details: {
            routeId: route.id,
            clientName: data.clientName,
            serviceDescription: data.serviceDescription,
            slotsConsumed,
          },
        },
      });

      return created;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(entry, { status: 201 });
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ROUTE_NOT_FOUND: { error: "Rota não encontrada.", status: 404 },
      WEEK_ARCHIVED: { error: "Não é possível cadastrar clientes em uma semana arquivada.", status: 409 },
      ROUTE_CLOSED: { error: "Esta rota está fechada.", status: 409 },
      CAPACITY_FULL: { error: "A capacidade máxima desta rota já foi atingida.", status: 409 },
      CAPACITY_EXCEEDED: { error: "A quantidade de vagas disponíveis é insuficiente para este cliente.", status: 409 },
    };

    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao cadastrar cliente na Agenda:", error);
    return NextResponse.json({ error: "Não foi possível cadastrar o cliente." }, { status: 500 });
  }
}