/**
 * Instrumentação Next.js — registra schedulers de background no boot do server.
 *
 * Três hoje: o de alertas (de hora em hora), o do sync do CRM (13h e 19h BRT)
 * e o dos lembretes de cobrança (9h BRT, em `@/lib/cobranca-lembretes-scheduler`).
 *
 * Roda uma vez por processo (HMR no dev pode reimportar; usamos guard no globalThis
 * pra não duplicar). Em deploy serverless (Vercel), setInterval não persiste —
 * trocar por Vercel Cron / similar lá.
 */

const SCHEDULER_FLAG = Symbol.for("gestor-creditos.alert-scheduler");

type GlobalWithFlag = typeof globalThis & {
  [SCHEDULER_FLAG]?: { handle: NodeJS.Timeout };
};

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Sync do CRM às 13h e 19h (BRT). Tem guardas próprias e não pode ser
  // interrompido pelo `return` do alert-scheduler logo abaixo.
  const { registrarCrmSyncScheduler } = await import("@/lib/crm-sync-scheduler");
  registrarCrmSyncScheduler();

  // Lembretes de cobrança (vencimento e atraso), 9h BRT. Guardas próprias:
  // a cadência nasce desligada e o modo `simulacao` não envia. Fica ANTES do
  // `return` do alert-scheduler pelo mesmo motivo do sync do CRM.
  const { registrarLembretesScheduler } = await import("@/lib/cobranca-lembretes-scheduler");
  registrarLembretesScheduler();

  // Varredura diária das cobranças AVULSAS do Asaas (criadas fora do sistema),
  // 7h BRT. Guardas próprias; também antes do `return` do alert-scheduler.
  const { registrarCobrancasAvulsasScheduler } = await import("@/lib/cobrancas-avulsas-scheduler");
  registrarCobrancasAvulsasScheduler();

  // Conferência das cobranças de fatura com o Asaas + fila do webhook, 8h e 18h
  // BRT. Guardas próprias; também antes do `return` do alert-scheduler.
  const { registrarAsaasConferenciaScheduler } = await import("@/lib/asaas-conferencia-scheduler");
  registrarAsaasConferenciaScheduler();

  if (process.env.DISABLE_ALERT_SCHEDULER === "1") return;

  const g = globalThis as GlobalWithFlag;
  if (g[SCHEDULER_FLAG]) return;

  const { runAlertSync } = await import("@/lib/sync-alerts");

  const HOUR_MS = 60 * 60 * 1000;

  const tick = async () => {
    try {
      const r = await runAlertSync();
      const totalResolved =
        r.autoResolved.offline +
        r.autoResolved.lowGeneration +
        r.autoResolved.erroInversor +
        r.autoResolved.temperatura +
        r.autoResolved.frequencia +
        r.autoResolved.tensao +
        r.autoResolved.contrato;
      console.log(
        `[alert-scheduler] tick: created=${r.alertsCreated} resolved=${totalResolved}`,
      );
    } catch (e) {
      console.error("[alert-scheduler] erro no tick:", e);
    }
  };

  // Primeiro tick após 60s (deixa o server estabilizar antes), depois a cada hora.
  setTimeout(() => {
    void tick();
    const handle = setInterval(() => void tick(), HOUR_MS);
    g[SCHEDULER_FLAG] = { handle };
  }, 60_000);

  console.log("[alert-scheduler] registrado — primeiro tick em 60s, depois a cada 1h");
}
