import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const schema = z.object({
  routeId: z.string().min(1),
  orderedIds: z.array(z.string().min(1)).min(1).max(500),
});

export async function POST(req: NextRequest) {
  const { user, response } = await requirePermission("agenda.editar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos.", details: parsed.error.flatten() }, { status: 400 });
    }

    const { routeId, orderedIds } = parsed.data;

    if (new Set(orderedIds).size !== orderedIds.length) {
      return NextResponse.json({ error: "A lista contém clientes duplicados." }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      const route = await tx.agendaRoute.findUnique({
        where: { id: routeId },
        include: { week: { select: { archived: true } } },
      });

      if (!route) throw new Error("ROUTE_NOT_FOUND");
      if (route.week.archived) throw new Error("WEEK_ARCHIVED");

      const current = await tx.agendaEntry.findMany({
        where: { routeId },
        select: { id: true },
      });

      if (current.length !== orderedIds.length ||
          !current.every((item) => orderedIds.includes(item.id))) {
        throw new Error("INVALID_ORDER");
      }

      for (let i = 0; i < orderedIds.length; i++) {
        await tx.agendaEntry.update({
          where: { id: orderedIds[i] },
          data: { position: i },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_CLIENTES_REORDENADOS",
          entity: "AgendaRoute",
          entityId: routeId,
          details: { count: orderedIds.length },
        },
      });
    });

    await publishDataChanged("agenda");
    return NextResponse.json({ success: true });
  } catch (error) {
    const messages: Record<string, { error: string; status: number }> = {
      ROUTE_NOT_FOUND: { error: "Rota não encontrada.", status: 404 },
      WEEK_ARCHIVED: { error: "A semana está arquivada.", status: 409 },
      INVALID_ORDER: { error: "A lista de clientes não corresponde à rota." , status: 400 },
    };
    const known = error instanceof Error ? messages[error.message] : undefined;
    if (known) return NextResponse.json({ error: known.error }, { status: known.status });

    console.error("Erro ao reordenar clientes:", error);
    return NextResponse.json({ error: "Não foi possível reordenar os clientes." }, { status: 500 });
  }
}