import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { canAccess, permissionFromPath } from "@/lib/permissions";

const COOKIE_NAME = "lb_session";

function allowedOrigins() {
  return (process.env.FRONTEND_ORIGINS || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function withCors(response: NextResponse, request: NextRequest, requestId: string) {
  const origin = request.headers.get("origin") || "";
  if (origin && allowedOrigins().includes(origin)) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Credentials", "true");
    response.headers.set("Vary", "Origin");
  }
  response.headers.set("X-Request-Id", requestId);
  return response;
}

function jsonError(
  request: NextRequest,
  requestId: string,
  message: string,
  status: number,
  code?: string,
) {
  return withCors(
    NextResponse.json({ error: message, ...(code ? { code } : {}) }, { status }),
    request,
    requestId,
  );
}

export async function proxy(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") || crypto.randomUUID();

  if (request.method === "OPTIONS") {
    const response = withCors(new NextResponse(null, { status: 204 }), request, requestId);
    response.headers.set("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
    response.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-Id");
    return response;
  }

  const pathname = request.nextUrl.pathname;
  const method = request.method;

  const publicRoutes: Record<string, string[]> = {
    "/api/health": ["GET"],
    "/api/health/database": ["GET"],
    "/api/auth/login": ["POST"],
    "/api/auth/logout": ["POST"],
    "/api/auth/forgot-password": ["POST"],
    "/api/auth/reset-password": ["GET", "POST"],
    "/api/devices/challenges": ["POST"],
    "/api/devices/activate": ["POST"],
  };

  if (publicRoutes[pathname]?.includes(method)) {
    return withCors(NextResponse.next(), request, requestId);
  }

  // Cada handler cron deve validar CRON_SECRET no Authorization Bearer.
  if (pathname.startsWith("/api/cron/")) {
    return withCors(NextResponse.next(), request, requestId);
  }

  const token = request.cookies.get(COOKIE_NAME)?.value;

  if (!token) {
    return jsonError(request, requestId, "Não autorizado", 401);
  }

  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET não configurado");

    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(secret),
      { algorithms: ["HS256"] },
    );

    const profileRoute =
      pathname === "/api/auth/profile" && method === "GET";

    const regularizationRoute =
      pathname === "/api/auth/regularization" && method === "POST";

    if (
      payload.privacySetupComplete !== true &&
      !profileRoute &&
      !regularizationRoute
    ) {
      return jsonError(
        request,
        requestId,
        "Conclua a regularização de privacidade para continuar.",
        403,
        "PRIVACY_SETUP_REQUIRED",
      );
    }

    const basePermission = permissionFromPath(
      pathname.replace(/^\/api\//, "/"),
    );

    // Rotas sem permissão específica continuam exigindo sessão válida.
    if (!basePermission) {
      return withCors(NextResponse.next(), request, requestId);
    }

    const detalheCarregamento = /^\/api\/carregamentos\/[^/]+$/.test(pathname);

    const action =
      method === "POST"
        ? "criar"
        : method === "PATCH" && !detalheCarregamento
          ? "editar"
          : method === "DELETE"
            ? "excluir"
            : "visualizar";

    const permission =
      basePermission === "agenda.visualizar"
        ? basePermission
        : basePermission.replace(/\.visualizar$/, `.${action}`);

    // Motorista opera a própria rota (GPS e paradas) só com "visualizar".
    // O dono da rota é conferido dentro de cada API.
    const operacaoDaRota = request.method === "PATCH" && /^\/api\/rotas\/[^/]+\/(localizacao|pontos\/[^/]+)$/.test(pathname);

    const role = String(payload.role || "USER");

    if (!canAccess(role, payload.permissions, operacaoDaRota ? "rotas.visualizar" : permission)) {
      return jsonError(
        request,
        requestId,
        "Você não tem permissão para acessar este recurso.",
        403,
      );
    }

    return withCors(NextResponse.next(), request, requestId);
  } catch {
    return jsonError(
      request,
      requestId,
      "Sessão inválida ou expirada.",
      401,
    );
  }
}

export const config = { matcher: ["/api/:path*"] };