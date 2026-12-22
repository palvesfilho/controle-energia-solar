/**
 * ENVIO EM LOTE DO EMAIL DE COBRANÇA — só email, nunca WhatsApp, nunca Asaas.
 *
 * 🔑 Por que existe (06/12/2026): o Paulo emite as cobranças do mês uma a uma
 * (conferir → validar → emitir) com a notificação ainda em simulação, e quer
 * mandar todos os emails DE UMA VEZ depois. Isto NÃO emite nada no Asaas — só
 * avisa quem já tem cobrança emitida e ainda não recebeu email.
 *
 * Regras, cada uma com motivo:
 *   - só cobrança EMITIDA (asaasChargeId ou parcelas): sem ela não há link nem
 *     boleto para mandar;
 *   - status ENVIADO_ASAAS / ATRASADO / PARCIALMENTE_PAGO: PAGO e CANCELADO
 *     ficam de fora — email de cobrança para quem já pagou gera ligação;
 *   - `emailEnviadoEm` vazio: rodar duas vezes NÃO manda duas vezes;
 *   - vencimento já passado fica de fora: boleto vencido chegando como
 *     "sua fatura chegou" é pior do que não mandar — corrigir a data antes;
 *   - sem email cadastrado fica de fora, com o motivo;
 *   - sem vencimento gravado fica de fora: o email diria "vence em —".
 *
 * Sempre em duas etapas: `previaEnvioEmails` (não toca em nada) e
 * `enviarEmailsLote` (exige a quantidade da prévia — se o lote mudou entre as
 * duas, recusa em vez de mandar para quem ninguém conferiu).
 */
import { prisma } from "@/lib/prisma";
import { SEM_UC_BRASIL_SOLAR } from "@/lib/uc-origem";
import { parcelaDoPagador, parcelaDoTitular } from "@/lib/divisao-instantaneo";
import { montarContato } from "@/lib/uc-trava-contato";
import { notificarCobranca } from "@/lib/notificar-cobranca";
import { formatCodigoUc } from "@/lib/uc-codigo";

const STATUS_ENVIAVEIS = ["ENVIADO_ASAAS", "ATRASADO", "PARCIALMENTE_PAGO"];

export interface ItemPrevia {
  billingId: string;
  uc: string;
  cliente: string;
  emails: string[];
  valor: number;
  vencimento: string | null; // YYYY-MM-DD
  status: string;
  ultimoErro: string | null;
  /** null = vai; texto = fica de fora e por quê. */
  foraPorque: string | null;
}

export interface Previa {
  ano: number;
  mes: number;
  vaiEnviar: ItemPrevia[];
  ficaDeFora: ItemPrevia[];
  jaEnviados: number;
  totalValor: number;
}

function hojeBR(): string {
  // Data de hoje no fuso de Brasília — o servidor roda em UTC.
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

export async function previaEnvioEmails(ano: number, mes: number): Promise<Previa> {
  const billings = await prisma.consumerUnitBilling.findMany({
    where: {
      ano,
      mes,
      consumerUnit: { ...SEM_UC_BRASIL_SOLAR },
    },
    select: {
      id: true,
      status: true,
      valorCobranca: true,
      dataVencimento: true,
      asaasChargeId: true,
      installments: true,
      emailEnviadoEm: true,
      emailErro: true,
      consumerUnit: {
        select: {
          id: true,
          codigoUc: true,
          nome: true,
          consumer: {
            select: { id: true, name: true, email: true, emailsRecebimento: true, phone: true },
          },
        },
      },
    },
    orderBy: { consumerUnit: { nome: "asc" } },
  });

  const hoje = hojeBR();
  const vai: ItemPrevia[] = [];
  const fora: ItemPrevia[] = [];
  let jaEnviados = 0;

  for (const b of billings) {
    const emitida = !!b.asaasChargeId || !!b.installments;
    if (!emitida) continue; // ainda não emitida: nem aparece, não é assunto do envio
    // Dividida: só está avisada quando os DOIS receberam (ou já pagaram).
    const outro = parcelaDoPagador(b.installments);
    const faltaOutro = !!outro?.pagador && !outro.pagador.emailEnviadoEm && !outro.pagoEm;
    const titularOk = !!b.emailEnviadoEm || !!parcelaDoTitular(b.installments)?.pagoEm;
    if (titularOk && !faltaOutro) {
      jaEnviados++;
      continue;
    }
    const contato = montarContato(b.consumerUnit.id, b.consumerUnit.consumer);
    const venc = b.dataVencimento ? b.dataVencimento.toISOString().slice(0, 10) : null;
    let foraPorque: string | null = null;
    if (!STATUS_ENVIAVEIS.includes(b.status)) foraPorque = `status ${b.status}`;
    else if (contato.emails.length === 0) foraPorque = "cliente sem email cadastrado";
    else if (!venc) foraPorque = "sem vencimento gravado (o email sairia com \"—\")";
    else if (venc < hoje) foraPorque = `vencimento já passou (${venc})`;

    const item: ItemPrevia = {
      billingId: b.id,
      uc: formatCodigoUc(b.consumerUnit.codigoUc) ?? b.consumerUnit.codigoUc,
      cliente: b.consumerUnit.consumer?.name ?? b.consumerUnit.nome,
      emails: [...(titularOk ? [] : contato.emails), ...(faltaOutro ? [outro!.pagador!.email] : [])],
      valor: b.valorCobranca ?? 0,
      vencimento: venc,
      status: b.status,
      ultimoErro: b.emailErro,
      foraPorque,
    };
    (foraPorque ? fora : vai).push(item);
  }

  return {
    ano,
    mes,
    vaiEnviar: vai,
    ficaDeFora: fora,
    jaEnviados,
    totalValor: Math.round(vai.reduce((s, i) => s + i.valor, 0) * 100) / 100,
  };
}

export interface ResultadoLote {
  enviados: { billingId: string; cliente: string; para: string }[];
  falhas: { billingId: string; cliente: string; erro: string }[];
  restantes: number;
}

// Trava de processo: dois cliques/chamadas simultâneos mandariam em dobro
// (os dois leriam `emailEnviadoEm` vazio antes de qualquer um gravar).
let emAndamento = false;

/**
 * Envia de verdade. `confirmarQuantidade` tem que ser o tamanho de
 * `vaiEnviar` da prévia. `limite` corta o lote para a requisição não estourar
 * o tempo — chamar de novo continua de onde parou (quem recebeu sai da lista).
 */
export async function enviarEmailsLote(
  ano: number,
  mes: number,
  confirmarQuantidade: number,
  limite = 20,
): Promise<ResultadoLote> {
  if (emAndamento) throw new Error("Já existe um envio em andamento. Aguarde terminar.");
  emAndamento = true;
  try {
    const previa = await previaEnvioEmails(ano, mes);
    if (previa.vaiEnviar.length !== confirmarQuantidade) {
      throw new Error(
        `A lista mudou desde a prévia: eram ${confirmarQuantidade}, agora são ` +
          `${previa.vaiEnviar.length}. Gere a prévia de novo e confira.`,
      );
    }
    const lote = previa.vaiEnviar.slice(0, Math.max(1, limite));
    const out: ResultadoLote = {
      enviados: [],
      falhas: [],
      restantes: previa.vaiEnviar.length - lote.length,
    };
    for (const item of lote) {
      try {
        const r = await notificarCobranca(item.billingId, {
          canais: ["email"],
          forcarReal: true,
          soPendentes: true,
        });
        const outroFalhou = r.emailOutroPagador && ["erro", "sem_destino"].includes(r.emailOutroPagador.status);
        if (outroFalhou) {
          out.falhas.push({
            billingId: item.billingId,
            cliente: item.cliente,
            erro: `outra pessoa que paga o instantâneo: ${r.emailOutroPagador!.erro}`,
          });
        } else if (r.email.status === "enviado" || r.emailOutroPagador?.status === "enviado") {
          out.enviados.push({
            billingId: item.billingId,
            cliente: item.cliente,
            para: [r.email.destino, r.emailOutroPagador?.destino].filter(Boolean).join("; "),
          });
        } else {
          out.falhas.push({
            billingId: item.billingId,
            cliente: item.cliente,
            erro: r.email.erro ?? r.email.status,
          });
        }
      } catch (err) {
        out.falhas.push({
          billingId: item.billingId,
          cliente: item.cliente,
          erro: err instanceof Error ? err.message : String(err),
        });
      }
      // Gmail SMTP não gosta de rajada.
      await new Promise((r) => setTimeout(r, 1500));
    }
    return out;
  } finally {
    emAndamento = false;
  }
}
