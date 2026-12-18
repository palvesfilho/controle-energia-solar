import { getBalance, listFinancialTransactions, type AsaasFinancialTransaction } from "@/lib/asaas";

/**
 * Extrato e saldo da conta da ASSOCIAÇÃO no Asaas — a fonte do REALIZADO no
 * Fluxo de Caixa.
 *
 * Decisão do Paulo em 17/12/2026: o Fluxo de Caixa olha SÓ o que acontece
 * dentro da conta da Associação no Asaas, não outros bancos. Então o que
 * entrou/saiu vem daqui (GET /financialTransactions), e não do que foi
 * marcado como pago no Gestor (que pode ter saído do C6, por exemplo).
 *
 * A API devolve o extrato do MAIS NOVO para o MAIS ANTIGO, e cada movimento
 * traz o saldo logo depois dele — conferido em 17/12/2026: nessa ordem
 * `anterior.balance = atual.balance - atual.value`, sem quebra.
 */

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, ExtratoConta>();

export interface ExtratoConta {
  em: number;
  saldoAgora: number;
  /** Do 1º dia pedido até HOJE, mais novo → mais antigo. */
  tx: AsaasFinancialTransaction[];
}

/**
 * Extrato do dia `iniKey` até hoje + saldo de agora. Pega até HOJE (e não só
 * até o fim do mês) porque é isso que liga o saldo de agora ao saldo de
 * qualquer dia do mês, sem lacuna.
 */
export async function extratoDesde(iniKey: string, hojeKey: string, forcar = false): Promise<ExtratoConta> {
  const c = cache.get(iniKey);
  if (!forcar && c && Date.now() - c.em < CACHE_MS) return c;
  const [saldoAgora, tx] = await Promise.all([
    getBalance(),
    iniKey > hojeKey ? Promise.resolve([] as AsaasFinancialTransaction[]) : listFinancialTransactions(iniKey, hojeKey),
  ]);
  const novo = { em: Date.now(), saldoAgora, tx };
  cache.set(iniKey, novo);
  return novo;
}

/** Saldo da conta no começo do dia `iniKey` (antes do 1º movimento dele). */
export function saldoAntesDe(ext: ExtratoConta, iniKey: string): number {
  const doPeriodo = ext.tx.filter((t) => t.date >= iniKey);
  const maisAntigo = doPeriodo.at(-1);
  return maisAntigo ? round2(maisAntigo.balance - maisAntigo.value) : ext.saldoAgora;
}

export type GrupoSaida = "CONTA_ENERGIA" | "INVESTIDOR" | "TAXA" | "OUTRO";

/**
 * Para onde foi uma SAÍDA do extrato.
 *  - taxa do Asaas: tipo terminado em `_FEE`;
 *  - conta de energia: boleto pago (BILL_PAYMENT) ou Pix para a RGE/CPFL;
 *  - repasse: Pix/transferência cujo favorecido bate com um investidor;
 *  - o resto: "outras saídas", com a descrição do extrato.
 */
export function grupoDaSaida(t: AsaasFinancialTransaction, investidores: NomeInvestidor[]): { grupo: GrupoSaida; investidor?: string } {
  if (t.type.endsWith("_FEE")) return { grupo: "TAXA" };
  const desc = normalizar(t.description ?? "");
  if (t.type === "BILL_PAYMENT" || /\b(RGE|CPFL)\b/.test(desc)) return { grupo: "CONTA_ENERGIA" };
  const fav = favorecido(desc);
  if (fav.length > 0) {
    const inv = investidores.find((i) => fav.every((p) => i.tokens.has(p)));
    if (inv) return { grupo: "INVESTIDOR", investidor: inv.nome };
  }
  return { grupo: "OUTRO" };
}

export interface NomeInvestidor {
  nome: string;
  tokens: Set<string>;
}

export function prepararInvestidores(nomes: string[]): NomeInvestidor[] {
  return nomes
    .filter(Boolean)
    .map((nome) => ({ nome, tokens: new Set(normalizar(nome).split(/\s+/).filter((p) => p.length > 2)) }));
}

/**
 * "TRANSACAO VIA PIX COM CHAVE PARA SIDINEI JOSE ..." → ["SIDINEI", "JOSE"].
 * MEI vem com o CNPJ antes do nome ("PARA 59.722.879 GENECI ...") — números
 * são pulados.
 */
function favorecido(desc: string): string[] {
  const m = desc.match(/\bPARA\s+(.+)$/);
  if (!m) return [];
  return m[1].split(/\s+/).filter((p) => p.length > 2 && /^[A-Z]+$/.test(p)).slice(0, 2);
}

function normalizar(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
