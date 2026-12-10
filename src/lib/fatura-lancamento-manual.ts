/**
 * LANÇAMENTO MANUAL da fatura da distribuidora — digitada a partir de uma FOTO.
 *
 * 🔑 **Por que existe.** Há cliente que não tem login na CPFL/RGE e só consegue
 * mandar a FOTO da conta. Foto não passa pelo leitor de PDF (não tem texto) nem
 * pela Infosimples. Sem isto a UC ficava sem fatura e sem cobrança (pedido do
 * Paulo, 08/12/2026).
 *
 * Escopo decidido por ele: SÓ Grupo B e SÓ cliente da Associação (origem
 * PADRAO). Grupo A (ponta/fora ponta, demanda, TUSD-G) e Tarifa Branca (3
 * postos) ficam de fora — o formulário ficaria enorme e o erro de digitação
 * viraria cobrança errada.
 *
 * Proteções, porque NÃO há segunda leitura para pegar erro de digitação:
 *   1. CONFERE A SOMA — os itens digitados têm de fechar com o total da fatura;
 *      diferença só passa com confirmação explícita de quem lançou.
 *   2. TRAVA A COBRANÇA — a fatura nasce `MANUAL_A_CONFERIR`, que entra em
 *      `STATUS_TRAVA_CONFERENCIA` (lib/fatura-conferencia.ts) e por isso já é
 *      recusada nos 4 pontos de emissão. Só libera quando alguém confere os
 *      números contra a foto na lista do mês → `MANUAL_CONFERIDA`.
 *
 * Convenção de sinal: o operador digita tudo POSITIVO, como lê na foto. Os
 * créditos (injetada, bandeira, ajuste, devolução) são gravados NEGATIVOS,
 * igual o leitor de PDF grava — assim o cálculo da cobrança (que usa módulo)
 * e qualquer tela que leia a fatura veem a mesma coisa que veriam num PDF.
 */
import { isOrigemBrasilSolar } from "@/lib/uc-origem";
import { parseDateOnlyISO } from "@/lib/date-only";

/** `ConsumerBill.fonteConsulta` da fatura digitada. */
export const FONTE_LANCAMENTO_MANUAL = "LANCAMENTO_MANUAL";

/** Diferença aceita entre a soma dos itens e o total impresso (arredondamento). */
export const TOLERANCIA_SOMA = 0.05;

export const COR_BANDEIRA = ["Verde", "Amarela", "Vermelha 1", "Vermelha 2"] as const;
export type CorBandeira = (typeof COR_BANDEIRA)[number];

/** O que o operador digita. Valores em R$ e kWh, todos ≥ 0. */
export interface LancamentoManualInput {
  ano: number;
  mes: number;
  /** AAAA-MM-DD */
  vencimento: string;
  valorTotal: number;

  consumoKwh: number;
  consumoTeValor: number;
  consumoTusdValor: number;

  bandeira: CorBandeira;
  /** "Adicional de bandeira" cobrado (positivo na fatura). */
  bandeiraValor?: number | null;
  /** Crédito de bandeira (aparece com − na fatura). */
  bandeiraCreditoValor?: number | null;

  /** Energia injetada oUC — o crédito da NOSSA usina. */
  injetadaOucKwh: number;
  injetadaOucTeValor: number;
  injetadaOucTusdValor: number;

  /** Geração própria do cliente (linha "Energia Ativa Injetada" SEM oUC). */
  injetadaPropriaKwh?: number | null;
  injetadaPropriaTeValor?: number | null;
  injetadaPropriaTusdValor?: number | null;

  ajusteSaldoCredito?: number | null;
  devolPagamentoIndevido?: number | null;
  iluminacaoPublicaCip?: number | null;
  /**
   * Juros, multa, atualização monetária, parcelamento ("Parcela Art. 321/323"),
   * custo de disponibilidade… — só fecha a soma, não entra no cálculo.
   */
  outrosAcrescimos?: number | null;
  /**
   * Outros créditos da seção "CRÉDITOS / DEVOLUÇÕES" que não são devolução de
   * pagamento indevido — ex.: "Ressarcimento DICRI" (compensação por falta de
   * energia). Só fecha a soma, não entra no cálculo.
   */
  outrosCreditos?: number | null;

  saldoCreditosKwh?: number | null;

  /**
   * Datas de leitura (AAAA-MM-DD) e a "Energia Injetada" do quadro do MEDIDOR
   * (kWh). Obrigatórias quando a regra da UC cobra o consumo INSTANTÂNEO
   * (DESC_COMPENSADA_INSTANTEO): a geração do inversor é buscada no
   * monitoramento exatamente entre as duas leituras, e instantâneo = geração −
   * injetada no medidor. Sem as datas o sistema caía no mês civil, que não é o
   * período da fatura (pedido do Paulo, 10/12/2026).
   */
  dataLeituraAnterior?: string | null;
  dataLeituraAtual?: string | null;
  injetadaMedidorKwh?: number | null;

  /** Quem lançou viu a diferença na soma e confirma assim mesmo. */
  aceitarDiferenca?: boolean;
}

interface UcElegivel {
  origem: string | null;
  grupo: string | null;
  modalidadeTarifaria: string | null;
}

/** null = pode lançar; texto = por que não. Usado na tela E no servidor. */
export function motivoNaoPodeLancar(uc: UcElegivel): string | null {
  if (isOrigemBrasilSolar(uc.origem)) {
    return "Lançamento manual é só para clientes da Associação — esta UC é do módulo Brasil Solar.";
  }
  const grupo = (uc.grupo ?? "").trim().toUpperCase();
  const modalidade = (uc.modalidadeTarifaria ?? "").trim().toUpperCase();
  if (grupo.startsWith("A") || modalidade === "VERDE" || modalidade === "AZUL") {
    return "Lançamento manual é só para Grupo B — esta UC é Grupo A.";
  }
  if (modalidade === "BRANCA") {
    return "Tarifa Branca tem 3 postos (ponta, intermediário, fora ponta) e não cabe no lançamento manual.";
  }
  return null;
}

const v = (n: number | null | undefined) => (Number.isFinite(n) ? Math.abs(n as number) : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Soma dos itens como a fatura os imprime: cobranças menos créditos.
 * `diferenca` = total impresso − soma dos itens (positivo = falta item de cobrança).
 */
export function conferirSoma(i: LancamentoManualInput): { somaItens: number; diferenca: number } {
  const cobrancas =
    v(i.consumoTeValor) +
    v(i.consumoTusdValor) +
    v(i.bandeiraValor) +
    v(i.iluminacaoPublicaCip) +
    v(i.outrosAcrescimos);
  const creditos =
    v(i.injetadaOucTeValor) +
    v(i.injetadaOucTusdValor) +
    v(i.injetadaPropriaTeValor) +
    v(i.injetadaPropriaTusdValor) +
    v(i.bandeiraCreditoValor) +
    v(i.ajusteSaldoCredito) +
    v(i.devolPagamentoIndevido) +
    v(i.outrosCreditos);
  const somaItens = r2(cobrancas - creditos);
  return { somaItens, diferenca: r2(v(i.valorTotal) - somaItens) };
}

/** Maior período de leitura aceito — fatura mensal tem ~27 a ~35 dias. */
export const MAX_DIAS_LEITURA = 45;

const reData = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Confere as datas de leitura. `exige` = a regra da UC cobra o instantâneo.
 * Sem exigência, datas vazias passam; preenchidas, têm de fazer sentido.
 */
export function errosLeitura(i: LancamentoManualInput, exige: boolean): string[] {
  const erros: string[] = [];
  const ant = i.dataLeituraAnterior?.trim() || "";
  const atu = i.dataLeituraAtual?.trim() || "";
  if (exige) {
    if (!ant) erros.push("Data da leitura anterior: obrigatória para cobrar o consumo instantâneo.");
    if (!atu) erros.push("Data da leitura atual: obrigatória para cobrar o consumo instantâneo.");
    if (i.injetadaMedidorKwh == null || !Number.isFinite(i.injetadaMedidorKwh)) {
      erros.push("Energia injetada no medidor (kWh): obrigatória para cobrar o consumo instantâneo (use 0 se não houver).");
    }
  }
  if (ant && !reData.test(ant)) erros.push("Data da leitura anterior inválida.");
  if (atu && !reData.test(atu)) erros.push("Data da leitura atual inválida.");
  if (!!ant !== !!atu && !exige) erros.push("Preencha as duas datas de leitura (anterior e atual), ou nenhuma.");
  if (ant && atu && reData.test(ant) && reData.test(atu)) {
    const dias = (Date.parse(atu) - Date.parse(ant)) / 86_400_000;
    if (!(dias > 0)) erros.push("A leitura atual tem de ser depois da leitura anterior.");
    else if (dias > MAX_DIAS_LEITURA) {
      erros.push(`Período de leitura de ${dias} dias — confira as datas (fatura mensal tem até ~35 dias).`);
    }
  }
  return erros;
}

/** Erros de preenchimento (campo faltando, data inválida). Lista vazia = ok. */
export function validarLancamento(i: LancamentoManualInput, exigeLeituras = false): string[] {
  const erros: string[] = [...errosLeitura(i, exigeLeituras)];
  if (!Number.isInteger(i.ano) || i.ano < 2020 || i.ano > 2100) erros.push("Ano de referência inválido.");
  if (!Number.isInteger(i.mes) || i.mes < 1 || i.mes > 12) erros.push("Mês de referência inválido.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.vencimento ?? "") || Number.isNaN(Date.parse(i.vencimento))) {
    erros.push("Vencimento inválido.");
  }
  const obrig: [keyof LancamentoManualInput, string][] = [
    ["valorTotal", "Total da fatura"],
    ["consumoKwh", "Consumo (kWh)"],
    ["consumoTeValor", "Consumo TE (R$)"],
    ["consumoTusdValor", "Consumo TUSD (R$)"],
    ["injetadaOucKwh", "Energia injetada oUC (kWh)"],
    ["injetadaOucTeValor", "Energia injetada oUC TE (R$)"],
    ["injetadaOucTusdValor", "Energia injetada oUC TUSD (R$)"],
  ];
  for (const [campo, rotulo] of obrig) {
    const n = i[campo];
    if (typeof n !== "number" || !Number.isFinite(n)) erros.push(`${rotulo}: obrigatório (use 0 se não houver).`);
  }
  if (!COR_BANDEIRA.includes(i.bandeira)) erros.push("Bandeira inválida.");
  if (i.bandeira === "Verde" && v(i.bandeiraCreditoValor) > 0) {
    erros.push("Bandeira verde não tem crédito de bandeira — confira a cor na fatura.");
  }
  return erros;
}

/**
 * Campos da `ConsumerBill` a partir do que foi digitado. Créditos NEGATIVOS
 * (convenção do leitor de PDF). Tarifa com tributos = valor ÷ kWh da linha de
 * consumo — é o "preço unitário com tributos" que a fatura imprime.
 */
export function camposDaFatura(i: LancamentoManualInput) {
  const neg = (n: number | null | undefined) => (v(n) > 0 ? -v(n) : null);
  const pos = (n: number | null | undefined) => (v(n) > 0 ? v(n) : null);
  const kwh = v(i.consumoKwh);
  const injOuc = v(i.injetadaOucKwh);
  const injPropria = v(i.injetadaPropriaKwh);
  const credBandeira = neg(i.bandeiraCreditoValor);
  // 0 digitado vira NULL, igual à fatura em que a linha não existe: o cálculo
  // trata "sem injetada" (null) diferente de "injetada zero" — na regra
  // FAT_UNICA, null = não compensou = não cobra. Medido em 08/12 contra
  // faturas reais: com 0 a cobrança saía; com null bate com a original.
  const kwhOuNull = (n: number) => (n > 0 ? n : null);
  const venc = new Date(`${i.vencimento}T12:00:00-03:00`);

  return {
    anoReferencia: i.ano,
    mesReferencia: i.mes,
    valorTotal: v(i.valorTotal),
    vencimento: venc,

    consumoKwh: kwh,
    consumoTeKwh: kwh,
    consumoTeValor: v(i.consumoTeValor),
    consumoTusdKwh: kwh,
    consumoTusdValor: v(i.consumoTusdValor),
    tarifaTeComTributos: kwh > 0 ? v(i.consumoTeValor) / kwh : null,
    tarifaTusdComTributos: kwh > 0 ? v(i.consumoTusdValor) / kwh : null,

    injetadaOucTeKwh: kwhOuNull(injOuc),
    injetadaOucTeValor: neg(i.injetadaOucTeValor),
    injetadaOucTusdKwh: kwhOuNull(injOuc),
    injetadaOucTusdValor: neg(i.injetadaOucTusdValor),

    energiaInjetadaPropriaTeKwh: injPropria > 0 ? injPropria : null,
    energiaInjetadaPropriaTeValor: neg(i.injetadaPropriaTeValor),
    energiaInjetadaPropriaTusdKwh: injPropria > 0 ? injPropria : null,
    energiaInjetadaPropriaTusdValor: neg(i.injetadaPropriaTusdValor),

    energiaInjetada: kwhOuNull(injOuc + injPropria),
    energiaCompensada: kwhOuNull(injOuc + injPropria),
    saldoCreditos: i.saldoCreditosKwh != null && Number.isFinite(i.saldoCreditosKwh) ? v(i.saldoCreditosKwh) : null,

    bandeiraTarifaria: i.bandeira,
    bandeiraValor: pos(i.bandeiraValor),
    bandeiraAmarelaValor: i.bandeira === "Amarela" ? pos(i.bandeiraValor) : null,
    bandeiraVermelhaValor: i.bandeira === "Vermelha 1" ? pos(i.bandeiraValor) : null,
    bandeiraVermelha2Valor: i.bandeira === "Vermelha 2" ? pos(i.bandeiraValor) : null,
    bandeiraAmarelaCreditoValor: i.bandeira === "Amarela" ? credBandeira : null,
    bandeiraVermelhaCreditoValor: i.bandeira === "Vermelha 1" ? credBandeira : null,
    bandeiraVermelha2CreditoValor: i.bandeira === "Vermelha 2" ? credBandeira : null,

    ajusteSaldoCredito: neg(i.ajusteSaldoCredito),
    devolPagamentoIndevido: neg(i.devolPagamentoIndevido),
    iluminacaoPublicaCip: pos(i.iluminacaoPublicaCip),

    dataLeituraAnterior: parseDateOnlyISO(i.dataLeituraAnterior?.trim() || null),
    dataLeituraAtual: parseDateOnlyISO(i.dataLeituraAtual?.trim() || null),
    energiaInjetadaMedidorKwh:
      i.injetadaMedidorKwh != null && Number.isFinite(i.injetadaMedidorKwh) ? v(i.injetadaMedidorKwh) : null,
  };
}

/** Linhas para a tela de conferência: rótulo + valor digitado, na ordem da fatura. */
export function resumoParaConferencia(i: LancamentoManualInput): { rotulo: string; valor: string }[] {
  const brl = (n: number | null | undefined) =>
    v(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const kwh = (n: number | null | undefined) => `${v(n).toLocaleString("pt-BR")} kWh`;
  const br = (iso: string) => iso.split("-").reverse().join("/");
  const [a, m, d] = i.vencimento.split("-");
  const linhas: { rotulo: string; valor: string }[] = [
    { rotulo: "Vencimento", valor: `${d}/${m}/${a}` },
    { rotulo: "Total da fatura", valor: brl(i.valorTotal) },
    ...(i.dataLeituraAnterior && i.dataLeituraAtual
      ? [{ rotulo: "Período de leitura", valor: `${br(i.dataLeituraAnterior)} a ${br(i.dataLeituraAtual)}` }]
      : []),
    { rotulo: "Consumo", valor: kwh(i.consumoKwh) },
    { rotulo: "Consumo TE", valor: brl(i.consumoTeValor) },
    { rotulo: "Consumo TUSD", valor: brl(i.consumoTusdValor) },
    { rotulo: "Injetada oUC", valor: kwh(i.injetadaOucKwh) },
    { rotulo: "Injetada oUC TE (−)", valor: brl(i.injetadaOucTeValor) },
    { rotulo: "Injetada oUC TUSD (−)", valor: brl(i.injetadaOucTusdValor) },
    { rotulo: "Bandeira", valor: i.bandeira },
  ];
  const opc: [number | null | undefined, string, (n: number | null | undefined) => string][] = [
    [i.bandeiraValor, "Adicional de bandeira", brl],
    [i.bandeiraCreditoValor, "Crédito de bandeira (−)", brl],
    [i.injetadaPropriaKwh, "Geração própria", kwh],
    [i.injetadaPropriaTeValor, "Geração própria TE (−)", brl],
    [i.injetadaPropriaTusdValor, "Geração própria TUSD (−)", brl],
    [i.ajusteSaldoCredito, "Ajuste de saldo (−)", brl],
    [i.devolPagamentoIndevido, "Devolução (−)", brl],
    [i.iluminacaoPublicaCip, "Iluminação pública (CIP)", brl],
    [i.outrosAcrescimos, "Juros, multa, parcelamento e outros", brl],
    [i.outrosCreditos, "Outros créditos (−)", brl],
    [i.saldoCreditosKwh, "Saldo de créditos", kwh],
    [i.injetadaMedidorKwh, "Energia injetada no medidor", kwh],
  ];
  for (const [n, rotulo, fmt] of opc) if (v(n) > 0) linhas.push({ rotulo, valor: fmt(n) });
  return linhas;
}
