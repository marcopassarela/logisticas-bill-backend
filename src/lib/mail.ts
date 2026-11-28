export async function sendPasswordResetEmail(opts: {
  to: string;
  name: string;
  username: string;
  resetUrl: string;
}) {
  const endpoint = process.env.VERCEL_EMAIL_FUNCTION_URL;
  const secret = process.env.INTERNAL_EMAIL_SECRET;

  if (!endpoint || !secret) {
    throw new Error("Configuração da função de e-mail não encontrada.");
  }

  const endpointUrl = new URL(endpoint);

  if (endpointUrl.protocol !== "https:") {
    throw new Error("A função de e-mail deve utilizar HTTPS.");
  }

  const response = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-internal-email-secret": secret,
    },
    body: JSON.stringify(opts),
    cache: "no-store",
    signal: AbortSignal.timeout(25000),
  });

  if (!response.ok) {
    throw new Error(`Falha na função de e-mail. HTTP ${response.status}.`);
  }
}
