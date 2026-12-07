/**
 * Envio em lote do EMAIL de cobrança (só email; não emite nada no Asaas).
 * Ver `lib/envio-emails-lote.ts` para as regras.
 *
 * GET  ?ano=2026&mes=11                         → prévia, não envia nada
 * POST { ano, mes, confirmarQuantidade, limite } → envia de verdade
 *
 * O POST é o gesto explícito: envia mesmo com NOTIFICACAO_COBRANCA_MODO em
 * simulação, e exige a quantidade que a prévia mostrou.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { previaEnvioEmails, enviarEmailsLote } from "@/lib/envio-emails-lote";

export const runtime = "nodejs";
export const maxDuration = 300;

function anoMes(ano: unknown, mes: unknown): { ano: number; mes: number } | null {
  const a = Number(ano);
  const m = Number(mes);
  if (!Number.isInteger(a) || a < 2024 || !Number.isInteger(m) || m < 1 || m > 12) return null;
  return { ano: a, mes: m };
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const p = anoMes(req.nextUrl.searchParams.get("ano"), req.nextUrl.searchParams.get("mes"));
  if (!p) return NextResponse.json({ error: "ano e mes são obrigatórios" }, { status: 400 });
  return NextResponse.json(await previaEnvioEmails(p.ano, p.mes));
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    ano?: number;
    mes?: number;
    confirmarQuantidade?: number;
    limite?: number;
  };
  const p = anoMes(body.ano, body.mes);
  if (!p) return NextResponse.json({ error: "ano e mes são obrigatórios" }, { status: 400 });
  if (!Number.isInteger(body.confirmarQuantidade) || (body.confirmarQuantidade ?? 0) < 1) {
    return NextResponse.json(
      { error: "confirmarQuantidade é obrigatório (a quantidade mostrada na prévia)" },
      { status: 400 },
    );
  }
  try {
    const r = await enviarEmailsLote(
      p.ano,
      p.mes,
      body.confirmarQuantidade as number,
      body.limite ?? 20,
    );
    console.log(
      `[enviar-emails] ${session.user.email ?? "?"} ${p.mes}/${p.ano}: ` +
        `${r.enviados.length} enviados, ${r.falhas.length} falhas, ${r.restantes} restantes`,
    );
    return NextResponse.json(r);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 409 },
    );
  }
}
