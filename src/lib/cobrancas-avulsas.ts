/**
 * Cobranças AVULSAS — as que existem no Asaas sem fatura de UC no sistema
 * (criadas direto no painel: acordos de dívida, parcelamentos, plano do
 * Portal…). Pedido do Paulo em 12/12/2026: o gestor tem que enxergá-las para a
 * inadimplência e o caixa baterem com a realidade.
 *
 * O Asaas é a fonte; a tabela `cobrancas_avulsas` é o espelho. Ela é atualizada
 * de dois jeitos:
 *  - **varredura completa** (`sincronizarCobrancasAvulsas`) — relê TODAS as
 *    cobranças do Asaas (eram 136 em 12/12/2026, ~5 s). Roda todo dia pelo
 *    agendador e pelo botão "Atualizar agora". Não é incremental de propósito:
 *    reler tudo não perde nada se o webhook falhar (já aconteceu em 02/12).
 *  - **webhook** (`sincronizarCobrancaAvulsaPorId`) — evento de uma cobrança
 *    que não é de nenhuma fatura atualiza aquela cobrança na hora.
 *
 * Cliente: achado pelo CPF/CNPJ do pagador no Asaas. Sem cliente com o mesmo
 * documento, grava assim mesmo, com `consumerId = null` ("cliente não
 * cadastrado") — ninguém some (decisão do Paulo, 12/12/2026).
 *
 * Cobrança que some da listagem do Asaas (excluída lá) fica com
 * `removida = true`: sai das contas, mas o registro fica.
 */
import { prisma } from "@/lib/prisma";
import { parseInstallments } from "@/lib/billing-installments";
import {
  getCustomer,
  getPaymentItem,
  listPayments,
  type AsaasPaymentListItem,
} from "@/lib/asaas";
import { ACESSO_REF_PREFIX } from "@/lib/brasil-solar-acesso";
import { dateOnlyKey, todayInBrasil } from "@/lib/date-only";

export const KEY_ULTIMA_SYNC = "cobrancas-avulsas.ultimaSync";

/** Status do Asaas de cobrança paga. */
export const STATUS_RECEBIDO_ASAAS = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH", "DUNNING_RECEIVED"];
const RECEBIDO = new Set(STATUS_RECEBIDO_ASAAS);
/** Status do Asaas de cobrança em aberto (ainda pode ser paga). */
export const STATUS_ABERTO_ASAAS = ["PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS", "DUNNING_REQUESTED"];
const ABERTO = new Set(STATUS_ABERTO_ASAAS);

export type SituacaoAvulsa = "RECEBIDO" | "A_RECEBER" | "VENCIDO" | "CANCELADO";

/** Situação para a tela: recebido, a receber, vencido ou cancelado/estornado. */
export function situacaoAvulsa(
  c: { status: string; vencimento: Date; removida: boolean },
  hojeKey: string = dateOnlyKey(todayInBrasil()),
): SituacaoAvulsa {
  if (c.removida) return "CANCELADO";
  if (RECEBIDO.has(c.status)) return "RECEBIDO";
  if (ABERTO.has(c.status)) return dateOnlyKey(c.vencimento) < hojeKey ? "VENCIDO" : "A_RECEBER";
  return "CANCELADO"; // REFUNDED, REFUND_REQUESTED, CHARGEBACK_*…
}

function soDigitos(s: string | null | undefined): string | null {
  const d = (s ?? "").replace(/\D/g, "");
  return d.length >= 11 ? d : null;
}

function dataOuNull(s: string | null | undefined): Date | null {
  const m = s?.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`) : null;
}

/** Só sincroniza contra o Asaas de PRODUÇÃO: o banco é o de produção. */
function exigirProducao(): void {
  if ((process.env.ASAAS_ENV || "sandbox").toLowerCase() !== "production") {
    throw new Error("ASAAS_ENV não é production — cobranças do sandbox não podem entrar no banco");
  }
}

/** Ids do Asaas que já pertencem a uma fatura de UC (única ou parcela). */
async function idsDasFaturas(): Promise<Set<string>> {
  const bills = await prisma.consumerUnitBilling.findMany({
    where: { OR: [{ asaasChargeId: { not: null } }, { installments: { not: null } }] },
    select: { asaasChargeId: true, installments: true },
  });
  const ids = new Set<string>();
  for (const b of bills) {
    if (b.asaasChargeId) ids.add(b.asaasChargeId);
    for (const p of parseInstallments(b.installments) ?? []) if (p.asaasChargeId) ids.add(p.asaasChargeId);
  }
  return ids;
}

async function ehDeFatura(paymentId: string): Promise<boolean> {
  const b = await prisma.consumerUnitBilling.findFirst({
    where: { OR: [{ asaasChargeId: paymentId }, { installments: { contains: paymentId } }] },
    select: { id: true, asaasChargeId: true, installments: true },
  });
  if (!b) return false;
  if (b.asaasChargeId === paymentId) return true;
  return (parseInstallments(b.installments) ?? []).some((p) => p.asaasChargeId === paymentId);
}

/**
 * CPF/CNPJ (só dígitos) → cliente do gestor. Olha os dois campos do cliente
 * (`cpfCnpj` e o antigo `document`) e o CPF/CNPJ das UCs dele. Cliente ativo
 * ganha de inativo quando o mesmo documento aparece em mais de um.
 */
async function mapaDocumentos(): Promise<Map<string, string>> {
  const [clientes, ucs] = await Promise.all([
    prisma.consumer.findMany({ select: { id: true, cpfCnpj: true, document: true, active: true } }),
    // origem-ok: só acha o DONO de um CPF/CNPJ (vale qualquer origem); não lista UC como cliente de desconto.
    prisma.consumerUnit.findMany({
      where: { consumerId: { not: null }, cpfCnpj: { not: null } },
      select: { consumerId: true, cpfCnpj: true },
    }),
  ]);
  const mapa = new Map<string, { id: string; ativo: boolean }>();
  const por = (doc: string | null, id: string, ativo: boolean) => {
    if (!doc) return;
    const atual = mapa.get(doc);
    if (!atual || (!atual.ativo && ativo)) mapa.set(doc, { id, ativo });
  };
  for (const c of clientes) {
    por(soDigitos(c.cpfCnpj), c.id, c.active);
    por(soDigitos(c.document), c.id, c.active);
  }
  const ativos = new Set(clientes.filter((c) => c.active).map((c) => c.id));
  for (const u of ucs) {
    const doc = soDigitos(u.cpfCnpj);
    // UC só completa: o documento do próprio cliente vale mais.
    if (doc && !mapa.has(doc)) por(doc, u.consumerId!, ativos.has(u.consumerId!));
  }
  return new Map([...mapa].map(([k, v]) => [k, v.id]));
}

interface PagadorAsaas {
  nome: string | null;
  cpfCnpj: string | null;
}

/** Nome e documento do pagador: reaproveita o que já está na tabela, senão pergunta ao Asaas. */
async function pagadores(customerIds: string[]): Promise<Map<string, PagadorAsaas>> {
  const ids = [...new Set(customerIds)];
  const out = new Map<string, PagadorAsaas>();
  const conhecidos = await prisma.cobrancaAvulsa.findMany({
    where: { asaasCustomerId: { in: ids }, cpfCnpj: { not: null } },
    select: { asaasCustomerId: true, clienteNome: true, cpfCnpj: true },
    distinct: ["asaasCustomerId"],
  });
  for (const c of conhecidos) out.set(c.asaasCustomerId, { nome: c.clienteNome, cpfCnpj: c.cpfCnpj });
  const faltam = ids.filter((id) => !out.has(id));
  for (let i = 0; i < faltam.length; i += 5) {
    await Promise.all(
      faltam.slice(i, i + 5).map(async (id) => {
        try {
          const c = await getCustomer(id);
          out.set(id, { nome: c.name ?? null, cpfCnpj: soDigitos(c.cpfCnpj) });
        } catch (e) {
          console.warn(`[cobrancas-avulsas] pagador ${id} não lido no Asaas:`, e instanceof Error ? e.message : e);
          out.set(id, { nome: null, cpfCnpj: null });
        }
      }),
    );
  }
  return out;
}

function dadosDa(p: AsaasPaymentListItem, pagador: PagadorAsaas | undefined, docs: Map<string, string>, agora: Date) {
  const cpfCnpj = pagador?.cpfCnpj ?? null;
  const pago = RECEBIDO.has(p.status)
    ? (p.paymentDate ?? p.clientPaymentDate ?? p.confirmedDate ?? null)
    : null;
  return {
    asaasCustomerId: p.customer,
    clienteNome: pagador?.nome ?? null,
    cpfCnpj,
    consumerId: cpfCnpj ? (docs.get(cpfCnpj) ?? null) : null,
    origem: p.externalReference?.startsWith(ACESSO_REF_PREFIX) ? "ACESSO_PORTAL" : "MANUAL",
    descricao: p.description?.trim() || null,
    valor: p.value,
    valorLiquido: p.netValue ?? null,
    formaPagamento: p.billingType ?? null,
    status: p.status,
    vencimento: dataOuNull(p.dueDate)!,
    pagoEm: dataOuNull(pago),
    invoiceUrl: p.invoiceUrl ?? null,
    externalReference: p.externalReference ?? null,
    parcelamentoId: p.installment ?? null,
    removida: false,
    criadaNoAsaasEm: dataOuNull(p.dateCreated),
    sincronizadaEm: agora,
  };
}

export interface ResultadoSyncAvulsas {
  em: string;
  lidasNoAsaas: number;
  avulsas: number;
  novas: number;
  atualizadas: number;
  removidas: number;
  /** Passaram a ser de uma fatura do sistema: saíram da tabela. */
  viraramFatura: number;
  semCliente: number;
  emAberto: number;
  valorEmAberto: number;
  vencidas: number;
  valorVencido: number;
}

/** Varredura COMPLETA: relê todas as cobranças do Asaas e acerta a tabela. */
export async function sincronizarCobrancasAvulsas(): Promise<ResultadoSyncAvulsas> {
  exigirProducao();
  const agora = new Date();
  const hojeKey = dateOnlyKey(todayInBrasil());

  const [todas, daFatura, docs, existentes] = await Promise.all([
    listPayments({}),
    idsDasFaturas(),
    mapaDocumentos(),
    prisma.cobrancaAvulsa.findMany({ select: { id: true, asaasPaymentId: true, removida: true } }),
  ]);
  const avulsas = todas.filter((p) => !p.deleted && !daFatura.has(p.id));
  const quem = await pagadores(avulsas.map((p) => p.customer));
  const jaTinha = new Map(existentes.map((e) => [e.asaasPaymentId, e]));

  let novas = 0;
  let atualizadas = 0;
  for (const p of avulsas) {
    const venc = dataOuNull(p.dueDate);
    if (!venc) {
      console.warn(`[cobrancas-avulsas] ${p.id} sem vencimento no Asaas — ignorada`);
      continue;
    }
    const dados = dadosDa(p, quem.get(p.customer), docs, agora);
    await prisma.cobrancaAvulsa.upsert({
      where: { asaasPaymentId: p.id },
      create: { asaasPaymentId: p.id, ...dados },
      update: dados,
    });
    if (jaTinha.has(p.id)) atualizadas++;
    else novas++;
  }

  // O que estava na tabela e não veio como avulsa: virou fatura ou foi excluído.
  const vistas = new Set(avulsas.map((p) => p.id));
  let removidas = 0;
  let viraramFatura = 0;
  for (const e of existentes) {
    if (vistas.has(e.asaasPaymentId)) continue;
    if (daFatura.has(e.asaasPaymentId)) {
      await prisma.cobrancaAvulsa.delete({ where: { id: e.id } });
      viraramFatura++;
    } else if (!e.removida) {
      await prisma.cobrancaAvulsa.update({ where: { id: e.id }, data: { removida: true, sincronizadaEm: agora } });
      removidas++;
    }
  }

  const ativas = await prisma.cobrancaAvulsa.findMany({
    where: { removida: false },
    select: { status: true, vencimento: true, removida: true, valor: true, consumerId: true },
  });
  let emAberto = 0;
  let valorEmAberto = 0;
  let vencidas = 0;
  let valorVencido = 0;
  for (const c of ativas) {
    const s = situacaoAvulsa(c, hojeKey);
    if (s === "A_RECEBER" || s === "VENCIDO") {
      emAberto++;
      valorEmAberto += c.valor;
    }
    if (s === "VENCIDO") {
      vencidas++;
      valorVencido += c.valor;
    }
  }

  const r: ResultadoSyncAvulsas = {
    em: agora.toISOString(),
    lidasNoAsaas: todas.length,
    avulsas: avulsas.length,
    novas,
    atualizadas,
    removidas,
    viraramFatura,
    semCliente: ativas.filter((c) => !c.consumerId).length,
    emAberto,
    valorEmAberto: Math.round(valorEmAberto * 100) / 100,
    vencidas,
    valorVencido: Math.round(valorVencido * 100) / 100,
  };
  await prisma.appSetting.upsert({
    where: { key: KEY_ULTIMA_SYNC },
    update: { value: JSON.stringify(r) },
    create: { key: KEY_ULTIMA_SYNC, value: JSON.stringify(r) },
  });
  return r;
}

/** Resultado da última varredura completa (para a tela). */
export async function ultimaSyncAvulsas(): Promise<ResultadoSyncAvulsas | null> {
  const s = await prisma.appSetting.findUnique({ where: { key: KEY_ULTIMA_SYNC } });
  if (!s) return null;
  try {
    return JSON.parse(s.value) as ResultadoSyncAvulsas;
  } catch {
    return null;
  }
}

/**
 * Atualiza UMA cobrança (chamado pelo webhook do Asaas). Cobrança de fatura do
 * sistema é ignorada — a fatura cuida dela. Devolve o que fez, para o log.
 */
export async function sincronizarCobrancaAvulsaPorId(
  paymentId: string,
): Promise<"de-fatura" | "removida" | "gravada" | "ignorada"> {
  exigirProducao();
  if (await ehDeFatura(paymentId)) {
    // Se estava como avulsa (foi vinculada depois), sai da tabela.
    await prisma.cobrancaAvulsa.deleteMany({ where: { asaasPaymentId: paymentId } });
    return "de-fatura";
  }
  const p = await getPaymentItem(paymentId);
  if (p.deleted) {
    const r = await prisma.cobrancaAvulsa.updateMany({
      where: { asaasPaymentId: paymentId },
      data: { removida: true, sincronizadaEm: new Date() },
    });
    return r.count > 0 ? "removida" : "ignorada";
  }
  if (!dataOuNull(p.dueDate)) return "ignorada";
  const [quem, docs] = await Promise.all([pagadores([p.customer]), mapaDocumentos()]);
  const dados = dadosDa(p, quem.get(p.customer), docs, new Date());
  await prisma.cobrancaAvulsa.upsert({
    where: { asaasPaymentId: p.id },
    create: { asaasPaymentId: p.id, ...dados },
    update: dados,
  });
  return "gravada";
}
