/**
 * PUT /api/admin/faturamento/unidades-consumidoras/[id]/divisao  { kwh: number }
 *
 * Grava quantos kWh do consumo instantâneo a OUTRA pessoa paga neste mês
 * (lib/divisao-instantaneo.ts). Não emite nada. Zera a validação do
 * demonstrativo: o valor do titular mudou e precisa ser revisto.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { calcularDivisao } from "@/lib/divisao-instantaneo";
import { divisaoDaCobranca } from "@/lib/divisao-instantaneo-servidor";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { kwh?: unknown };
  if (typeof body.kwh !== "number") {
    return NextResponse.json({ error: "Informe a quantidade de kWh (0 se não paga nada)" }, { status: 400 });
  }
  const estado = await divisaoDaCobranca(id);
  if (!estado) {
    return NextResponse.json({ error: "Esta cobrança não é dividida com outra pessoa" }, { status: 404 });
  }
  if (estado.emitida) {
    return NextResponse.json({ error: "Cobrança já emitida — cancele antes de mudar os kWh" }, { status: 409 });
  }
  if (!estado.base) return NextResponse.json({ error: estado.erro }, { status: 409 });
  const r = calcularDivisao(estado.base, body.kwh);
  if (r.erro !== null) return NextResponse.json({ error: r.erro }, { status: 400 });

  const { status } = await prisma.consumerUnitBilling.findUniqueOrThrow({ where: { id }, select: { status: true } });
  await prisma.consumerUnitBilling.update({
    where: { id },
    data: {
      instantaneoPagadorKwh: body.kwh,
      // Cancelada não tem botão "Validar": zerar travaria a "Nova Cobrança".
      ...(status === "CANCELADO" ? {} : { demonstrativoValidadoEm: null, demonstrativoValidadoPor: null }),
    },
  });
  return NextResponse.json({ ok: true, divisao: r.divisao });
}
