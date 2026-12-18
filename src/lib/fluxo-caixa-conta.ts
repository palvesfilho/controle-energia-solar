import { getBalance, listFinancialTransactions, type AsaasFinancialTransaction } from "@/lib/asaas";
import { dateOnlyKey, dateOnlyUTC, diasNoMes, todayInBrasil } from "@/lib/date-only";
import type { FluxoCaixa } from "@/lib/fluxo-caixa";

/**
 * O DINHEIRO DE VERDADE na conta Asaas, ao lado do Fluxo de Caixa.
 *
 * Pedido do Paulo em 17/12/2026: "por que o valor da minha conta no Asaas não
 * é o mesmo do Fluxo de Caixa?". O Fluxo é o resultado do mês (começa do zero,
 * conta boleto em aberto como entrada e não vê as transferências que saem do
 * Asaas); isto aqui é o EXTRATO da conta (GET /financialTransactions) e o
 * saldo atual (GET /finance/balance).
 *
 *  - saldo no início do mês / fim de cada dia → do próprio extrato (cada
 *    movimento traz o saldo depois dele);
 *  - dias que ainda não chegaram → saldo de agora + a receber − a pagar do
 *    Fluxo, dia a dia (vencido em aberto e "a emitir" NÃO entram: dinheiro que
 *    não tem data para entrar não vira saldo previsto).
 */

export interface ContaAsaasMes {
  saldoAgora: number;
  consultadoEm: string;
  /** null = mês futuro (ainda não começou). */
  saldoInicioMes: number | null;
  /** Mês passado: saldo no último dia. Mês atual/futuro: previsto. */
  saldoFimMes: number;
  fimMesEhPrevisto: boolean;
  /** Movimentos do extrato no mês (até hoje), por grupo. Saídas negativas. */
  movimentos: { recebimentos: number; transferencias: number; taxas: number; outros: number };
  /** Saldo no fim de cada dia do mês: real até hoje, previsto depois. */
  porDia: Array<{ data: string; saldo: number; previsto: boolean }>;
}

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { em: number; dados: { saldo: number; tx: AsaasFinancialTransaction[] } }>();

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function grupo(t: AsaasFinancialTransaction): keyof ContaAsaasMes["movimentos"] {
  if (t.type.endsWith("_FEE")) return "taxas";
  if (t.type === "PAYMENT_RECEIVED" || t.type === "RECEIVABLE_ANTICIPATION_GROSS_CREDIT") return "recebimentos";
  if (t.type.startsWith("TRANSFER") || t.type === "BILL_PAYMENT" || t.type === "PIX_TRANSACTION_DEBIT") return "transferencias";
  return "outros";
}

export async function contaAsaasDoMes(
  ano: number,
  mes: number,
  fluxo: FluxoCaixa,
  forcar = false,
): Promise<ContaAsaasMes> {
  const hojeKey = dateOnlyKey(todayInBrasil());
  const iniKey = dateOnlyKey(dateOnlyUTC(ano, mes, 1));
  const fimKey = dateOnlyKey(dateOnlyUTC(ano, mes, diasNoMes(ano, mes)));
  const mesFuturo = iniKey > hojeKey;

  // Extrato do 1º dia do mês até HOJE (não só até o fim do mês): é o que liga
  // o saldo de agora ao saldo de qualquer dia do mês, sem lacuna.
  const chave = `${ano}-${mes}`;
  let c = cache.get(chave);
  if (forcar || !c || Date.now() - c.em > CACHE_MS) {
    const [saldo, tx] = await Promise.all([
      getBalance(),
      mesFuturo ? Promise.resolve([] as AsaasFinancialTransaction[]) : listFinancialTransactions(iniKey, hojeKey),
    ]);
    c = { em: Date.now(), dados: { saldo, tx } };
    cache.set(chave, c);
  }
  const { saldo: saldoAgora, tx } = c.dados; // tx: mais novo → mais antigo

  // Saldo no fim de cada dia = saldo do movimento MAIS NOVO daquele dia.
  const fimDoDia = new Map<string, number>();
  for (const t of tx) if (!fimDoDia.has(t.date)) fimDoDia.set(t.date, t.balance);
  const maisAntigo = tx.at(-1);
  const saldoInicioMes = mesFuturo ? null : maisAntigo ? round2(maisAntigo.balance - maisAntigo.value) : saldoAgora;

  const movimentos = { recebimentos: 0, transferencias: 0, taxas: 0, outros: 0 };
  for (const t of tx) {
    if (t.date < iniKey || t.date > fimKey) continue;
    movimentos[grupo(t)] += t.value;
  }

  // Previsto dos dias que ainda não fecharam: a receber − a pagar do Fluxo.
  const porDia: ContaAsaasMes["porDia"] = [];
  let corrente = saldoInicioMes ?? saldoAgora;
  for (const d of fluxo.dias) {
    if (d.data < hojeKey) {
      corrente = fimDoDia.get(d.data) ?? corrente;
      porDia.push({ data: d.data, saldo: round2(corrente), previsto: false });
    } else {
      // Hoje em diante: parte do saldo de AGORA (o que já entrou/saiu hoje
      // está nele) e soma o que ainda vence. Mês futuro: parte do saldo de
      // agora também — os dias entre hoje e o 1º do mês não estão nesta tela.
      if (d.data === hojeKey) corrente = saldoAgora;
      corrente += d.aReceber - d.aPagar;
      porDia.push({ data: d.data, saldo: round2(corrente), previsto: true });
    }
  }

  const ultimo = porDia.at(-1);
  return {
    saldoAgora: round2(saldoAgora),
    consultadoEm: new Date(c.em).toISOString(),
    saldoInicioMes,
    saldoFimMes: ultimo ? ultimo.saldo : round2(saldoAgora),
    fimMesEhPrevisto: fimKey >= hojeKey,
    movimentos: {
      recebimentos: round2(movimentos.recebimentos),
      transferencias: round2(movimentos.transferencias),
      taxas: round2(movimentos.taxas),
      outros: round2(movimentos.outros),
    },
    porDia,
  };
}

