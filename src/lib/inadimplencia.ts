/**
 * Regra ÚNICA de inadimplência — usada pelo Painel do Dia ("Clientes
 * inadimplentes") e pelo Fechamento Financeiro ("Inadimplência atual").
 * Decisão do Paulo em 12/12/2026: as duas telas contam a mesma coisa.
 *
 * Inadimplente = cobrança que o cliente RECEBEU, venceu e não pagou:
 *  1. Fatura de UC EMITIDA (não conta a que nunca foi emitida — o cliente nem
 *     recebeu o boleto; antes o Fechamento contava, e somava R$ 245 mil de
 *     estoque antigo nunca emitido), sem pagamento, com status ATRASADO ou
 *     vencimento anterior a hoje.
 *  2. Cobrança AVULSA do Asaas (criada direto no painel, ver
 *     `lib/cobrancas-avulsas.ts`) em aberto e com vencimento anterior a hoje.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { STATUS_ABERTO_ASAAS, STATUS_RECEBIDO_ASAAS } from "@/lib/cobrancas-avulsas";

/** Status de fatura que NÃO entram: não emitida, paga, parcialmente paga, cancelada. */
export const STATUS_FATURA_FORA_DA_INADIMPLENCIA = ["CANCELADO", "PENDENTE", "PAGO", "PARCIALMENTE_PAGO"];

/** `inicioHoje` = início do dia de hoje (Brasília) como instante. */
export function whereFaturaEmAtraso(inicioHoje: Date): Prisma.ConsumerUnitBillingWhereInput {
  return {
    status: { notIn: STATUS_FATURA_FORA_DA_INADIMPLENCIA },
    pagoEm: null,
    OR: [{ status: "ATRASADO" }, { dataVencimento: { lt: inicioHoje } }],
  };
}

/** Cobranças avulsas do Asaas vencidas e em aberto. `hoje` = data de hoje (date-only). */
export function avulsasVencidas(hoje: Date) {
  return prisma.cobrancaAvulsa.findMany({
    where: { removida: false, status: { in: STATUS_ABERTO_ASAAS }, vencimento: { lt: hoje } },
    select: {
      id: true,
      asaasCustomerId: true,
      clienteNome: true,
      consumerId: true,
      consumer: { select: { name: true } },
      descricao: true,
      valor: true,
      vencimento: true,
    },
    orderBy: { vencimento: "asc" },
  });
}

/**
 * Contagem para a TAXA de inadimplência (card da tela inicial da Gestora):
 * em atraso ÷ cobradas, faturas emitidas + avulsas do Asaas.
 * "Cobrada" = chegou ao cliente: fatura que não é PENDENTE (nunca emitida)
 * nem CANCELADA; avulsa em aberto ou recebida (estornada/excluída fora).
 */
export async function contagemInadimplencia(hoje: Date, inicioHoje: Date) {
  const [faturasEmAtraso, faturasCobradas, faturasNuncaEmitidas, avulsasEmAtraso, avulsasCobradas] =
    await Promise.all([
      prisma.consumerUnitBilling.count({ where: whereFaturaEmAtraso(inicioHoje) }),
      prisma.consumerUnitBilling.count({ where: { status: { notIn: ["CANCELADO", "PENDENTE"] } } }),
      prisma.consumerUnitBilling.count({ where: { status: "PENDENTE" } }),
      prisma.cobrancaAvulsa.count({
        where: { removida: false, status: { in: STATUS_ABERTO_ASAAS }, vencimento: { lt: hoje } },
      }),
      prisma.cobrancaAvulsa.count({
        where: { removida: false, status: { in: [...STATUS_ABERTO_ASAAS, ...STATUS_RECEBIDO_ASAAS] } },
      }),
    ]);
  return { faturasEmAtraso, faturasCobradas, faturasNuncaEmitidas, avulsasEmAtraso, avulsasCobradas };
}
