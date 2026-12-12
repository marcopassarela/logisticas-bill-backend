import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { completePrivacySetup, destroySession, getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

const PRIVACY_VERSION = "2.0";

const schema = z.object({
  birthDate: z.string().regex(
    /^\d{4}-\d{2}-\d{2}$/,
    "Data de nascimento inválida."
  ),
  termsAccepted: z.literal(true),
  privacyAcknowledged: z.literal(true),
  marketingConsent: z.boolean().default(false),
});

function getBrazilToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function isValidCalendarDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);

  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isAtLeast18(birthDate: string, today: string) {
  const [birthYear, birthMonth, birthDay] = birthDate.split("-").map(Number);
  const [currentYear, currentMonth, currentDay] = today.split("-").map(Number);

  let age = currentYear - birthYear;

  if (
    currentMonth < birthMonth ||
    (currentMonth === birthMonth && currentDay < birthDay)
  ) {
    age--;
  }

  return age >= 18;
}

export async function POST(request: Request) {
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json(
      { error: "Sessão não autorizada." },
      { status: 401 }
    );
  }

  try {
    const body = await request.json();
    const parsed = schema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Informe uma data válida e confirme os documentos obrigatórios." },
        { status: 400 }
      );
    }

    const data = parsed.data;

    if (!isValidCalendarDate(data.birthDate)) {
      return NextResponse.json(
        { error: "A data de nascimento informada não existe." },
        { status: 400 }
      );
    }

    const today = getBrazilToday();

    if (data.birthDate > today) {
      return NextResponse.json(
        { error: "A data de nascimento não pode estar no futuro." },
        { status: 400 }
      );
    }

    if (!isAtLeast18(data.birthDate, today)) {
      await destroySession();

      return NextResponse.json(
        {
          error: "O acesso à plataforma é permitido somente a pessoas com 18 anos ou mais.",
          code: "UNDERAGE",
        },
        { status: 403 }
      );
    }

    const account = await prisma.user.findUnique({
      where: { id: user.id },
      select: { birthDate: true },
    });

    if (!account) {
      return NextResponse.json(
        { error: "Conta não encontrada." },
        { status: 404 }
      );
    }

    const suppliedDate = new Date(
      `${data.birthDate}T00:00:00.000Z`
    );

    if (
      account.birthDate &&
      account.birthDate.getTime() !== suppliedDate.getTime()
    ) {
      return NextResponse.json(
        {
          error: "A data de nascimento já está registrada e não pode ser alterada por este formulário.",
          code: "BIRTH_DATE_ALREADY_REGISTERED",
        },
        { status: 409 }
      );
    }

    const previousEvents = await prisma.privacyConsentEvent.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      select: { type: true, action: true, version: true },
    });

    const latest = (type: string) =>
      previousEvents.find((event) => event.type === type);

    const terms = latest("TERMS");
    const privacy = latest("PRIVACY");
    const marketing = latest("MARKETING");

    const events: import("@prisma/client").Prisma.PrivacyConsentEventCreateManyInput[] = [];

    if (terms?.action !== "ACCEPTED_EXPLICITLY" || terms?.version !== "2.0") {
      events.push({
        userId: user.id,
        type: "TERMS",
        action: "ACCEPTED_EXPLICITLY",
        version: "2.0",
      });
    }


    if (
      privacy?.action !== "ACKNOWLEDGED" ||
      privacy?.version !== PRIVACY_VERSION
    ) {
      events.push({
        userId: user.id,
        type: "PRIVACY",
        action: "ACKNOWLEDGED",
        version: PRIVACY_VERSION,
      });
    }

    if (data.marketingConsent && marketing?.action !== "GRANTED") {
      events.push({
        userId: user.id,
        type: "MARKETING",
        action: "GRANTED",
        version: "1.0",
      });
    } else if (!data.marketingConsent && marketing?.action === "GRANTED") {
      events.push({
        userId: user.id,
        type: "MARKETING",
        action: "REVOKED",
        version: "1.0",
      });
    }

    await prisma.$transaction(async (tx) => {
      if (!account.birthDate) {
        await tx.user.update({
          where: { id: user.id },
          data: { birthDate: suppliedDate },
        });
      }

      if (events.length > 0) {
        await tx.privacyConsentEvent.createMany({
          data: events,
        });
      }
    });

    const sessionUpdated = await completePrivacySetup(user.id);

    if (!sessionUpdated) {
      return NextResponse.json(
        { error: "Os dados foram registrados, mas não foi possível atualizar a sessão. Entre novamente." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      regularized: true,
      marketingConsent: data.marketingConsent,
    });
  } catch (error) {
    console.error("Erro na regularização de privacidade:", error);

    return NextResponse.json(
      { error: "Não foi possível concluir a regularização." },
      { status: 500 }
    );
  }
}