/**
 * Preenche automaticamente ConsumerUnitBilling a partir de ConsumerBill
 * (após sync Infosimples ou upload manual).
 *
 * Regras:
 *  - Se o ConsumerUnitBilling já tem asaasChargeId, NÃO mexe (cobrança já emitida).
 *  - Caso contrário, recalcula e sobrescreve os campos valorFatura, valorCompensado,
 *    valorEconomia, valorCobranca, dataVencimento.
 *  - status fica PENDENTE (só muda quando for enviado ao Asaas).
 *  - Nunca toca em observacoes, notificarEmail, notificarWhatsapp, faturaUrl.
 */

import { SELECT_TERMOS, termosDoMes } from "@/lib/regra-periodo";
import { prisma } from "@/lib/prisma";
import { calcularValorCobrado, regraCobraInstantaneo } from "@/lib/billing-calculator";
import {
  deriveConsumoInstantaneo,
  syncGeracaoInversorForBill,
} from "@/lib/geracao-inversor";

export interface PopulateResult {
  billingId: string | null;
  skipped: boolean;
  skipReason?: string;
  valorFatura: number | null;
  valorCompensado: number | null;
  valorCobranca: number | null;
  /** Só exibição (regra DIMARZARI): valorCobranca × 1,25. null nas demais. */
  valorCobrancaDimarzari?: number | null;
  valorEconomia: number | null;
  dataVencimento: Date | null;
  problemas: string[];
}

/**
 * Calcula data de vencimento da cobrança com base nas regras da UC.
 *
 * - DIA_FIXO_MES / DIA_FIXO (nome legado, mesmo significado): dia
 *   `valorVencimento` do mês SEGUINTE ao de referência da bill. Dia maior que
 *   o mês (30 em fevereiro) vira o último dia do mês.
 * - BASE_VENCIMENTO (legado): `bill.vencimento` + `valorVencimento` dias —
 *   −2 = dois dias ANTES do vencimento da RGE (confirmado pelo Paulo, 06/12/26).
 * - TRES_DIAS_ANTES_VENC: `bill.vencimento` − 3 dias.
 * - MESMA_DATA_CONCESSIONARIA: `bill.vencimento` — a cobrança vence no mesmo
 *   dia do boleto da distribuidora.
 *
 * Legados sem significado confirmado (DIA_FIXO_VENCIMENTO, DIA_FIXO_60,
 * BASE_LEITURA) devolvem null: a data é digitada na janela de emissão.
 */
export function computarVencimento(
  regra: string | null,
  valor: number | null,
  anoRef: number,
  mesRef: number,
  billVencimento: Date | null,
): Date | null {
  if (regra === "DIA_FIXO_MES" || regra === "DIA_FIXO") {
    if (valor == null || !Number.isInteger(valor) || valor < 1 || valor > 31) return null;
    // mês seguinte ao de referência
    const ano = mesRef === 12 ? anoRef + 1 : anoRef;
    const mes = mesRef === 12 ? 1 : mesRef + 1;
    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    return new Date(Date.UTC(ano, mes - 1, Math.min(valor, ultimoDia)));
  }
  if (regra === "BASE_VENCIMENTO") {
    if (!billVencimento || valor == null || !Number.isInteger(valor)) return null;
    const d = new Date(billVencimento);
    d.setUTCDate(d.getUTCDate() + valor);
    return d;
  }
  if (regra === "TRES_DIAS_ANTES_VENC") {
    if (!billVencimento) return null;
    const d = new Date(billVencimento);
    d.setDate(d.getDate() - 3);
    return d;
  }
  if (regra === "MESMA_DATA_CONCESSIONARIA") {
    return billVencimento ? new Date(billVencimento) : null;
  }
  return null;
}

export interface PopulateOptions {
  /**
   * false = só CALCULA, não grava nada (nem a cobrança, nem o instantâneo na
   * fatura). Usado pela trava de valor desatualizado na emissão.
   */
  gravar?: boolean;
  /**
   * false = não consulta a API do inversor; usa a geração/instantâneo já
   * gravados na fatura. Padrão true.
   */
  sincronizarGeracao?: boolean;
}

export async function populateBillingFromBill(
  billId: string,
  opts: PopulateOptions = {},
): Promise<PopulateResult> {
  const gravar = opts.gravar !== false;
  const sincronizarGeracao = opts.sincronizarGeracao !== false && gravar;
  const bill = await prisma.consumerBill.findUnique({
    where: { id: billId },
    select: {
      id: true,
      consumerUnitId: true,
      anoReferencia: true,
      mesReferencia: true,
      valorTotal: true,
      vencimento: true,
      injetadaOucTeValor: true,
      injetadaOucTusdValor: true,
      injetadaOucTeKwh: true,
      injetadaOucTusdKwh: true,
      energiaCompensada: true,
      energiaInjetada: true,
      bandeiraValor: true,
      bandeiraAmarelaCreditoValor: true,
      bandeiraVermelhaCreditoValor: true,
      bandeiraVermelha2CreditoValor: true,
      ajusteSaldoCredito: true,
      devolPagamentoIndevido: true,
      consumoInstantaneoKwh: true,
      geracaoInversorKwh: true,
      geracaoInversorOrigem: true,
      energiaInjetadaMedidorKwh: true,
      tarifaTE: true,
      tarifaTUSD: true,
      tarifaTeComTributos: true,
      tarifaTusdComTributos: true,
      // Grupo A — posto FORA PONTA: de onde sai o preco do kWh que o solar
      // evita (ver lib/preco-kwh.ts). Ausentes em fatura Grupo B.
      consumoTeForaPontaKwh: true,
      consumoTeForaPontaValor: true,
      consumoTusdForaPontaKwh: true,
      consumoTusdForaPontaValor: true,
      tarifaTeForaPonta: true,
      tarifaTusdForaPonta: true,
      energiaInjetadaPropriaTeValor: true,
      energiaInjetadaPropriaTusdValor: true,
      consumerUnit: {
        select: {
          id: true,
          codigoUc: true,
          plantId: true,
          ...SELECT_TERMOS,
          regraVencimento: true,
          valorVencimento: true,
          plant: {
            select: {
              numeroUsina: true,
              unidadeConsumidora: true,
              codigoCliente: true,
              regraInstalacao: true,
            },
          },
        },
      },
    },
  });

  if (!bill || !bill.consumerUnitId || !bill.consumerUnit) {
    return {
      billingId: null,
      skipped: true,
      skipReason: "Bill sem ConsumerUnit vinculada",
      valorFatura: null,
      valorCompensado: null,
      valorCobranca: null,
      valorEconomia: null,
      dataVencimento: null,
      problemas: [],
    };
  }

  // Regra e percentuais do MÊS da fatura, não os de hoje (lib/regra-periodo.ts).
  const uc = {
    ...bill.consumerUnit,
    ...termosDoMes(bill.consumerUnit, bill.anoReferencia, bill.mesReferencia),
  };

  // Detecta se é UC geradora com regra DESCONTADO — nesse caso o cálculo
  // da cobrança inclui o consumo instantâneo (energia gerada e consumida
  // na hora, não compensada na fatura).
  const codigosGeradora = new Set(
    [
      uc.plant?.numeroUsina,
      uc.plant?.unidadeConsumidora,
      uc.plant?.codigoCliente,
    ].filter(Boolean) as string[],
  );
  const isGeradoraDescontado =
    !!uc.codigoUc &&
    codigosGeradora.has(uc.codigoUc) &&
    uc.plant?.regraInstalacao === "USINA_CONSUMO_DESCONTADO";
  // Regra da UC que cobra o instantâneo SEMPRE (DESC_COMPENSADA_INSTANTEO) —
  // precisa da mesma coleta de geração, independente da regra da usina.
  const cobraInstantaneo =
    isGeradoraDescontado || regraCobraInstantaneo(uc.regraRemuneracao);

  // Se UC geradora em DESCONTADO (ou regra que cobra instantâneo), tenta coletar geração do inversor
  // automaticamente (Fronius/Huawei/etc.) e deriva o consumo instantâneo.
  // Valor MANUAL tem precedência — não é sobrescrito.
  let geracaoInversorKwh = bill.geracaoInversorKwh;
  let consumoInstantaneoKwh = bill.consumoInstantaneoKwh;
  if (cobraInstantaneo) {
    if (sincronizarGeracao && bill.geracaoInversorOrigem !== "MANUAL") {
      const syncResult = await syncGeracaoInversorForBill(bill.id).catch(
        () => null,
      );
      if (syncResult?.geracaoInversorKwh != null) {
        geracaoInversorKwh = syncResult.geracaoInversorKwh;
      }
    }
    // Deriva o consumo instantâneo a partir da geração e da injeção no medidor.
    // Se qualquer dos dois falta, mantém o valor atual de consumoInstantaneoKwh
    // (pode ter sido preenchido manualmente direto nesse campo).
    const derivado = deriveConsumoInstantaneo(
      geracaoInversorKwh,
      bill.energiaInjetadaMedidorKwh,
    );
    if (derivado != null) {
      consumoInstantaneoKwh = derivado;
      if (gravar) await prisma.consumerBill.update({
        where: { id: bill.id },
        data: { consumoInstantaneoKwh: derivado },
      });
    }
  }

  const calc = calcularValorCobrado(
    {
      injetadaOucTeValor: bill.injetadaOucTeValor,
      injetadaOucTusdValor: bill.injetadaOucTusdValor,
      injetadaOucTeKwh: bill.injetadaOucTeKwh,
      injetadaOucTusdKwh: bill.injetadaOucTusdKwh,
      energiaCompensada: bill.energiaCompensada,
      energiaInjetada: bill.energiaInjetada,
      bandeiraAmarelaCreditoValor: bill.bandeiraAmarelaCreditoValor,
      bandeiraVermelhaCreditoValor: bill.bandeiraVermelhaCreditoValor,
      bandeiraVermelha2CreditoValor: bill.bandeiraVermelha2CreditoValor,
      ajusteSaldoCredito: bill.ajusteSaldoCredito,
      valorTotal: bill.valorTotal,
      devolPagamentoIndevido: bill.devolPagamentoIndevido,
      consumoInstantaneoKwh,
      tarifaTE: bill.tarifaTE,
      tarifaTUSD: bill.tarifaTUSD,
      tarifaTeComTributos: bill.tarifaTeComTributos,
      tarifaTusdComTributos: bill.tarifaTusdComTributos,
      // 🔑 Grupo A — posto FORA PONTA. Estes seis eram SELECIONADOS aqui e
      // nunca repassados: sem eles `temPostoForaPonta()` dá false, a fatura
      // Grupo A cai no ramo de posto único e o preço do kWh sai da tarifa de
      // PONTA (2,32 na GRÁFICA JACUI, contra 0,63 do fora ponta — 3,7×).
      // Era exatamente o erro que lib/preco-kwh.ts existe para evitar: o
      // módulo estava certo, o chamador é que não o alimentava.
      consumoTeForaPontaKwh: bill.consumoTeForaPontaKwh,
      consumoTeForaPontaValor: bill.consumoTeForaPontaValor,
      consumoTusdForaPontaKwh: bill.consumoTusdForaPontaKwh,
      consumoTusdForaPontaValor: bill.consumoTusdForaPontaValor,
      tarifaTeForaPonta: bill.tarifaTeForaPonta,
      tarifaTusdForaPonta: bill.tarifaTusdForaPonta,
      energiaInjetadaPropriaTeValor: bill.energiaInjetadaPropriaTeValor,
      energiaInjetadaPropriaTusdValor: bill.energiaInjetadaPropriaTusdValor,
    },
    {
      regraRemuneracao: uc.regraRemuneracao,
      percentCompensado: uc.percentCompensado,
      percentBandeira: uc.percentBandeira,
      percentInstantaneo: uc.percentInstantaneo,
      isGeradoraDescontado,
    },
  );

  // Total compensado pro cliente — soma de tudo que reduz a conta da RGE:
  //   - energia compensada (TE + TUSD)
  //   - ajuste de saldo de crédito
  //   - crédito de bandeira (amarela / vermelha 1 / vermelha 2)
  //   - consumo instantâneo (só UC geradora em DESCONTADO)
  const componentesCompensado = [
    calc.detalhamento.energiaCompensadaValor,
    calc.detalhamento.ajusteSaldoValor,
    calc.detalhamento.bandeiraCreditoValor,
    calc.detalhamento.consumoInstantaneoValor,
  ];
  const valorCompensado = componentesCompensado.some((v) => v != null)
    ? componentesCompensado.reduce<number>((acc, v) => acc + (v ?? 0), 0)
    : null;

  // Cobrança existente do mês — a data e o VALOR digitados pelo operador
  // prevalecem sobre o cálculo (dataVencimentoManual / valorCobrancaManual).
  const existing = await prisma.consumerUnitBilling.findUnique({
    where: {
      consumerUnitId_ano_mes: {
        consumerUnitId: bill.consumerUnitId,
        ano: bill.anoReferencia,
        mes: bill.mesReferencia,
      },
    },
    select: {
      id: true,
      asaasChargeId: true,
      dataVencimento: true,
      dataVencimentoManual: true,
      valorCobranca: true,
      valorCobrancaManual: true,
      installments: true,
      status: true,
    },
  });

  // O que é cobrado do cliente — o calculado pela regra, ou o digitado à mão.
  const valorCobranca =
    existing?.valorCobrancaManual && existing.valorCobranca != null
      ? existing.valorCobranca
      : calc.valorCobrado;
  // Só exibição (regra DIMARZARI): valorCobranca × 1,25. Não é persistido;
  // o demonstrativo recalcula pelo resolverCustoSemDesconto.
  const valorCobrancaDimarzari = calc.valorCobradoDimarzari ?? null;

  // Economia do cliente: o que deixou de pagar vs. cenário "sem solar".
  // - Em PERCENTUAL_SOBRE_COMPENSADO: cliente paga RGE direto + nosso %, então
  //   economia = compensado − nossa cobrança.
  // - Em FAT_UNICA: cobrança inclui valorTotal RGE, então economia =
  //   compensado − (cobrança − valorTotal RGE) = compensado + valorTotal − cobrança.
  //   Equivalente: economia = compensado − nossa parte (excluindo passthrough).
  //
  // A devolução de pagamento indevido sai da conta junto com o repasse: ela é
  // ressarcimento de caixa da empresa, não energia que o cliente deixou de
  // pagar. Sem descontá-la aqui, a economia do mês encolheria pelo valor da
  // devolução e o demonstrativo mostraria um desconto menor do que o real.
  const valorTotalRGE = calc.detalhamento.valorTotalRGE;
  const devolucao = calc.detalhamento.devolPagamentoIndevidoValor;
  const valorEconomia =
    valorCompensado != null && valorCobranca != null
      ? valorCompensado - (valorCobranca - (valorTotalRGE ?? 0) - (devolucao ?? 0))
      : null;

  const dataVencimentoPadrao = computarVencimento(
    uc.regraVencimento,
    uc.valorVencimento,
    bill.anoReferencia,
    bill.mesReferencia,
    bill.vencimento,
  );

  // Data digitada pelo operador prevalece sobre o padrão da regra da UC.
  const dataVencimento =
    existing?.dataVencimentoManual && existing.dataVencimento
      ? existing.dataVencimento
      : dataVencimentoPadrao;

  // Só cálculo (trava de valor desatualizado): devolve sem gravar nada.
  if (!gravar) {
    return {
      billingId: existing?.id ?? null,
      skipped: false,
      valorFatura: bill.valorTotal,
      valorCompensado,
      valorCobranca,
      valorCobrancaDimarzari,
      valorEconomia,
      dataVencimento,
      problemas: calc.problemas,
    };
  }

  // Parcelada/dividida deixa o `asaasChargeId` null: sem olhar `installments`, um
  // novo sync da fatura mudaria o valor de uma cobrança com boletos vivos.
  if (existing?.asaasChargeId || (existing?.installments && existing.status !== "CANCELADO")) {
    return {
      billingId: existing.id,
      skipped: true,
      skipReason: "Cobrança já enviada ao Asaas — valores preservados",
      valorFatura: bill.valorTotal,
      valorCompensado,
      valorCobranca,
      valorEconomia,
      dataVencimento,
      problemas: calc.problemas,
    };
  }

  const data = {
    valorFatura: bill.valorTotal,
    valorCompensado,
    valorCobranca,
    valorEconomia,
    dataVencimento,
    // Reset da validação do demonstrativo se os valores foram recalculados.
    // Quando a cobrança já foi emitida (asaasChargeId), o branch acima já saiu
    // com skipped — não chegamos aqui. Logo, é seguro zerar.
    demonstrativoValidadoEm: null,
    demonstrativoValidadoPor: null,
  };

  const billing = existing
    ? await prisma.consumerUnitBilling.update({
        where: { id: existing.id },
        data,
      })
    : await prisma.consumerUnitBilling.create({
        data: {
          consumerUnitId: bill.consumerUnitId,
          ano: bill.anoReferencia,
          mes: bill.mesReferencia,
          ...data,
        },
      });

  return {
    billingId: billing.id,
    skipped: false,
    valorFatura: bill.valorTotal,
    valorCompensado,
    valorCobranca,
    valorCobrancaDimarzari,
    valorEconomia,
    dataVencimento,
    problemas: calc.problemas,
  };
}
