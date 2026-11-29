import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const schema = z.object({
  entryId: z.string().min(1),
  description: z.string().trim().min(1).max(500),
  observation: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(["Normal", "Reagendamento", "Pendente", "Fechado"]).default("Normal"),
});

export async function POST(req: NextRequest) {
  const { user, response } = await requirePermission("agenda.criar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos.", details: parsed.error.flatten() }, { status: 400 });
    }

    const data = parsed.data;

    const extra = await prisma.$transaction(async (tx) => {
      const entry = await tx.agendaEntry.findUnique({
        where: { id: data.entryId },
        include: { route: { include: { week: { select: { archived: true } } } } },
      });

      if (!entry) throw new Error("ENTRY_NOT_FOUND");
      if (entry.route.week.archived) throw new Error("WEEK_ARCHIVED");
      if (entry.route.closed) throw new Error("ROUTE_CLOSED");

      const created = await tx.agendaExtra.create({
        data: {
          entryId: data.entryId,
          description: data.description,
          observation: data.observation || null,
          status: data.status,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_EXTRA_CRIADO",
          entity: "AgendaExtra",
          entityId: created.id,
          details: { entryId: data.entryId, description: data.description },
        },
      });

      return created;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(extra, { status: 201 });
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ENTRY_NOT_FOUND: { error: "Cliente não encontrado.", status: 404 },
      WEEK_ARCHIVED: { error: "A semana está arquivada.", status: 409 },
      ROUTE_CLOSED: { error: "A rota está fechada.", status: 409 },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao criar extra da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível criar o extra." }, { status: 500 });
  }
}