/**
 * Fatura com MAIS DE UM POSTO TARIFÁRIO no Grupo B — TARIFA BRANCA.
 *
 * A Tarifa Branca (opcional no Grupo B) mede o consumo em TRÊS postos — ponta,
 * intermediário e fora ponta — cada um com o seu par de leituras:
 *
 *   14448543 Energia Ativa-kWh ponta          1171  1202 1,00  31
 *   14448543 Energia Ativa-kWh intermediário  2617  2653 1,00  36
 *   14448543 Energia Ativa-kWh fora ponta    15845 16073 1,00 228
 *
 * O consumo do mês é a SOMA (295 kWh — o mesmo número que a própria RGE põe no
 * histórico "NOV 26 295"). Os dois leitores paravam na PRIMEIRA linha, a de
 * ponta: o CAUZZO JÚLIO DE CASTILHOS (UC 429.474.001-20) aparecia com 31 kWh
 * num mês de 295, e com saldo 0 quando tinha 9.569 kWh guardados no fora ponta.
 *
 * O saldo vem no aviso, também por posto, e a ordem do texto não é confiável
 * (no OCR do Infosimples o "Fora Ponta" chega ANTES do "Saldo em Energia"):
 *   "Saldo em Energia da Instalação: Ponta 0,0000000000 kWh
 *    Fora Ponta 9.569,0686788692 kWh Intermediário 0,0000000000 kWh"
 *
 * O Grupo A (2 postos) tem leitor próprio (`fatura-pdf-parser-grupo-a.ts`);
 * isto aqui cobre o que sobra.
 */

export type PostoTarifario = "PONTA" | "INTERMEDIARIO" | "FORA_PONTA";

function norm(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function numBR(raw: string): number | null {
  const n = parseFloat(raw.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** "ponta" | "intermediário" | "fora ponta" | "FPonta" → posto; o resto → null. */
export function postoDoRotulo(rotulo: string | null | undefined): PostoTarifario | null {
  if (!rotulo) return null;
  const d = norm(rotulo).replace(/\s+/g, " ").trim();
  if (/^(fora ponta|fponta|f ponta)$/.test(d)) return "FORA_PONTA";
  if (/^intermed/.test(d) || d === "interm") return "INTERMEDIARIO";
  if (d === "ponta") return "PONTA";
  return null;
}

export interface ConsumoPosto {
  posto: PostoTarifario;
  consumoKwh: number;
}

/**
 * Soma o consumo dos postos. Só responde quando há MAIS DE UM posto distinto —
 * com um posto só (convencional, "único") quem manda continua sendo o leitor
 * de sempre. Posto repetido conta uma vez (a primeira).
 */
export function somarConsumoPostos(itens: ConsumoPosto[]): number | null {
  const porPosto = new Map<PostoTarifario, number>();
  for (const it of itens) if (!porPosto.has(it.posto)) porPosto.set(it.posto, it.consumoKwh);
  if (porPosto.size < 2) return null;
  let total = 0;
  for (const v of porPosto.values()) total += v;
  return total;
}

/**
 * Linhas do medidor de energia ATIVA consumida, com posto, no texto do PDF:
 * "<medidor> Energia Ativa-kWh <posto> <ant> <atual> <const> <consumo>".
 * Injetada e reativa ficam de fora.
 */
export function consumoPostosDoPdf(lines: string[]): ConsumoPosto[] {
  const out: ConsumoPosto[] = [];
  const re =
    /energia\s+ativa[-\s]+kwh\s+(ponta|intermedi\S*|fora\s+ponta)\s+\d+\s+\d+\s+[\d,]+\s+([\d.,]+)/gi;
  for (const line of lines) {
    if (/injet/i.test(line)) continue;
    for (const m of line.matchAll(re)) {
      const posto = postoDoRotulo(m[1]);
      const kwh = numBR(m[2]);
      if (posto && kwh != null) out.push({ posto, consumoKwh: kwh });
    }
  }
  return out;
}

export interface SaldoPostos {
  pontaKwh: number | null;
  intermediarioKwh: number | null;
  foraPontaKwh: number | null;
  totalKwh: number;
}

const NUM = String.raw`([\d.]+(?:,\d+)?)\s*kwh?`;

/**
 * Saldo por posto num trecho de texto do aviso. Só responde quando aparece
 * "Fora Ponta" ou "Intermediário" com número — saldo de posto único segue no
 * leitor de sempre. O "h" de kWh é opcional (a RGE imprime "kW" às vezes).
 */
export function saldoPostosDoTexto(texto: string | null | undefined): SaldoPostos | null {
  if (!texto) return null;
  const t = texto.replace(/\s+/g, " ");
  const fp = t.match(new RegExp(String.raw`(?:fora\s+ponta|fponta)\s*:?\s*` + NUM, "i"));
  const it = t.match(new RegExp(String.raw`intermedi[aá]rio\s*:?\s*` + NUM, "i"));
  if (!fp && !it) return null;
  // "Ponta" que NÃO é o fim de "Fora Ponta".
  const p = t.match(new RegExp(String.raw`(?<!fora\s)(?<!f)ponta\s*:?\s*` + NUM, "i"));
  const pontaKwh = p ? numBR(p[1]) : null;
  const intermediarioKwh = it ? numBR(it[1]) : null;
  const foraPontaKwh = fp ? numBR(fp[1]) : null;
  return {
    pontaKwh,
    intermediarioKwh,
    foraPontaKwh,
    totalKwh: (pontaKwh ?? 0) + (intermediarioKwh ?? 0) + (foraPontaKwh ?? 0),
  };
}

export interface LinhaConsumoPosto {
  desc: string;
  qtd: number | null;
  valorTotal: number | null;
  tarifaAneel: number | null;
  tarifaCTrib: number | null;
}

export interface LadoConsolidado {
  kwh: number;
  valor: number;
  /** Média ponderada pelo kWh — base ANEEL, sem tributos. */
  tarifa: number;
  /** Média ponderada pelo kWh — com tributos. */
  tarifaComTributos: number | null;
}

/**
 * Consolida as linhas de consumo por posto de uma fatura Tarifa Branca:
 *   "Consumo Ponta [KWh] - TUSD", "Consumo Interm [KWh] - TUSD",
 *   "Consumo Fora Ponta [KWh]-TUSD", "Cons Ponta - TE", "Cons Interm - TE",
 *   "Cons FPonta TE".
 * kWh e R$ são somados; a tarifa é a MÉDIA PONDERADA pelo kWh de cada posto
 * (decisão do Paulo, 08/12/2026: é o que o kWh custou de fato para o cliente —
 * CAUZZO JÚLIO DE CASTILHOS nov/26: TUSD 0,5571 + TE 0,3606 = 0,9177/kWh).
 *
 * Só responde com 2+ postos distintos em cada lado; posto repetido (a mesma
 * linha impressa em duas páginas) conta uma vez.
 */
export function consolidarConsumoPostos(
  linhas: LinhaConsumoPosto[],
): { te: LadoConsolidado; tusd: LadoConsolidado } | null {
  const lados: Record<"te" | "tusd", Map<PostoTarifario, LinhaConsumoPosto>> = {
    te: new Map(),
    tusd: new Map(),
  };
  for (const l of linhas) {
    const d = norm(l.desc).replace(/\s+/g, " ").trim();
    if (!/^cons(umo)?\b/.test(d) || /inj|band|disp/.test(d)) continue;
    const mPosto = d.match(/\b(fora ponta|fponta|interm\w*|ponta)\b/);
    const posto = mPosto ? postoDoRotulo(mPosto[1]) : null;
    if (!posto || l.qtd == null || l.qtd <= 0) continue;
    const lado = /(?:^|[^a-z])tusd?(?:[^a-z]|$)/.test(d)
      ? "tusd"
      : /(?:^|[^a-z])te(?:[^a-z]|$)/.test(d)
        ? "te"
        : null;
    if (!lado || lados[lado].has(posto)) continue;
    lados[lado].set(posto, l);
  }
  if (lados.te.size < 2 || lados.tusd.size < 2) return null;

  const consolidar = (m: Map<PostoTarifario, LinhaConsumoPosto>): LadoConsolidado | null => {
    let kwh = 0, valor = 0, somaTarifa = 0, somaCTrib = 0, temCTrib = true;
    for (const l of m.values()) {
      if (l.tarifaAneel == null) return null;
      kwh += l.qtd!;
      valor += l.valorTotal ?? 0;
      somaTarifa += l.qtd! * l.tarifaAneel;
      if (l.tarifaCTrib == null) temCTrib = false;
      else somaCTrib += l.qtd! * l.tarifaCTrib;
    }
    if (kwh <= 0) return null;
    return {
      kwh,
      valor: Math.round(valor * 100) / 100,
      tarifa: somaTarifa / kwh,
      tarifaComTributos: temCTrib ? somaCTrib / kwh : null,
    };
  };
  const te = consolidar(lados.te);
  const tusd = consolidar(lados.tusd);
  return te && tusd ? { te, tusd } : null;
}
