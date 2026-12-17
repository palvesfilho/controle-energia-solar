/**
 * Agendador da conferência com o Asaas — 8h e 18h de Brasília. Mesmo padrão do
 * `cobrancas-avulsas-scheduler`: o turno devido é calculado (app fora às 8h e
 * de volta às 10h → roda às 10h), a marca fica no banco, a reserva é uma
 * escrita condicional e a falha tenta de novo em 30 min.
 *
 * Só liga em produção. Na mão: `ASAAS_CONFERENCIA_SCHEDULER=1`. Desligar em
 * produção: `DISABLE_ASAAS_CONFERENCIA_SCHEDULER=1`.
 */
import { prisma } from "@/lib/prisma";
import { conferirCobrancasAsaas, registrarErroConferencia } from "@/lib/asaas-conferencia";

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;
export const HORAS_BRT = [8, 18];

const KEY_TURNO = "asaas-conferencia.ultimoTurno";
const KEY_TENTATIVA = "asaas-conferencia.ultimaTentativa";
const RETENTATIVA_MS = 30 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;

/** Último turno (ex.: "2026-12-17T18") que já deveria ter rodado. */
export function turnoDevido(agora: number): string {
  const brt = new Date(agora - BRT_OFFSET_MS);
  const hora = HORAS_BRT.filter((h) => h <= brt.getUTCHours()).pop();
  if (hora === undefined) brt.setUTCDate(brt.getUTCDate() - 1);
  const h = hora ?? HORAS_BRT[HORAS_BRT.length - 1];
  return `${brt.toISOString().slice(0, 10)}T${String(h).padStart(2, "0")}`;
}

async function reservar(agora: number): Promise<boolean> {
  const agoraIso = new Date(agora).toISOString();
  const limiteIso = new Date(agora - RETENTATIVA_MS).toISOString();
  const movida = await prisma.appSetting.updateMany({
    where: { key: KEY_TENTATIVA, value: { lt: limiteIso } },
    data: { value: agoraIso },
  });
  if (movida.count > 0) return true;
  try {
    await prisma.appSetting.create({ data: { key: KEY_TENTATIVA, value: agoraIso } });
    return true;
  } catch {
    return false;
  }
}

async function tick(): Promise<void> {
  const agora = Date.now();
  const turno = turnoDevido(agora);
  try {
    const marca = await prisma.appSetting.findUnique({ where: { key: KEY_TURNO } });
    if (marca?.value === turno || !(await reservar(agora))) return;
    const r = await conferirCobrancasAsaas();
    await prisma.appSetting.upsert({
      where: { key: KEY_TURNO },
      update: { value: turno },
      create: { key: KEY_TURNO, value: turno },
    });
    console.log(
      `[asaas-conferencia] ${turno}h — conferidas: ${r.conferidas} | corrigidas: ${r.corrigidas.length} | ` +
        `divergências: ${r.divergencias.length} | fila: ${r.fila ?? "ativa"}`,
    );
    for (const l of [...r.corrigidas, ...r.divergencias]) {
      console.log(`[asaas-conferencia] ${l.billingId} ${l.cobranca}: ${l.texto}`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[asaas-conferencia] ${turno}h falhou:`, msg);
    await registrarErroConferencia(msg).catch(() => undefined);
  }
}

const FLAG = Symbol.for("gestor-creditos.asaas-conferencia-scheduler");
type GlobalComFlag = typeof globalThis & { [FLAG]?: boolean };

export function registrarAsaasConferenciaScheduler(): void {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DISABLE_ASAAS_CONFERENCIA_SCHEDULER === "1") return;
  if (process.env.NODE_ENV !== "production" && process.env.ASAAS_CONFERENCIA_SCHEDULER !== "1") return;
  const g = globalThis as GlobalComFlag;
  if (g[FLAG]) return;
  g[FLAG] = true;

  // 150 s depois do boot: os outros agendadores começam em 60, 90 e 120 s.
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), TICK_MS);
  }, 150_000);
  console.log(
    `[asaas-conferencia] registrado — ${HORAS_BRT.join("h e ")}h BRT, confere a cada 5 min`,
  );
}
