import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_req: Request, { params }: Context) {
  const { user, response } = await requirePermission("agenda.excluir");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const { id } = await params;

    await prisma.$transaction(async (tx) => {
      const extra = await tx.agendaExtra.findUnique({
        where: { id },
        include: {
          entry: {
            include: {
              route: { include: { week: { select: { archived: true } } } },
            },
          },
        },
      });

      if (!extra) throw new Error("EXTRA_NOT_FOUND");
      if (extra.entry.route.week.archived) throw new Error("WEEK_ARCHIVED");

      await tx.agendaExtra.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_EXTRA_EXCLUIDO",
          entity: "AgendaExtra",
          entityId: id,
          details: {
            entryId: extra.entryId,
            description: extra.description,
          },
        },
      });
    });

    await publishDataChanged("agenda");
    return NextResponse.json({ success: true });
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      EXTRA_NOT_FOUND: { error: "Extra não encontrado.", status: 404 },
      WEEK_ARCHIVED: { error: "A semana está arquivada.", status: 409 },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao excluir extra da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível excluir o extra." }, { status: 500 });
  }
}