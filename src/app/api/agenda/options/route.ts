import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/authorization";

export async function GET() {
  const { user, response } = await requirePermission("agenda.visualizar");
  if (response) return response;
  if (!user) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const [employees, vehicles] = await Promise.all([
      prisma.funcionario.findMany({
        orderBy: { nome: "asc" },
        select: { id: true, nome: true, status: true },
      }),
      prisma.caminhao.findMany({
        orderBy: { placa: "asc" },
        select: {
          id: true,
          placa: true,
          marca: true,
          modelo: true,
          status: true,
        },
      }),
    ]);

    return NextResponse.json({ employees, vehicles });
  } catch (error) {
    console.error("Erro ao carregar opções da Agenda:", error);
    return NextResponse.json(
      { error: "Não foi possível carregar as opções da Agenda." },
      { status: 500 }
    );
  }
}