/**
 * O PDF MANDA nos números da fatura (decisão do Paulo, 21 e 22/12/2026):
 * "sempre usar o valor do PDF, pois ele retrata fielmente a fatura de energia".
 *
 * A Infosimples serve para BAIXAR a fatura. Os números que ela devolve saem do
 * OCR deles, que embaralha colunas e perde linhas inteiras. Até 22/12/2026 este
 * arquivo tentava ADIVINHAR quando o OCR estava errado e só então lia o PDF —
 * e cada sintoma novo passava calado. O último: CAROLINE PIENES WEBER 11/2026,
 * em que o crédito sumiu POR INTEIRO (TE e TUSD), o que parecia "UC sem
 * compensação"; a re-sincronização apagou 302 kWh que já estavam gravados.
 *
 * Medição que sustenta a regra (22/12/2026): 430 de 430 faturas da Infosimples
 * tiveram o PDF lido sem erro, todas da referência certa e com total igual.
 *
 * Regra:
 *  - Todo campo lido do PDF vale, INCLUSIVE quando vem vazio: linha que não
 *    está no PDF não existe na fatura (é assim que some a injeção própria que
 *    o OCR rotulava como crédito da usina).
 *  - `CAMPOS_COM_RESERVA`: vazio no PDF não apaga o que a Infosimples trouxe.
 *  - `CAMPOS_DA_INFOSIMPLES`: origem e status, que o PDF não tem como saber.
 *  - Sem PDF legível da MESMA referência, ficam os dados da Infosimples e a
 *    conferência (lib/fatura-conferencia.ts) trava a cobrança.
 */
import { parseFaturaPdf } from "./fatura-pdf-parser";
import { readFromStorage } from "./file-storage";

type BillData = Record<string, unknown>;

/**
 * Nunca vêm do PDF. `parseFaturaPdf` devolve DEFAULTS nesses campos
 * (`contaPaga: false`, `pdfUrl: null`, `fonteConsulta: "UPLOAD_MANUAL"`) que
 * apagariam dado bom; `instalacao` é o código antigo, com que a Infosimples
 * consulta; `rawJson` é a trilha de auditoria.
 */
const CAMPOS_DA_INFOSIMPLES = new Set([
  "mesReferencia",
  "anoReferencia",
  "instalacao",
  "contaPaga",
  "pdfUrl",
  "fonteConsulta",
  "rawJson",
]);

/**
 * Toda fatura tem estes campos: vazio no PDF é falha do nosso leitor, não
 * ausência na fatura. Aí o valor da Infosimples é melhor que nada.
 */
const CAMPOS_COM_RESERVA = new Set([
  "valorTotal",
  "vencimento",
  "codigoBarras",
  "consumoKwh",
  "leituraAnterior",
  "leituraAtual",
  "diasFaturamento",
  "proximaLeitura",
  "dataLeituraAnterior",
  "dataLeituraAtual",
  "historicoConsumo",
  "icms",
  "pis",
  "cofins",
]);

export interface FallbackResult {
  enriched: BillData;
  /** O PDF foi lido e é a fonte dos números. */
  usedFallback: boolean;
  /** Campos que a Infosimples deixou vazios e o PDF preencheu. */
  fieldsBackfilled: string[];
  /** Campos em que o PDF diferia da Infosimples e prevaleceu. */
  fieldsReplaced: string[];
  /** Por que o PDF NÃO foi usado. */
  reason?: string;
}

/** Linha de log única pros 3 pontos de sync (UC, usina, sync-all). */
export function describeFallback(r: FallbackResult): string {
  const partes: string[] = [];
  if (r.fieldsBackfilled.length) partes.push(`preenchidos: ${r.fieldsBackfilled.join(", ")}`);
  if (r.fieldsReplaced.length) partes.push(`corrigidos: ${r.fieldsReplaced.join(", ")}`);
  if (r.reason) partes.push(`atenção: ${r.reason}`);
  return partes.join(" | ") || "PDF igual à Infosimples";
}

function vazio(v: unknown): boolean {
  return v == null || v === "";
}

function iguais(a: unknown, b: unknown): boolean {
  if (vazio(a) && vazio(b)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

/** Aplica a regra acima. Função pura. */
export function aplicarPdf(infosimples: BillData, pdf: BillData): FallbackResult {
  const enriched = { ...infosimples };
  const fieldsBackfilled: string[] = [];
  const fieldsReplaced: string[] = [];
  for (const [campo, valor] of Object.entries(pdf)) {
    if (CAMPOS_DA_INFOSIMPLES.has(campo) || valor === undefined) continue;
    if (vazio(valor) && CAMPOS_COM_RESERVA.has(campo)) continue;
    if (iguais(enriched[campo], valor)) continue;
    (vazio(enriched[campo]) ? fieldsBackfilled : fieldsReplaced).push(campo);
    enriched[campo] = valor;
  }
  return { enriched, usedFallback: true, fieldsBackfilled, fieldsReplaced };
}

/**
 * Troca os números da Infosimples pelos do PDF.
 *
 * `pdfGuardado`: onde o PDF deste mês fica no storage. Usado quando o download
 * desta sincronização falhou — sem isso, uma falha de rede faria o OCR gravar
 * por cima dos números certos de uma sincronização anterior.
 */
export async function enrichBillFromPdfFallback(
  billData: BillData,
  pdfUrl: string | null,
  pdfGuardado?: string,
): Promise<FallbackResult> {
  const semPdf = (reason: string): FallbackResult => ({
    enriched: billData,
    usedFallback: false,
    fieldsBackfilled: [],
    fieldsReplaced: [],
    reason: `números da Infosimples mantidos: ${reason}`,
  });

  const url = pdfUrl ?? pdfGuardado;
  if (!url) return semPdf("sem PDF salvo");

  let lido: BillData;
  try {
    const file = await readFromStorage(url);
    if (!file) return semPdf("PDF não está no storage");
    lido = (await parseFaturaPdf(new Uint8Array(file.data))).bill as unknown as BillData;
  } catch (e) {
    return semPdf(`leitura do PDF falhou: ${e instanceof Error ? e.message : "erro"}`);
  }

  // Guarda: PDF de outra referência (arquivo trocado / nome reaproveitado)
  // não pode alimentar esta fatura.
  if (
    lido.mesReferencia !== billData.mesReferencia ||
    lido.anoReferencia !== billData.anoReferencia
  ) {
    return semPdf(
      `PDF é da referência ${lido.mesReferencia}/${lido.anoReferencia}, ` +
        `fatura é ${billData.mesReferencia}/${billData.anoReferencia}`,
    );
  }

  return aplicarPdf(billData, lido);
}
