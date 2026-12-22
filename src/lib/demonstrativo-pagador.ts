/**
 * Dados do demonstrativo da OUTRA PESSOA que paga parte do instantâneo
 * (lib/divisao-instantaneo.ts). Só a parte dela: kWh, tarifa, desconto e valor —
 * nada do consumo, da economia ou do valor pago pelo titular.
 */
import { prisma } from "@/lib/prisma";
import { getIdentificationField, getPixQrCode } from "@/lib/asaas";
import type { DemonstrativoFaturaBoleto } from "@/lib/demonstrativo-fatura";
import { parcelaDoPagador, type Divisao, type PagadorInstantaneo } from "@/lib/divisao-instantaneo";
import { divisaoDaCobranca } from "@/lib/divisao-instantaneo-servidor";

export interface DemonstrativoPagadorData {
  pagador: PagadorInstantaneo;
  codigoUc: string;
  ano: number;
  mes: number;
  emissao: string;
  vencimento: string;
  divisao: Divisao;
  boleto: DemonstrativoFaturaBoleto;
}

const dataBR = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split("-").reverse().join("/") : "—");

/** null = cobrança sem parte a pagar por outra pessoa. */
export async function loadDemonstrativoPagadorData(billingId: string): Promise<DemonstrativoPagadorData | null> {
  const estado = await divisaoDaCobranca(billingId);
  if (!estado?.divisao || estado.divisao.valorPagador <= 0) return null;
  const b = await prisma.consumerUnitBilling.findUnique({
    where: { id: billingId },
    select: {
      ano: true, mes: true, dataVencimento: true, emitidaEm: true, installments: true,
      consumerUnit: { select: { codigoUc: true } },
    },
  });
  if (!b) return null;

  const parcela = estado.emitida ? parcelaDoPagador(b.installments) : null;
  const vencimento = parcela ? parcela.dueDate.split("-").reverse().join("/") : dataBR(b.dataVencimento);
  let codigoBarras: string | null = null;
  let codigoBarrasPng: string | null = null;
  let pixQrCodePng: string | null = null;
  let pixPayload: string | null = null;
  if (parcela?.asaasChargeId) {
    codigoBarras = (await getIdentificationField(parcela.asaasChargeId).catch(() => null))?.identificationField ?? null;
    if (codigoBarras) {
      const { gerarCodigoBarrasPng } = await import("./barcode");
      codigoBarrasPng = await gerarCodigoBarrasPng(codigoBarras).catch(() => null);
    }
    const pix = await getPixQrCode(parcela.asaasChargeId).catch(() => null);
    if (pix?.encodedImage) {
      pixQrCodePng = `data:image/png;base64,${pix.encodedImage}`;
      pixPayload = pix.payload ?? null;
    }
  }

  const mesLabel = `${String(b.mes).padStart(2, "0")}/${b.ano}`;
  return {
    pagador: estado.pagador,
    codigoUc: b.consumerUnit.codigoUc,
    ano: b.ano,
    mes: b.mes,
    emissao: ((estado.emitida && b.emitidaEm) || new Date()).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    vencimento,
    divisao: estado.divisao,
    boleto: {
      tipo: "associacao",
      titulo: `Associação de Energia Brasil Solar · Consumo instantâneo ${mesLabel}`,
      valor: estado.divisao.valorPagador,
      vencimento,
      observacao: "desconto aplicado",
      codigoBarras,
      codigoBarrasPng,
      codigoBarrasPlaceholder: parcela ? undefined : "Emita a cobrança no Asaas para gerar o código de barras.",
      pixQrCodePng,
      pixPayload,
    },
  };
}
