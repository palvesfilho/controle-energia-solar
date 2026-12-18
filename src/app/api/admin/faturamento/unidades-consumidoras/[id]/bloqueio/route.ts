/**
 * POST   /api/admin/faturamento/unidades-consumidoras/[id]/bloqueio → bloqueia
 *        body: { motivo, explicacao, reverEm?: "YYYY-MM-DD", escopo: "MES" | "UC" }
 * DELETE /api/admin/faturamento/unidades-consumidoras/[id]/bloqueio → desbloqueia
 * GET    → histórico de bloqueios da UC desta cobrança
 *
 * [id] = ConsumerUnitBilling.id. Quem pode: admin (isAdminRole).
 * Regra e efeitos: lib/cobranca-bloqueio.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import {
  ErroBloqueio,
  bloquearCobranca,
  desbloquearCobranca,
  textoMotivo,
} from "@/lib/cobranca-bloqueio";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

function nomeUsuario(session: { user: { name?: string | null; email?: string | null } }) {
  return session.user.name || session.user.email || "—";
}

export async function POST(req: NextRequest, ctx: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    motivo?: string;
    explicacao?: string;
    reverEm?: string | null;
    escopo?: "MES" | "UC";
  };
  try {
    const bloqueio = await bloquearCobranca({
      billingId: id,
      motivo: body.motivo ?? "",
      explicacao: body.explicacao ?? "",
      reverEm: body.reverEm ?? null,
      escopo: body.escopo ?? "MES",
      usuario: nomeUsuario(session),
    });
    return NextResponse.json({ ok: true, bloqueio });
  } catch (e) {
    if (e instanceof ErroBloqueio) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }
}

export async function DELETE(_req: NextRequest, ctx: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  try {
    await desbloquearCobranca(id, nomeUsuario(session));
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ErroBloqueio) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }
}

export async function GET(_req: NextRequest, ctx: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id },
    select: { consumerUnitId: true },
  });
  if (!billing) return NextResponse.json({ error: "Cobrança não encontrada" }, { status: 404 });
  const logs = await prisma.cobrancaBloqueioLog.findMany({
    where: { consumerUnitId: billing.consumerUnitId },
    orderBy: { createdAt: "desc" },
    take: 30,
  });
  return NextResponse.json(
    logs.map((l) => ({ ...l, motivoTexto: l.motivo ? textoMotivo(l.motivo) : null })),
  );
}
