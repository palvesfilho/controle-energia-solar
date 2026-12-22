/**
 * O BOTÃO do email de cobrança, configurável em Personalizações → Textos de
 * cobrança (pedido do Paulo em 05/12/2026).
 *
 * Três decisões do operador, gravadas num único `AppSetting` (JSON):
 *   • mostrar ou não o botão;
 *   • o que está escrito nele;
 *   • o que ele ABRE (`acao`) — ver `ACOES_BOTAO`.
 *
 * Vale para TODOS os emails de cobrança (fatura emitida e lembretes): a moldura
 * do email é uma só (`htmlEmailBase` em `cobranca-mensagens.ts`).
 *
 * ⚠️ **O botão nunca some calado por falta de link.** Se a ação escolhida não
 * tem link para ESTA cobrança (boleto que o Asaas não devolveu, cobrança sem
 * token público, endereço fixo vazio), cai no link padrão da fatura. Um botão
 * que leva ao lugar "errado" ainda deixa o cliente pagar; um email sem saída
 * não.
 */
import { getTextSetting, setTextSetting, APP_SETTING_KEYS } from "@/lib/app-settings";
import { getPayment } from "@/lib/asaas";
import { parseInstallments } from "@/lib/billing-installments";

export const ACOES_BOTAO = [
  "PAGINA_FATURA",
  "BOLETO_PDF",
  "FATURA_ASAAS",
  "DEMONSTRATIVO_PDF",
  "URL",
] as const;
export type AcaoBotao = (typeof ACOES_BOTAO)[number];

export const ACAO_BOTAO_LABEL: Record<AcaoBotao, string> = {
  PAGINA_FATURA: "Nossa página da fatura (PIX, boleto e demonstrativo)",
  BOLETO_PDF: "Abrir o boleto em PDF (gerado pelo Asaas)",
  FATURA_ASAAS: "Página de pagamento do Asaas",
  DEMONSTRATIVO_PDF: "Abrir o demonstrativo em PDF (nosso layout)",
  URL: "Endereço fixo (ex.: WhatsApp de atendimento)",
};

export interface BotaoEmailConfig {
  mostrar: boolean;
  texto: string;
  acao: AcaoBotao;
  /** Só usado quando `acao === "URL"`. */
  url: string;
}

/** O que o email desenha: texto e link já resolvidos para UMA cobrança. */
export interface BotaoEmail {
  texto: string;
  link: string;
}

/** Exatamente o botão que existia antes desta configuração. */
export const BOTAO_PADRAO: BotaoEmailConfig = {
  mostrar: true,
  texto: "Pagar por PIX ou boleto",
  acao: "PAGINA_FATURA",
  url: "",
};

const TEXTO_MAX = 40;

/**
 * Valida o que veio da tela. Devolve a config normalizada ou a frase de erro
 * para o operador — mesma postura dos textos: recusar na tela, não no cliente.
 */
export function validarBotaoEmail(
  raw: unknown,
): { ok: true; valor: BotaoEmailConfig } | { ok: false; erro: string } {
  const r = (raw ?? {}) as Partial<Record<keyof BotaoEmailConfig, unknown>>;
  const mostrar = r.mostrar !== false;
  const texto = typeof r.texto === "string" ? r.texto.trim() : "";
  const acao = ACOES_BOTAO.includes(r.acao as AcaoBotao) ? (r.acao as AcaoBotao) : null;
  const url = typeof r.url === "string" ? r.url.trim() : "";

  if (!acao) return { ok: false, erro: "Escolha o que o botão do email abre." };
  if (mostrar && !texto) return { ok: false, erro: "O texto do botão do email está vazio." };
  if (texto.length > TEXTO_MAX) {
    return { ok: false, erro: `O texto do botão tem mais de ${TEXTO_MAX} caracteres.` };
  }
  if (mostrar && acao === "URL") {
    if (!/^https:\/\/\S+$/i.test(url)) {
      return { ok: false, erro: "O endereço do botão precisa começar com https://" };
    }
  }
  return { ok: true, valor: { mostrar, texto: texto || BOTAO_PADRAO.texto, acao, url } };
}

export async function getBotaoEmail(): Promise<BotaoEmailConfig> {
  const bruto = await getTextSetting(APP_SETTING_KEYS.cobrancaBotaoEmail);
  if (!bruto) return { ...BOTAO_PADRAO };
  try {
    const v = validarBotaoEmail(JSON.parse(bruto));
    return v.ok ? v.valor : { ...BOTAO_PADRAO };
  } catch {
    return { ...BOTAO_PADRAO };
  }
}

export async function setBotaoEmail(cfg: BotaoEmailConfig): Promise<void> {
  await setTextSetting(APP_SETTING_KEYS.cobrancaBotaoEmail, JSON.stringify(cfg));
}

/** O que se precisa da cobrança para resolver o link. */
export interface BillingParaBotao {
  tokenPublico: string | null;
  asaasChargeId: string | null;
  asaasInvoiceUrl: string | null;
  installments: string | null;
}

/**
 * O botão de UMA cobrança: `null` quando o operador escolheu não mostrar.
 *
 * `linkPadrao` é o link que o email já usava (nossa página, ou a do Asaas para
 * cobrança antiga sem token) — é para onde tudo cai quando a ação não resolve.
 */
export async function resolverBotaoEmail(
  cfg: BotaoEmailConfig,
  billing: BillingParaBotao,
  linkPadrao: string | null,
): Promise<BotaoEmail | null> {
  if (!cfg.mostrar) return null;
  const link = (await linkDaAcao(cfg, billing)) ?? linkPadrao;
  return link ? { texto: cfg.texto, link } : null;
}

async function linkDaAcao(
  cfg: BotaoEmailConfig,
  b: BillingParaBotao,
): Promise<string | null> {
  switch (cfg.acao) {
    case "PAGINA_FATURA":
      return null; // o padrão já é a nossa página
    case "URL":
      return cfg.url || null;
    case "FATURA_ASAAS":
      return b.asaasInvoiceUrl ?? primeiraParcelaAberta(b)?.asaasInvoiceUrl ?? null;
    case "DEMONSTRATIVO_PDF":
      // Rota pública que serve o PDF `inline` (abre na tela).
      return b.tokenPublico && process.env.APP_BASE_URL
        ? `${(process.env.APP_BASE_URL).replace(/\/+$/, "")}/api/fatura/${b.tokenPublico}/demonstrativo`
        : null;
    case "BOLETO_PDF": {
      // O banco não guarda o `bankSlipUrl` — pergunta ao Asaas na hora. Falhou,
      // cai no padrão: o email não pode deixar de sair por causa do botão.
      const chargeId = b.asaasChargeId ?? primeiraParcelaAberta(b)?.asaasChargeId ?? null;
      if (!chargeId) return null;
      try {
        const p = await getPayment(chargeId);
        return p.bankSlipUrl ?? null;
      } catch (err) {
        console.error("[cobranca-botao] bankSlipUrl indisponível:", err);
        return null;
      }
    }
  }
}

function primeiraParcelaAberta(b: BillingParaBotao) {
  const parcelas = parseInstallments(b.installments);
  // Boleto da outra pessoa (cobrança dividida) nunca vai no email do titular.
  return parcelas?.find((p) => !p.pagador && !p.pagoEm && p.asaasChargeId) ?? null;
}
