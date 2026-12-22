/**
 * Mantém a cobrança pendente em dia com o CADASTRO — pedido do Paulo, 10/12/2026.
 *
 * A cobrança é calculada quando a FATURA entra (sync, upload, lançamento
 * manual). Mudar depois a regra/percentuais da UC ou a regra de instalação da
 * usina não recalculava nada: a cobrança ficava com o valor velho e nada
 * avisava. Caso EDGAR: percentual trocado de 20 → 80 às 15:33, cobrança
 * calculada às 15:30 seguiu em R$ 270,61 quando o certo era R$ 1.082,42.
 *
 * Duas camadas:
 *  1. `recalcularCobrancasPendentes` — chamada ao SALVAR a UC ou a usina.
 *     Só cobranças NÃO emitidas, dos últimos `MESES_RECALCULO` meses.
 *  2. `travaValorDesatualizado` — chamada na EMISSÃO (ponto único em
 *     emitBillingToAsaas + pipeline do demonstrativo). Recalcula sem gravar e
 *     compara; se mudou, grava o novo valor (o que reseta a validação do
 *     demonstrativo) e RECUSA a emissão. Pega qualquer causa, inclusive as
 *     que a camada 1 não cobre.
 *
 * Valor DIGITADO pelo operador (`valorCobrancaManual`) é preservado pelas duas:
 * o populateBillingFromBill devolve o valor digitado em vez do calculado.
 */

import { prisma } from "@/lib/prisma";
import { populateBillingFromBill } from "@/lib/billing-populate";

/** Janela do recálculo automático ao salvar cadastro (mês corrente + 3 anteriores). */
export const MESES_RECALCULO = 3;

export const SKIP_VALOR_DESATUALIZADO = "valor_desatualizado";

const r2 = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100;

/**
 * Mudou de verdade? Tolerância de 1 centavo: arredondamento de float entre o
 * valor gravado e o recalculado (COLIBRI 11/2026: 1.558,95 × 1.558,94) não
 * pode travar a emissão. Medido em 10/12/2026: 2 divergências em ~2.200
 * pendentes, uma delas esse centavo.
 */
const mudouValor = (a: number | null, b: number | null) =>
  a == null || b == null ? a !== b : Math.abs(a - b) > 0.011;

const brl = (n: number | null) =>
  n == null ? "sem valor" : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Fatura de energia que originou a cobrança (mesma escolha do recálculo de vencimento). */
async function faturaDaCobranca(consumerUnitId: string, ano: number, mes: number) {
  return prisma.consumerBill.findFirst({
    where: { consumerUnitId, anoReferencia: ano, mesReferencia: mes },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
}

export interface CobrancaRecalculada {
  ano: number;
  mes: number;
  antes: number | null;
  depois: number | null;
}

/**
 * Recalcula as cobranças PENDENTES (sem Asaas, sem parcelamento) da UC nos
 * últimos `meses` meses de referência. Devolve só as que mudaram de valor.
 */
export async function recalcularCobrancasPendentes(
  consumerUnitId: string,
  meses = MESES_RECALCULO,
  /** Só as competências que interessam (ex.: as que trocaram de regra). */
  filtro: (ano: number, mes: number) => boolean = () => true,
): Promise<CobrancaRecalculada[]> {
  const agora = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const idxMin = agora.getFullYear() * 12 + agora.getMonth() - meses;

  const pendentes = await prisma.consumerUnitBilling.findMany({
    where: { consumerUnitId, asaasChargeId: null, installments: null, status: "PENDENTE" },
    select: { ano: true, mes: true, valorCobranca: true },
  });

  const mudaram: CobrancaRecalculada[] = [];
  for (const c of pendentes) {
    if (c.ano * 12 + (c.mes - 1) < idxMin || !filtro(c.ano, c.mes)) continue;
    const fatura = await faturaDaCobranca(consumerUnitId, c.ano, c.mes);
    if (!fatura) continue;
    const r = await populateBillingFromBill(fatura.id, { sincronizarGeracao: false });
    if (r.skipped) continue;
    if (mudouValor(r2(r.valorCobranca), r2(c.valorCobranca))) {
      mudaram.push({ ano: c.ano, mes: c.mes, antes: r2(c.valorCobranca), depois: r2(r.valorCobranca) });
    }
  }
  return mudaram;
}

/** Texto curto para o aviso da tela ao salvar. */
export function avisoRecalculo(mudaram: CobrancaRecalculada[]): string | null {
  if (!mudaram.length) return null;
  const itens = mudaram
    .sort((a, b) => a.ano * 12 + a.mes - (b.ano * 12 + b.mes))
    .map((m) => `${String(m.mes).padStart(2, "0")}/${m.ano}: ${brl(m.antes)} → ${brl(m.depois)}`)
    .join("; ");
  return `Cobrança(s) pendente(s) recalculada(s) com o cadastro novo — ${itens}. Valide o demonstrativo de novo antes de emitir.`;
}

/**
 * Trava da emissão: o valor gravado ainda é o que o cadastro de HOJE calcula?
 * Se não for, grava o valor novo e devolve a mensagem de recusa.
 */
export async function travaValorDesatualizado(
  billingId: string,
): Promise<{ travado: false } | { travado: true; mensagem: string }> {
  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id: billingId },
    select: { consumerUnitId: true, ano: true, mes: true, valorCobranca: true, asaasChargeId: true },
  });
  if (!billing || billing.asaasChargeId) return { travado: false };

  const fatura = await faturaDaCobranca(billing.consumerUnitId, billing.ano, billing.mes);
  if (!fatura) return { travado: false };

  const calc = await populateBillingFromBill(fatura.id, { gravar: false });
  if (calc.skipped) return { travado: false };

  const gravado = r2(billing.valorCobranca);
  const atual = r2(calc.valorCobranca);
  if (!mudouValor(gravado, atual)) return { travado: false };

  // Grava o valor certo. O populate zera a validação do demonstrativo, então o
  // operador revê o PDF com o valor novo antes de emitir de novo.
  await populateBillingFromBill(fatura.id, { sincronizarGeracao: false });

  return {
    travado: true,
    mensagem:
      `O valor desta cobrança estava desatualizado: ${brl(gravado)} → ${brl(atual)}. ` +
      "O cadastro da UC ou da usina mudou depois do cálculo. O valor foi recalculado — " +
      "confira e valide o demonstrativo de novo antes de emitir.",
  };
}
