/**
 * Regra ÚNICA de "o que muda na nossa cobrança, dado o estado do boleto no
 * Asaas". Usada pelo webhook (na hora) e pela conferência 2×/dia
 * (`asaas-conferencia.ts`). Sem banco e sem rede: só decide.
 *
 * Princípios (17/12/2026):
 *  - vale o ESTADO ATUAL do boleto, não o nome do evento: o Asaas entrega fora
 *    de ordem, e um "vencido" atrasado sobrescrevia um "pago";
 *  - PAGO só é desfeito por estorno/contestação. Boleto em aberto ou apagado
 *    não desfaz: o cliente pode ter pago por fora (Pix direto, dinheiro);
 *  - CANCELADO só reabre quando o boleto foi RESTAURADO no Asaas.
 */
import {
  computeParentStatusFromInstallments,
  type BillingInstallment,
} from "./billing-installments";

export interface EstadoAsaas {
  status: string;
  deleted?: boolean;
  paymentDate?: string | null;
  clientPaymentDate?: string | null;
}

export type SituacaoAsaas = "PAGO" | "ATRASADO" | "ENVIADO_ASAAS" | "APAGADO" | "ESTORNADO";

const SITUACAO: Record<string, SituacaoAsaas> = {
  CONFIRMED: "PAGO",
  RECEIVED: "PAGO",
  RECEIVED_IN_CASH: "PAGO",
  DUNNING_RECEIVED: "PAGO",
  OVERDUE: "ATRASADO",
  PENDING: "ENVIADO_ASAAS",
  REFUNDED: "ESTORNADO",
  CHARGEBACK_REQUESTED: "ESTORNADO",
  CHARGEBACK_DISPUTE: "ESTORNADO",
};

/** null = status intermediário (ex.: estorno em análise): não mexe na cobrança. */
export function situacaoAsaas(p: EstadoAsaas): SituacaoAsaas | null {
  if (p.deleted) return "APAGADO";
  return SITUACAO[p.status] ?? null;
}

export function statusCru(p: EstadoAsaas): string {
  return p.deleted ? "DELETED" : p.status;
}

export function dataPagamento(p: EstadoAsaas): Date | null {
  const s = p.paymentDate || p.clientPaymentDate;
  const d = s ? new Date(s) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export interface CobrancaAtual {
  status: string;
  pagoEm: Date | null;
  /** Preenchida = pagamento registrado à mão no Gestor. */
  formaPagamento: string | null;
  asaasStatus: string | null;
}

export interface Decisao {
  /** Só os campos que mudam; vazio = nada a gravar. */
  updates: { status?: string; pagoEm?: Date | null; asaasStatus?: string };
  /** Gestor e Asaas discordam e só uma pessoa pode resolver. */
  divergencia: string | null;
}

export interface OpcoesDecisao {
  origem: "webhook" | "conferencia";
  /** Evento PAYMENT_RESTORED. */
  restaurado?: boolean;
}

/** Cobrança única (um boleto). */
export function decidirCobranca(b: CobrancaAtual, p: EstadoAsaas, op: OpcoesDecisao): Decisao {
  const updates: Decisao["updates"] = {};
  let divergencia: string | null = null;
  const cru = statusCru(p);
  if (cru !== b.asaasStatus) updates.asaasStatus = cru;

  const s = situacaoAsaas(p);
  if (s === "PAGO") {
    if (b.status === "PAGO" && b.pagoEm) {
      // Já paga: o webhook ainda acerta a data, menos a digitada pelo operador.
      const data = dataPagamento(p);
      if (
        op.origem === "webhook" &&
        data &&
        !b.formaPagamento &&
        data.getTime() !== b.pagoEm.getTime()
      ) {
        updates.pagoEm = data;
      }
    } else if (op.origem === "conferencia" && b.status === "AGUARDANDO_PAGAMENTO") {
      // O operador desfez o pagamento no Gestor: a conferência não refaz sozinha.
      divergencia = "paga no Asaas, mas o pagamento foi desfeito no Gestor";
    } else {
      updates.status = "PAGO";
      updates.pagoEm = dataPagamento(p) ?? new Date();
    }
  } else if (s === "ESTORNADO") {
    if (b.status !== "CANCELADO") updates.status = "CANCELADO";
    if (b.pagoEm) updates.pagoEm = null;
  } else if (s === "APAGADO") {
    if (b.status !== "CANCELADO" && b.status !== "PAGO") {
      updates.status = "CANCELADO";
      if (b.pagoEm) updates.pagoEm = null;
    }
  } else if (s === "ATRASADO" || s === "ENVIADO_ASAAS") {
    if (b.status === "PAGO") {
      divergencia = "paga no Gestor, mas o boleto continua em aberto no Asaas";
    } else if (b.status === "CANCELADO" && !op.restaurado && b.asaasStatus !== "DELETED") {
      divergencia = "cancelada no Gestor, mas o boleto continua em aberto no Asaas";
    } else if (b.status !== s) {
      updates.status = s;
    }
  }
  return { updates, divergencia };
}

/** Uma parcela: devolve a parcela atualizada (o `pagoEm` segue as mesmas regras). */
export function aplicarNaParcela(it: BillingInstallment, p: EstadoAsaas): BillingInstallment {
  const s = situacaoAsaas(p);
  let pagoEm = it.pagoEm;
  if (s === "PAGO") {
    pagoEm = (dataPagamento(p) ?? (it.pagoEm ? new Date(it.pagoEm) : new Date())).toISOString();
  } else if (s === "ESTORNADO") {
    pagoEm = null;
  }
  return { ...it, asaasStatus: statusCru(p), pagoEm };
}

/**
 * Status e data do pai parcelado. Cancelamento de UMA parcela não cancela o
 * pai; e pai já cancelado não volta a "enviado" só porque chegou o aviso de
 * exclusão das parcelas — volta quando alguma foi paga ou quando nenhuma está
 * mais apagada (todas restauradas).
 */
export function resumirParcelas(
  statusAtual: string,
  itens: BillingInstallment[],
): { status: string; pagoEm: Date | null } {
  let status: string = computeParentStatusFromInstallments(itens);
  const algumaApagada = itens.some((i) => i.asaasStatus === "DELETED");
  if (statusAtual === "CANCELADO" && status === "ENVIADO_ASAAS" && algumaApagada) {
    status = "CANCELADO";
  }
  const pagoEm =
    status === "PAGO"
      ? new Date(Math.max(...itens.map((i) => new Date(i.pagoEm!).getTime())))
      : null;
  return { status, pagoEm };
}
