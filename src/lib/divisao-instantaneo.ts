/**
 * PARTE DO INSTANTÂNEO PAGA POR OUTRA PESSOA — pedido do Paulo, 22/12/2026 (PRODUZA).
 *
 * Outra pessoa paga uma quantidade de kWh do consumo instantâneo que MUDA todo
 * mês (digitada pelo operador). Vale o mesmo preço do titular: tarifa do mês ×
 * percentual do instantâneo. O total da cobrança não muda; o titular fica com
 * todo o resto, inclusive o centavo de arredondamento.
 *
 *   outra pessoa = kWh dela × preço do kWh × percentInstantaneo
 *   titular      = valorCobranca − outra pessoa
 *
 * Emitida, a cobrança usa a estrutura das parceladas (`installments`): o item 0
 * é o titular e o item com `pagador` é a outra pessoa, com os números TRAVADOS.
 *
 * Sem banco e sem rede (a tela também usa). O que lê o banco está em
 * `divisao-instantaneo-servidor.ts`.
 */
import { regraCobraInstantaneo } from "@/lib/billing-calculator";
import { parseInstallments, type BillingInstallment } from "@/lib/billing-installments";
import { apenasDigitos, isDocumentoValido } from "@/lib/documento";
import { precoKwhSolar, type PrecoKwhInput } from "@/lib/preco-kwh";
import { termosDoMes, type UcComRegras } from "@/lib/regra-periodo";

export const SKIP_DIVISAO = "divisao_instantaneo";

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmtKwh = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

export interface PagadorInstantaneo {
  nome: string;
  cpfCnpj: string;
  email: string;
  telefone: string | null;
}

/** De onde saem os números: total do mês e o instantâneo. */
export interface BaseDivisao {
  total: number;
  kwhInstantaneo: number;
  precoKwh: number;
  /** Fração cobrada (0,8 = 20% de desconto). */
  percent: number;
}

export interface Divisao {
  kwh: number;
  precoKwh: number;
  percent: number;
  /** kWh dela a preço cheio, sem o desconto. */
  valorCheio: number;
  valorPagador: number;
  valorTitular: number;
}

export function calcularDivisao(
  base: BaseDivisao,
  kwh: number,
): { divisao: Divisao; erro: null } | { divisao: null; erro: string } {
  if (!Number.isFinite(kwh) || kwh < 0) return { divisao: null, erro: "Quantidade de kWh inválida" };
  // Meio centésimo de folga: a tela mostra 2 casas (435,61) e o medido tem mais.
  if (kwh > base.kwhInstantaneo + 0.005) {
    return {
      divisao: null,
      erro: `O consumo instantâneo do mês é de ${fmtKwh(base.kwhInstantaneo)} kWh — a outra pessoa não pode pagar ${fmtKwh(kwh)} kWh`,
    };
  }
  const valorCheio = kwh * base.precoKwh;
  const valorPagador = r2(valorCheio * base.percent);
  const valorTitular = r2(r2(base.total) - valorPagador);
  if (valorTitular <= 0) {
    return { divisao: null, erro: "A parte da outra pessoa é maior ou igual ao total da cobrança" };
  }
  return {
    divisao: { kwh, precoKwh: base.precoKwh, percent: base.percent, valorCheio, valorPagador, valorTitular },
    erro: null,
  };
}

export interface EstadoDivisao {
  pagador: PagadorInstantaneo;
  /** null = o operador ainda não informou os kWh do mês. */
  kwh: number | null;
  base: BaseDivisao | null;
  divisao: Divisao | null;
  /** Preenchido = a emissão está travada, e este é o motivo. */
  erro: string | null;
  /** Já emitida: os números vêm da cobrança, não do cadastro. */
  emitida: boolean;
}

/** Parcela do titular (sem `pagador`) de uma cobrança dividida. null = não é dividida. */
export function parcelaDoTitular(installments: string | null | undefined): BillingInstallment | null {
  const itens = parseInstallments(installments ?? null);
  if (!itens?.some((i) => i.pagador)) return null;
  return itens.find((i) => !i.pagador) ?? null;
}

/** Parcela da outra pessoa. null = cobrança não dividida. */
export function parcelaDoPagador(installments: string | null | undefined): BillingInstallment | null {
  return parseInstallments(installments ?? null)?.find((i) => i.pagador) ?? null;
}

export interface EntradaDivisao {
  billing: {
    ano: number;
    mes: number;
    status: string;
    valorCobranca: number | null;
    asaasChargeId: string | null;
    installments: string | null;
    instantaneoPagadorKwh: number | null;
  };
  uc: UcComRegras & {
    instantaneoPagadorNome: string | null;
    instantaneoPagadorCpfCnpj: string | null;
    instantaneoPagadorEmail: string | null;
    instantaneoPagadorTelefone: string | null;
  };
  fatura: (PrecoKwhInput & { consumoInstantaneoKwh: number | null }) | null;
}

/** Situação da divisão de UMA cobrança. null = esta cobrança não é dividida. */
export function montarDivisao({ billing, uc, fatura }: EntradaDivisao): EstadoDivisao | null {
  const viva = billing.status !== "CANCELADO";
  const p = viva ? parcelaDoPagador(billing.installments) : null;
  const t = viva ? parcelaDoTitular(billing.installments) : null;
  if (p?.pagador && t) {
    const { nome, cpfCnpj, email, telefone, kwh, precoKwh, percent } = p.pagador;
    return {
      pagador: { nome, cpfCnpj, email, telefone },
      kwh,
      base: null,
      divisao: { kwh, precoKwh, percent, valorCheio: kwh * precoKwh, valorPagador: p.valor, valorTitular: t.valor },
      erro: null,
      emitida: true,
    };
  }
  // Já saiu como boleto único (ou parcelada): não há o que dividir.
  if (viva && (billing.asaasChargeId || billing.installments || billing.status === "PAGO")) return null;
  if (!uc.instantaneoPagadorCpfCnpj || !billing.valorCobranca || billing.valorCobranca <= 0) return null;

  const termos = termosDoMes(uc, billing.ano, billing.mes);
  if (!regraCobraInstantaneo(termos.regraRemuneracao)) return null;

  const estado: EstadoDivisao = {
    pagador: {
      nome: uc.instantaneoPagadorNome ?? "",
      cpfCnpj: uc.instantaneoPagadorCpfCnpj,
      email: uc.instantaneoPagadorEmail ?? "",
      telefone: uc.instantaneoPagadorTelefone,
    },
    kwh: billing.instantaneoPagadorKwh,
    base: null,
    divisao: null,
    erro: null,
    emitida: false,
  };
  const kwhInstantaneo = fatura?.consumoInstantaneoKwh ?? null;
  const precoKwh = fatura ? precoKwhSolar(fatura).precoKwh : null;
  const percent = termos.percentInstantaneo ?? termos.percentCompensado;
  if (kwhInstantaneo == null || precoKwh == null || percent == null) {
    return {
      ...estado,
      erro: "Falta a geração do inversor, a tarifa ou o percentual do instantâneo neste mês — não dá para separar a parte da outra pessoa",
    };
  }
  estado.base = { total: billing.valorCobranca, kwhInstantaneo, precoKwh, percent };
  if (estado.kwh == null) {
    return { ...estado, erro: `Informe quantos kWh do instantâneo ${estado.pagador.nome} paga neste mês (0 se não paga nada)` };
  }
  return { ...estado, ...calcularDivisao(estado.base, estado.kwh) };
}

type CamposPagador = Pick<
  EntradaDivisao["uc"],
  "instantaneoPagadorNome" | "instantaneoPagadorCpfCnpj" | "instantaneoPagadorEmail" | "instantaneoPagadorTelefone"
>;

/** Lê e confere os campos do cadastro da UC. Tudo vazio = divisão desligada. */
export function lerPagadorInstantaneo(
  body: Record<string, unknown>,
  documentosDoTitular: (string | null | undefined)[],
): { campos: CamposPagador; erro: null } | { campos: null; erro: string } {
  const txt = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "") || null;
  const campos: CamposPagador = {
    instantaneoPagadorNome: txt("instantaneoPagadorNome"),
    instantaneoPagadorCpfCnpj: apenasDigitos(txt("instantaneoPagadorCpfCnpj")) || null,
    instantaneoPagadorEmail: txt("instantaneoPagadorEmail"),
    instantaneoPagadorTelefone: txt("instantaneoPagadorTelefone"),
  };
  if (Object.values(campos).every((v) => v == null)) return { campos, erro: null };
  const falha = (m: string) => ({ campos: null, erro: `Outra pessoa que paga o instantâneo: ${m}` });
  if (!campos.instantaneoPagadorNome) return falha("preencha o nome");
  if (!isDocumentoValido(campos.instantaneoPagadorCpfCnpj)) return falha("CPF/CNPJ vazio ou inválido");
  if (!/^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/.test(campos.instantaneoPagadorEmail ?? "")) return falha("preencha um email válido");
  if (documentosDoTitular.some((d) => apenasDigitos(d) === campos.instantaneoPagadorCpfCnpj)) {
    return falha("o CPF/CNPJ é o mesmo do titular");
  }
  return { campos, erro: null };
}
