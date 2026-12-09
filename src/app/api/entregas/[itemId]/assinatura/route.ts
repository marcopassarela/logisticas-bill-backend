import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { canAccess } from "@/lib/permissions";
import { get } from "@vercel/blob";

async function obterItem(itemId: string) {
  return prisma.carregamentoItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      entregaAssinaturaPath: true,
      carregamento: {
        select: { id: true, motoristaId: true, data: true },
      },
    },
  });
}

function temAcesso(user: { role: string; funcionarioId: string | null }, item: NonNullable<Awaited<ReturnType<typeof obterItem>>>) {
  if (user.role === "ADMIN" || user.role === "MANAGER") return true;
  return Boolean(
    user.funcionarioId &&
    item.carregamento.motoristaId === user.funcionarioId &&
    item.carregamento.data <= new Date()
  );
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> }
) {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  if (!canAccess(user.role, user.permissions, "carregamentos.visualizar")) {
    return NextResponse.json({ error: "Sem permissão para visualizar comprovantes." }, { status: 403 });
  }

  const { itemId } = await params;
  const item = await obterItem(itemId);

  if (!item || !item.entregaAssinaturaPath) {
    return NextResponse.json({ error: "Assinatura não encontrada." }, { status: 404 });
  }

  if (!temAcesso(user, item)) {
    return NextResponse.json({ error: "Você não tem acesso a esta assinatura." }, { status: 403 });
  }

  const prefix = `comprovantes-entrega/${item.carregamento.id}/${itemId}/`;

  if (!item.entregaAssinaturaPath.startsWith(prefix)) {
    return NextResponse.json({ error: "Assinatura não encontrada." }, { status: 404 });
  }

  try {
    const blob = await get(item.entregaAssinaturaPath, { access: "private" });

    if (
      !blob ||
      blob.statusCode !== 200 ||
      blob.blob.contentType !== "image/png" ||
      blob.blob.size <= 0 ||
      blob.blob.size > 2 * 1024 * 1024
    ) {
      return NextResponse.json({ error: "Assinatura não encontrada." }, { status: 404 });
    }

    return new NextResponse(blob.stream, {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(blob.blob.size),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `inline; filename="${itemId}-assinatura.png"`,
      },
    });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar a assinatura." }, { status: 404 });
  }
}