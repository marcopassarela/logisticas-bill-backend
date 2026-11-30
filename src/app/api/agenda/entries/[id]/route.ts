import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const updateSchema = z.object({
  serviceDescription: z.string().trim().min(1).max(500).optional(),
  clientName: z.string().trim().min(1).max(150).optional(),
  budgetNumber: z.string().trim().max(100).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  locationLink: z.string().trim().max(2000).nullable().optional(),
  noComanda: z.boolean().optional(),
  comanda: z.string().trim().max(100).nullable().optional(),
  cooperativaNome: z.string().trim().max(100).nullable().optional(),
  pago: z.boolean().optional(),
  status: z.enum(["Normal", "Reagendamento", "Pendente", "Fechado"]).optional(),
  observation: z.string().trim().max(2000).nullable().optional(),
});

function calculateSlots(description: string) {
  const match = description.trim().match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
}

export async function PATCH(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.editar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      return NextResponse.json(
        { error: "Dados inválidos ou nenhuma alteração informada.", details: parsed.success ? undefined : parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { id } = await params;
    const data = parsed.data;

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.agendaEntry.findUnique({
        where: { id },
        include: {
          route: { include: { week: { select: { archived: true } } } },
        },
      });

      if (!existing) throw new Error("ENTRY_NOT_FOUND");
      if (existing.route.week.archived) throw new Error("WEEK_ARCHIVED");
      if (existing.route.closed) throw new Error("ROUTE_CLOSED");

      const serviceDescription = data.serviceDescription ?? existing.serviceDescription;
      const slotsConsumed = calculateSlots(serviceDescription);

      if (slotsConsumed > 500) throw new Error("INVALID_SLOTS");

      if (slotsConsumed > existing.slotsConsumed) {
        const occupied = await tx.agendaEntry.aggregate({
          where: { routeId: existing.routeId, NOT: { id } },
          _sum: { slotsConsumed: true },
        });

        const usedByOthers = occupied._sum.slotsConsumed ?? 0;

        if (usedByOthers + slotsConsumed > existing.route.totalSlots) {
          throw new Error("CAPACITY_EXCEEDED");
        }
      }

      const result = await tx.agendaEntry.update({
        where: { id },
        data: {
          ...(data.serviceDescription !== undefined ? { serviceDescription } : {}),
          ...(data.clientName !== undefined ? { clientName: data.clientName } : {}),
          ...(data.budgetNumber !== undefined ? { budgetNumber: data.budgetNumber || null } : {}),
          ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
          ...(data.locationLink !== undefined ? { locationLink: data.locationLink || null } : {}),
          ...(data.noComanda !== undefined ? { noComanda: data.noComanda } : {}),
          ...(data.comanda !== undefined ? { comanda: data.comanda || null } : {}),
          ...(data.cooperativaNome !== undefined ? { cooperativaNome: data.cooperativaNome || null } : {}),
          ...(data.pago !== undefined ? { pago: data.pago } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.observation !== undefined ? { observation: data.observation || null } : {}),
          slotsConsumed,
        },
        include: { extras: true },
      });

      const finalOccupied = await tx.agendaEntry.aggregate({
        where: { routeId: existing.routeId },
        _sum: { slotsConsumed: true },
      });
      const finalUsedSlots = finalOccupied._sum.slotsConsumed ?? 0;

      if (existing.route.totalSlots > 0 && finalUsedSlots >= existing.route.totalSlots) {
        await tx.agendaRoute.update({
          where: { id: existing.routeId },
          data: { closed: true },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTE_EDITADO",
          entity: "AgendaEntry",
          entityId: id,
          details: {
            changedFields: Object.keys(data),
            slotsConsumed,
          },
        },
      });

      return result;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(updated);
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ENTRY_NOT_FOUND: { error: "Cliente não encontrado.", status: 404 },
      WEEK_ARCHIVED: { error: "Não é possível editar clientes de uma semana arquivada.", status: 409 },
      ROUTE_CLOSED: { error: "Esta rota está fechada.", status: 409 },
      INVALID_SLOTS: { error: "A quantidade de vagas informada é inválida.", status: 400 },
      CAPACITY_EXCEEDED: { error: "A nova descrição ultrapassa a capacidade disponível da rota.", status: 409 },
    };

    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao editar cliente da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível editar o cliente." }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.excluir");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const { id } = await params;

    await prisma.$transaction(async (tx) => {
      const existing = await tx.agendaEntry.findUnique({
        where: { id },
        include: { route: { include: { week: { select: { archived: true } } } } },
      });

      if (!existing) throw new Error("ENTRY_NOT_FOUND");
      if (existing.route.week.archived) throw new Error("WEEK_ARCHIVED");

      await tx.agendaEntry.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTE_EXCLUIDO",
          entity: "AgendaEntry",
          entityId: id,
          details: {
            clientName: existing.clientName,
            serviceDescription: existing.serviceDescription,
            routeId: existing.routeId,
            slotsReleased: existing.slotsConsumed,
          },
        },
      });
    });

    await publishDataChanged("agenda");
    return NextResponse.json({ success: true });
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ENTRY_NOT_FOUND: { error: "Cliente não encontrado.", status: 404 },
      WEEK_ARCHIVED: { error: "Não é possível excluir clientes de uma semana arquivada.", status: 409 },
    };

    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao excluir cliente da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível excluir o cliente." }, { status: 500 });
  }
}