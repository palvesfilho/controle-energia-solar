/**
 * Histórico do relatório do investidor (layout v2, 09/12/2026).
 *
 * O layout novo espelha o demonstrativo do cliente: gráfico de 12 meses
 * (injetado × compensado) e o cartão "total recebido acumulado". As duas
 * informações saem dos relatórios JÁ PUBLICADOS da usina — o que o investidor
 * já recebeu impresso — mais o mês que está sendo gerado agora.
 *
 * Decisão do Paulo (09/12/2026): o acumulado é a soma do "a receber" dos
 * relatórios publicados, não dos pagamentos lançados.
 */
import { prisma } from "@/lib/prisma";

const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export interface HistoricoInvestidorMes {
  ano: number;
  mes: number;
  /** null = mês sem relatório publicado (barra vazia, não zero inventado). */
  injetado: number | null;
  compensado: number | null;
}

export interface HistoricoInvestidor {
  historico12Meses: HistoricoInvestidorMes[];
  recebidoAcumulado: number;
  /** "nov/25" — 1º mês com valor a receber; null se nenhum. */
  recebidoDesde: string | null;
  /** Quantos relatórios (incluindo o atual) tiveram valor a receber. */
  mesesComRecebimento: number;
}

export async function carregarHistoricoInvestidor(args: {
  plantId: string;
  investorId: string;
  ano: number;
  mes: number;
  atual: { kwhInjetado: number | null; kwhCompensado: number; valorReceber: number };
}): Promise<HistoricoInvestidor> {
  const { plantId, investorId, ano, mes, atual } = args;
  const chave = (a: number, m: number) => a * 12 + (m - 1);
  const chaveAtual = chave(ano, mes);

  const publicados = await prisma.monthlyReport.findMany({
    where: { plantId, investorId, status: "PUBLISHED" },
    select: {
      ano: true,
      mes: true,
      injecaoPeriodo: true,
      creditosUtilizados: true,
      remuneracaoPeriodo: true,
    },
  });
  // Só meses ANTERIORES: o atual vem do cálculo fresco (ou do snapshot).
  const anteriores = publicados.filter((r) => chave(r.ano, r.mes) < chaveAtual);

  const porMes = new Map<number, HistoricoInvestidorMes>();
  for (const r of anteriores) {
    porMes.set(chave(r.ano, r.mes), {
      ano: r.ano,
      mes: r.mes,
      injetado: r.injecaoPeriodo,
      compensado: r.creditosUtilizados,
    });
  }
  porMes.set(chaveAtual, { ano, mes, injetado: atual.kwhInjetado, compensado: atual.kwhCompensado });

  const janela: HistoricoInvestidorMes[] = [];
  for (let k = chaveAtual - 11; k <= chaveAtual; k++) {
    const a = Math.floor(k / 12);
    const m = (k % 12) + 1;
    janela.push(porMes.get(k) ?? { ano: a, mes: m, injetado: null, compensado: null });
  }
  // Usina nova: corta os meses da ponta esquerda antes do 1º relatório.
  const primeiro = janela.findIndex((h) => h.injetado != null || h.compensado != null);
  const historico12Meses = primeiro > 0 ? janela.slice(primeiro) : janela;

  const recebimentos = [
    ...anteriores.map((r) => ({ k: chave(r.ano, r.mes), v: r.remuneracaoPeriodo ?? 0 })),
    { k: chaveAtual, v: atual.valorReceber },
  ].filter((x) => x.v > 0.009);
  const recebidoAcumulado = recebimentos.reduce((s, x) => s + x.v, 0);
  const kDesde = recebimentos.length ? Math.min(...recebimentos.map((x) => x.k)) : null;

  return {
    historico12Meses,
    recebidoAcumulado: Math.round(recebidoAcumulado * 100) / 100,
    recebidoDesde:
      kDesde == null ? null : `${MES_CURTO[kDesde % 12]}/${String(Math.floor(kDesde / 12)).slice(-2)}`,
    mesesComRecebimento: recebimentos.length,
  };
}
