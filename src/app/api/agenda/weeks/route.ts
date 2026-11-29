import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida.");

const createSchema = z.object({
  startDate: dateSchema,
  label: z.string().trim().max(100).optional().nullable(),
});

function isMonday(value: string) {
  const date = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCDay() === 1 &&
    date.toISOString().slice(0, 10) === value;
}

export async function GET(req: NextRequest) {
  const { user, response } = await requirePermission("agenda.visualizar");
  if (response) return response;
  if (!user) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const archivedParam = req.nextUrl.searchParams.get("archived");
    const where = archivedParam === "true"
      ? { archived: true }
      : archivedParam === "all"
        ? {}
        : { archived: false };

    const weeks = await prisma.agendaWeek.findMany({
      where,
      orderBy: { startDate: "desc" },
      include: {
        routes: {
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
        },
      },
    });

    return NextResponse.json(weeks);
  } catch (error) {
    console.error("Erro ao listar semanas da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível carregar as semanas." }, { status: 500 });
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

    const { startDate, label } = parsed.data;

    if (!isMonday(startDate)) {
      return NextResponse.json(
        { error: "A data inicial precisa ser uma segunda-feira." },
        { status: 400 }
      );
    }

    const existing = await prisma.agendaWeek.findUnique({ where: { startDate } });
    if (existing) {
      return NextResponse.json(
        { error: "Já existe uma semana cadastrada com essa data." },
        { status: 409 }
      );
    }

    const week = await prisma.$transaction(async (tx) => {
      const created = await tx.agendaWeek.create({
        data: {
          startDate,
          label: label || null,
          createdById: user.id,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AGENDA_SEMANA_CRIADA",
          entity: "AgendaWeek",
          entityId: created.id,
          details: { startDate, label: label || null },
        },
      });

      return created;
    });

    await publishDataChanged("agenda");
    return NextResponse.json(week, { status: 201 });
  } catch (error) {
    console.error("Erro ao criar semana da Agenda:", error);
    return NextResponse.json({ error: "Não foi possível criar a semana." }, { status: 500 });
  }
}