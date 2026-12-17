import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { transitionPayablesFromBilling } from "@/lib/investor-payables";
import {
  parseInstallmentReference,
  parseInstallments,
  serializeInstallments,
} from "@/lib/billing-installments";
import {
  aplicarNaParcela,
  dataPagamento,
  decidirCobranca,
  resumirParcelas,
  situacaoAsaas,
  type EstadoAsaas,
} from "@/lib/asaas-estado-cobranca";
import { getPaymentItem } from "@/lib/asaas";
import {
  ACESSO_REF_PREFIX,
  ativarAcessoPorCobranca,
} from "@/lib/brasil-solar-acesso";
import { enviarConviteCadastroCliente } from "@/lib/clerk-invite";
import { sincronizarCobrancaAvulsaPorId } from "@/lib/cobrancas-avulsas";

/**
 * Cobrança sem fatura no sistema (criada direto no painel do Asaas, ou plano do
 * Portal): espelha na tabela de cobranças avulsas. NUNCA derruba o webhook —
 * erro aqui só vira log; a varredura diária das 7h corrige depois.
 */
async function espelharAvulsa(paymentId: string, event: string): Promise<void> {
  try {
    const r = await sincronizarCobrancaAvulsaPorId(paymentId);
    if (r !== "de-fatura") console.log(`[asaas-webhook] avulsa ${paymentId} (${event}): ${r}`);
  } catch (e) {
    console.warn(`[asaas-webhook] avulsa ${paymentId} não espelhada:`, e instanceof Error ? e.message : e);
  }
}

// Eventos do Asaas que significam pagamento confirmado.
const EVENTOS_PAGOS = new Set([
  "PAYMENT_CONFIRMED",
  "PAYMENT_RECEIVED",
  "PAYMENT_RECEIVED_IN_CASH",
]);

interface AsaasWebhookPayload {
  event: string;
  payment?: {
    id: string;
    status: string;
    externalReference?: string | null;
    paymentDate?: string | null;
    clientPaymentDate?: string | null;
    value?: number;
    netValue?: number;
  };
}

/**
 * Estado ATUAL do boleto, lido no Asaas. O evento só diz QUAL boleto olhar: os
 * avisos chegam fora de ordem, então o conteúdo deles pode estar velho. Se a
 * consulta falhar, usa o próprio aviso — as travas de `decidirCobranca` (PAGO
 * não volta para vencido) continuam valendo, e a conferência 2×/dia acerta.
 */
async function estadoAtual(
  event: string,
  payment: NonNullable<AsaasWebhookPayload["payment"]>,
): Promise<EstadoAsaas> {
  try {
    return await getPaymentItem(payment.id);
  } catch (e) {
    console.warn(
      `[asaas-webhook] ${payment.id}: estado atual não lido, usando o aviso (${event}):`,
      e instanceof Error ? e.message : e,
    );
    return { ...payment, deleted: event === "PAYMENT_DELETED" };
  }
}

export async function POST(req: NextRequest) {
  const expectedToken = process.env.ASAAS_WEBHOOK_TOKEN;
  if (expectedToken) {
    const received = req.headers.get("asaas-access-token");
    if (received !== expectedToken) {
      return NextResponse.json({ error: "Invalid token" }, { status: 401 });
    }
  }

  let payload: AsaasWebhookPayload;
  try {
    payload = (await req.json()) as AsaasWebhookPayload;
  } catch {
    console.warn("[asaas-webhook] corpo não é JSON válido — ignorado");
    return NextResponse.json({ ok: true, ignored: "invalid json" });
  }

  // O Asaas também manda eventos SEM `payment` (INVOICE_*, ACCOUNT_STATUS_*...).
  // Responder 400 a eles conta como falha de entrega, e 15 falhas seguidas
  // PAUSAM a fila inteira — inclusive os pagamentos (aconteceu em 02/12/2026).
  // Por isso: reconhece com 200 e ignora. Erro real ao processar um pagamento
  // continua saindo como 500, de propósito, para o Asaas reenviar o evento.
  const event = payload?.event;
  const payment = payload?.payment;
  if (!event || !payment?.id) {
    console.log(`[asaas-webhook] evento sem cobrança ignorado: ${event ?? "(sem nome)"}`);
    return NextResponse.json({ ok: true, event: event ?? null, ignored: "sem payment" });
  }

  // === Acesso pago ao portal do cliente (externalReference "bs-acesso:<id>") ===
  // Roteado ANTES da lógica de faturas de UC. Só ativa em pagamento confirmado;
  // demais eventos são apenas reconhecidos (suspensão por inadimplência = Fase 4).
  if (payment.externalReference?.startsWith(ACESSO_REF_PREFIX)) {
    await espelharAvulsa(payment.id, event);
    if (!EVENTOS_PAGOS.has(event)) {
      return NextResponse.json({ ok: true, event, ignored: "acesso: evento não-pago" });
    }
    const dateStr = payment.paymentDate || payment.clientPaymentDate;
    const ativado = await ativarAcessoPorCobranca({
      externalReference: payment.externalReference,
      chargeId: payment.id,
      paidAt: dateStr ? new Date(dateStr) : new Date(),
    });
    if (!ativado) {
      console.warn(`[asaas-webhook] acesso não encontrado para ${payment.externalReference}`);
      return NextResponse.json({ ok: true, ignored: "acesso not found" });
    }

    // Envio AUTOMÁTICO do convite de cadastro no fluxo PAGO (cartão/Pix/boleto).
    // A cortesia não passa por aqui (é ativada direto), então segue manual.
    // Idempotente: só envia uma vez (sem clerkUserId e sem conviteEnviadoEm).
    // Nunca lança — falha aqui não pode derrubar o ACK do webhook pro Asaas.
    let conviteEnviado = false;
    try {
      const prop = await prisma.brasilSolarProprietario.findUnique({
        where: { id: ativado.proprietarioId },
        select: {
          email: true,
          clerkUserId: true,
          acesso: { select: { conviteEnviadoEm: true } },
        },
      });
      if (prop?.email && !prop.clerkUserId && !prop.acesso?.conviteEnviadoEm) {
        await enviarConviteCadastroCliente({
          email: prop.email,
          proprietarioId: ativado.proprietarioId,
        });
        await prisma.brasilSolarAcesso.update({
          where: { proprietarioId: ativado.proprietarioId },
          data: { conviteEnviadoEm: new Date() },
        });
        conviteEnviado = true;
        console.log(`[asaas-webhook] convite de cadastro enviado p/ ${prop.email}`);
      }
    } catch (e) {
      console.error("[asaas-webhook] falha ao enviar convite (não bloqueia):", e);
    }

    console.log(`[asaas-webhook] acesso ${ativado.id} ATIVO (proprietário ${ativado.proprietarioId})`);
    return NextResponse.json({ ok: true, event, acessoId: ativado.id, status: "ATIVO", conviteEnviado });
  }

  // 1º pelo boleto ATUAL da cobrança; só depois pelo externalReference, que
  // traz "billingId" (única) ou "billingId#N" (parcela) e é IGUAL no boleto
  // antigo e no reemitido.
  const refParsed = parseInstallmentReference(payment.externalReference);
  let billing = await prisma.consumerUnitBilling.findFirst({
    where: { asaasChargeId: payment.id },
  });
  if (!billing && refParsed) {
    billing = await prisma.consumerUnitBilling.findUnique({
      where: { id: refParsed.billingId },
    });
  }
  if (!billing) {
    // Parcela cujo externalReference se perdeu.
    billing = await prisma.consumerUnitBilling.findFirst({
      where: { installments: { contains: payment.id } },
    });
  }

  if (!billing) {
    // Não é de nenhuma fatura de UC: é cobrança avulsa, criada fora do sistema.
    await espelharAvulsa(payment.id, event);
    return NextResponse.json({ ok: true, avulsa: true });
  }

  const atual = await estadoAtual(event, payment);
  const pago = situacaoAsaas(atual) === "PAGO";
  const installments = parseInstallments(billing.installments);

  // === Caminho parcelado: atualiza a parcela específica e recalcula o pai ===
  if (installments && installments.length > 0) {
    let idx = installments.findIndex((it) => it.asaasChargeId === payment.id);
    if (idx < 0 && pago) {
      // Boleto antigo da parcela, mas PAGO: o dinheiro entrou, conta para ela.
      const ref = refParsed?.parcelaIndex ?? -1;
      if (ref >= 0 && ref < installments.length) idx = ref;
    }
    if (idx < 0) {
      console.warn(
        `[asaas-webhook] ${event}: ${payment.id} não é parcela atual do billing ${billing.id} — ignorado`,
      );
      return NextResponse.json({ ok: true, ignored: "installment not found" });
    }

    const updated = [...installments];
    updated[idx] = aplicarNaParcela(installments[idx], atual);
    const pai = resumirParcelas(billing.status, updated);
    await prisma.consumerUnitBilling.update({
      where: { id: billing.id },
      data: {
        installments: serializeInstallments(updated),
        status: pai.status,
        pagoEm: pai.pagoEm,
        asaasSyncedAt: new Date(),
      },
    });
    await transitionPayablesFromBilling(billing.id).catch((e) =>
      console.error("[asaas-webhook] transitionPayablesFromBilling falhou:", e),
    );
    return NextResponse.json({
      ok: true,
      event,
      billingId: billing.id,
      parcelaIndex: idx,
      parentStatus: pai.status,
    });
  }

  // === Caminho cobrança única ===
  const boletoAtual = billing.asaasChargeId === payment.id;
  if (!boletoAtual && !pago) {
    // Boleto ANTIGO (a cobrança foi reemitida) ou aviso que chegou antes de a
    // emissão gravar o id. Apagar o antigo não pode cancelar a cobrança nova.
    console.log(
      `[asaas-webhook] ${event}: ${payment.id} não é o boleto atual (${billing.asaasChargeId ?? "nenhum"}) do billing ${billing.id} — ignorado`,
    );
    return NextResponse.json({
      ok: true,
      event,
      billingId: billing.id,
      ignored: "boleto não é o atual",
    });
  }

  let data: Record<string, unknown>;
  if (boletoAtual) {
    const d = decidirCobranca(billing, atual, {
      origem: "webhook",
      restaurado: event === "PAYMENT_RESTORED",
    });
    if (d.divergencia) {
      console.warn(`[asaas-webhook] billing ${billing.id} (${event}): ${d.divergencia}`);
    }
    data = d.updates;
  } else {
    // O cliente pagou o boleto antigo: o dinheiro entrou, a cobrança está paga.
    // O boleto novo segue aberto no Asaas — a conferência avisa no Painel.
    console.warn(
      `[asaas-webhook] billing ${billing.id} pago pelo boleto ANTIGO ${payment.id}; o atual ${billing.asaasChargeId ?? "(nenhum)"} pode seguir aberto`,
    );
    data =
      billing.status === "PAGO"
        ? {}
        : { status: "PAGO", pagoEm: dataPagamento(atual) ?? new Date() };
  }

  await prisma.consumerUnitBilling.update({
    where: { id: billing.id },
    data: { ...data, asaasSyncedAt: new Date() },
  });

  await transitionPayablesFromBilling(billing.id).catch((e) =>
    console.error("[asaas-webhook] transitionPayablesFromBilling falhou:", e),
  );

  return NextResponse.json({ ok: true, event, billingId: billing.id, mudou: Object.keys(data) });
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    info: "Asaas webhook endpoint. POST only.",
  });
}
