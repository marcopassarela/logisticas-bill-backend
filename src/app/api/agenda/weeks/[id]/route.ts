import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser, verifyAdminPassword } from "@/lib/auth";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

const updateSchema = z.object({
  label: z.string().trim().max(100).nullable().optional(),
  archived: z.boolean().optional(),
});

const deleteSchema = z.object({
  password: z.string().min(1),
});

export async function PATCH(req: NextRequest, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      return NextResponse.json({ error: "Informe os dados que deseja alterar." }, { status: 400 });
    }

    const permission = parsed.data.archived !== undefined
      ? "agenda.arquivar"
      : "agenda.editar";

    const access = await requirePermission(permission);
    if (access.response) return access.response;

    const { id } = await params;
    const existing = await prisma.agendaWeek.findUnique({ where: { id } });

    if (!existing) {
      return NextResponse.json({ error: "Semana não encontrada." }, { status: 404 });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.agendaWeek.update({
        where: { id },
        data: {
          ...(parsed.data.label !== undefined ? { label: parsed.data.label || null } : {}),
          ...(parsed.data.archived !== undefined
            ? {
                archived: parsed.data.archived,
                archivedAt: parsed.data.archived ? new Date() : null,
              }
            : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: parsed.data.archived === undefined
            ? "AGENDA_SEMANA_EDITADA"
            : parsed.data.archived
              ? "AGENDA_SEMANA_ARQUIVADA"
              : "AGENDA_SEMANA_RESTAURADA",
          entity: "AgendaWeek",
          entityId: id,
          details: parsed.data,
        },
      });

      return result;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(updated);
  } catch (error) {
    console.error("Erro ao editar semana da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível editar a semana." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Context) {
  const { user, response } = await requirePermission("agenda.excluir");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const parsed = deleteSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Informe a senha de administrador." }, { status: 400 });
    }

    const validPassword = await verifyAdminPassword(parsed.data.password);
    if (!validPassword) {
      return NextResponse.json({ error: "Senha de administrador incorreta." }, { status: 403 });
    }

    const { id } = await params;
    const existing = await prisma.agendaWeek.findUnique({
      where: { id },
      include: {
        _count: { select: { routes: true } },
      },
    });

    if (!existing) {
      return NextResponse.json({ error: "Semana não encontrada." }, { status: 404 });
    }

    await prisma.$transaction(async (tx) => {
      await tx.agendaWeek.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_SEMANA_EXCLUIDA",
          entity: "AgendaWeek",
          entityId: id,
          details: {
            startDate: existing.startDate,
            label: existing.label,
            routesDeleted: existing._count.routes,
          },
        },
      });
    });

    await publishDataChanged("agenda");
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Erro ao excluir semana da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível excluir a semana." }, { status: 500 });
  }
}