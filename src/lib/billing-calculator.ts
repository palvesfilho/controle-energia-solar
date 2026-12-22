/**
 * Cálculo de cobrança do cliente final a partir da fatura de energia.
 *
 * Duas regras implementadas (ConsumerUnit.regraRemuneracao):
 *
 *   - FAT_UNICA_COMPENSADA_BANDEIRAS:
 *       cobrança = (energiaCompensada + ajusteSaldo) × percentCompensado
 *                + bandeiraCredito × percentBandeira
 *                + parcelaInstantâneo                  (se UC geradora descontado)
 *                + valorTotal RGE                      (pass-through — fatura única)
 *                + |devolPagamentoIndevido|            (ver abaixo)
 *
 *   - FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI:
 *       cobrança idêntica à FAT_UNICA — trafega como `valorCobradoDimarzari` /
 *       `valorCobrancaDimarzari`. O que muda é só a EXIBIÇÃO: o "valor sem
 *       desconto" do demonstrativo vira `valorCobranca × 1,25`
 *       (ver MULTIPLICADOR_SEM_DESCONTO), e a economia é a diferença.
 *
 *   - PERCENTUAL_SOBRE_COMPENSADO:
 *       igual ao FAT_UNICA, **sem** somar o valorTotal da RGE.
 *       (cliente paga a RGE direto; a gente cobra só o percentual)
 *
 *   - DESC_COMPENSADA_INSTANTEO (pedido do Paulo, 10/12/2026):
 *       cobrança = (compensadaNaPropriaUC + ajusteSaldo) × percentCompensado
 *                + bandeiraCredito × percentBandeira
 *                + consumoInstantâneo × preço kWh × percentInstantaneo (SEMPRE)
 *       `percentInstantaneo` é o % próprio do instantâneo (cadastro da UC);
 *       vazio → cai no percentCompensado, com aviso.
 *       (SEM devolPagamentoIndevido — ver abaixo)
 *       Igual à PERCENTUAL_SOBRE_COMPENSADO (cliente paga a RGE direto), mas o
 *       instantâneo entra pela REGRA DA UC — não depende de a usina estar em
 *       USINA_CONSUMO_DESCONTADO. Pensada para a usina no telhado do cliente.
 *       🔑 O compensado aqui é o da MESMA UC — linha "Energia Ativa Injetada"
 *       SEM oUC/mUC (`energiaInjetadaPropria*`). Os créditos oUC/mUC (rateio
 *       vindo de outra UC) NÃO entram nesta regra. Na UC do telhado a RGE não
 *       lança oUC; exigir oUC deixava a cobrança inteira em branco (PRODUZA).
 *       Substituiu a antiga DESC_COMPENSADA (nunca implementada, 0 UCs).
 *
 *   - FAT_UNICA_COMPENSADA_INSTANTEO (pedido do Paulo, 22/12/2026 — PRODUZA):
 *       a mesma conta da DESC_COMPENSADA_INSTANTEO + valorTotal RGE.
 *       Usina no telhado do cliente em que a GESTORA paga a conta da RGE, então
 *       ela volta na cobrança (e a devolução também, como nas FAT_UNICA).
 *       O prefixo FAT_UNICA é proposital: libera a trava de implantação
 *       (lib/uc-trava-faturamento.ts), que vale para quem paga a RGE.
 *
 * 💸 `devolPagamentoIndevido` entra ao FINAL da cobrança, inteiro e sem
 *    percentual, SÓ nas regras FAT_UNICA (e variante DIMARZARI): ali quem pagou
 *    a conta antiga a maior foi a empresa. Em PERCENTUAL_SOBRE_COMPENSADO e
 *    DESC_COMPENSADA_INSTANTEO o cliente paga a RGE direto — a devolução é
 *    DELE e NÃO entra na cobrança (decisão do Paulo, 14/12/2026).
 *
 * 🆕 FAT_UNICA sem NENHUMA compensação na fatura (UC na regra, rateio ainda
 *    não caiu na RGE): cobra o valorTotal da RGE, sem desconto (Paulo,
 *    17/12/2026). Só quando a fatura prova que não há crédito — ver
 *    `semCreditoNaFatura`.
 *
 * Regra legada DESC_FATURA_COMPENSADA_DOMMO retorna null com mensagem
 * "ainda não implementada".
 */

import { precoKwhSolar, type PrecoKwhInput } from "@/lib/preco-kwh";

export type RegraRemuneracao =
  | "FAT_UNICA_COMPENSADA_BANDEIRAS"
  | "FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI"
  | "PERCENTUAL_SOBRE_COMPENSADO"
  | "DESC_COMPENSADA_INSTANTEO"
  | "FAT_UNICA_COMPENSADA_INSTANTEO"
  | "DESC_FATURA_COMPENSADA_DOMMO";

// Herda de `PrecoKwhInput` os campos do posto FORA PONTA (Grupo A) — é o preço
// que vale para o consumo instantâneo, porque é o horário em que há sol.
export interface BillInput extends PrecoKwhInput {
  // Créditos de energia compensada (vêm negativos na fatura — viramos absoluto).
  // Esses campos representam APENAS o crédito da nossa usina (linhas oUC).
  injetadaOucTeValor: number | null;
  injetadaOucTusdValor: number | null;
  // Sinais de crédito em kWh — servem SÓ para provar que a fatura não tem
  // compensação nenhuma (UC na FAT_UNICA que ainda não entrou no rateio).
  // `undefined` = o chamador não informou → NÃO assume "sem crédito"
  // (OCR corrompido também deixa os injetadaOuc* null).
  injetadaOucTeKwh?: number | null;
  injetadaOucTusdKwh?: number | null;
  energiaCompensada?: number | null;
  energiaInjetada?: number | null;
  // Geração própria do cliente (Lei 14.300) — linhas "Energia Ativa Injetada"
  // sem "oUC". Subtraída do compensado antes de aplicar o desconto da Associação,
  // porque 100% do benefício é do cliente.
  energiaInjetadaPropriaTeValor?: number | null;
  energiaInjetadaPropriaTusdValor?: number | null;
  // Crédito de bandeira por cor (vêm negativos na fatura — viramos absoluto).
  // Se algum vier null, simplesmente não soma.
  bandeiraAmarelaCreditoValor?: number | null;
  bandeiraVermelhaCreditoValor?: number | null;
  bandeiraVermelha2CreditoValor?: number | null;
  // Ajuste de saldo de crédito da concessionária (vem negativo — somado ao
  // compensado, com a mesma alíquota percentCompensado).
  ajusteSaldoCredito?: number | null;
  // Valor total cobrado pela RGE — usado SÓ em FAT_UNICA (passa direto pra
  // cobrança), porque a gente cobra a conta inteira e repassa pra concessionária.
  valorTotal?: number | null;
  // "Devol Pagamento Indevido" (seção CRÉDITOS / DEVOLUÇÕES). Vem negativo e a
  // RGE JÁ o abateu do `valorTotal` impresso. Em FAT_UNICA quem pagou a conta
  // antiga que está sendo devolvida foi a NOSSA empresa, não o cliente — então
  // ele volta a somar no repasse. Ver comentário no passo 6.
  devolPagamentoIndevido?: number | null;
  // Campos usados só em UC geradora com regra USINA_CONSUMO_DESCONTADO:
  consumoInstantaneoKwh?: number | null;
  // Tarifa BASE (sem impostos) — fallback quando tarifa com tributos não veio
  // do parser (faturas legadas pré 2026-06-27).
  tarifaTE?: number | null;
  tarifaTUSD?: number | null;
  // Tarifa COM tributos (ICMS+PIS+COFINS) — Grupo B / posto único.
  tarifaTeComTributos?: number | null;
  tarifaTusdComTributos?: number | null;
}

export interface UnitInput {
  regraRemuneracao: string | null;
  percentCompensado: number | null;
  percentBandeira: number | null;
  isGeradoraDescontado?: boolean;
  /** % do instantâneo (fração cobrada). Só as regras de regraCobraInstantaneo usam. */
  percentInstantaneo?: number | null;
}

/**
 * Regras da usina no TELHADO do cliente: o consumo instantâneo SEMPRE entra na
 * cobrança (independe da regra da usina) e o compensado é o da PRÓPRIA UC
 * (`energiaInjetadaPropria*`), não o crédito oUC/mUC.
 */
export function regraCobraInstantaneo(regra: string | null | undefined): boolean {
  return regra === "DESC_COMPENSADA_INSTANTEO" || regra === "FAT_UNICA_COMPENSADA_INSTANTEO";
}

/**
 * Regras em que o cliente paga a conta da RGE DIRETO à distribuidora — a nossa
 * cobrança não repassa o valorTotal e o demonstrativo mostra o boleto da RGE.
 */
export function clientePagaRgeDireto(regra: string | null | undefined): boolean {
  return regra === "PERCENTUAL_SOBRE_COMPENSADO" || regra === "DESC_COMPENSADA_INSTANTEO";
}

export interface CalcResultado {
  valorCobrado: number | null;
  /**
   * SÓ EXIBIÇÃO — exclusivo da regra FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI.
   * É o `valorCobrado` multiplicado por MULTIPLICADOR_SEM_DESCONTO (1,25),
   * usado como "quanto a conta seria sem o desconto" na tela/PDF.
   * NÃO é cobrado do cliente e NÃO é gravado em ConsumerUnitBilling.
   * Nas demais regras vem null.
   */
  valorCobradoDimarzari?: number | null;
  regra: string | null;
  detalhamento: {
    injetadaOucTeValor: number | null;
    injetadaOucTusdValor: number | null;
    energiaCompensadaValor: number | null;
    geracaoPropriaValor: number | null;     // descontada antes do percentCompensado
    energiaCompensadaLiquida: number | null; // compensada − geração própria
    ajusteSaldoValor: number | null;
    descontoContrato: number | null;
    parcelaEnergia: number | null;          // (compensadaLiquida + ajuste) × descontoContrato
    bandeiraCreditoValor: number | null;    // |amarelaCred|+|vermelhaCred|+|vermelha2Cred|
    descontoContratoBandeira: number | null;
    parcelaBandeira: number | null;
    consumoInstantaneoKwh: number | null;
    consumoInstantaneoValor: number | null;
    parcelaInstantaneo: number | null;
    valorTotalRGE: number | null;           // só preenchido em FAT_UNICA (valor impresso)
    /**
     * |Devol Pagamento Indevido| somado ao FINAL da cobrança, em qualquer regra.
     * Não passa por percentual — volta inteiro pra empresa que pagou a conta
     * antiga. null quando a fatura não traz a linha.
     */
    devolPagamentoIndevidoValor: number | null;
  };
  problemas: string[];
}

/**
 * Núcleo comum: calcula compensada + ajuste + bandeira + instantâneo.
 * O caller (FAT_UNICA ou PERCENTUAL_SOBRE_COMPENSADO) decide se soma valorTotal.
 */
function calcularPercentualSobreCompensadoBase(
  bill: BillInput,
  unit: UnitInput,
  somarValorTotal: boolean,
  regraNome: string,
): CalcResultado {
  const problemas: string[] = [];

  // As regras do telhado cobram a compensação na PRÓPRIA UC, não o oUC.
  const compensadoNaPropriaUc = regraCobraInstantaneo(regraNome);

  // FAT_UNICA com fatura SEM NENHUMA compensação (UC na regra mas ainda sem
  // rateio na RGE) — decisão do Paulo, 17/12/2026: cobra o cliente igual, pelo
  // valor da fatura RGE, sem desconto. Só vale quando a fatura PROVA que não há
  // crédito (oUC TE/TUSD vazios em R$ e kWh, compensada/injetada zeradas, sem
  // crédito de bandeira nem ajuste de saldo) e o chamador mandou esses sinais.
  // Um lado do oUC sem o outro continua sendo OCR quebrado → segue bloqueado.
  const vazio = (v: number | null | undefined) => v == null || Math.abs(v) < 0.005;
  const semCreditoNaFatura =
    somarValorTotal &&
    !compensadoNaPropriaUc &&
    bill.injetadaOucTeKwh !== undefined &&
    bill.injetadaOucTusdKwh !== undefined &&
    bill.energiaCompensada !== undefined &&
    bill.energiaInjetada !== undefined &&
    bill.injetadaOucTeValor == null &&
    bill.injetadaOucTusdValor == null &&
    vazio(bill.injetadaOucTeKwh) &&
    vazio(bill.injetadaOucTusdKwh) &&
    vazio(bill.energiaCompensada) &&
    vazio(bill.energiaInjetada) &&
    vazio(bill.bandeiraAmarelaCreditoValor) &&
    vazio(bill.bandeiraVermelhaCreditoValor) &&
    vazio(bill.bandeiraVermelha2CreditoValor) &&
    vazio(bill.ajusteSaldoCredito) &&
    // sem valorTotal não há o que repassar — cairia em cobrança R$ 0
    bill.valorTotal != null &&
    bill.valorTotal > 0;

  if (compensadoNaPropriaUc) {
    if (bill.energiaInjetadaPropriaTeValor == null && bill.energiaInjetadaPropriaTusdValor == null)
      problemas.push("Sem compensação na própria UC (Energia Ativa Injetada TE/TUSD) na fatura");
  } else if (semCreditoNaFatura) {
    problemas.push(
      "Fatura sem compensação (UC ainda sem rateio) — cobrado o valor da fatura RGE, sem desconto",
    );
  } else {
    if (bill.injetadaOucTeValor == null) problemas.push("Sem injetadaOucTeValor na fatura");
    if (bill.injetadaOucTusdValor == null) problemas.push("Sem injetadaOucTusdValor na fatura");
  }

  const descontoContrato = unit.percentCompensado;
  if (descontoContrato == null && !semCreditoNaFatura) problemas.push("UC sem Desconto de Contrato cadastrado");

  const descontoBandeira = unit.percentBandeira;

  // 1) Energia compensada — soma dos absolutos de TE e TUSD (linhas oUC = nossa usina).
  //    Os campos injetadaOuc* já vêm separados da geração própria (Lei 14.300)
  //    pelo parser; não precisa subtrair de novo aqui.
  //    Em DESC_COMPENSADA_INSTANTEO: TE + TUSD da injeção PRÓPRIA (mesma UC),
  //    em módulo — o sinal no banco é inconsistente entre faturas.
  const energiaCompensadaValor = compensadoNaPropriaUc
    ? bill.energiaInjetadaPropriaTeValor != null || bill.energiaInjetadaPropriaTusdValor != null
      ? Math.abs(bill.energiaInjetadaPropriaTeValor ?? 0) +
        Math.abs(bill.energiaInjetadaPropriaTusdValor ?? 0)
      : null
    : semCreditoNaFatura
      ? 0
      : bill.injetadaOucTeValor != null && bill.injetadaOucTusdValor != null
        ? Math.abs(bill.injetadaOucTeValor) + Math.abs(bill.injetadaOucTusdValor)
        : null;

  // 1.5) Geração própria — exposta no detalhamento apenas pra auditoria.
  //      NÃO entra na fórmula porque já foi separada nos campos oUC — exceto
  //      em DESC_COMPENSADA_INSTANTEO, onde ela É o compensado (passo 1).
  const geracaoPropriaTe = bill.energiaInjetadaPropriaTeValor;
  const geracaoPropriaTusd = bill.energiaInjetadaPropriaTusdValor;
  const geracaoPropriaValor =
    geracaoPropriaTe != null || geracaoPropriaTusd != null
      ? Math.abs(geracaoPropriaTe ?? 0) + Math.abs(geracaoPropriaTusd ?? 0)
      : null;
  // Líquida = mesma coisa que compensada (mantido pra compat do detalhamento).
  const energiaCompensadaLiquida = energiaCompensadaValor;

  // 2) Ajuste de saldo de crédito — também na mesma alíquota do compensado.
  //    Vem negativo na fatura (é crédito a transferir); pegamos absoluto.
  const ajusteSaldoValor =
    bill.ajusteSaldoCredito != null ? Math.abs(bill.ajusteSaldoCredito) : null;

  // 3) Parcela de energia: (compensada + ajuste) × percentCompensado.
  const parcelaEnergia =
    semCreditoNaFatura
      ? 0
      : energiaCompensadaValor != null && descontoContrato != null
        ? (energiaCompensadaValor + (ajusteSaldoValor ?? 0)) * descontoContrato
        : null;

  // 4) Crédito de bandeira — soma dos absolutos das 3 cores (mês verde = 0).
  const bandeiraCreditoValor =
    bill.bandeiraAmarelaCreditoValor != null ||
    bill.bandeiraVermelhaCreditoValor != null ||
    bill.bandeiraVermelha2CreditoValor != null
      ? Math.abs(bill.bandeiraAmarelaCreditoValor ?? 0) +
        Math.abs(bill.bandeiraVermelhaCreditoValor ?? 0) +
        Math.abs(bill.bandeiraVermelha2CreditoValor ?? 0)
      : null;

  const parcelaBandeira =
    bandeiraCreditoValor != null && descontoBandeira != null
      ? bandeiraCreditoValor * descontoBandeira
      : null;

  // 5) Consumo instantâneo — UC geradora em DESCONTADO, ou regra da UC que o
  //    cobra sempre (DESC_COMPENSADA_INSTANTEO).
  //    Preferimos a tarifa COM tributos (preço real que o cliente pagaria por
  //    aquele kWh se tivesse passado pela rede). Caímos no fallback da base
  //    sem impostos só quando os campos novos ainda não foram preenchidos
  //    (faturas legadas antes do parser ser atualizado em 2026-06-27).
  //    🔑 No Grupo A o preço é o do posto FORA PONTA — é onde há sol. Quem
  //    decide é `precoKwhSolar` (lib/preco-kwh.ts), a regra única do sistema.
  let consumoInstantaneoValor: number | null = null;
  let parcelaInstantaneo: number | null = null;
  if (unit.isGeradoraDescontado || regraCobraInstantaneo(unit.regraRemuneracao)) {
    const kwh = bill.consumoInstantaneoKwh;
    const preco = precoKwhSolar(bill);
    if (kwh == null) {
      problemas.push(
        unit.isGeradoraDescontado
          ? "UC geradora em DESCONTADO sem consumoInstantaneoKwh preenchido — cobrança ignora consumo instantâneo"
          : "Sem consumo instantâneo (geração do inversor − injeção no medidor) — cobrança ignora o instantâneo",
      );
    } else if (preco.precoKwh == null) {
      problemas.push(
        preco.motivo ??
          "Fatura sem tarifaTE/tarifaTUSD — não foi possível valorar consumo instantâneo",
      );
    } else {
      if (preco.estimado) {
        problemas.push(
          preco.motivo ??
            "Fatura sem tarifa com tributos — usando gross-up estimado; reparsear o PDF preenche o campo correto",
        );
      }
      consumoInstantaneoValor = kwh * preco.precoKwh;
      // DESC_COMPENSADA_INSTANTEO tem % próprio do instantâneo; vazio → usa o
      // do compensado e avisa. Geradora DESCONTADO segue no percentCompensado.
      let descontoInstantaneo = descontoContrato;
      if (regraCobraInstantaneo(unit.regraRemuneracao)) {
        if (unit.percentInstantaneo != null) {
          descontoInstantaneo = unit.percentInstantaneo;
        } else {
          problemas.push(
            "UC sem Desconto sobre o Instantâneo cadastrado — usando o Desconto de Contrato do compensado",
          );
        }
      }
      if (descontoInstantaneo != null) {
        parcelaInstantaneo = consumoInstantaneoValor * descontoInstantaneo;
      }
    }
  }

  // 6) Valor RGE pass-through (só FAT_UNICA). Continua sendo o valor IMPRESSO
  //    da fatura — a devolução é termo separado no passo 7.
  const valorTotalRGE = somarValorTotal ? bill.valorTotal ?? null : null;
  if (somarValorTotal && bill.valorTotal == null) {
    problemas.push("Fatura sem valorTotal — FAT_UNICA não conseguiu somar a conta da RGE");
  }

  // 6.5) Devolução de pagamento indevido — SOMA NO FINAL DA COBRANÇA.
  //
  // A RGE devolve, na conta do mês, um valor pago a maior numa conta ANTERIOR,
  // e já o abateu do total impresso (LABIMED jul/26: Total Distribuidora 311,13
  // + CIP 18,78 − Devol 329,91 = R$ 0,00, "conta quitada"). Aquele pagamento a
  // maior saiu do caixa da nossa empresa — a devolução é dela, não do cliente.
  // Por isso volta inteira, sem percentual nenhum em cima.
  //
  // 🔑 Vale SÓ nas regras FAT_UNICA (somarValorTotal = true), onde a empresa
  // paga a conta da RGE. Em PERCENTUAL_SOBRE_COMPENSADO e
  // DESC_COMPENSADA_INSTANTEO o cliente paga a distribuidora direto: a
  // devolução é dele e NÃO entra (decisão do Paulo, 14/12/2026 — antes, desde
  // 22/08/2026, somava em todas). Fica null para a economia (billing-populate)
  // também não descontá-la.
  const devolPagamentoIndevidoValor =
    somarValorTotal && bill.devolPagamentoIndevido != null
      ? Math.abs(bill.devolPagamentoIndevido)
      : null;

  // 7) Soma final.
  let valorCobrado: number | null = null;
  if (parcelaEnergia != null) {
    valorCobrado =
      parcelaEnergia +
      (parcelaBandeira ?? 0) +
      (parcelaInstantaneo ?? 0) +
      (somarValorTotal ? bill.valorTotal ?? 0 : 0) +
      (devolPagamentoIndevidoValor ?? 0);
  }

  return {
    valorCobrado,
    regra: regraNome,
    detalhamento: {
      injetadaOucTeValor: bill.injetadaOucTeValor,
      injetadaOucTusdValor: bill.injetadaOucTusdValor,
      energiaCompensadaValor,
      geracaoPropriaValor,
      energiaCompensadaLiquida,
      ajusteSaldoValor,
      descontoContrato,
      parcelaEnergia,
      bandeiraCreditoValor,
      descontoContratoBandeira: descontoBandeira,
      parcelaBandeira,
      consumoInstantaneoKwh: bill.consumoInstantaneoKwh ?? null,
      consumoInstantaneoValor,
      parcelaInstantaneo,
      valorTotalRGE,
      devolPagamentoIndevidoValor,
    },
    problemas,
  };
}

function notImplementedResult(regra: string | null, msg: string): CalcResultado {
  return {
    valorCobrado: null,
    regra,
    detalhamento: {
      injetadaOucTeValor: null,
      injetadaOucTusdValor: null,
      energiaCompensadaValor: null,
      geracaoPropriaValor: null,
      energiaCompensadaLiquida: null,
      ajusteSaldoValor: null,
      descontoContrato: null,
      parcelaEnergia: null,
      bandeiraCreditoValor: null,
      descontoContratoBandeira: null,
      parcelaBandeira: null,
      consumoInstantaneoKwh: null,
      consumoInstantaneoValor: null,
      parcelaInstantaneo: null,
      valorTotalRGE: null,
      devolPagamentoIndevidoValor: null,
    },
    problemas: [msg],
  };
}

/**
 * Multiplicador de EXIBIÇÃO por regra.
 *
 * Não altera em nada o que o cliente paga (`valorCobranca`). Só define o valor
 * "como se a conta fosse sem o desconto" mostrado no demonstrativo:
 *
 *     custoTotalSemDesconto = valorCobranca × multiplicador
 *     economia              = custoTotalSemDesconto − valorCobranca
 *
 * Regras ausentes deste mapa mantêm o cálculo somatório (fatura RGE + créditos).
 */
export const MULTIPLICADOR_SEM_DESCONTO: Record<string, number> = {
  FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI: 1.25,
};

export interface CustoSemDesconto {
  custoSemDesconto: number;
  economia: number;
  /** true = veio do multiplicador da regra; false = somatório padrão */
  viaMultiplicador: boolean;
  multiplicador: number | null;
}

/**
 * Resolve o par (custo sem desconto, economia) exibido no demonstrativo.
 *
 * @param custoSomatorio  cálculo padrão (valorTotalRGE + valorCompensado)
 * @param economiaPadrao  economia padrão (ConsumerUnitBilling.valorEconomia)
 */
export function resolverCustoSemDesconto(
  regraRemuneracao: string | null,
  valorCobranca: number,
  custoSomatorio: number,
  economiaPadrao: number,
): CustoSemDesconto {
  const mult = regraRemuneracao ? MULTIPLICADOR_SEM_DESCONTO[regraRemuneracao] : undefined;
  if (mult == null) {
    return {
      custoSemDesconto: custoSomatorio,
      economia: economiaPadrao,
      viaMultiplicador: false,
      multiplicador: null,
    };
  }
  const custoSemDesconto = valorCobranca * mult;
  return {
    custoSemDesconto,
    economia: custoSemDesconto - valorCobranca,
    viaMultiplicador: true,
    multiplicador: mult,
  };
}

export function calcularValorCobrado(
  bill: BillInput,
  unit: UnitInput,
): CalcResultado {
  switch (unit.regraRemuneracao) {
    case "FAT_UNICA_COMPENSADA_BANDEIRAS":
      return calcularPercentualSobreCompensadoBase(
        bill,
        unit,
        /* somarValorTotal */ true,
        "FAT_UNICA_COMPENSADA_BANDEIRAS",
      );
    // Variante DIMARZARI — a COBRANÇA é idêntica à FAT_UNICA. O multiplicador
    // do contrato não entra aqui: ele só infla o "sem desconto" exibido no
    // demonstrativo (ver resolverCustoSemDesconto).
    case "FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI": {
      const base = calcularPercentualSobreCompensadoBase(
        bill,
        unit,
        /* somarValorTotal */ true,
        "FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI",
      );
      const mult = MULTIPLICADOR_SEM_DESCONTO["FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI"];
      return {
        ...base,
        // valorCobrado (o que o cliente paga) NÃO muda.
        valorCobradoDimarzari: base.valorCobrado != null ? base.valorCobrado * mult : null,
      };
    }
    case "PERCENTUAL_SOBRE_COMPENSADO":
      return calcularPercentualSobreCompensadoBase(
        bill,
        unit,
        /* somarValorTotal */ false,
        "PERCENTUAL_SOBRE_COMPENSADO",
      );
    // Cliente paga a RGE direto (sem repasse do valorTotal) + instantâneo sempre.
    case "DESC_COMPENSADA_INSTANTEO":
      return calcularPercentualSobreCompensadoBase(
        bill,
        unit,
        /* somarValorTotal */ false,
        "DESC_COMPENSADA_INSTANTEO",
      );
    // Mesma conta da anterior, mas a gestora paga a RGE e a repassa na cobrança.
    case "FAT_UNICA_COMPENSADA_INSTANTEO":
      return calcularPercentualSobreCompensadoBase(
        bill,
        unit,
        /* somarValorTotal */ true,
        "FAT_UNICA_COMPENSADA_INSTANTEO",
      );
    case "DESC_FATURA_COMPENSADA_DOMMO":
      return notImplementedResult(
        unit.regraRemuneracao,
        `Regra "${unit.regraRemuneracao}" ainda não implementada`,
      );
    default:
      // Duas situações MUITO diferentes caíam na mesma mensagem, e a mensagem
      // falava da situação errada: UC com regra gravada numa grafia que o
      // sistema não conhece — `DESC_COMPENSADA_BANDEIRAS` (nome antigo da
      // FAT_UNICA) e `FATURA_UNICA_DOMMO` (órfã, sem par no código) — era
      // relatada como "sem regra selecionada". Quem lesse ia procurar campo
      // vazio e encontrar campo preenchido, e desistir. Foram 5 UCs ativas,
      // 66 competências e 21 meses sem cobrança calculada até isso aparecer,
      // em 02/09/2026.
      return notImplementedResult(
        unit.regraRemuneracao ?? null,
        unit.regraRemuneracao
          ? `Regra "${unit.regraRemuneracao}" não é reconhecida pelo sistema — ` +
            "grafia antiga ou digitada fora da lista. A cobrança NÃO é calculada."
          : "UC sem regra de remuneração selecionada",
      );
  }
}
