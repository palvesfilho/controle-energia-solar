const SANDBOX_URL = "https://api-sandbox.asaas.com/v3";
const PRODUCTION_URL = "https://api.asaas.com/v3";

export type AsaasBillingType = "BOLETO" | "PIX" | "CREDIT_CARD" | "UNDEFINED";

export interface AsaasCustomerInput {
  name: string;
  cpfCnpj: string;
  email?: string | null;
  phone?: string | null;
  mobilePhone?: string | null;
  postalCode?: string | null;
  address?: string | null;
  addressNumber?: string | null;
  complement?: string | null;
  externalReference?: string | null;
  /**
   * Silencia TODAS as notificações do Asaas para este pagador.
   *
   * 🚨 **Não confundir com o `notificationDisabled` da COBRANÇA.** Em 06/09/2026
   * emitimos uma cobrança de teste com o campo da cobrança ligado e o cliente
   * recebeu DOIS emails: o nosso e o do Asaas. O motivo: quem decide se o email
   * sai é o cadastro do PAGADOR, que nasce com tudo ligado
   * (`PAYMENT_CREATED`, `SEND_LINHA_DIGITAVEL`, `PAYMENT_DUEDATE_WARNING`,
   * `PAYMENT_OVERDUE`, ...). Desligar só na cobrança não silencia nada.
   */
  notificationDisabled?: boolean;
}

export interface AsaasCustomer {
  id: string;
  name: string;
  cpfCnpj: string;
  email?: string | null;
  /**
   * Notificações do Asaas para ESTE pagador. É aqui que a régua vale de fato —
   * ver o comentário em `getOrCreateCustomer`.
   */
  notificationDisabled?: boolean;
}

export interface AsaasPaymentInput {
  customer: string;
  billingType: AsaasBillingType;
  value: number;
  dueDate: string; // YYYY-MM-DD
  description?: string;
  externalReference?: string;
  // true desabilita os e-mails/notificações padrão do Asaas (usado quando o operador
  // optou por não notificar por email nesta cobrança).
  notificationDisabled?: boolean;
  // Vincula esta cobrança a uma autorização de Pix Automático já ativa. Quando
  // presente, a cobrança é debitada automaticamente da conta do pagador (sem
  // ação dele). Deve ser criada de 2 a 10 dias úteis antes do vencimento.
  pixAutomaticAuthorizationId?: string;
  /**
   * Multa por atraso. `PERCENTAGE` = % do valor; `FIXED` = reais.
   *
   * 🪤 **Omitir e mandar zero NÃO são a mesma coisa.** A conta do Asaas tem
   * multa e juros globais no painel, e a doc diz que enviar estes objetos
   * SOBRESCREVE a configuração de lá. Quem monta o payload decide: ver
   * `encargosParaAsaas` em `lib/cobranca-textos.ts`, que devolve `{}` quando o
   * operador não configurou nada.
   */
  fine?: { value: number; type: "PERCENTAGE" | "FIXED" };
  /** Juros de mora. `value` é percentual AO MÊS — a API não aceita outro tipo. */
  interest?: { value: number };
}

export interface AsaasPayment {
  id: string;
  status: string;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  dueDate: string;
  /** Dia em que a cobrança nasceu no Asaas, "YYYY-MM-DD". */
  dateCreated?: string;
  value: number;
  netValue?: number;
  billingType: string;
  deleted?: boolean;  // true quando a cobrança foi apagada/cancelada pelo Asaas
}

export class AsaasError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function getConfig() {
  const apiKey = process.env.ASAAS_API_KEY;
  if (!apiKey) throw new AsaasError(500, null, "ASAAS_API_KEY não configurado");
  const env = (process.env.ASAAS_ENV || "sandbox").toLowerCase();
  const baseUrl = env === "production" ? PRODUCTION_URL : SANDBOX_URL;
  return { apiKey, baseUrl };
}

async function asaasFetch<T>(
  path: string,
  init: RequestInit & { method: string; body?: string },
): Promise<T> {
  const { apiKey, baseUrl } = getConfig();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      access_token: apiKey,
      "User-Agent": "GestorCreditos/1.0",
    },
    cache: "no-store",
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const detail =
      body?.errors?.[0]?.description ||
      body?.errors?.[0]?.code ||
      body?.message ||
      `HTTP ${res.status}`;
    throw new AsaasError(res.status, body, detail);
  }
  return body as T;
}

function sanitizeDoc(doc: string): string {
  return doc.replace(/\D/g, "");
}

export async function findCustomerByCpfCnpj(cpfCnpj: string): Promise<AsaasCustomer | null> {
  const doc = sanitizeDoc(cpfCnpj);
  const r = await asaasFetch<{ data: AsaasCustomer[] }>(
    `/customers?cpfCnpj=${encodeURIComponent(doc)}`,
    { method: "GET" },
  );
  return r.data?.[0] ?? null;
}

export async function createCustomer(input: AsaasCustomerInput): Promise<AsaasCustomer> {
  const payload: Record<string, unknown> = {
    name: input.name,
    cpfCnpj: sanitizeDoc(input.cpfCnpj),
  };
  if (input.notificationDisabled !== undefined) {
    payload.notificationDisabled = input.notificationDisabled;
  }
  if (input.email) payload.email = input.email;
  if (input.phone) payload.phone = input.phone;
  if (input.mobilePhone) payload.mobilePhone = input.mobilePhone;
  if (input.postalCode) payload.postalCode = sanitizeDoc(input.postalCode);
  if (input.address) payload.address = input.address;
  if (input.addressNumber) payload.addressNumber = input.addressNumber;
  if (input.complement) payload.complement = input.complement;
  if (input.externalReference) payload.externalReference = input.externalReference;

  return asaasFetch<AsaasCustomer>("/customers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Atualiza um pagador já existente. Usado só para acertar o
 * `notificationDisabled` — não mexemos em nome, email ou endereço de cadastro
 * que já está no Asaas, porque lá pode ter sido corrigido à mão.
 */
export async function updateCustomer(
  id: string,
  patch: { notificationDisabled?: boolean },
): Promise<AsaasCustomer> {
  return asaasFetch<AsaasCustomer>(`/customers/${id}`, {
    method: "POST",
    body: JSON.stringify(patch),
  });
}

/**
 * Encontra o pagador pelo CPF/CNPJ ou cria.
 *
 * 🔑 **O pagador ENCONTRADO também é corrigido.** Um cliente que já foi cobrado
 * antes existe no Asaas com as notificações LIGADAS, e criar novas cobranças
 * para ele continuaria gerando o email duplicado para sempre. Por isso, quando
 * pedimos silêncio e o cadastro de lá discorda, atualizamos.
 */
export async function getOrCreateCustomer(input: AsaasCustomerInput): Promise<AsaasCustomer> {
  const found = await findCustomerByCpfCnpj(input.cpfCnpj);
  if (!found) return createCustomer(input);

  if (
    input.notificationDisabled !== undefined &&
    found.notificationDisabled !== input.notificationDisabled
  ) {
    try {
      return await updateCustomer(found.id, {
        notificationDisabled: input.notificationDisabled,
      });
    } catch (err) {
      // Não derruba a emissão por causa disto: o pior caso é o cliente receber
      // um email a mais, não deixar de ser cobrado.
      console.error("[asaas] falha ao silenciar notificações do pagador:", err);
    }
  }
  return found;
}

export async function createPayment(input: AsaasPaymentInput): Promise<AsaasPayment> {
  return asaasFetch<AsaasPayment>("/payments", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getPayment(id: string): Promise<AsaasPayment> {
  return asaasFetch<AsaasPayment>(`/payments/${id}`, { method: "GET" });
}

/** Cobrança como vem na LISTAGEM do Asaas (só os campos que o sistema lê). */
export interface AsaasPaymentListItem {
  id: string;
  customer: string;
  value: number;
  netValue?: number;
  status: string;
  billingType: string;
  dueDate: string; // YYYY-MM-DD
  paymentDate: string | null;
  clientPaymentDate: string | null;
  confirmedDate?: string | null;
  description: string | null;
  externalReference: string | null;
  invoiceUrl?: string | null;
  deleted?: boolean;
  dateCreated?: string | null; // YYYY-MM-DD
  /** Id do parcelamento, quando a cobrança é parcela. */
  installment?: string | null;
}

/**
 * Lê UMA cobrança no formato da listagem (só leitura). Cobrança excluída no
 * Asaas continua respondendo, com `deleted: true`.
 */
export async function getPaymentItem(id: string): Promise<AsaasPaymentListItem> {
  return asaasFetch<AsaasPaymentListItem>(`/payments/${id}`, { method: "GET" });
}

/**
 * Lista TODAS as cobranças que casam com o filtro (pagina sozinha, 100 por vez).
 * Só leitura. Filtros na sintaxe da API, ex.: { "dueDate[ge]": "2026-12-01" }.
 * Inclui as criadas direto no painel do Asaas — não só as do sistema.
 */
export async function listPayments(
  filtros: Record<string, string>,
): Promise<AsaasPaymentListItem[]> {
  const out: AsaasPaymentListItem[] = [];
  for (let offset = 0; offset < 20_000; offset += 100) {
    const qs = new URLSearchParams({ ...filtros, limit: "100", offset: String(offset) });
    const r = await asaasFetch<{ data: AsaasPaymentListItem[]; hasMore: boolean }>(
      `/payments?${qs.toString()}`,
      { method: "GET" },
    );
    out.push(...(r.data ?? []));
    if (!r.hasMore) break;
  }
  return out;
}

/** Saldo disponível da conta agora (só leitura). */
export async function getBalance(): Promise<number> {
  const r = await asaasFetch<{ balance: number }>("/finance/balance", { method: "GET" });
  return r.balance;
}

/** Movimento do extrato da conta (GET /financialTransactions). */
export interface AsaasFinancialTransaction {
  id: string;
  value: number;
  /** Saldo da conta logo depois deste movimento. */
  balance: number;
  type: string;
  date: string; // YYYY-MM-DD
  description: string | null;
  /** Cobrança que gerou o movimento (crédito de boleto/Pix, taxa da cobrança). */
  paymentId?: string | null;
}

/**
 * Extrato da conta entre duas datas (inclusive), só leitura, paginado.
 * A API devolve do MAIS NOVO para o MAIS ANTIGO — conferido em 17/12/2026:
 * nessa ordem `anterior.balance = atual.balance - atual.value` sem quebra.
 */
export async function listFinancialTransactions(
  startDate: string,
  finishDate: string,
): Promise<AsaasFinancialTransaction[]> {
  const out: AsaasFinancialTransaction[] = [];
  for (let offset = 0; offset < 20_000; offset += 100) {
    const qs = new URLSearchParams({ startDate, finishDate, limit: "100", offset: String(offset) });
    const r = await asaasFetch<{ data: AsaasFinancialTransaction[]; hasMore: boolean }>(
      `/financialTransactions?${qs.toString()}`,
      { method: "GET" },
    );
    out.push(...(r.data ?? []));
    if (!r.hasMore) break;
  }
  return out;
}

/** Configuração de um webhook da conta (só leitura). */
export interface AsaasWebhookConfig {
  url: string;
  enabled: boolean;
  /** true = o Asaas pausou a fila depois de falhas seguidas de entrega. */
  interrupted: boolean;
}

export async function listWebhooks(): Promise<AsaasWebhookConfig[]> {
  const r = await asaasFetch<{ data: AsaasWebhookConfig[] }>("/webhooks", { method: "GET" });
  return r.data ?? [];
}

export async function getCustomer(id: string): Promise<AsaasCustomer> {
  return asaasFetch<AsaasCustomer>(`/customers/${id}`, { method: "GET" });
}

export interface AsaasDeleteResult {
  deleted: boolean;
  id: string;
}

export async function deletePayment(id: string): Promise<AsaasDeleteResult> {
  return asaasFetch<AsaasDeleteResult>(`/payments/${id}`, { method: "DELETE" });
}

export interface AsaasIdentificationField {
  identificationField?: string;
  nossoNumero?: string;
  barCode?: string;
}

export async function getIdentificationField(id: string): Promise<AsaasIdentificationField> {
  return asaasFetch<AsaasIdentificationField>(`/payments/${id}/identificationField`, { method: "GET" });
}

export interface AsaasPixQrCode {
  encodedImage?: string; // base64 PNG
  payload?: string;
  expirationDate?: string;
}

export async function getPixQrCode(id: string): Promise<AsaasPixQrCode> {
  return asaasFetch<AsaasPixQrCode>(`/payments/${id}/pixQrCode`, { method: "GET" });
}

export interface AsaasReceiveInCashInput {
  paymentDate: string; // YYYY-MM-DD
  value: number;
  notifyCustomer?: boolean;
}

/**
 * Marca uma cobrança como recebida fora da plataforma do Asaas (PIX direto,
 * dinheiro, transferência) — equivalente ao "Confirmar recebimento em dinheiro"
 * no painel. Dispara webhook PAYMENT_RECEIVED_IN_CASH.
 */
export async function receivePaymentInCash(
  id: string,
  input: AsaasReceiveInCashInput,
): Promise<AsaasPayment> {
  return asaasFetch<AsaasPayment>(`/payments/${id}/receiveInCash`, {
    method: "POST",
    body: JSON.stringify({
      paymentDate: input.paymentDate,
      value: input.value,
      notifyCustomer: input.notifyCustomer ?? false,
    }),
  });
}

// ============================================================================
// Pix Automático — débito recorrente autorizado (mandato do Banco Central).
// Fluxo: cria a autorização + QR do 1º pagamento (consentimento) → cliente paga
// o QR → autorização vira ACTIVE → cria cobranças recorrentes vinculadas
// (`pixAutomaticAuthorizationId`), de 2 a 10 dias úteis antes do vencimento.
// ============================================================================

export type AsaasPixAutomaticFrequency =
  | "WEEKLY"
  | "MONTHLY"
  | "QUARTERLY"
  | "SEMIANNUALLY"
  | "ANNUALLY";

export interface AsaasPixAutomaticAuthorizationInput {
  customerId: string;
  /** Identificador do contrato/objeto (máx. 35 chars). Ex.: id da UC/billing. */
  contractId: string;
  frequency: AsaasPixAutomaticFrequency;
  /** Início da validade da autorização (YYYY-MM-DD). */
  startDate: string;
  /** Fim da validade (YYYY-MM-DD). Omitido = indeterminado. */
  finishDate?: string;
  /** Valor fixo das cobranças. Omitir quando for valor variável. */
  value?: number;
  /** Piso mínimo (só pra autorização de valor variável). */
  minLimitValue?: number;
  description?: string;
  /** MANUAL (default): você cria cada cobrança. SUBSCRIPTION: o Asaas gera. */
  paymentCreationMode?: "MANUAL" | "SUBSCRIPTION";
  /** Política de retentativa em caso de falha. */
  retryPolicy?: "NOT_ALLOWED" | "ALLOW_THREE_IN_SEVEN_DAYS";
  /** Cobrança imediata que serve de consentimento (gera o 1º QR). */
  immediateQrCode: {
    value: number;
    dueDate: string; // YYYY-MM-DD
    description?: string;
  };
}

export interface AsaasPixAutomaticAuthorization {
  id: string;
  status: string; // PENDING | ACTIVE | REJECTED | CANCELLED ...
  /** Copia-e-cola do QR do 1º pagamento (consentimento). */
  payload?: string | null;
  /** Imagem base64 do QR, quando retornada. */
  encodedImage?: string | null;
  /** Cobrança do 1º pagamento gerada junto. */
  firstPaymentId?: string | null;
}

export async function createPixAutomaticAuthorization(
  input: AsaasPixAutomaticAuthorizationInput,
): Promise<AsaasPixAutomaticAuthorization> {
  return asaasFetch<AsaasPixAutomaticAuthorization>(
    "/pix/automatic/authorizations",
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function getPixAutomaticAuthorization(
  id: string,
): Promise<AsaasPixAutomaticAuthorization> {
  return asaasFetch<AsaasPixAutomaticAuthorization>(
    `/pix/automatic/authorizations/${id}`,
    { method: "GET" },
  );
}

export async function cancelPixAutomaticAuthorization(
  id: string,
): Promise<AsaasPixAutomaticAuthorization> {
  return asaasFetch<AsaasPixAutomaticAuthorization>(
    `/pix/automatic/authorizations/${id}`,
    { method: "DELETE" },
  );
}

// ===================== Assinaturas (cobrança recorrente) =====================
// Usadas pelo acesso MENSAL ao portal do cliente Brasil Solar. Cada ciclo o
// Asaas gera uma cobrança nova (mesmos eventos de webhook PAYMENT_*), com o
// campo `subscription` apontando pra assinatura. O externalReference definido
// aqui se propaga pras cobranças geradas.

export type AsaasSubscriptionCycle =
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "QUARTERLY"
  | "SEMIANNUALLY"
  | "YEARLY";

export interface AsaasSubscriptionInput {
  customer: string;
  billingType: AsaasBillingType;
  value: number;
  nextDueDate: string; // YYYY-MM-DD — vencimento da 1ª cobrança
  cycle: AsaasSubscriptionCycle;
  description?: string;
  externalReference?: string;
}

export interface AsaasSubscription {
  id: string;
  status: string;
  customer: string;
  value: number;
  cycle: string;
  nextDueDate?: string;
  deleted?: boolean;
}

export async function createSubscription(
  input: AsaasSubscriptionInput,
): Promise<AsaasSubscription> {
  return asaasFetch<AsaasSubscription>("/subscriptions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getSubscription(id: string): Promise<AsaasSubscription> {
  return asaasFetch<AsaasSubscription>(`/subscriptions/${id}`, { method: "GET" });
}

/**
 * Lista as cobranças geradas por uma assinatura. A primeira (mais antiga) é a
 * que carrega o `invoiceUrl` do checkout inicial que mandamos pro cliente.
 */
export async function listSubscriptionPayments(
  id: string,
): Promise<AsaasPayment[]> {
  const r = await asaasFetch<{ data: AsaasPayment[] }>(
    `/subscriptions/${id}/payments`,
    { method: "GET" },
  );
  return r.data ?? [];
}

export interface AsaasDeleteSubscriptionResult {
  deleted: boolean;
  id: string;
}

export async function deleteSubscription(
  id: string,
): Promise<AsaasDeleteSubscriptionResult> {
  return asaasFetch<AsaasDeleteSubscriptionResult>(`/subscriptions/${id}`, {
    method: "DELETE",
  });
}
