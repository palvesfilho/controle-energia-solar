/**
 * 🔒 BLOQUEIO MANUAL DE COBRANÇA (pedido do Paulo, 18/12/2026).
 *
 * O operador trava uma cobrança na lista do mês (Faturamento › Unidades
 * consumidoras) com um MOTIVO e uma EXPLICAÇÃO. Dois escopos:
 *   - MES → só aquela competência (`ConsumerUnitBilling.bloqueadaEm`);
 *   - UC  → a UC inteira, todas as competências, até alguém desbloquear
 *           (`ConsumerUnit.cobrancaBloqueadaEm`).
 *
 * Bloqueada, a cobrança NÃO sai: nem avulsa, nem no lote, nem pelo pipeline do
 * demonstrativo — a checagem mora em `emitBillingToAsaas` (ponto único) e é
 * repetida em `emit-cobranca.ts` e em validar-demonstrativo para a frase chegar
 * inteira ao operador. A fatura da RGE NÃO é afetada (continua para pagar).
 *
 * Cobrança já emitida no Asaas não pode ser bloqueada: o boleto já saiu, o
 * caminho é cancelar. Cada bloqueio/desbloqueio vira uma linha em
 * `CobrancaBloqueioLog` (histórico da UC).
 *
 * A guarda `scripts/verifica-trava-faturamento.ts` quebra o build se algum
 * ponto de emissão perder esta checagem.
 */
import { prisma } from "@/lib/prisma";

export const SKIP_COBRANCA_BLOQUEADA = "cobranca_bloqueada";

export const MOTIVOS_BLOQUEIO = {
  NEGOCIACAO: "Cliente em negociação",
  RGE_CONTESTACAO: "Fatura da RGE em contestação",
  VALOR_A_CONFERIR: "Valor da cobrança a conferir",
  CANCELAMENTO: "UC em cancelamento / rescisão",
  AGUARDANDO_RATEIO: "Aguardando rateio / protocolo",
  OUTRO: "Outro motivo",
} as const;
export type MotivoBloqueio = keyof typeof MOTIVOS_BLOQUEIO;
export type EscopoBloqueio = "MES" | "UC";

export interface BloqueioInfo {
  escopo: EscopoBloqueio;
  motivo: string; // chave de MOTIVOS_BLOQUEIO
  motivoTexto: string;
  explicacao: string | null;
  por: string | null;
  em: string; // ISO
  reverEm: string | null; // YYYY-MM-DD
}

export function textoMotivo(motivo: string | null | undefined): string {
  return (motivo && MOTIVOS_BLOQUEIO[motivo as MotivoBloqueio]) || motivo || "Sem motivo";
}

const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

type CamposBilling = {
  bloqueadaEm: Date | null;
  bloqueadaPor: string | null;
  bloqueioMotivo: string | null;
  bloqueioExplicacao: string | null;
  bloqueioReverEm: Date | null;
} | null | undefined;
type CamposUc = {
  cobrancaBloqueadaEm: Date | null;
  cobrancaBloqueadaPor: string | null;
  cobrancaBloqueioMotivo: string | null;
  cobrancaBloqueioExplicacao: string | null;
  cobrancaBloqueioReverEm: Date | null;
} | null | undefined;

/** Monta o bloqueio vigente a partir dos campos (o da competência vence o da UC). */
export function bloqueioVigente(billing: CamposBilling, uc: CamposUc): BloqueioInfo | null {
  if (billing?.bloqueadaEm) {
    return {
      escopo: "MES",
      motivo: billing.bloqueioMotivo ?? "OUTRO",
      motivoTexto: textoMotivo(billing.bloqueioMotivo),
      explicacao: billing.bloqueioExplicacao,
      por: billing.bloqueadaPor,
      em: billing.bloqueadaEm.toISOString(),
      reverEm: ymd(billing.bloqueioReverEm),
    };
  }
  if (uc?.cobrancaBloqueadaEm) {
    return {
      escopo: "UC",
      motivo: uc.cobrancaBloqueioMotivo ?? "OUTRO",
      motivoTexto: textoMotivo(uc.cobrancaBloqueioMotivo),
      explicacao: uc.cobrancaBloqueioExplicacao,
      por: uc.cobrancaBloqueadaPor,
      em: uc.cobrancaBloqueadaEm.toISOString(),
      reverEm: ymd(uc.cobrancaBloqueioReverEm),
    };
  }
  return null;
}

export const SELECT_BLOQUEIO_BILLING = {
  bloqueadaEm: true,
  bloqueadaPor: true,
  bloqueioMotivo: true,
  bloqueioExplicacao: true,
  bloqueioReverEm: true,
} as const;
export const SELECT_BLOQUEIO_UC = {
  cobrancaBloqueadaEm: true,
  cobrancaBloqueadaPor: true,
  cobrancaBloqueioMotivo: true,
  cobrancaBloqueioExplicacao: true,
  cobrancaBloqueioReverEm: true,
} as const;

/** A frase que API, toast e tooltip mostram. */
export function mensagemBloqueio(b: BloqueioInfo): string {
  const quem = b.por ? ` por ${b.por}` : "";
  const quando = new Date(b.em).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const escopo = b.escopo === "UC" ? " (UC bloqueada até desbloquear)" : "";
  return `Cobrança bloqueada${quem} em ${quando}${escopo}: ${b.motivoTexto}. Desbloqueie na lista do mês para emitir.`;
}

/** Bloqueio vigente da cobrança (competência ou UC inteira). null = liberada. */
export async function bloqueioDaCobranca(billingId: string): Promise<BloqueioInfo | null> {
  const b = await prisma.consumerUnitBilling.findUnique({
    where: { id: billingId },
    select: {
      ...SELECT_BLOQUEIO_BILLING,
      consumerUnit: { select: SELECT_BLOQUEIO_UC },
    },
  });
  if (!b) return null;
  return bloqueioVigente(b, b.consumerUnit);
}

export interface BloquearInput {
  billingId: string;
  motivo: string;
  explicacao: string;
  reverEm?: string | null; // YYYY-MM-DD
  escopo: EscopoBloqueio;
  usuario: string;
}

export async function bloquearCobranca(i: BloquearInput) {
  if (!(i.motivo in MOTIVOS_BLOQUEIO)) throw new ErroBloqueio("Motivo inválido");
  const explicacao = i.explicacao.trim();
  if (explicacao.length < 5) throw new ErroBloqueio("Explique o motivo do bloqueio");
  if (i.escopo !== "MES" && i.escopo !== "UC") throw new ErroBloqueio("Escopo inválido");
  const reverEm = i.reverEm && /^\d{4}-\d{2}-\d{2}$/.test(i.reverEm) ? new Date(`${i.reverEm}T12:00:00Z`) : null;

  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id: i.billingId },
    select: { id: true, consumerUnitId: true, ano: true, mes: true, asaasChargeId: true, status: true },
  });
  if (!billing) throw new ErroBloqueio("Cobrança não encontrada", 404);
  if (billing.asaasChargeId && billing.status !== "CANCELADO") {
    throw new ErroBloqueio("Cobrança já emitida no Asaas — para impedir, cancele a cobrança.", 409);
  }
  const agora = new Date();
  await prisma.$transaction([
    i.escopo === "MES"
      ? prisma.consumerUnitBilling.update({
          where: { id: billing.id },
          data: {
            bloqueadaEm: agora,
            bloqueadaPor: i.usuario,
            bloqueioMotivo: i.motivo,
            bloqueioExplicacao: explicacao,
            bloqueioReverEm: reverEm,
            // bloquear derruba a validação: o "Realizar cobrança" apaga
            demonstrativoValidadoEm: null,
            demonstrativoValidadoPor: null,
          },
        })
      : prisma.consumerUnit.update({
          where: { id: billing.consumerUnitId },
          data: {
            cobrancaBloqueadaEm: agora,
            cobrancaBloqueadaPor: i.usuario,
            cobrancaBloqueioMotivo: i.motivo,
            cobrancaBloqueioExplicacao: explicacao,
            cobrancaBloqueioReverEm: reverEm,
          },
        }),
    prisma.cobrancaBloqueioLog.create({
      data: {
        consumerUnitId: billing.consumerUnitId,
        billingId: billing.id,
        ano: billing.ano,
        mes: billing.mes,
        acao: "BLOQUEIO",
        escopo: i.escopo,
        motivo: i.motivo,
        explicacao,
        reverEm,
        usuario: i.usuario,
      },
    }),
  ]);
  return bloqueioDaCobranca(billing.id);
}

/** Tira o bloqueio vigente (da competência e/ou da UC inteira). */
export async function desbloquearCobranca(billingId: string, usuario: string) {
  const b = await prisma.consumerUnitBilling.findUnique({
    where: { id: billingId },
    select: {
      id: true, consumerUnitId: true, ano: true, mes: true,
      ...SELECT_BLOQUEIO_BILLING,
      consumerUnit: { select: SELECT_BLOQUEIO_UC },
    },
  });
  if (!b) throw new ErroBloqueio("Cobrança não encontrada", 404);
  const ops = [];
  const logs = [];
  if (b.bloqueadaEm) {
    ops.push(prisma.consumerUnitBilling.update({
      where: { id: b.id },
      data: { bloqueadaEm: null, bloqueadaPor: null, bloqueioMotivo: null, bloqueioExplicacao: null, bloqueioReverEm: null },
    }));
    logs.push({ escopo: "MES", motivo: b.bloqueioMotivo });
  }
  if (b.consumerUnit.cobrancaBloqueadaEm) {
    ops.push(prisma.consumerUnit.update({
      where: { id: b.consumerUnitId },
      data: { cobrancaBloqueadaEm: null, cobrancaBloqueadaPor: null, cobrancaBloqueioMotivo: null, cobrancaBloqueioExplicacao: null, cobrancaBloqueioReverEm: null },
    }));
    logs.push({ escopo: "UC", motivo: b.consumerUnit.cobrancaBloqueioMotivo });
  }
  if (ops.length === 0) return;
  await prisma.$transaction([
    ...ops,
    ...logs.map((l) => prisma.cobrancaBloqueioLog.create({
      data: {
        consumerUnitId: b.consumerUnitId, billingId: b.id, ano: b.ano, mes: b.mes,
        acao: "DESBLOQUEIO", escopo: l.escopo, motivo: l.motivo, usuario,
      },
    })),
  ]);
}

export class ErroBloqueio extends Error {
  constructor(msg: string, public status = 400) {
    super(msg);
  }
}
