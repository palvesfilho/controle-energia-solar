/**
 * Parte de SERVIDOR do lançamento manual (lib/fatura-lancamento-manual.ts é
 * importada também pela tela, por isso não pode tocar no Prisma).
 *
 * `desfazerLancamentoManual` existe para CORRIGIR o mês de referência (caso
 * L. B. DE CHRISTO, 09/12/2026: lançada como 11/26, era 10/26) e para EXCLUIR
 * um lançamento. A fatura digitada gera, pelo caminho normal, a cobrança do
 * mês (`ConsumerUnitBilling`) e o repasse do investidor (`InvestorPayable`) —
 * ambos amarrados ao ano/mês. Trocar só o mês da fatura deixaria os dois
 * órfãos no mês errado, com cobrança pendente que ninguém pediu.
 *
 * Só desfaz o que ainda não produziu efeito fora do sistema:
 *   - cobrança emitida no Asaas → RECUSA (cancelar a cobrança primeiro);
 *   - repasse PAGO / EM_COBRANCA_JUDICIAL → RECUSA (estorno é manual).
 */
import { prisma } from "@/lib/prisma";
import { FONTE_LANCAMENTO_MANUAL } from "@/lib/fatura-lancamento-manual";

export class LancamentoManualError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const STATUS_FINAIS_REPASSE = ["PAGO", "EM_COBRANCA_JUDICIAL"];

/** Carrega a fatura manual da UC e confere que ela ainda pode ser desfeita. */
export async function faturaManualEditavel(consumerUnitId: string, billId: string) {
  const bill = await prisma.consumerBill.findUnique({
    where: { id: billId },
    select: {
      id: true,
      consumerUnitId: true,
      anoReferencia: true,
      mesReferencia: true,
      fonteConsulta: true,
      pdfUrl: true,
    },
  });
  if (!bill || bill.consumerUnitId !== consumerUnitId) {
    throw new LancamentoManualError("Fatura não encontrada nesta UC", 404);
  }
  if (bill.fonteConsulta !== FONTE_LANCAMENTO_MANUAL) {
    throw new LancamentoManualError(
      "Só fatura lançada à mão pode ser editada ou excluída por aqui",
      400,
    );
  }
  const billing = await prisma.consumerUnitBilling.findFirst({
    where: { consumerUnitId, ano: bill.anoReferencia, mes: bill.mesReferencia },
    select: { id: true, asaasChargeId: true },
  });
  if (billing?.asaasChargeId) {
    throw new LancamentoManualError(
      "A cobrança deste mês já foi emitida no Asaas — cancele a cobrança antes de editar ou excluir a fatura.",
      409,
    );
  }
  const repassesFinais = await prisma.investorPayable.count({
    where: {
      OR: [{ consumerBillId: bill.id }, ...(billing ? [{ consumerUnitBillingId: billing.id }] : [])],
      status: { in: STATUS_FINAIS_REPASSE },
    },
  });
  if (repassesFinais > 0) {
    throw new LancamentoManualError(
      "O repasse ao investidor desta fatura já foi pago — o estorno precisa ser feito à mão antes.",
      409,
    );
  }
  return { bill, billing };
}

/**
 * Apaga a cobrança (não emitida) e os repasses (não pagos) do mês da fatura,
 * e — com `apagarFatura` — a própria fatura. Tudo numa transação.
 */
export async function desfazerLancamentoManual(
  consumerUnitId: string,
  billId: string,
  { apagarFatura }: { apagarFatura: boolean },
) {
  const { bill, billing } = await faturaManualEditavel(consumerUnitId, billId);
  await prisma.$transaction(async (tx) => {
    await tx.investorPayable.deleteMany({
      where: {
        OR: [{ consumerBillId: bill.id }, ...(billing ? [{ consumerUnitBillingId: billing.id }] : [])],
        status: { notIn: STATUS_FINAIS_REPASSE },
      },
    });
    // Lembretes de cobrança caem junto (onDelete: Cascade).
    if (billing) await tx.consumerUnitBilling.delete({ where: { id: billing.id } });
    if (apagarFatura) await tx.consumerBill.delete({ where: { id: bill.id } });
  });
  return bill;
}
