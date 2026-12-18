import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { calcularValorCobrado } from "@/lib/billing-calculator";
import { SEM_UC_BRASIL_SOLAR } from "@/lib/uc-origem";
import { formatInstantBR } from "@/lib/date-only";

export type FechamentoStatus = "pronta" | "pendente" | "erro" | "paga";

export interface FechamentoMensalRow {
  ucId: string;
  // ID do dono da credencial quando há sync disponível: ConsumerUnit quando
  // `origem = "cliente"`, Plant quando `origem = "usina"` (rotas diferentes).
  syncableId: string | null;
  codigoUc: string;
  nome: string;
  proprietario: string;
  origem: "cliente" | "usina";
  distribuidora: string | null;
  active: boolean;

  temBill: boolean;
  temPdf: boolean;
  valorTotal: number | null;
  vencimento: string | null;
  contaPaga: boolean;
  pdfUrl: string | null;

  // Valor calculado pela regra de remuneração da UC (FAT_UNICA_COMPENSADA_BANDEIRAS etc.)
  valorCobrado: number | null;
  regraRemuneracao: string | null;
  cobrancaProblemas: string[];

  status: FechamentoStatus;
  problemas: string[];
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const now = new Date();
  const ano = Number(searchParams.get("ano")) || now.getFullYear();
  const mes = Number(searchParams.get("mes")) || now.getMonth() + 1;

  const [ucs, plants, bills] = await Promise.all([
    prisma.consumerUnit.findMany({
      // Fechamento é da Gestora de Energia (Associação): UCs do módulo
      // Brasil Solar não entram no fechamento do fluxo do investidor.
      where: { ...SEM_UC_BRASIL_SOLAR },
      include: {
        consumer: { select: { id: true, name: true } },
        plant: { select: { id: true, name: true } },
        cpflCredential: {
          select: {
            id: true,
            active: true,
            statusSync: true,
            erroSync: true,
            ultimaSync: true,
            ultimaTentativaSync: true,
          },
        },
      },
      orderBy: [{ active: "desc" }, { nome: "asc" }],
    }),
    prisma.plant.findMany({
      // Gestora — só plantas marcadas como "Usina de Investidor"
      where: { usinaDeInvestidor: true },
      include: {
        investors: {
          include: { investor: { include: { user: { select: { name: true } } } } },
        },
        cpflCredential: {
          select: {
            id: true,
            active: true,
            statusSync: true,
            erroSync: true,
            ultimaSync: true,
            ultimaTentativaSync: true,
          },
        },
      },
      orderBy: [{ active: "desc" }, { name: "asc" }],
    }),
    prisma.consumerBill.findMany({
      where: { anoReferencia: ano, mesReferencia: mes },
      select: {
        id: true,
        consumerUnitId: true,
        plantId: true,
        instalacao: true,
        pdfUrl: true,
        valorTotal: true,
        vencimento: true,
        contaPaga: true,
        injetadaOucTeValor: true,
        injetadaOucTusdValor: true,
        injetadaOucTeKwh: true,
        injetadaOucTusdKwh: true,
        energiaCompensada: true,
        energiaInjetada: true,
        bandeiraAmarelaCreditoValor: true,
        bandeiraVermelhaCreditoValor: true,
        bandeiraVermelha2CreditoValor: true,
        ajusteSaldoCredito: true,
        devolPagamentoIndevido: true,
        // Instantâneo + preço do kWh — usados pela DESC_COMPENSADA_INSTANTEO.
        consumoInstantaneoKwh: true,
        energiaInjetadaPropriaTeValor: true,
        energiaInjetadaPropriaTusdValor: true,
        tarifaTE: true,
        tarifaTUSD: true,
        tarifaTeComTributos: true,
        tarifaTusdComTributos: true,
        consumoTeForaPontaKwh: true,
        consumoTeForaPontaValor: true,
        consumoTusdForaPontaKwh: true,
        consumoTusdForaPontaValor: true,
        tarifaTeForaPonta: true,
        tarifaTusdForaPonta: true,
        consumerUnit: { select: { codigoUc: true } },
      },
    }),
  ]);

  const ucBillIndex = new Map<string, typeof bills[number]>();
  // Bill é "da usina" somente quando:
  //   - não está vinculada a nenhuma ConsumerUnit (consumerUnitId null), OU
  //   - a ConsumerUnit vinculada tem codigoUc igual ao identificador da usina
  //     (numeroUsina / unidadeConsumidora).
  // O mero fato de a UC fazer rateio com a usina (ConsumerUnit.plantId) NÃO
  // significa que a bill dessa UC de cliente representa a fatura da usina.
  const usinaBillIndex = new Map<string, typeof bills[number]>();
  const plantIdentifiers = new Map<string, Set<string>>();
  for (const p of plants) {
    const ids = new Set<string>();
    if (p.unidadeConsumidora) ids.add(p.unidadeConsumidora);
    if (p.numeroUsina) ids.add(p.numeroUsina);
    if (p.codigoCliente) ids.add(p.codigoCliente);
    plantIdentifiers.set(p.id, ids);
  }
  for (const b of bills) {
    if (b.consumerUnitId) ucBillIndex.set(b.consumerUnitId, b);
    if (!b.plantId) continue;
    const ids = plantIdentifiers.get(b.plantId);
    const ehDaUsina =
      b.consumerUnitId == null ||
      (!!b.consumerUnit?.codigoUc && !!ids && ids.has(b.consumerUnit.codigoUc));
    if (ehDaUsina && !usinaBillIndex.has(b.plantId)) {
      usinaBillIndex.set(b.plantId, b);
    }
  }

  function rowFromBill(
    base: Omit<
      FechamentoMensalRow,
      | "temBill" | "temPdf" | "valorTotal" | "vencimento" | "contaPaga" | "pdfUrl"
      | "status" | "problemas"
      | "valorCobrado" | "regraRemuneracao" | "cobrancaProblemas"
    >,
    bill: typeof bills[number] | undefined,
    credInfo?: {
      active: boolean;
      statusSync: string | null;
      erroSync: string | null;
      ultimaSync: Date | null;
      ultimaTentativaSync: Date | null;
    } | null,
    unitForCalc?: {
      regraRemuneracao: string | null;
      percentCompensado: number | null;
      percentBandeira: number | null;
      percentInstantaneo?: number | null;
    } | null,
  ): FechamentoMensalRow {
    const calc = bill && unitForCalc
      ? calcularValorCobrado(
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
            // Sem isto a tela mostraria um valorCobrado menor que o cobrado de
            // fato pelo billing-populate — a devolução volta pro repasse.
            devolPagamentoIndevido: bill.devolPagamentoIndevido,
            consumoInstantaneoKwh: bill.consumoInstantaneoKwh,
            energiaInjetadaPropriaTeValor: bill.energiaInjetadaPropriaTeValor,
            energiaInjetadaPropriaTusdValor: bill.energiaInjetadaPropriaTusdValor,
            tarifaTE: bill.tarifaTE,
            tarifaTUSD: bill.tarifaTUSD,
            tarifaTeComTributos: bill.tarifaTeComTributos,
            tarifaTusdComTributos: bill.tarifaTusdComTributos,
            consumoTeForaPontaKwh: bill.consumoTeForaPontaKwh,
            consumoTeForaPontaValor: bill.consumoTeForaPontaValor,
            consumoTusdForaPontaKwh: bill.consumoTusdForaPontaKwh,
            consumoTusdForaPontaValor: bill.consumoTusdForaPontaValor,
            tarifaTeForaPonta: bill.tarifaTeForaPonta,
            tarifaTusdForaPonta: bill.tarifaTusdForaPonta,
          },
          unitForCalc,
        )
      : null;

    if (!bill) {
      const problemas: string[] = [];
      if (!credInfo) {
        problemas.push("Sem credencial cadastrada — cobrar concessionária manualmente");
      } else if (!credInfo.active) {
        problemas.push("Credencial desativada");
      } else if (credInfo.erroSync) {
        // A data do erro é a da TENTATIVA, não a do último sucesso: mostrar
        // `ultimaSync` aqui fazia uma falha de 27/07 aparecer como "29/05".
        const tentativa = credInfo.ultimaTentativaSync ?? credInfo.ultimaSync;
        const quando = tentativa ? ` (${formatInstantBR(tentativa)})` : "";
        const ultimoOk =
          credInfo.ultimaSync && credInfo.ultimaTentativaSync &&
          credInfo.ultimaSync.getTime() < credInfo.ultimaTentativaSync.getTime()
            ? ` — último sync OK em ${formatInstantBR(credInfo.ultimaSync)}`
            : "";
        problemas.push(`Erro no sync${quando}: ${credInfo.erroSync}${ultimoOk}`);
      } else if (!credInfo.ultimaSync) {
        problemas.push("Credencial cadastrada mas nunca sincronizada");
      } else if (credInfo.statusSync === "SUCCESS") {
        problemas.push(
          `Sync OK em ${formatInstantBR(credInfo.ultimaSync)} — fatura deste mês ainda não emitida pela concessionária`,
        );
      } else {
        problemas.push("Fatura não sincronizada — cobrar concessionária");
      }
      return {
        ...base,
        temBill: false,
        temPdf: false,
        valorTotal: null,
        vencimento: null,
        contaPaga: false,
        pdfUrl: null,
        valorCobrado: null,
        regraRemuneracao: unitForCalc?.regraRemuneracao ?? null,
        cobrancaProblemas: [],
        status: "pendente",
        problemas,
      };
    }
    const problemas: string[] = [];
    if (!bill.pdfUrl) problemas.push("Sem PDF da fatura");
    if (bill.valorTotal == null) problemas.push("Sem valor total");
    if (!bill.vencimento) problemas.push("Sem vencimento");

    const status: FechamentoStatus = bill.contaPaga
      ? "paga"
      : problemas.length > 0
      ? "erro"
      : "pronta";

    return {
      ...base,
      temBill: true,
      temPdf: !!bill.pdfUrl,
      valorTotal: bill.valorTotal ?? null,
      vencimento: bill.vencimento?.toISOString() ?? null,
      contaPaga: bill.contaPaga,
      pdfUrl: bill.pdfUrl ?? null,
      valorCobrado: calc?.valorCobrado ?? null,
      regraRemuneracao: calc?.regra ?? unitForCalc?.regraRemuneracao ?? null,
      cobrancaProblemas: calc?.problemas ?? [],
      status,
      problemas,
    };
  }

  const rowsClientes: FechamentoMensalRow[] = ucs.map((uc) =>
    rowFromBill(
      {
        ucId: `uc:${uc.id}`,
        syncableId: uc.cpflCredential ? uc.id : null,
        codigoUc: uc.codigoUc,
        nome: uc.nome,
        proprietario: uc.consumer?.name ?? uc.plant?.name ?? "-",
        origem: "cliente",
        distribuidora: uc.distribuidora,
        active: uc.active,
      },
      ucBillIndex.get(uc.id),
      uc.cpflCredential
        ? {
            active: uc.cpflCredential.active,
            statusSync: uc.cpflCredential.statusSync,
            erroSync: uc.cpflCredential.erroSync,
            ultimaSync: uc.cpflCredential.ultimaSync,
            ultimaTentativaSync: uc.cpflCredential.ultimaTentativaSync,
          }
        : null,
      {
        regraRemuneracao: uc.regraRemuneracao,
        percentCompensado: uc.percentCompensado,
        percentBandeira: uc.percentBandeira,
        percentInstantaneo: uc.percentInstantaneo,
      },
    ),
  );

  const rowsUsinas: FechamentoMensalRow[] = plants.map((p) =>
    rowFromBill(
      {
        ucId: `plant:${p.id}`,
        // A usina tem credencial própria (CpflCredential.plantId) e sync
        // próprio (/api/plants/[id]/bills/sync). Devolver null aqui escondia o
        // botão de sync de TODA linha de usina — e o lote também as pulava,
        // então nenhuma fatura de usina entrava sozinha.
        syncableId: p.cpflCredential ? p.id : null,
        codigoUc: p.unidadeConsumidora ?? p.numeroUsina ?? "-",
        nome: p.name,
        proprietario: p.investors[0]?.investor?.user?.name ?? "Sem investidor",
        origem: "usina",
        distribuidora: p.distribuidora ?? p.concessionaria ?? null,
        active: p.active,
      },
      usinaBillIndex.get(p.id),
      p.cpflCredential
        ? {
            active: p.cpflCredential.active,
            statusSync: p.cpflCredential.statusSync,
            erroSync: p.cpflCredential.erroSync,
            ultimaSync: p.cpflCredential.ultimaSync,
            ultimaTentativaSync: p.cpflCredential.ultimaTentativaSync,
          }
        : null,
      null,
    )
  );

  return NextResponse.json({ ano, mes, rows: [...rowsClientes, ...rowsUsinas] });
}
