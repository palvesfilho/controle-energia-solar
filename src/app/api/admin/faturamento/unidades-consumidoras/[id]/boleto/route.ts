/**
 * GET /api/admin/faturamento/unidades-consumidoras/[id]/boleto[?parcela=N]
 *
 * Abre o boleto (PDF do Asaas) de uma cobrança emitida. Sem `parcela`, é a
 * cobrança única (`asaasChargeId`); com `parcela=N` (0-based), é a parcela N de
 * uma cobrança parcelada — nela o `asaasChargeId` principal fica NULL e cada
 * parcela guarda o seu id em `installments` (lib/billing-installments.ts).
 *
 * O banco não guarda o `bankSlipUrl`: pergunta ao Asaas na hora e redireciona.
 * Sem boleto (ex.: cobrança por Pix/cartão), cai na página da fatura do Asaas.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { getPayment } from "@/lib/asaas";
import { parseInstallments } from "@/lib/billing-installments";

export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, ctx: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await ctx.params;
  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id },
    select: { asaasChargeId: true, asaasInvoiceUrl: true, installments: true },
  });
  if (!billing) {
    return NextResponse.json({ error: "Cobrança não encontrada" }, { status: 404 });
  }

  const parcelaParam = req.nextUrl.searchParams.get("parcela");
  let chargeId: string | null = billing.asaasChargeId;
  let invoiceUrl: string | null = billing.asaasInvoiceUrl;
  if (parcelaParam != null) {
    const idx = Number(parcelaParam);
    const parcela = parseInstallments(billing.installments)?.[idx];
    if (!Number.isInteger(idx) || !parcela) {
      return NextResponse.json({ error: "Parcela não encontrada" }, { status: 404 });
    }
    chargeId = parcela.asaasChargeId;
    invoiceUrl = parcela.asaasInvoiceUrl;
  }
  if (!chargeId) {
    return NextResponse.json({ error: "Cobrança ainda não emitida no Asaas" }, { status: 404 });
  }

  try {
    const p = await getPayment(chargeId);
    const destino = p.bankSlipUrl ?? p.invoiceUrl ?? invoiceUrl;
    if (destino) return NextResponse.redirect(destino);
  } catch (err) {
    console.error("[boleto] Asaas indisponível:", err);
    if (invoiceUrl) return NextResponse.redirect(invoiceUrl);
  }
  return NextResponse.json({ error: "Boleto indisponível no Asaas" }, { status: 502 });
}
