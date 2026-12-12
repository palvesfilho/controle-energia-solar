import crypto from "crypto";

/**
 * Adapter SolisCloud (Platform API v2).
 *
 * Autenticação: cada POST leva `Authorization: API <KeyID>:<assinatura>`, com a
 * assinatura = base64(HMAC-SHA1(KeySecret, "POST\n<Content-MD5>\napplication/json\n<Date>\n<path>")).
 * Não há login/senha nem token: a chave é pedida no portal SolisCloud
 * (Conta → Configurações básicas → Gerenciamento de API).
 *
 * Validado ao vivo em 10/12/2026 contra a conta da empresa (6 usinas):
 *   - `/v1/api/userStationList`  lista as usinas (paginado, até 100)
 *   - `/v1/api/stationDetail`    status (1 online · 2 offline · 3 alarme),
 *                                 dayEnergy, dataTimestamp (ms) da última leitura
 *   - `/v1/api/stationMonth`     1 linha por dia do mês, `energy` em kWh
 *   - `/v1/api/stationYear`      1 linha por mês
 *   - `/v1/api/stationDay`       curva de ~5 min, `power` × `powerPec` em `powerStr`
 *
 * 🔑 UNIDADES: a Solis devolve o número cru + um multiplicador (`*Pec`) + a
 * unidade (`*Str`). Medido: `power: 74380, powerPec: "0.001", powerStr: "kW"`
 * = 74,38 kW. E o `stationYear` veio com `energy: 17250.1, energyStr: "MWh"` —
 * só faz sentido aplicando o Pec. Por isso TODO valor passa por `valorEm()`;
 * ler o número cru já inverteu a unidade em outro fabricante.
 */

const BASE_URL = (process.env.SOLIS_API_URL || "https://www.soliscloud.com:13333").replace(/\/+$/, "");

/**
 * A SolisCloud limita a frequência por chave (a doc fala em ~2 req/s por
 * endpoint). A frota é pequena, então tudo passa por uma fila única com
 * intervalo mínimo — mais lento, mas sem recusa calada no meio de um lote.
 */
const INTERVALO_MIN_MS = 600;
let fila: Promise<unknown> = Promise.resolve();
let ultimaChamada = 0;

export class SolisApiError extends Error {
  constructor(
    message: string,
    public code?: string,
    public status?: number,
  ) {
    super(message);
    this.name = "SolisApiError";
  }
}

function credenciais(): { keyId: string; secret: string } {
  const keyId = process.env.SOLIS_KEY_ID;
  const secret = process.env.SOLIS_KEY_SECRET;
  if (!keyId || !secret) {
    throw new SolisApiError("Credencial Solis não configurada (SOLIS_KEY_ID / SOLIS_KEY_SECRET)");
  }
  return { keyId, secret };
}

interface SolisEnvelope<T> {
  success?: boolean;
  code?: string;
  msg?: string;
  data?: T;
}

async function chamar<T>(path: string, body: object): Promise<T> {
  const { keyId, secret } = credenciais();
  const json = JSON.stringify(body);
  const md5 = crypto.createHash("md5").update(json).digest("base64");
  const date = new Date().toUTCString();
  const assinatura = crypto
    .createHmac("sha1", secret)
    .update(`POST\n${md5}\napplication/json\n${date}\n${path}`)
    .digest("base64");

  const res = await fetch(BASE_URL + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json;charset=UTF-8",
      "Content-MD5": md5,
      Date: date,
      Authorization: `API ${keyId}:${assinatura}`,
    },
    body: json,
    cache: "no-store",
  });

  const texto = await res.text();
  let env: SolisEnvelope<T>;
  try {
    env = JSON.parse(texto) as SolisEnvelope<T>;
  } catch {
    throw new SolisApiError(`Solis ${path}: resposta não-JSON (HTTP ${res.status})`, undefined, res.status);
  }
  // `code: "0"` é o único sucesso. Qualquer outro (assinatura, frequência,
  // usina fora da chave) vira ERRO — nunca "lista vazia", que se confundiria
  // com usina sem geração.
  if (!res.ok || env.code !== "0" || env.success === false) {
    throw new SolisApiError(
      `Solis ${path}: ${env.msg ?? "erro"} (code ${env.code ?? "?"}, HTTP ${res.status})`,
      env.code,
      res.status,
    );
  }
  return env.data as T;
}

/** Serializa as chamadas com o intervalo mínimo entre elas. */
function solisFetch<T>(path: string, body: object): Promise<T> {
  const p = fila.then(async () => {
    const espera = ultimaChamada + INTERVALO_MIN_MS - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimaChamada = Date.now();
    return chamar<T>(path, body);
  });
  fila = p.catch(() => undefined);
  return p;
}

// ============================================================
// Unidades
// ============================================================

const FATOR_ENERGIA_KWH: Record<string, number> = { wh: 0.001, kwh: 1, mwh: 1000, gwh: 1_000_000 };
const FATOR_POTENCIA_W: Record<string, number> = { w: 1, kw: 1000, mw: 1_000_000 };

function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return parseFloat(v.replace(/,/g, ""));
  return NaN;
}

/**
 * Valor cru × Pec, convertido para a unidade-alvo pela tabela. Devolve NaN
 * quando a unidade é desconhecida — melhor não gravar do que gravar ×1000 errado.
 */
function valorEm(
  bruto: unknown,
  pec: unknown,
  unidade: unknown,
  tabela: Record<string, number>,
): number {
  const v = num(bruto);
  if (!Number.isFinite(v)) return NaN;
  const p = pec == null || pec === "" ? 1 : num(pec);
  const u = String(unidade ?? "").trim().toLowerCase();
  const fator = u === "" ? undefined : tabela[u];
  if (fator == null || !Number.isFinite(p)) return NaN;
  return v * p * fator;
}

const energiaKwh = (v: unknown, pec: unknown, str: unknown) => valorEm(v, pec, str, FATOR_ENERGIA_KWH);
const potenciaW = (v: unknown, pec: unknown, str: unknown) => valorEm(v, pec, str, FATOR_POTENCIA_W);

// ============================================================
// Tipos públicos (mesmo contrato das outras plataformas)
// ============================================================

export interface SolisStation {
  plantId: string;
  name: string;
  capacityKwp: number;
  /** 1 online · 2 offline · 3 alarme */
  state: number | null;
  /** UF de 2 letras quando o estado veio por extenso e é reconhecido. */
  uf?: string;
  /** Bairro/localidade como a Solis devolve — NÃO é cidade confiável. */
  localidade?: string;
  address?: string;
}

export interface DailyGeneration {
  day: number;
  date: Date;
  energyKwh: number;
}

export interface PlantStatus {
  plantId: string;
  isOnline: boolean;
  /** 1 online · 2 offline · 3 alarme (cru da Solis) */
  state: number | null;
  dayPowerKwh: number;
  currentPowerKw: number;
  capacityKwp: number;
  /** Instante da última leitura enviada pelo datalogger. */
  ultimaLeitura: Date | null;
}

export interface PontoCurva {
  /** Instante UTC do ponto. */
  t: Date;
  potenciaW: number;
}

// ============================================================
// Estações
// ============================================================

const UF_POR_NOME: Record<string, string> = {
  "rio grande do sul": "RS", "santa catarina": "SC", "parana": "PR", "paraná": "PR",
  "sao paulo": "SP", "são paulo": "SP", "rio de janeiro": "RJ", "minas gerais": "MG",
  "mato grosso do sul": "MS", "mato grosso": "MT", "goias": "GO", "goiás": "GO",
  "espirito santo": "ES", "espírito santo": "ES", "bahia": "BA", "distrito federal": "DF",
};

/** "State of Rio Grande do Sul" → "RS". Só nome reconhecido; não chuta. */
function ufDoEstado(s: unknown): string | undefined {
  if (typeof s !== "string") return undefined;
  const nome = s.replace(/^state of\s+/i, "").trim().toLowerCase();
  return UF_POR_NOME[nome];
}

interface RawStation {
  id: string;
  stationName?: string;
  capacity?: number | string;
  capacityStr?: string;
  state?: number;
  regionStr?: string;
  cityStr?: string;
  countyStr?: string;
  addr?: string;
}

function capacidadeKwp(s: { capacity?: unknown; capacityStr?: unknown }): number {
  const v = num(s.capacity);
  if (!Number.isFinite(v)) return 0;
  const u = String(s.capacityStr ?? "kWp").toLowerCase();
  if (u === "wp") return v / 1000;
  if (u === "mwp") return v * 1000;
  return v;
}

/** Todas as usinas que a chave enxerga. */
export async function getAllStations(): Promise<SolisStation[]> {
  const out: SolisStation[] = [];
  for (let pageNo = 1; pageNo <= 100; pageNo++) {
    const data = await solisFetch<{ page?: { records?: RawStation[]; total?: number } }>(
      "/v1/api/userStationList",
      { pageNo, pageSize: 100 },
    );
    const recs = data?.page?.records ?? [];
    for (const r of recs) {
      out.push({
        plantId: String(r.id),
        name: (r.stationName ?? "").trim() || String(r.id),
        capacityKwp: capacidadeKwp(r),
        state: typeof r.state === "number" ? r.state : null,
        uf: ufDoEstado(r.regionStr),
        // ⚠️ `cityStr` veio com o nome do ESTADO e `countyStr` com BAIRRO
        // (Camobi, Tomazetti) nas 6 usinas medidas em 10/12/26 — nenhum dos
        // dois é cidade confiável, então não alimenta `cidade`. Vai só como
        // referência para a observação do cadastro.
        localidade: r.countyStr || undefined,
        address: r.addr || undefined,
      });
    }
    if (recs.length < 100) break;
  }
  return out;
}

interface RawDetail {
  id: string;
  stationName?: string;
  state?: number;
  power?: number | string;
  powerPec?: string;
  powerStr?: string;
  dayEnergy?: number | string;
  dayEnergyPec?: string;
  dayEnergyStr?: string;
  capacity?: number | string;
  capacityStr?: string;
  dataTimestamp?: string | number;
}

export async function getPlantStatus(plantId: string): Promise<PlantStatus> {
  const d = await solisFetch<RawDetail>("/v1/api/stationDetail", { id: plantId });
  const ts = num(d.dataTimestamp);
  const w = potenciaW(d.power, d.powerPec, d.powerStr);
  const kwh = energiaKwh(d.dayEnergy, d.dayEnergyPec, d.dayEnergyStr);
  return {
    plantId,
    state: typeof d.state === "number" ? d.state : null,
    // Status pelo próprio portal: 1 = online. "Alarme" (3) ainda está
    // comunicando, mas não é "tudo certo" — fica fora do online de propósito.
    isOnline: d.state === 1,
    dayPowerKwh: Number.isFinite(kwh) ? kwh : 0,
    currentPowerKw: Number.isFinite(w) ? w / 1000 : 0,
    capacityKwp: capacidadeKwp(d),
    ultimaLeitura: Number.isFinite(ts) && ts > 0 ? new Date(ts) : null,
  };
}

// ============================================================
// Geração
// ============================================================

interface RawDia {
  dateStr?: string;
  energy?: number | string;
  energyPec?: string;
  energyStr?: string;
}

// ------------------------------------------------------------
// Reserva pelo INVERSOR — medido em 12/12/2026 (usina EDGAR)
// ------------------------------------------------------------
// O resumo diário da Solis (`stationMonth`, e também o `inverterMonth`) NÃO é
// refeito quando o datalogger reenvia dados guardados: no EDGAR faltavam
// 19–28/11 e 1–8/12, e 29–30/11 vinham com 0, mas o `inverterDay` tinha os
// pontos de todos esses dias (eToday 135,8 e 144,1 em 29–30/11; contador
// eTotal contínuo, batendo com o visor do inversor em 11/12). Por isso, todo
// dia PASSADO que o resumo omite ou zera é buscado no detalhe de cada inversor.

interface RawInversor {
  id?: string;
  sn?: string;
  fisGenerateTime?: number | string;
}

interface RawPontoInversor {
  eToday?: number | string;
}

interface Inversor {
  id: string;
  sn: string;
  /** Primeiro dado gerado (ms) — antes disso o inversor não existia. */
  inicio: number | null;
}

const TTL_CACHE_MS = 6 * 3_600_000;
const cacheInversores = new Map<string, { em: number; v: Inversor[] }>();
const cacheDiaInversor = new Map<string, { em: number; v: number | null }>();

async function listarInversores(stationId: string): Promise<Inversor[]> {
  const c = cacheInversores.get(stationId);
  if (c && Date.now() - c.em < TTL_CACHE_MS) return c.v;
  const d = await solisFetch<{ page?: { records?: RawInversor[] } } | null>("/v1/api/inverterList", {
    stationId,
    pageNo: 1,
    pageSize: 100,
  });
  const v: Inversor[] = [];
  for (const r of d?.page?.records ?? []) {
    if (!r.id || !r.sn) continue;
    const ini = num(r.fisGenerateTime);
    v.push({ id: String(r.id), sn: String(r.sn), inicio: Number.isFinite(ini) && ini > 0 ? ini : null });
  }
  cacheInversores.set(stationId, { em: Date.now(), v });
  return v;
}

/**
 * kWh de UM inversor num dia BRT ("YYYY-MM-DD"), pelo maior `eToday` dos
 * pontos do dia. `null` = sem pontos (datalogger mudo) — não é zero.
 */
async function energiaDiaInversor(inv: Inversor, dia: string): Promise<number | null> {
  const chave = `${inv.id}|${dia}`;
  const c = cacheDiaInversor.get(chave);
  if (c && Date.now() - c.em < TTL_CACHE_MS) return c.v;
  const pts = await solisFetch<RawPontoInversor[] | null>("/v1/api/inverterDay", {
    id: inv.id,
    sn: inv.sn,
    money: "BRL",
    time: dia,
    timeZone: -3,
  });
  let max: number | null = null;
  for (const p of pts ?? []) {
    // `eToday` do ponto vem em kWh, sem *Str/*Pec (medido: 72,1 = eToday do dia).
    const v = num(p.eToday);
    if (Number.isFinite(v) && v >= 0 && (max == null || v > max)) max = v;
  }
  cacheDiaInversor.set(chave, { em: Date.now(), v: max });
  return max;
}

/** "YYYY-MM-DD" de hoje em BRT (UTC−3). */
function hojeBrt(): string {
  return new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Completa pelo inversor os dias passados do mês que o resumo omitiu ou zerou.
 * Só substitui quando TODOS os inversores da usina responderam o dia — soma
 * parcial gravaria geração a menos como se fosse o dia inteiro.
 */
async function completarPeloInversor(
  plantId: string,
  year: number,
  month: number,
  resumo: DailyGeneration[],
): Promise<DailyGeneration[]> {
  const hoje = hojeBrt();
  const mes = `${year}-${String(month).padStart(2, "0")}`;
  if (`${mes}-01` >= hoje) return resumo;

  const porDia = new Map(resumo.map((d) => [d.day, d]));
  const diasNoMes = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const candidatos: number[] = [];
  for (let day = 1; day <= diasNoMes; day++) {
    if (`${mes}-${String(day).padStart(2, "0")}` >= hoje) break;
    const r = porDia.get(day);
    if (!r || r.energyKwh <= 0) candidatos.push(day);
  }
  if (!candidatos.length) return resumo;

  const inversores = await listarInversores(plantId);
  if (!inversores.length) return resumo;
  const inicios = inversores.map((i) => i.inicio).filter((x): x is number => x != null);
  // Dia BRT em que o primeiro inversor começou a gerar.
  const inicioUsina = inicios.length
    ? new Date(Math.min(...inicios) - 3 * 3_600_000).toISOString().slice(0, 10)
    : null;

  for (const day of candidatos) {
    const dia = `${mes}-${String(day).padStart(2, "0")}`;
    if (inicioUsina && dia < inicioUsina) continue;
    let soma = 0;
    let completo = true;
    for (const inv of inversores) {
      const kwh = await energiaDiaInversor(inv, dia);
      if (kwh == null) {
        completo = false;
        break;
      }
      soma += kwh;
    }
    if (!completo) continue;
    const atual = porDia.get(day);
    if (atual && soma <= atual.energyKwh) continue;
    porDia.set(day, { day, date: new Date(Date.UTC(year, month - 1, day, 12, 0, 0)), energyKwh: soma });
  }
  return [...porDia.values()].sort((a, b) => a.day - b.day);
}

/**
 * Geração diária de um mês. Dia sem linha na Solis NÃO entra (não vira zero):
 * ausência de dado não é ausência de sol. Dia passado omitido/zerado no resumo
 * é completado pelo detalhe do inversor (ver `completarPeloInversor`).
 */
export async function getDailyGeneration(
  plantId: string,
  year: number,
  month: number,
): Promise<DailyGeneration[]> {
  const mes = `${year}-${String(month).padStart(2, "0")}`;
  const data = await solisFetch<RawDia[] | null>("/v1/api/stationMonth", {
    id: plantId,
    money: "BRL",
    month: mes,
    timeZone: -3,
  });
  const out: DailyGeneration[] = [];
  for (const r of data ?? []) {
    if (!r.dateStr?.startsWith(mes)) continue;
    const day = parseInt(r.dateStr.slice(8, 10), 10);
    const kwh = energiaKwh(r.energy, r.energyPec, r.energyStr);
    if (!Number.isFinite(day) || !Number.isFinite(kwh)) continue;
    out.push({ day, date: new Date(Date.UTC(year, month - 1, day, 12, 0, 0)), energyKwh: kwh });
  }
  out.sort((a, b) => a.day - b.day);
  try {
    return await completarPeloInversor(plantId, year, month, out);
  } catch (e) {
    // Reserva falhou: segue com o resumo (o que já era o comportamento antes).
    console.warn(`[solis] ${plantId} ${mes}: reserva pelo inversor falhou — ${e instanceof Error ? e.message : e}`);
    return out;
  }
}

export async function getMonthlyTotal(
  plantId: string,
  year: number,
  month: number,
): Promise<{ totalKwh: number; days: number }> {
  const daily = await getDailyGeneration(plantId, year, month);
  return { totalKwh: daily.reduce((s, d) => s + d.energyKwh, 0), days: daily.length };
}

export async function getRangeTotal(
  plantId: string,
  dateStart: Date,
  dateEnd: Date,
): Promise<{ totalKwh: number; days: number }> {
  const { sumDailyInRange } = await import("./inverter-range");
  return sumDailyInRange(dateStart, dateEnd, (year, month) => getDailyGeneration(plantId, year, month));
}

/**
 * Geração mensal de um ano. Soma a série DIÁRIA de cada mês em vez de usar o
 * `stationYear`: o rollup anual veio com unidade inconsistente na medição
 * (MWh × Pec) e em outros fabricantes o rollup já divergiu da série diária.
 */
export async function getMonthlyGeneration(
  plantId: string,
  year: number,
): Promise<{ month: number; totalKwh: number }[]> {
  const agora = new Date();
  const ultimoMes = year < agora.getFullYear() ? 12 : year === agora.getFullYear() ? agora.getMonth() + 1 : 0;
  const out: { month: number; totalKwh: number }[] = [];
  for (let m = 1; m <= ultimoMes; m++) {
    const { totalKwh, days } = await getMonthlyTotal(plantId, year, m);
    if (days > 0) out.push({ month: m, totalKwh });
  }
  return out;
}

interface RawPontoDia {
  time?: number | string;
  timeStr?: string;
  power?: number | string;
  powerPec?: string;
  powerStr?: string;
}

/**
 * Curva de potência de um dia (data-calendário BRT "YYYY-MM-DD").
 *
 * ⚠️ O `time` (ms) da Solis vem DESLOCADO: medido em 10/12/26, o ponto
 * `timeStr: "12:45:00"` trazia um epoch de 04:45Z — o servidor converte a hora
 * local como se fosse UTC+8 (o próprio ponto diz `timeZone: 8`). Usar o epoch
 * jogava a curva 11h para trás. O instante sai de `dia` + `timeStr` em BRT.
 */
export async function getPowerCurve(plantId: string, dia: string): Promise<PontoCurva[]> {
  const data = await solisFetch<RawPontoDia[] | null>("/v1/api/stationDay", {
    id: plantId,
    money: "BRL",
    time: dia,
    timeZone: -3,
  });
  const [y, m, d] = dia.split("-").map(Number);
  const out: PontoCurva[] = [];
  for (const p of data ?? []) {
    const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(p.timeStr ?? "").trim());
    const w = potenciaW(p.power, p.powerPec, p.powerStr);
    if (!hm || !Number.isFinite(w)) continue;
    // BRT = UTC−3 (sem horário de verão desde 2019).
    const t = new Date(Date.UTC(y, m - 1, d, Number(hm[1]) + 3, Number(hm[2]), Number(hm[3] ?? 0)));
    out.push({ t, potenciaW: w });
  }
  return out.sort((a, b) => a.t.getTime() - b.t.getTime());
}

// ============================================================
// Lote (mesmo contrato das outras plataformas)
// ============================================================

/**
 * Usina que falhou fica FORA do mapa — quem chama trata "sem resposta" como
 * "não sei", nunca como zero (ver `processPlatform` em sync-all/refresh).
 */
async function emLote<T>(ids: string[], fn: (id: string) => Promise<T>): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  for (const id of ids) {
    try {
      out.set(id, await fn(id));
    } catch (e) {
      console.warn(`[solis] ${id}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

export function getDailyGenerationBatch(
  plantIds: string[],
  year: number,
  month: number,
): Promise<Map<string, DailyGeneration[]>> {
  return emLote(plantIds, (id) => getDailyGeneration(id, year, month));
}

export function getPlantStatusBatch(plantIds: string[]): Promise<Map<string, PlantStatus>> {
  return emLote(plantIds, getPlantStatus);
}
