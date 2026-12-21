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
 *  3. Cobrança PARCELADA (Paulo, 21/12/2026): conta só a(s) PARCELA(S)
 *     vencida(s) e não paga(s), pelo valor da parcela — vale também quando o
 *     pai está PARCIALMENTE_PAGO (1ª paga, 2ª atrasada), que antes sumia da
 *     inadimplência. A regra 1 ignora as parceladas (`installments: null`)
 *     para não contar o total; quem chama soma `parceladasEmAtraso()`.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { STATUS_ABERTO_ASAAS, STATUS_RECEBIDO_ASAAS } from "@/lib/cobrancas-avulsas";
import { parseInstallments } from "@/lib/billing-installments";

/** Status de fatura que NÃO entram: não emitida, paga, parcialmente paga, cancelada. */
export const STATUS_FATURA_FORA_DA_INADIMPLENCIA = ["CANCELADO", "PENDENTE", "PAGO", "PARCIALMENTE_PAGO"];

/** `inicioHoje` = início do dia de hoje (Brasília) como instante. */
export function whereFaturaEmAtraso(inicioHoje: Date): Prisma.ConsumerUnitBillingWhereInput {
  return {
    status: { notIn: STATUS_FATURA_FORA_DA_INADIMPLENCIA },
    pagoEm: null,
    installments: null, // parcelada: ver parceladasEmAtraso()
    OR: [{ status: "ATRASADO" }, { dataVencimento: { lt: inicioHoje } }],
  };
}

/**
 * Cobranças PARCELADAS com parcela vencida e não paga. Devolve uma linha por
 * cobrança, no mesmo formato da regra 1, com `valorCobranca` = soma das
 * parcelas em atraso e `dataVencimento` = vencimento da parcela atrasada mais
 * antiga. Parcela apagada no Asaas não conta.
 */
export async function parceladasEmAtraso(inicioHoje: Date) {
  const hojeYmd = inicioHoje.toISOString().slice(0, 10);
  const rows = await prisma.consumerUnitBilling.findMany({
    where: { installments: { not: null }, status: { notIn: ["CANCELADO", "PENDENTE", "PAGO"] } },
    select: {
      id: true,
      ano: true,
      mes: true,
      valorCobranca: true,
      dataVencimento: true,
      consumerUnitId: true,
      installments: true,
      consumerUnit: {
        select: { codigoUc: true, nome: true, consumerId: true, consumer: { select: { name: true } } },
      },
    },
  });
  const out: (Omit<(typeof rows)[number], "installments"> & { parcelasEmAtraso: number })[] = [];
  for (const { installments, ...r } of rows) {
    const atrasadas = (parseInstallments(installments) ?? []).filter(
      (p) =>
        !!p.asaasChargeId &&
        !p.pagoEm &&
        p.asaasStatus !== "DELETED" &&
        (p.asaasStatus === "OVERDUE" || p.dueDate < hojeYmd),
    );
    if (!atrasadas.length) continue;
    const maisAntiga = atrasadas.map((p) => p.dueDate).sort()[0];
    out.push({
      ...r,
      valorCobranca: Math.round(atrasadas.reduce((s, p) => s + p.valor, 0) * 100) / 100,
      dataVencimento: new Date(`${maisAntiga}T00:00:00.000Z`),
      parcelasEmAtraso: atrasadas.length,
    });
  }
  return out;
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
  const [faturasUnicasEmAtraso, parceladas, faturasCobradas, faturasNuncaEmitidas, avulsasEmAtraso, avulsasCobradas] =
    await Promise.all([
      prisma.consumerUnitBilling.count({ where: whereFaturaEmAtraso(inicioHoje) }),
      parceladasEmAtraso(inicioHoje),
      prisma.consumerUnitBilling.count({ where: { status: { notIn: ["CANCELADO", "PENDENTE"] } } }),
      prisma.consumerUnitBilling.count({ where: { status: "PENDENTE" } }),
      prisma.cobrancaAvulsa.count({
        where: { removida: false, status: { in: STATUS_ABERTO_ASAAS }, vencimento: { lt: hoje } },
      }),
      prisma.cobrancaAvulsa.count({
        where: { removida: false, status: { in: [...STATUS_ABERTO_ASAAS, ...STATUS_RECEBIDO_ASAAS] } },
      }),
    ]);
  const faturasEmAtraso = faturasUnicasEmAtraso + parceladas.length;
  return { faturasEmAtraso, faturasCobradas, faturasNuncaEmitidas, avulsasEmAtraso, avulsasCobradas };
}
