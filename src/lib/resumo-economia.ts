/**
 * O resumo de economia de UMA cobrança, para o email — custo sem desconto,
 * custo com desconto e economia do mês.
 *
 * 🔑 **Sai do mesmo cálculo do demonstrativo em PDF** (`loadDemonstrativoFaturaData`),
 * sem os boletos (que é a parte cara). Recalcular aqui seria abrir a porta para
 * o email dizer uma economia e o PDF anexado, outra.
 *
 * ⚠️ Nunca derruba o envio: falhou, devolve `null` e o email sai com o quadro
 * de antes (valor e vencimento).
 */
import { loadDemonstrativoFaturaData } from "@/lib/demonstrativo-fatura";
import type { ResumoEconomia } from "@/lib/cobranca-mensagens";

export async function resumoEconomiaDaCobranca(billingId: string): Promise<ResumoEconomia | null> {
  try {
    const d = await loadDemonstrativoFaturaData(billingId, { semBoletos: true });
    if (!d) return null;
    const r = d.resumoDoMes;
    return {
      custoSemDesconto: r.custoTotalSemDesconto.valor,
      custoComDesconto: r.custoEnergiaComDesconto.valor,
      economia: r.economiaMensal.valor,
    };
  } catch (err) {
    console.error("[resumo-economia] falhou, email sai sem o resumo:", err);
    return null;
  }
}
