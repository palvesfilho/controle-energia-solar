import { SELECT_TERMOS, termosDoMes } from "@/lib/regra-periodo";
import { prisma } from "@/lib/prisma";
import { parseInstallments } from "@/lib/billing-installments";
import { getCustomer, listPayments, type AsaasPaymentListItem } from "@/lib/asaas";
import { extratoDesde, grupoDaSaida, prepararInvestidores, saldoAntesDe } from "@/lib/fluxo-caixa-conta";
import {
  dateOnlyKey,
  dateOnlyUTC,
  dayInBrasil,
  diasNoMes,
  endOfDayInstant,
  previousBusinessDay,
  startOfDayInstant,
  toDateOnly,
  todayInBrasil,
} from "@/lib/date-only";

/**
 * Fluxo de Caixa da Associação — dia a dia de um mês.
 *
 * ESCOPO (decisão do Paulo, 17/12/2026): SÓ a conta da Associação no Asaas.
 * Outros bancos (C6, Pix direto, dinheiro) ficam de fora.
 *
 * REALIZADO — extrato da conta Asaas (ver `ladoAsaas`): o que entrou e saiu
 * de verdade, no dia do movimento, incluindo taxas. A linha de saldo parte do
 * saldo REAL da conta no 1º dia do mês, então bate com o Asaas.
 *
 * EM ABERTO / PREVISTO:
 *  - A_RECEBER → cobrança PENDING com vencimento ≥ hoje (no vencimento), ou
 *                cartão CONFIRMED ainda não creditado.
 *  - VENCIDO   → OVERDUE / vencimento < hoje. NÃO entra na linha de saldo:
 *                não tem data para cair.
 *  Se o Asaas não responder (ou ASAAS_ENV ≠ production), cai no banco
 *  (`entradasDoBanco` + pagamentos marcados no Gestor), começa do zero e avisa.
 *
 * SAÍDAS PREVISTAS (do Gestor; com o Asaas, o "pago" vem do extrato):
 *  - Conta de energia que a GESTORA paga (mesmo filtro da Agenda: fatura de
 *    usina com pagadorFaturaEnergia=GESTORA, ou UC origem PADRAO com
 *    pagadorFaturaEnergia=GESTORA).
 *      PAGO    → ConsumerBill.pagoEm.
 *      A_PAGAR → sem pagoEm, vencimento ≥ hoje, no dia do vencimento.
 *  - Repasse ao INVESTIDOR, no Plant.diaPagamentoInvestidor (antecipado p/
 *    sexta no fim de semana, igual à Agenda), referente ao mês ANTERIOR.
 *      PAGO    → InvestorPayable.pagoInvestidorEm (valorRealPago ?? valorLiquido).
 *      A_PAGAR → payables do mês de referência ainda não pagos, menos a gestão
 *                fixa do contrato (InvestorPlant.gestaoFixaContrato) — é o
 *                mesmo "valorAPagar" que o fechamento do investidor calcula.
 *
 * ⚠️ Saída em aberto com data JÁ PASSADA não vai para o gráfico: em 11/12/2026
 * nenhum repasse a investidor e nenhuma conta RGE da gestora tinham pagamento
 * registrado no sistema (é feito fora dele). Projetar esse passado inteiro
 * como "a pagar" inventaria uma dívida de centenas de mil reais. Fica como
 * aviso com quantidade e valor — sinalizar, não silenciar.
 */

/**
 * A_EMITIR = cobrança calculada no sistema que AINDA NÃO foi emitida no Asaas,
 * posta na data de vencimento prevista. É só PROJEÇÃO: não entra no saldo
 * acumulado nem nos totais de entradas — tem linha própria (saldoProjetado).
 */
export type FluxoTipo = "RECEBIDO" | "A_RECEBER" | "VENCIDO" | "PAGO" | "A_PAGAR" | "A_EMITIR";
export type FluxoCategoria = "BOLETO" | "CONTA_ENERGIA" | "INVESTIDOR" | "TAXA" | "OUTRO";

/** Conta da Associação no Asaas (só quando as entradas vêm do Asaas). */
export interface FluxoConta {
  saldoAgora: number;
  /** null = mês que ainda não começou. */
  saldoInicioMes: number | null;
  consultadoEm: string;
}

export interface FluxoItem {
  data: string; // YYYY-MM-DD
  tipo: FluxoTipo;
  categoria: FluxoCategoria;
  descricao: string;
  valor: number;
  href: string | null;
  /** Cobrança criada direto no painel do Asaas, sem vínculo com fatura do sistema. */
  foraDoSistema?: boolean;
}

export interface FluxoDia {
  data: string;
  recebido: number;
  aReceber: number;
  vencido: number;
  pago: number;
  aPagar: number;
  aEmitir: number;
  saldoDia: number; // recebido + a receber − pago − a pagar (SEM vencido e SEM a emitir)
  saldoAcumulado: number;
  /** saldoAcumulado + cobranças ainda não emitidas, acumuladas até o dia. */
  saldoProjetado: number;
}

export interface FluxoCaixa {
  ano: number;
  mes: number;
  hoje: string;
  dias: FluxoDia[];
  itens: FluxoItem[];
  totais: {
    recebido: number;
    aReceber: number;
    vencido: number;
    pago: number;
    aPagar: number;
    aEmitir: number;
    entradas: number;
    saidas: number;
    /** Saldo da conta no 1º dia (0 quando não há extrato). */
    saldoInicial: number;
    /** Saldo no fim do mês: inicial + recebido + a receber − pago − a pagar. */
    saldo: number;
    /** saldo + a emitir. */
    saldoProjetado: number;
  };
  conta: FluxoConta | null;
  avisos: string[];
  /**
   * Saídas do mês com data JÁ PASSADA e sem pagamento registrado no sistema
   * (ficam fora do gráfico, ver o ⚠️ acima). Entram no "Previsto" do quadro
   * Previsto × Realizado — eram esperadas no mês.
   */
  saidasSemRegistro: { contasEnergia: number; investidores: number };
  fonteEntradas: "ASAAS" | "BANCO";
  asaasConsultadoEm: string | null;
  foraDoSistema: number;
}

const BOLETO_ABERTO_EXCLUI = ["CANCELADO", "PAGO"];
const PARCELA_MORTA = ["DELETED", "REFUNDED", "CANCELLED", "REFUND_REQUESTED"];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function brl(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function nomeBoleto(b: {
  ano: number;
  mes: number;
  consumerUnit: { nome: string | null; codigoUc: string | null } | null;
}): string {
  const nome = b.consumerUnit?.nome ?? b.consumerUnit?.codigoUc ?? "UC";
  return `${nome} · ${String(b.mes).padStart(2, "0")}/${b.ano}`;
}

// ============================================================
// ENTRADAS pelo Asaas
// ============================================================

const ASAAS_ABERTO = new Set(["PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS", "DUNNING_REQUESTED"]);
const FORMA_MANUAL = ["PIX_DIRETO", "DINHEIRO", "TRANSFERENCIA", "OUTRO"];
const CACHE_ASAAS_MS = 5 * 60_000;

// Cache em memória do processo: a listagem do mês leva alguns segundos e a
// tela é aberta várias vezes seguidas. 5 minutos é o atraso máximo aceito.
const cacheAsaas = new Map<string, { em: number; dados: AsaasPaymentListItem[] }>();
const nomesClientesAsaas = new Map<string, string>();

async function cobrancasAsaasDoMes(
  ano: number,
  mes: number,
  forcar: boolean,
): Promise<{ dados: AsaasPaymentListItem[]; em: number }> {
  const chave = `${ano}-${mes}`;
  const c = cacheAsaas.get(chave);
  if (!forcar && c && Date.now() - c.em < CACHE_ASAAS_MS) return c;
  const mm = String(mes).padStart(2, "0");
  const ini = `${ano}-${mm}-01`;
  const fim = `${ano}-${mm}-${String(diasNoMes(ano, mes)).padStart(2, "0")}`;
  const [porVencimento, porPagamento, confirmadas] = await Promise.all([
    listPayments({ "dueDate[ge]": ini, "dueDate[le]": fim }),
    listPayments({ "paymentDate[ge]": ini, "paymentDate[le]": fim }),
    // Cartão CONFIRMED ainda não tem paymentDate (crédito futuro).
    listPayments({ status: "CONFIRMED" }),
  ]);
  const porId = new Map<string, AsaasPaymentListItem>();
  for (const p of [...porVencimento, ...porPagamento, ...confirmadas]) {
    if (!p.deleted) porId.set(p.id, p);
  }
  const novo = { em: Date.now(), dados: [...porId.values()] };
  cacheAsaas.set(chave, novo);
  return novo;
}

async function nomesDosClientes(ids: string[]): Promise<void> {
  const faltam = [...new Set(ids)].filter((id) => id && !nomesClientesAsaas.has(id));
  for (let i = 0; i < faltam.length; i += 5) {
    await Promise.all(
      faltam.slice(i, i + 5).map(async (id) => {
        try {
          const c = await getCustomer(id);
          nomesClientesAsaas.set(id, c.name);
        } catch {
          /* sem nome: a linha mostra só a descrição */
        }
      }),
    );
  }
}

/**
 * Lado ASAAS do Fluxo: SÓ a conta da Associação (decisão do Paulo, 17/12/2026).
 *  - REALIZADO (entrou/saiu) → extrato da conta (/financialTransactions), no
 *    dia do movimento. Crédito com `paymentId` vira o boleto (nome da UC);
 *    saída vira conta de energia / repasse / taxa / outra (`grupoDaSaida`).
 *  - EM ABERTO → cobranças PENDING/OVERDUE (A_RECEBER/VENCIDO, no vencimento)
 *    e cartão CONFIRMED ainda não creditado (A_RECEBER, hoje ou no vencimento).
 *  - Baixa MANUAL no Gestor (Pix direto, dinheiro) NÃO entra: o dinheiro não
 *    passou pela conta. Vira aviso.
 */
async function ladoAsaas(
  ano: number,
  mes: number,
  hojeKey: string,
  noMes: (key: string) => boolean,
  iniInst: Date,
  fimInst: Date,
  forcar: boolean,
  avisos: string[],
): Promise<{ itens: FluxoItem[]; consultadoEm: string; foraDoSistema: number; conta: FluxoConta }> {
  const iniKey = dateOnlyKey(dateOnlyUTC(ano, mes, 1));
  const [{ dados, em }, ext] = await Promise.all([
    cobrancasAsaasDoMes(ano, mes, forcar),
    extratoDesde(iniKey, hojeKey, forcar),
  ]);
  const doMes = ext.tx.filter((t) => noMes(t.date));
  const ids = [...new Set([...dados.map((p) => p.id), ...doMes.map((t) => t.paymentId).filter((x): x is string => !!x)])];

  // Vínculo com o sistema: cobrança única (asaasChargeId) ou parcela.
  const [unicas, parceladas, investidores] = await Promise.all([
    prisma.consumerUnitBilling.findMany({
      where: { asaasChargeId: { in: ids } },
      select: { id: true, ano: true, mes: true, asaasChargeId: true, consumerUnit: { select: { nome: true, codigoUc: true } } },
    }),
    prisma.consumerUnitBilling.findMany({
      where: { installments: { not: null } },
      select: { id: true, ano: true, mes: true, installments: true, consumerUnit: { select: { nome: true, codigoUc: true } } },
    }),
    prisma.investor.findMany({ select: { user: { select: { name: true } } } }),
  ]);
  const vinculo = new Map<string, { desc: string; href: string }>();
  for (const b of unicas) {
    vinculo.set(b.asaasChargeId!, { desc: nomeBoleto(b), href: `/admin/faturamento/unidades-consumidoras?ano=${b.ano}&mes=${b.mes}` });
  }
  for (const b of parceladas) {
    const ps = parseInstallments(b.installments) ?? [];
    ps.forEach((p, i) => {
      if (p.asaasChargeId) {
        vinculo.set(p.asaasChargeId, {
          desc: `${nomeBoleto(b)} · parcela ${i + 1}/${ps.length}`,
          href: `/admin/faturamento/unidades-consumidoras?ano=${b.ano}&mes=${b.mes}`,
        });
      }
    });
  }

  await nomesDosClientes(dados.filter((p) => !vinculo.has(p.id)).map((p) => p.customer));
  const cobrancaPorId = new Map(dados.map((p) => [p.id, p]));
  const descCobranca = (id: string, reserva: string) => {
    const v = vinculo.get(id);
    if (v) return { desc: v.desc, href: v.href as string | null, fora: false };
    const p = cobrancaPorId.get(id);
    const desc = p ? [nomesClientesAsaas.get(p.customer), p.description?.trim()].filter(Boolean).join(" · ").slice(0, 140) : "";
    return { desc: desc || reserva, href: p?.invoiceUrl ?? null, fora: true };
  };

  const itens: FluxoItem[] = [];
  let foraDoSistema = 0;

  // ─── EM ABERTO (cobranças) ────────────────────────────────────────────
  for (const p of dados) {
    let key: string;
    let tipo: FluxoTipo;
    if (p.status === "CONFIRMED") {
      // Cartão aprovado, dinheiro ainda não caiu na conta.
      key = p.dueDate.slice(0, 10) > hojeKey ? p.dueDate.slice(0, 10) : hojeKey;
      tipo = "A_RECEBER";
    } else if (ASAAS_ABERTO.has(p.status)) {
      key = p.dueDate.slice(0, 10);
      tipo = key < hojeKey ? "VENCIDO" : "A_RECEBER";
    } else continue; // recebida (vem do extrato), estornada, cancelada…
    if (!noMes(key)) continue;
    const d = descCobranca(p.id, p.id);
    itens.push({ data: key, tipo, categoria: "BOLETO", descricao: d.desc, valor: p.value, href: d.href, foraDoSistema: d.fora });
    if (d.fora) foraDoSistema++;
  }

  // ─── REALIZADO (extrato) ──────────────────────────────────────────────
  const nomesInv = prepararInvestidores(investidores.map((i) => i.user?.name ?? ""));
  const taxasDia = new Map<string, { valor: number; n: number }>();
  for (const t of doMes) {
    if (t.value > 0) {
      const d = t.paymentId ? descCobranca(t.paymentId, t.description ?? "Crédito") : null;
      itens.push({
        data: t.date,
        tipo: "RECEBIDO",
        categoria: d ? "BOLETO" : "OUTRO",
        descricao: d?.desc ?? t.description ?? "Crédito na conta",
        valor: t.value,
        href: d?.href ?? null,
        foraDoSistema: d?.fora,
      });
      if (d?.fora) foraDoSistema++;
      continue;
    }
    if (t.value === 0) continue;
    const g = grupoDaSaida(t, nomesInv);
    if (g.grupo === "TAXA") {
      const cur = taxasDia.get(t.date) ?? { valor: 0, n: 0 };
      cur.valor += -t.value;
      cur.n += 1;
      taxasDia.set(t.date, cur);
      continue;
    }
    const desc =
      g.grupo === "CONTA_ENERGIA"
        ? `Conta de energia · ${t.description ?? "pagamento"}`
        : g.grupo === "INVESTIDOR"
          ? `Repasse · ${g.investidor} · ${t.description ?? ""}`
          : (t.description ?? t.type);
    itens.push({
      data: t.date,
      tipo: "PAGO",
      categoria: g.grupo,
      descricao: desc.slice(0, 160),
      valor: -t.value,
      href: g.grupo === "CONTA_ENERGIA" ? "/admin/faturas-energia" : g.grupo === "INVESTIDOR" ? "/admin/faturamento/fechamentos-investidor" : null,
    });
  }
  for (const [data, tx] of taxasDia) {
    itens.push({ data, tipo: "PAGO", categoria: "TAXA", descricao: `Taxas do Asaas (${tx.n})`, valor: tx.valor, href: null });
  }

  // Baixa manual no Gestor: dinheiro que NÃO passou pela conta Asaas.
  const manuais = await prisma.consumerUnitBilling.findMany({
    where: { pagoEm: { gte: iniInst, lte: fimInst }, installments: null, formaPagamento: { in: FORMA_MANUAL } },
    select: { valorCobranca: true, pagoEm: true },
  });
  const manuaisMes = manuais.filter((b) => noMes(dateOnlyKey(dayInBrasil(b.pagoEm!))) && (b.valorCobranca ?? 0) > 0);
  if (manuaisMes.length > 0) {
    avisos.push(
      `${manuaisMes.length} cobrança(s) com baixa manual no Gestor neste mês (Pix direto, dinheiro…: ${brl(manuaisMes.reduce((a, b) => a + (b.valorCobranca ?? 0), 0))}) — não passaram pela conta Asaas, ficam fora.`,
    );
  }

  const mesFuturo = iniKey > hojeKey;
  return {
    itens,
    consultadoEm: new Date(Math.min(em, ext.em)).toISOString(),
    foraDoSistema,
    conta: {
      saldoAgora: round2(ext.saldoAgora),
      saldoInicioMes: mesFuturo ? null : saldoAntesDe(ext, iniKey),
      consultadoEm: new Date(ext.em).toISOString(),
    },
  };
}

// ============================================================
// ENTRADAS pelo banco (reserva quando o Asaas não responde)
// ============================================================

async function entradasDoBanco(
  iniInst: Date,
  fimInst: Date,
  hojeKey: string,
  noMes: (key: string) => boolean,
  avisos: string[],
): Promise<FluxoItem[]> {
  const itens: FluxoItem[] = [];
  const boletos = await prisma.consumerUnitBilling.findMany({
    where: {
      OR: [
        { pagoEm: { gte: iniInst, lte: fimInst } },
        {
          asaasChargeId: { not: null },
          pagoEm: null,
          status: { notIn: BOLETO_ABERTO_EXCLUI },
          dataVencimento: { gte: iniInst, lte: fimInst },
        },
        { installments: { not: null }, status: { not: "CANCELADO" } },
      ],
    },
    select: {
      id: true,
      ano: true,
      mes: true,
      status: true,
      valorCobranca: true,
      dataVencimento: true,
      pagoEm: true,
      asaasChargeId: true,
      installments: true,
      consumerUnit: { select: { nome: true, codigoUc: true } },
    },
  });

  for (const b of boletos) {
    const href = `/admin/faturamento/unidades-consumidoras?ano=${b.ano}&mes=${b.mes}`;
    const parcelas = parseInstallments(b.installments);
    if (parcelas && parcelas.length > 0) {
      parcelas.forEach((p, i) => {
        if (p.asaasStatus && PARCELA_MORTA.includes(p.asaasStatus)) return;
        const desc = `${nomeBoleto(b)} · parcela ${i + 1}/${parcelas.length}`;
        if (p.pagoEm) {
          const key = dateOnlyKey(dayInBrasil(new Date(p.pagoEm)));
          if (noMes(key)) itens.push({ data: key, tipo: "RECEBIDO", categoria: "BOLETO", descricao: desc, valor: p.valor, href });
          return;
        }
        if (!p.asaasChargeId || !p.dueDate) return;
        const key = p.dueDate.slice(0, 10);
        if (!noMes(key)) return;
        itens.push({ data: key, tipo: key < hojeKey ? "VENCIDO" : "A_RECEBER", categoria: "BOLETO", descricao: desc, valor: p.valor, href });
      });
      continue;
    }

    const valor = b.valorCobranca ?? 0;
    if (valor <= 0) continue;
    if (b.pagoEm) {
      const key = dateOnlyKey(dayInBrasil(b.pagoEm));
      if (noMes(key)) itens.push({ data: key, tipo: "RECEBIDO", categoria: "BOLETO", descricao: nomeBoleto(b), valor, href });
      continue;
    }
    if (!b.asaasChargeId || BOLETO_ABERTO_EXCLUI.includes(b.status)) continue;
    const venc = toDateOnly(b.dataVencimento);
    if (!venc) continue;
    const key = dateOnlyKey(venc);
    if (!noMes(key)) continue;
    itens.push({ data: key, tipo: key < hojeKey ? "VENCIDO" : "A_RECEBER", categoria: "BOLETO", descricao: nomeBoleto(b), valor, href });
  }

  const semVencimento = await prisma.consumerUnitBilling.count({
    where: {
      asaasChargeId: { not: null },
      pagoEm: null,
      status: { notIn: BOLETO_ABERTO_EXCLUI },
      dataVencimento: null,
      installments: null,
    },
  });
  if (semVencimento > 0) {
    avisos.push(`${semVencimento} boleto(s) emitido(s) no Asaas sem data de vencimento no sistema — não aparecem no gráfico.`);
  }
  return itens;
}

export async function calcularFluxoCaixa(
  ano: number,
  mes: number,
  opts: { forcarAsaas?: boolean } = {},
): Promise<FluxoCaixa> {
  const hoje = todayInBrasil();
  const hojeKey = dateOnlyKey(hoje);
  const primeiro = dateOnlyUTC(ano, mes, 1);
  const ultimo = dateOnlyUTC(ano, mes, diasNoMes(ano, mes));
  // Instantes: pagoEm é instante real → janela com 1 dia de folga de cada
  // lado e filtro fino por dia em Brasília depois.
  const iniInst = startOfDayInstant(new Date(primeiro.getTime() - 86_400_000));
  const fimInst = endOfDayInstant(new Date(ultimo.getTime() + 86_400_000));
  const noMes = (key: string) => key >= dateOnlyKey(primeiro) && key <= dateOnlyKey(ultimo);

  const itens: FluxoItem[] = [];
  const avisos: string[] = [];

  // ─── ENTRADAS ─────────────────────────────────────────────────────────
  // Fonte principal: a API do Asaas (todas as cobranças, inclusive as criadas
  // direto no painel — em 11/12/2026 eram 76 de 135 fora do sistema). Se o
  // Asaas não responder (ou o ambiente não for produção), cai no banco e avisa.
  let fonteEntradas: "ASAAS" | "BANCO" = "BANCO";
  let asaasConsultadoEm: string | null = null;
  let foraDoSistema = 0;
  let conta: FluxoConta | null = null;
  try {
    if ((process.env.ASAAS_ENV || "sandbox").toLowerCase() !== "production") {
      throw new Error("ASAAS_ENV não é production");
    }
    const avisosAsaas: string[] = [];
    const r = await ladoAsaas(ano, mes, hojeKey, noMes, iniInst, fimInst, !!opts.forcarAsaas, avisosAsaas);
    itens.push(...r.itens);
    avisos.push(...avisosAsaas);
    conta = r.conta;
    asaasConsultadoEm = r.consultadoEm;
    fonteEntradas = "ASAAS";
    foraDoSistema = r.foraDoSistema;
  } catch (e) {
    console.error("[fluxo-caixa] Asaas indisponível, usando o banco:", e);
    avisos.push(
      `Não foi possível consultar o Asaas (${e instanceof Error ? e.message : String(e)}) — entradas vindas do banco do sistema, SEM as cobranças criadas direto no painel do Asaas; saídas pelo que foi marcado como pago no Gestor; saldo começa do zero.`,
    );
    itens.push(...(await entradasDoBanco(iniInst, fimInst, hojeKey, noMes, avisos)));
  }

  // ─── SAÍDAS: contas de energia pagas pela gestora ─────────────────────
  const contas = await prisma.consumerBill.findMany({
    where: {
      OR: [
        { pagoEm: { gte: iniInst, lte: fimInst } },
        { pagoEm: null, vencimento: { gte: iniInst, lte: fimInst } },
      ],
      AND: [
        {
          OR: [
            { plantId: { not: null }, plant: { pagadorFaturaEnergia: "GESTORA" } },
            {
              consumerUnit: {
                origem: "PADRAO",
                OR: [
                  { pagadorFaturaEnergia: "GESTORA" },
                  { regrasPeriodo: { some: { pagadorFaturaEnergia: "GESTORA" } } },
                ],
              },
            },
          ],
        },
      ],
    },
    select: {
      id: true,
      valorTotal: true,
      vencimento: true,
      pagoEm: true,
      mesReferencia: true,
      anoReferencia: true,
      plant: { select: { name: true, pagadorFaturaEnergia: true } },
      consumerUnit: { select: { nome: true, codigoUc: true, ...SELECT_TERMOS } },
    },
  });

  let contasVencidasSemPgto = 0;
  let contasVencidasSemPgtoValor = 0;
  for (const c of contas) {
    // Quem paga a RGE pode mudar por período (lib/regra-periodo.ts).
    if (
      c.plant?.pagadorFaturaEnergia !== "GESTORA" &&
      c.consumerUnit &&
      termosDoMes(c.consumerUnit, c.anoReferencia, c.mesReferencia).pagadorFaturaEnergia !== "GESTORA"
    ) {
      continue;
    }
    const valor = c.valorTotal ?? 0;
    if (valor <= 0) continue;
    const quem = c.plant ? `${c.plant.name} (usina)` : (c.consumerUnit?.nome ?? c.consumerUnit?.codigoUc ?? "UC");
    const desc = `Conta de energia · ${quem} · ${String(c.mesReferencia).padStart(2, "0")}/${c.anoReferencia}`;
    if (c.pagoEm) {
      const key = dateOnlyKey(dayInBrasil(c.pagoEm));
      // Com o Asaas, o pago vem do EXTRATO (pode ter saído de outro banco).
      if (noMes(key) && !conta) itens.push({ data: key, tipo: "PAGO", categoria: "CONTA_ENERGIA", descricao: desc, valor, href: "/admin/faturas-energia" });
      continue;
    }
    const venc = toDateOnly(c.vencimento);
    if (!venc) continue;
    const key = dateOnlyKey(venc);
    if (!noMes(key)) continue;
    if (key < hojeKey) {
      contasVencidasSemPgto += 1;
      contasVencidasSemPgtoValor += valor;
      continue;
    }
    itens.push({ data: key, tipo: "A_PAGAR", categoria: "CONTA_ENERGIA", descricao: desc, valor, href: "/admin/faturas-energia" });
  }
  if (contasVencidasSemPgto > 0) {
    avisos.push(
      `${contasVencidasSemPgto} conta(s) de energia da gestora venceram neste mês sem pagamento registrado no sistema (${brl(contasVencidasSemPgtoValor)}) — fora do gráfico.`,
    );
  }

  // ─── SAÍDAS: repasse aos investidores ─────────────────────────────────
  const pagos = await prisma.investorPayable.findMany({
    where: { pagoInvestidorEm: { gte: iniInst, lte: fimInst } },
    select: {
      valorLiquido: true,
      valorRealPago: true,
      pagoInvestidorEm: true,
      plant: { select: { name: true } },
      investor: { select: { user: { select: { name: true } } } },
    },
  });
  const pagosAgrup = new Map<string, FluxoItem>();
  for (const p of pagos) {
    const key = dateOnlyKey(dayInBrasil(p.pagoInvestidorEm!));
    if (!noMes(key)) continue;
    const desc = `Repasse · ${p.investor?.user?.name ?? "Investidor"} · ${p.plant?.name ?? "Usina"}`;
    const k = `${key}|${desc}`;
    const atual = pagosAgrup.get(k) ?? { data: key, tipo: "PAGO" as const, categoria: "INVESTIDOR" as const, descricao: desc, valor: 0, href: "/admin/faturamento/fechamentos-investidor" };
    atual.valor += p.valorRealPago ?? p.valorLiquido;
    pagosAgrup.set(k, atual);
  }
  if (!conta) itens.push(...pagosAgrup.values()); // com o Asaas, o pago vem do extrato

  // Projeção: data de pagamento deste mês, se ainda não passou.
  const usinas = await prisma.plant.findMany({
    where: { active: true },
    select: {
      id: true,
      name: true,
      diaPagamentoInvestidor: true,
      investors: { select: { investorId: true, gestaoFixaContrato: true } },
    },
  });
  const refMes = mes === 1 ? 12 : mes - 1;
  const refAno = mes === 1 ? ano - 1 : ano;
  const abertos = await prisma.investorPayable.findMany({
    where: {
      anoReferencia: refAno,
      mesReferencia: refMes,
      status: { notIn: ["PAGO", "EM_COBRANCA_JUDICIAL"] },
      plantId: { in: usinas.map((u) => u.id) },
    },
    select: {
      plantId: true,
      investorId: true,
      valorLiquido: true,
      investor: { select: { user: { select: { name: true } } } },
    },
  });
  let investidoresPassados = 0;
  let investidoresPassadosValor = 0;
  for (const u of usinas) {
    const dia = Math.min(Math.max(1, u.diaPagamentoInvestidor || 20), diasNoMes(ano, mes));
    const data = previousBusinessDay(dateOnlyUTC(ano, mes, dia));
    const key = dateOnlyKey(data);
    const daUsina = abertos.filter((a) => a.plantId === u.id);
    const porInvestidor = new Map<string, { nome: string; valor: number }>();
    for (const a of daUsina) {
      const cur = porInvestidor.get(a.investorId) ?? { nome: a.investor?.user?.name ?? "Investidor", valor: 0 };
      cur.valor += a.valorLiquido;
      porInvestidor.set(a.investorId, cur);
    }
    for (const [investorId, { nome, valor: bruto }] of porInvestidor) {
      const gestao = u.investors.find((i) => i.investorId === investorId)?.gestaoFixaContrato ?? 0;
      const valor = round2(bruto - gestao);
      if (valor <= 0) continue;
      if (key < hojeKey) {
        investidoresPassados += 1;
        investidoresPassadosValor += valor;
        continue;
      }
      itens.push({
        data: key,
        tipo: "A_PAGAR",
        categoria: "INVESTIDOR",
        descricao: `Repasse · ${nome} · ${u.name} · ref. ${String(refMes).padStart(2, "0")}/${refAno}`,
        valor,
        href: "/admin/faturamento/fechamentos-investidor",
      });
    }
  }
  if (investidoresPassados > 0) {
    avisos.push(
      `${investidoresPassados} repasse(s) a investidor com data de pagamento já passada neste mês sem pagamento registrado no sistema (${brl(investidoresPassadosValor)}) — fora do gráfico.`,
    );
  }
  // ─── PROJEÇÃO: cobranças calculadas e ainda NÃO emitidas ─────────────────
  await projecaoNaoEmitidas(ano, mes, primeiro, ultimo, hojeKey, noMes, itens, avisos, fonteEntradas);

  avisos.push("Custos fixos e impostos não entram: não têm data de pagamento cadastrada.");

  // ─── Agregação por dia ────────────────────────────────────────────────
  const dias: FluxoDia[] = [];
  // Mês futuro: sem extrato ainda — parte do saldo de AGORA (aproximado).
  const saldoInicial = conta ? (conta.saldoInicioMes ?? conta.saldoAgora) : 0;
  if (conta && conta.saldoInicioMes == null) {
    avisos.push("Mês que ainda não começou: o saldo parte do saldo de HOJE da conta, sem o que entra/sai até o dia 1º.");
  }
  let acumulado = saldoInicial;
  let acumEmitir = 0;
  for (let d = 1; d <= diasNoMes(ano, mes); d++) {
    const key = dateOnlyKey(dateOnlyUTC(ano, mes, d));
    const doDia = itens.filter((i) => i.data === key);
    const soma = (t: FluxoTipo) => round2(doDia.filter((i) => i.tipo === t).reduce((a, i) => a + i.valor, 0));
    const recebido = soma("RECEBIDO");
    const aReceber = soma("A_RECEBER");
    const vencido = soma("VENCIDO");
    const pago = soma("PAGO");
    const aPagar = soma("A_PAGAR");
    const aEmitir = soma("A_EMITIR");
    // Vencido em aberto fica FORA do saldo: não tem data para cair na conta.
    const saldoDia = round2(recebido + aReceber - pago - aPagar);
    acumulado = round2(acumulado + saldoDia);
    acumEmitir = round2(acumEmitir + aEmitir);
    dias.push({
      data: key, recebido, aReceber, vencido, pago, aPagar, aEmitir, saldoDia,
      saldoAcumulado: acumulado,
      saldoProjetado: round2(acumulado + acumEmitir),
    });
  }

  const tot = (t: FluxoTipo) => round2(itens.filter((i) => i.tipo === t).reduce((a, i) => a + i.valor, 0));
  const recebido = tot("RECEBIDO");
  const aReceber = tot("A_RECEBER");
  const vencido = tot("VENCIDO");
  const pago = tot("PAGO");
  const aPagar = tot("A_PAGAR");
  const aEmitir = tot("A_EMITIR");
  const entradas = round2(recebido + aReceber + vencido);
  const saidas = round2(pago + aPagar);

  itens.sort((a, b) => (a.data === b.data ? b.valor - a.valor : a.data.localeCompare(b.data)));
  for (const i of itens) i.valor = round2(i.valor);

  return {
    ano,
    mes,
    hoje: hojeKey,
    fonteEntradas,
    asaasConsultadoEm,
    foraDoSistema,
    dias,
    itens,
    totais: {
      recebido, aReceber, vencido, pago, aPagar, entradas, saidas, aEmitir,
      saldoInicial: round2(saldoInicial),
      saldo: acumulado,
      saldoProjetado: round2(acumulado + aEmitir),
    },
    conta,
    avisos,
    saidasSemRegistro: {
      contasEnergia: round2(contasVencidasSemPgtoValor),
      investidores: round2(investidoresPassadosValor),
    },
  };
}

// ============================================================
// PROJEÇÃO: cobranças ainda não emitidas
// ============================================================

/**
 * Cobrança do sistema com valor calculado, sem boleto no Asaas (sem
 * asaasChargeId e sem parcelas), não paga nem cancelada.
 *  - Vencimento previsto neste mês e ≥ hoje → no dia do vencimento.
 *  - Vencimento previsto neste mês mas JÁ PASSOU → no dia de HOJE (se ela for
 *    emitida agora, o dinheiro não entra antes disso), marcada na descrição.
 *  - Sem vencimento ou sem valor → fora do gráfico, vira aviso (não chuta
 *    data nem valor). Só olha a referência do mês anterior e a do mês
 *    da tela: as pendências antigas (era Lumi) foram cobradas fora do sistema.
 */
async function projecaoNaoEmitidas(
  ano: number,
  mes: number,
  primeiro: Date,
  ultimo: Date,
  hojeKey: string,
  noMes: (key: string) => boolean,
  itens: FluxoItem[],
  avisos: string[],
  fonteEntradas: "ASAAS" | "BANCO",
): Promise<void> {
  const refs: Array<{ ano: number; mes: number }> = [];
  for (let d = 0; d <= 1; d++) {
    const idx = ano * 12 + (mes - 1) - d;
    refs.push({ ano: Math.floor(idx / 12), mes: (idx % 12) + 1 });
  }
  const naoEmitidas = await prisma.consumerUnitBilling.findMany({
    where: {
      asaasChargeId: null,
      installments: null,
      pagoEm: null,
      status: { notIn: ["CANCELADO", "PAGO"] },
      OR: [
        ...refs.map((r) => ({ ano: r.ano, mes: r.mes })),
        { dataVencimento: { gte: primeiro, lte: ultimo } },
      ],
    },
    select: {
      ano: true,
      mes: true,
      valorCobranca: true,
      dataVencimento: true,
      consumerUnit: { select: { nome: true, codigoUc: true } },
    },
  });

  const hojeNoMes = noMes(hojeKey);
  let semVenc = 0;
  let semVencValor = 0;
  let semValor = 0;
  let atrasadas = 0;
  let atrasadasValor = 0;
  let antes = 0;
  let antesValor = 0;
  for (const b of naoEmitidas) {
    const valor = b.valorCobranca ?? 0;
    if (valor <= 0) {
      semValor++;
      continue;
    }
    const venc = toDateOnly(b.dataVencimento);
    if (!venc) {
      semVenc++;
      semVencValor += valor;
      continue;
    }
    const prevista = dateOnlyKey(venc);
    const href = `/admin/faturamento/unidades-consumidoras?ano=${b.ano}&mes=${b.mes}`;
    if (!noMes(prevista)) {
      // Vencimento previsto ANTES deste mês e ainda não emitida.
      if (prevista < dateOnlyKey(primeiro)) {
        antes++;
        antesValor += valor;
      }
      continue;
    }
    let data = prevista;
    let desc = `${nomeBoleto(b)} · não emitida`;
    if (prevista < hojeKey && hojeNoMes) {
      data = hojeKey;
      atrasadas++;
      atrasadasValor += valor;
      desc = `${nomeBoleto(b)} · não emitida · vencimento previsto ${prevista.slice(8, 10)}/${prevista.slice(5, 7)} já passou`;
    }
    itens.push({ data, tipo: "A_EMITIR", categoria: "BOLETO", descricao: desc, valor, href });
  }

  if (atrasadas > 0) {
    avisos.push(
      `${atrasadas} cobrança(s) não emitida(s) com vencimento previsto já passado neste mês (${brl(atrasadasValor)}) — na projeção entram no dia de hoje.`,
    );
  }
  if (antes > 0) {
    avisos.push(
      `${antes} cobrança(s) não emitida(s) com vencimento previsto ANTES deste mês (${brl(antesValor)}) — fora da projeção.`,
    );
  }
  if (semVenc > 0) {
    avisos.push(`${semVenc} cobrança(s) não emitida(s) sem data de vencimento (${brl(semVencValor)}) — fora da projeção.`);
  }
  if (semValor > 0) {
    avisos.push(`${semValor} cobrança(s) não emitida(s) ainda sem valor calculado — fora da projeção.`);
  }
  if (fonteEntradas === "ASAAS") {
    avisos.push(
      "Projeção: se alguma cobrança não emitida no sistema já foi criada direto no painel do Asaas, ela aparece duas vezes (uma como “fora do sistema”, outra como “a emitir”).",
    );
  }
}
