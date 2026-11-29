import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  direction: z.enum(["up", "down"]),
});

export async function POST(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.editar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Direção inválida." }, { status: 400 });

    const { id } = await params;

    const result = await prisma.$transaction(async (tx) => {
      const entry = await tx.agendaEntry.findUnique({
        where: { id },
        include: { route: { include: { week: { select: { archived: true } } } } },
      });

      if (!entry) throw new Error("ENTRY_NOT_FOUND");
      if (entry.route.week.archived) throw new Error("WEEK_ARCHIVED");

      const entries = await tx.agendaEntry.findMany({
        where: { routeId: entry.routeId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, position: true },
      });

      const index = entries.findIndex((item) => item.id === id);
      const targetIndex = parsed.data.direction === "up" ? index - 1 : index + 1;

      if (targetIndex < 0 || targetIndex >= entries.length) {
        return { unchanged: true };
      }

      const reordered = [...entries];
      [reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]];

      for (let i = 0; i < reordered.length; i++) {
        await tx.agendaEntry.update({
          where: { id: reordered[i].id },
          data: { position: i },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTE_REORDENADO",
          entity: "AgendaEntry",
          entityId: id,
          details: { direction: parsed.data.direction },
        },
      });

      return { unchanged: false, entries: reordered.map((item) => item.id) };
    });

    if (!result.unchanged) await publishDataChanged("agenda");
    return NextResponse.json(result);
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ENTRY_NOT_FOUND: { error: "Cliente não encontrado.", status: 404 },
      WEEK_ARCHIVED: { error: "A semana está arquivada.", status: 409 },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao reordenar cliente:", error);
    return NextResponse.json({ error: "Não foi possível reordenar o cliente." }, { status: 500 });
  }
}