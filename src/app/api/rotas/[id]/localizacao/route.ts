import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { publishDataChanged } from "@/lib/realtime";
import { z } from "zod";

/**
 * Atualiza a posição do caminhão em rota.
 * - ADM pode atualizar qualquer rota.
 * - Motorista só a rota do seu carregamento (motoristaId === funcionarioId).
 * - speedKmh é opcional (enviado pelo app do motorista); hoje não persiste
 *   em coluna dedicada para evitar migration obrigatória — a telemetria de
 *   velocidade/rua é exibida em tempo real no cliente.
 */
const schema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(10000).optional(),
  speedKmh: z.number().min(0).max(250).optional(),
  heading: z.number().min(0).max(360).optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Coordenadas inválidas." }, { status: 400 });

  const { id } = await params;
  const rota = await prisma.rota.findUnique({
    where: { id },
    select: { id: true, carregamento: { select: { motoristaId: true } } },
  });
  if (!rota) return NextResponse.json({ error: "Rota não encontrada." }, { status: 404 });

  const admin = user.role === "ADMIN";
  if (!admin && rota.carregamento?.motoristaId !== user.funcionarioId) {
    return NextResponse.json({ error: "Você não pode compartilhar esta localização." }, { status: 403 });
  }

  const updated = await prisma.rota.update({
    where: { id },
    data: {
      currentLat: parsed.data.lat,
      currentLng: parsed.data.lng,
      locationUpdatedAt: new Date(),
    },
    select: {
      currentLat: true,
      currentLng: true,
      locationUpdatedAt: true,
    },
  });

  await publishDataChanged("rotas");

  return NextResponse.json({
    ...updated,
    // Ecoa telemetria para o cliente (sem persistir em coluna extra)
    speedKmh: parsed.data.speedKmh ?? null,
    heading: parsed.data.heading ?? null,
  });
}
