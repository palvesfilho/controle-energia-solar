/**
 * Agendador da varredura diária das cobranças AVULSAS do Asaas — 7h de
 * Brasília, todo dia. Mesmo padrão do `cobranca-lembretes-scheduler`:
 *  - o dia devido é CALCULADO (app fora às 7h e de volta às 10h → roda às 10h);
 *  - a marca do dia feito fica no banco (`AppSetting`), então restart não repete;
 *  - a reserva é uma escrita condicional, então duas instâncias não rodam juntas;
 *  - falha NÃO marca o dia: tenta de novo em 30 min.
 *
 * O webhook do Asaas já atualiza cada cobrança na hora; esta varredura é a
 * garantia para quando o webhook falha (aconteceu em 02/12/2026).
 *
 * Só liga em produção: o `.env` local aponta para o banco de produção. Para
 * testar na mão: `COBRANCAS_AVULSAS_SCHEDULER=1`. Desligar em produção:
 * `DISABLE_COBRANCAS_AVULSAS_SCHEDULER=1`.
 */
import { prisma } from "@/lib/prisma";
import { sincronizarCobrancasAvulsas, type ResultadoSyncAvulsas } from "@/lib/cobrancas-avulsas";

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

export const HORA_BRT = 7;

const KEY_DIA = "cobrancas-avulsas.ultimoDia";
const KEY_TENTATIVA = "cobrancas-avulsas.ultimaTentativa";

const RETENTATIVA_MS = 30 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;

/** Dia (YYYY-MM-DD, Brasília) cuja varredura das 7h já deveria ter rodado. */
export function diaDevido(agora: number): string {
  const brt = new Date(agora - BRT_OFFSET_MS);
  if (brt.getUTCHours() < HORA_BRT) brt.setUTCDate(brt.getUTCDate() - 1);
  return brt.toISOString().slice(0, 10);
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

export interface ResultadoTickAvulsas {
  dia: string;
  rodou: boolean;
  motivo?: string;
  resultado?: ResultadoSyncAvulsas;
}

export async function tickCobrancasAvulsas(agora: number = Date.now()): Promise<ResultadoTickAvulsas> {
  const dia = diaDevido(agora);
  try {
    const marca = await prisma.appSetting.findUnique({ where: { key: KEY_DIA } });
    if (marca?.value === dia) return { dia, rodou: false, motivo: "dia já processado" };
    if (!(await reservar(agora))) {
      return { dia, rodou: false, motivo: "outra execução pegou este dia (ou falha recente)" };
    }
    const resultado = await sincronizarCobrancasAvulsas();
    await prisma.appSetting.upsert({
      where: { key: KEY_DIA },
      update: { value: dia },
      create: { key: KEY_DIA, value: dia },
    });
    return { dia, rodou: true, resultado };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { dia, rodou: false, motivo: `erro: ${msg}` };
  }
}

const FLAG = Symbol.for("gestor-creditos.cobrancas-avulsas-scheduler");
type GlobalComFlag = typeof globalThis & { [FLAG]?: { handle: NodeJS.Timeout } };

export function registrarCobrancasAvulsasScheduler(): void {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DISABLE_COBRANCAS_AVULSAS_SCHEDULER === "1") return;
  if (process.env.NODE_ENV !== "production" && process.env.COBRANCAS_AVULSAS_SCHEDULER !== "1") return;

  const g = globalThis as GlobalComFlag;
  if (g[FLAG]) return;

  const tick = async () => {
    const r = await tickCobrancasAvulsas();
    if (r.rodou && r.resultado) {
      const x = r.resultado;
      console.log(
        `[cobrancas-avulsas] ${r.dia} — lidas no Asaas: ${x.lidasNoAsaas} | avulsas: ${x.avulsas} ` +
          `(novas ${x.novas}, atualizadas ${x.atualizadas}, removidas ${x.removidas}, viraram fatura ${x.viraramFatura}) | ` +
          `em aberto: ${x.emAberto} | vencidas: ${x.vencidas} | sem cliente: ${x.semCliente}`,
      );
    } else if (r.motivo?.startsWith("erro")) {
      console.error(`[cobrancas-avulsas] ${r.dia}: ${r.motivo}`);
    }
  };

  // 2 min depois do boot: não briga com os outros agendadores (60 s e 90 s).
  setTimeout(() => {
    void tick();
    g[FLAG] = { handle: setInterval(() => void tick(), TICK_MS) };
  }, 120_000);

  console.log(`[cobrancas-avulsas] registrado — ${HORA_BRT}h BRT, confere a cada 5 min`);
}
