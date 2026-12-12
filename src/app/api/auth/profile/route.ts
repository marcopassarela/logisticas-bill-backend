import { publishAuthInvalidated } from "@/lib/realtime";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser, verifyAdminPassword, verifyPassword, hashPassword } from "@/lib/auth";

export async function GET() {
  const sessionUser = await getCurrentUser();
  if (!sessionUser) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const [account, privacyEvent, termsEvent] = await Promise.all([
    prisma.user.findUnique({
      where: { id: sessionUser.id },
      select: { birthDate: true },
    }),
    prisma.privacyConsentEvent.findFirst({
      where: { userId: sessionUser.id, type: "PRIVACY" },
      orderBy: { createdAt: "desc" },
      select: { action: true, version: true },
    }),
    prisma.privacyConsentEvent.findFirst({
      where: { userId: sessionUser.id, type: "TERMS" },
      orderBy: { createdAt: "desc" },
      select: { action: true, version: true },
    }),
  ]);

  const privacySetupComplete =
    !!account?.birthDate &&
    privacyEvent?.action === "ACKNOWLEDGED" &&
    privacyEvent.version === "2.0" &&
    termsEvent?.action === "ACCEPTED_EXPLICITLY" &&
    termsEvent.version === "2.0";

  return NextResponse.json({
    id: sessionUser.id,
    username: sessionUser.username,
    name: sessionUser.name,
    role: sessionUser.role,
    cargoUsuario: sessionUser.cargoUsuario,
    funcionarioId: sessionUser.funcionarioId,
    theme: sessionUser.theme,
    isActive: sessionUser.isActive,
    permissions: sessionUser.permissions,
    lastSeenAt: sessionUser.lastSeenAt,
    lastLoginAt: sessionUser.lastLoginAt,
    lastLogoutAt: sessionUser.lastLogoutAt,
    birthDate: account?.birthDate?.toISOString().slice(0, 10) ?? null,
    privacySetupComplete,
  });
}

const profileSchema = z.object({
  action: z.literal("profile"),
  username: z.string().trim().min(3).max(50),
  name: z.string().trim().min(2).max(100),
  adminPassword: z.string().min(1),
});

const passwordSchema = z.object({
  action: z.literal("password"),
  currentPassword: z.string().min(1),
  newPassword: z.string().min(4).max(128),
  adminPassword: z.string().min(1),
});

export async function PATCH(req: NextRequest) {
  const sessionUser = await getCurrentUser();
  if (!sessionUser) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  try {
    const body = await req.json();

    if (body?.action === "profile") {
      const parsed = profileSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Informe um usuário válido e um nome com pelo menos 2 caracteres." }, { status: 400 });
      }
      const data = parsed.data;

      if (!(await verifyAdminPassword(data.adminPassword))) {
        return NextResponse.json({ error: "Senha do administrador inválida" }, { status: 403 });
      }

      const username = data.username.trim();
      const existing = await prisma.user.findFirst({
        where: { username, NOT: { id: sessionUser.id } },
        select: { id: true },
      });
      if (existing) {
        return NextResponse.json({ error: "Este nome de usuário já está em uso." }, { status: 409 });
      }

      const before = { username: sessionUser.username, name: sessionUser.name };
      const updated = await prisma.user.update({
        where: { id: sessionUser.id },
        data: { username, name: data.name.trim() },
        select: { id: true, username: true, name: true, role: true, theme: true },
      });
      await prisma.auditLog.create({ data: { userId: sessionUser.id, action: "PERFIL_ATUALIZADO", entity: "User", entityId: sessionUser.id, details: { antes: before, depois: { username: updated.username, name: updated.name } } } });
      return NextResponse.json({ ok: true, user: updated });
    }

    if (body?.action === "password") {
      const parsed = passwordSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "A nova senha deve ter entre 4 e 128 caracteres." }, { status: 400 });
      }
      const data = parsed.data;

      if (!(await verifyAdminPassword(data.adminPassword))) {
        return NextResponse.json({ error: "Senha do administrador inválida" }, { status: 403 });
      }

      const account = await prisma.user.findUnique({
        where: { id: sessionUser.id },
        select: { passwordHash: true },
      });
      if (!account || !(await verifyPassword(account.passwordHash, data.currentPassword))) {
        return NextResponse.json({ error: "A senha atual está incorreta." }, { status: 403 });
      }

      await prisma.$transaction([
        prisma.user.update({
          where: { id: sessionUser.id },
          data: { passwordHash: await hashPassword(data.newPassword) },
        }),
        prisma.session.deleteMany({}),
      ]);
      await publishAuthInvalidated();

      return NextResponse.json({ ok: true, sessionsInvalidated: true });
    }

    return NextResponse.json({ error: "Operação inválida" }, { status: 400 });
  } catch (error) {
    console.error("Erro ao atualizar perfil:", error);
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "Este nome de usuário já está em uso." }, { status: 409 });
    }
    return NextResponse.json({ error: "Não foi possível salvar as alterações" }, { status: 500 });
  }
}
