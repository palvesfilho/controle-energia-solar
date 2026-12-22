/** Leitura no banco da divisão do instantâneo. A regra está em `divisao-instantaneo.ts`. */
import { prisma } from "@/lib/prisma";
import { montarDivisao, type EstadoDivisao } from "@/lib/divisao-instantaneo";
import { SELECT_TERMOS } from "@/lib/regra-periodo";

const SELECT_FATURA = {
  consumoInstantaneoKwh: true,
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
} as const;

const SELECT_BILLING = {
  id: true,
  consumerUnitId: true,
  ano: true,
  mes: true,
  status: true,
  valorCobranca: true,
  asaasChargeId: true,
  installments: true,
  instantaneoPagadorKwh: true,
  consumerUnit: {
    select: {
      ...SELECT_TERMOS,
      instantaneoPagadorNome: true,
      instantaneoPagadorCpfCnpj: true,
      instantaneoPagadorEmail: true,
      instantaneoPagadorTelefone: true,
    },
  },
} as const;

async function faturaDe(consumerUnitId: string, ano: number, mes: number) {
  return prisma.consumerBill.findFirst({
    where: { consumerUnitId, anoReferencia: ano, mesReferencia: mes },
    orderBy: { createdAt: "desc" },
    select: SELECT_FATURA,
  });
}

export async function divisaoDaCobranca(billingId: string): Promise<EstadoDivisao | null> {
  const b = await prisma.consumerUnitBilling.findUnique({ where: { id: billingId }, select: SELECT_BILLING });
  if (!b || (!b.consumerUnit.instantaneoPagadorCpfCnpj && !b.installments)) return null;
  return montarDivisao({ billing: b, uc: b.consumerUnit, fatura: await faturaDe(b.consumerUnitId, b.ano, b.mes) });
}

/** Cobranças divididas de um mês, por billingId — para a lista do mês. */
export async function divisoesDoMes(ano: number, mes: number): Promise<Map<string, EstadoDivisao>> {
  const linhas = await prisma.consumerUnitBilling.findMany({
    where: {
      ano,
      mes,
      OR: [
        { consumerUnit: { instantaneoPagadorCpfCnpj: { not: null } } },
        { installments: { contains: '"pagador"' } },
      ],
    },
    select: SELECT_BILLING,
  });
  const out = new Map<string, EstadoDivisao>();
  for (const b of linhas) {
    const e = montarDivisao({ billing: b, uc: b.consumerUnit, fatura: await faturaDe(b.consumerUnitId, ano, mes) });
    if (e) out.set(b.id, e);
  }
  return out;
}
