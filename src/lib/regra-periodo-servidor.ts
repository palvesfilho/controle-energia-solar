/** Leitura e gravação das regras por período. Regras e cálculo: lib/regra-periodo.ts. */
import { prisma } from "@/lib/prisma";
import { avisoRecalculo, recalcularCobrancasPendentes } from "@/lib/cobranca-recalculo";
import {
  SELECT_TERMOS,
  conferirPeriodos,
  mesmosTermos,
  refDe,
  refValida,
  termosDoMes,
  type PeriodoRegra,
  type Ref,
  type UcComRegras,
} from "@/lib/regra-periodo";

const REGRAS = new Set([
  "FAT_UNICA_COMPENSADA_BANDEIRAS",
  "FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI",
  "PERCENTUAL_SOBRE_COMPENSADO",
  "DESC_COMPENSADA_INSTANTEO",
  "FAT_UNICA_COMPENSADA_INSTANTEO",
  "DESC_FATURA_COMPENSADA_DOMMO",
]);

export interface SituacaoRegras {
  atual: UcComRegras;
  emitidas: Ref[];
  primeiroMes: Ref | null;
}

export async function situacaoRegrasPeriodo(id: string): Promise<SituacaoRegras | null> {
  const [uc, cobrancas, fatura] = await Promise.all([
    prisma.consumerUnit.findUnique({ where: { id }, select: SELECT_TERMOS }),
    prisma.consumerUnitBilling.findMany({
      where: { consumerUnitId: id },
      select: { ano: true, mes: true, status: true, asaasChargeId: true, installments: true },
    }),
    prisma.consumerBill.findFirst({
      where: { consumerUnitId: id },
      orderBy: [{ anoReferencia: "asc" }, { mesReferencia: "asc" }],
      select: { anoReferencia: true, mesReferencia: true },
    }),
  ]);
  if (!uc) return null;
  const meses = cobrancas.map((c) => refDe(c.ano, c.mes));
  if (fatura) meses.push(refDe(fatura.anoReferencia, fatura.mesReferencia));
  return {
    atual: {
      ...uc,
      regrasPeriodo: uc.regrasPeriodo
        .map(({ inicioRef, fimRef, ...p }) => ({
          inicioRef,
          fimRef,
          regraRemuneracao: p.regraRemuneracao,
          percentCompensado: p.percentCompensado,
          percentBandeira: p.percentBandeira,
          percentInstantaneo: p.percentInstantaneo,
          pagadorFaturaEnergia: p.pagadorFaturaEnergia,
        }))
        .sort((a, b) => a.inicioRef - b.inicioRef),
    },
    // Emitida = saiu para o cliente (boleto, parcelas ou status avançado) e não foi cancelada.
    emitidas: cobrancas
      .filter((c) => c.status !== "CANCELADO" && (c.asaasChargeId || c.installments || c.status !== "PENDENTE"))
      .map((c) => refDe(c.ano, c.mes))
      .sort((a, b) => a - b),
    primeiroMes: meses.length ? Math.min(...meses) : null,
  };
}

function lerPeriodo(p: unknown): PeriodoRegra | null {
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  const pct = (v: unknown) => v === null || v === undefined || (typeof v === "number" && Number.isFinite(v));
  if (!refValida(o.inicioRef) || !(o.fimRef === null || refValida(o.fimRef))) return null;
  if (typeof o.regraRemuneracao !== "string" || !REGRAS.has(o.regraRemuneracao)) return null;
  if (o.pagadorFaturaEnergia !== "GESTORA" && o.pagadorFaturaEnergia !== "CLIENTE") return null;
  if (!pct(o.percentCompensado) || !pct(o.percentBandeira) || !pct(o.percentInstantaneo)) return null;
  return {
    inicioRef: o.inicioRef,
    fimRef: o.fimRef as number | null,
    regraRemuneracao: o.regraRemuneracao,
    percentCompensado: (o.percentCompensado as number | null) ?? null,
    percentBandeira: (o.percentBandeira as number | null) ?? null,
    percentInstantaneo: (o.percentInstantaneo as number | null) ?? null,
    pagadorFaturaEnergia: o.pagadorFaturaEnergia,
  };
}

export async function salvarRegrasPeriodo(
  id: string,
  entrada: unknown,
  usuario: string,
): Promise<{ erro: string; status: number } | { avisos: string[] }> {
  if (!Array.isArray(entrada) || !entrada.length || entrada.length > 24) {
    return { erro: "Informe pelo menos uma regra.", status: 400 };
  }
  const lidos = entrada.map(lerPeriodo);
  if (lidos.some((p) => !p)) {
    return { erro: "Regra incompleta: confira datas, regra, percentuais e quem paga a RGE.", status: 400 };
  }
  const periodos = lidos as PeriodoRegra[];
  const s = await situacaoRegrasPeriodo(id);
  if (!s) return { erro: "UC não encontrada", status: 404 };

  const erros = conferirPeriodos(periodos, s).filter((p) => p.tipo === "erro");
  if (erros.length) return { erro: erros.map((e) => e.mensagem).join(" "), status: 409 };

  periodos.sort((a, b) => a.inicioRef - b.inicioRef);
  const { inicioRef: _i, fimRef: _f, ...ultimo } = periodos[periodos.length - 1];
  await prisma.$transaction([
    prisma.regraCobrancaPeriodo.deleteMany({ where: { consumerUnitId: id } }),
    prisma.regraCobrancaPeriodo.createMany({ data: periodos.map((p) => ({ ...p, consumerUnitId: id })) }),
    prisma.consumerUnit.update({ where: { id }, data: ultimo }),
    prisma.regraCobrancaLog.create({
      data: { consumerUnitId: id, antes: JSON.stringify(s.atual), depois: JSON.stringify(periodos), usuario },
    }),
  ]);

  const avisos: string[] = [];
  const nova: UcComRegras = { ...ultimo, regrasPeriodo: periodos };
  try {
    const aviso = avisoRecalculo(
      await recalcularCobrancasPendentes(
        id,
        undefined,
        (ano, mes) => !mesmosTermos(termosDoMes(s.atual, ano, mes), termosDoMes(nova, ano, mes)),
      ),
    );
    if (aviso) avisos.push(aviso);
  } catch (e) {
    console.error("[regras por período] recálculo falhou:", e);
    avisos.push("As regras foram salvas, mas as cobranças pendentes não foram recalculadas — a emissão vai recalcular e avisar.");
  }
  return { avisos };
}
