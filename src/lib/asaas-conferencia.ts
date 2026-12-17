/**
 * Conferência das cobranças de FATURA com o Asaas + saúde da fila do webhook.
 *
 * O webhook atualiza na hora, mas o Asaas pausa a fila depois de 15 falhas
 * seguidas e NÃO reenvia o que ficou parado (02/12/2026: boletos pagos sem
 * baixa). Esta rotina relê o estado real e corrige pela mesma regra do webhook
 * (`asaas-estado-cobranca.ts`). O que só uma pessoa resolve vira aviso no
 * Painel do Dia, sem mexer. As cobranças AVULSAS têm a varredura delas, às 7h.
 *
 * Boleto não encontrado (404) NUNCA cancela sozinho: chave de API ou conta
 * trocada responderia 404 para todos.
 */
import { prisma } from "@/lib/prisma";
import {
  AsaasError,
  getPaymentItem,
  listPayments,
  listWebhooks,
  type AsaasPaymentListItem,
} from "@/lib/asaas";
import {
  aplicarNaParcela,
  decidirCobranca,
  resumirParcelas,
  situacaoAsaas,
} from "@/lib/asaas-estado-cobranca";
import { parseInstallments, serializeInstallments } from "@/lib/billing-installments";
import { transitionPayablesFromBilling } from "@/lib/investor-payables";

const KEY_RESULTADO = "asaas-conferencia.resultado";
const KEY_ERRO = "asaas-conferencia.erro";
const ROTA_WEBHOOK = "/api/webhooks/asaas";

export interface LinhaConferencia {
  billingId: string;
  /** "NOME DA UC · 11/2026" */
  cobranca: string;
  texto: string;
}

export interface ResultadoConferencia {
  em: string;
  conferidas: number;
  corrigidas: LinhaConferencia[];
  divergencias: LinhaConferencia[];
  /** Problema na fila do webhook; null = ativa. */
  fila: string | null;
}

async function conferirFila(): Promise<string | null> {
  try {
    const nosso = (await listWebhooks()).filter((w) => w.url?.includes(ROTA_WEBHOOK));
    if (nosso.length === 0) return "O webhook do Gestor não está cadastrado no Asaas.";
    if (nosso.some((w) => w.enabled && !w.interrupted)) return null;
    return nosso.some((w) => w.interrupted)
      ? "A fila do webhook está PAUSADA no Asaas."
      : "O webhook do Gestor está DESATIVADO no Asaas.";
  } catch (e) {
    return `Não foi possível ver a fila do webhook no Asaas (${e instanceof Error ? e.message : String(e)}).`;
  }
}

/** `gravar: false` = só mostra o que faria (nenhuma escrita). */
export async function conferirCobrancasAsaas({
  gravar = true,
}: { gravar?: boolean } = {}): Promise<ResultadoConferencia> {
  if ((process.env.ASAAS_ENV || "sandbox").toLowerCase() !== "production") {
    throw new Error("ASAAS_ENV não é production — o sandbox não pode corrigir o banco");
  }

  // Banco ANTES do Asaas: assim o estado do Asaas nunca é mais velho que o nosso.
  const cobrancas = await prisma.consumerUnitBilling.findMany({
    where: { OR: [{ asaasChargeId: { not: null } }, { installments: { not: null } }] },
    select: {
      id: true,
      ano: true,
      mes: true,
      status: true,
      pagoEm: true,
      formaPagamento: true,
      asaasStatus: true,
      asaasChargeId: true,
      installments: true,
      consumerUnit: { select: { nome: true } },
    },
  });
  const [lista, fila] = await Promise.all([listPayments({}), conferirFila()]);
  const porId = new Map(lista.map((p) => [p.id, p]));

  // A listagem não traz boleto apagado: esses são lidos um a um. null = 404.
  const ler = async (id: string): Promise<AsaasPaymentListItem | null> => {
    const p = porId.get(id);
    if (p) return p;
    try {
      return await getPaymentItem(id);
    } catch (e) {
      if (e instanceof AsaasError && e.status === 404) return null;
      throw e;
    }
  };

  const corrigidas: LinhaConferencia[] = [];
  const divergencias: LinhaConferencia[] = [];

  for (const b of cobrancas) {
    const cobranca = `${b.consumerUnit.nome} · ${String(b.mes).padStart(2, "0")}/${b.ano}`;
    const divergir = (texto: string) => divergencias.push({ billingId: b.id, cobranca, texto });
    let data: Record<string, unknown> = {};
    let statusNovo = b.status;

    const parcelas = parseInstallments(b.installments);
    if (parcelas && parcelas.length > 0) {
      const novas = [...parcelas];
      for (let i = 0; i < novas.length; i++) {
        const it = novas[i];
        if (!it.asaasChargeId) continue;
        const p = await ler(it.asaasChargeId);
        if (!p) {
          if (b.status !== "CANCELADO") divergir(`parcela ${i + 1} não encontrada no Asaas`);
          continue;
        }
        // Parcela já paga não é relida: evita mexer em data de mês fechado.
        if (it.pagoEm && situacaoAsaas(p) === "PAGO") continue;
        novas[i] = aplicarNaParcela(it, p);
      }
      const json = serializeInstallments(novas);
      if (json !== serializeInstallments(parcelas)) {
        const pai = resumirParcelas(b.status, novas);
        data = { installments: json, status: pai.status, pagoEm: pai.pagoEm };
        statusNovo = pai.status;
      }
    } else if (b.asaasChargeId) {
      const p = await ler(b.asaasChargeId);
      if (!p) {
        if (b.status !== "CANCELADO") divergir("boleto não encontrado no Asaas");
        continue;
      }
      const d = decidirCobranca(b, p, { origem: "conferencia" });
      if (d.divergencia) divergir(d.divergencia);
      data = d.updates;
      statusNovo = d.updates.status ?? b.status;
    }

    if (Object.keys(data).length === 0) continue;
    if (gravar) {
      // Só grava se ninguém mexeu na cobrança desde a leitura.
      const r = await prisma.consumerUnitBilling.updateMany({
        where: {
          id: b.id,
          status: b.status,
          asaasChargeId: b.asaasChargeId,
          installments: b.installments,
        },
        data: { ...data, asaasSyncedAt: new Date() },
      });
      if (r.count === 0) continue;
      await transitionPayablesFromBilling(b.id).catch((e) =>
        console.error("[asaas-conferencia] transitionPayablesFromBilling falhou:", e),
      );
    }
    if (statusNovo !== b.status) {
      corrigidas.push({ billingId: b.id, cobranca, texto: `${b.status} → ${statusNovo}` });
    }
  }

  const resultado: ResultadoConferencia = {
    em: new Date().toISOString(),
    conferidas: cobrancas.length,
    corrigidas,
    divergencias,
    fila,
  };
  if (gravar) {
    await guardar(KEY_RESULTADO, JSON.stringify(resultado));
    await prisma.appSetting.deleteMany({ where: { key: KEY_ERRO } });
  }
  return resultado;
}

async function guardar(key: string, value: string): Promise<void> {
  await prisma.appSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

/** Chamado pelo agendador quando a conferência falha: o Painel mostra. */
export async function registrarErroConferencia(msg: string): Promise<void> {
  await guardar(KEY_ERRO, msg.slice(0, 300));
}

export async function ultimaConferencia(): Promise<{
  resultado: ResultadoConferencia | null;
  erro: string | null;
}> {
  const linhas = await prisma.appSetting.findMany({
    where: { key: { in: [KEY_RESULTADO, KEY_ERRO] } },
  });
  const valor = (k: string) => linhas.find((l) => l.key === k)?.value ?? null;
  let resultado: ResultadoConferencia | null = null;
  try {
    resultado = JSON.parse(valor(KEY_RESULTADO) ?? "null") as ResultadoConferencia | null;
  } catch {
    // Valor corrompido: trata como nunca conferido; a próxima rodada regrava.
  }
  return { resultado, erro: valor(KEY_ERRO) };
}
