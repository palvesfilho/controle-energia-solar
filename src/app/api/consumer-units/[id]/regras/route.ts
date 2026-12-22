/**
 * Regras de cobrança por período da UC (lib/regra-periodo.ts).
 * GET → períodos, regra do cadastro, meses já emitidos e primeiro mês com fatura.
 * PUT { periodos } → substitui a lista inteira, copia o último para o cadastro,
 *                    grava histórico e recalcula as pendentes que mudaram.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { salvarRegrasPeriodo, situacaoRegrasPeriodo } from "@/lib/regra-periodo-servidor";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const s = await situacaoRegrasPeriodo((await params).id);
  if (!s) return NextResponse.json({ error: "UC não encontrada" }, { status: 404 });
  return NextResponse.json(s);
}

export async function PUT(req: NextRequest, { params }: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const r = await salvarRegrasPeriodo(
    (await params).id,
    body?.periodos,
    session.user.name ?? session.user.email ?? "—",
  );
  if ("erro" in r) return NextResponse.json({ error: r.erro }, { status: r.status });
  return NextResponse.json({ success: true, avisos: r.avisos });
}
