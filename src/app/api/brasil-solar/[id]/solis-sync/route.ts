import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { canAccessSection } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { getPlantStatus } from "@/lib/solis";
import { coletarHistoricoSolis } from "@/lib/solis-import";
import { performanceRatioMesAtual } from "@/lib/geracao-esperada";
import { avancoDeLeitura, leituraDoLog } from "@/lib/ultima-leitura";

/**
 * POST /api/brasil-solar/[id]/solis-sync
 * Geração Solis de uma usina: últimos 12 meses de geração diária
 * (`stationMonth`, 1 chamada por mês) + status atual (`stationDetail`).
 * Molde: `[id]/growatt-sync`.
 */
export const maxDuration = 120;

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !canAccessSection(session.user.role, "brasilSolar")) {
    return NextResponse.json({ error: "Nao autorizado" }, { status: 401 });
  }

  const { id } = await params;
  const client = await prisma.brasilSolarClient.findUnique({
    where: { id },
    select: {
      id: true,
      monitoramentoPlantId: true,
      plataformaMonitoramento: true,
      geracaoMediaEsperada: true,
      geracaoAnualEsperada: true,
      ultimaLeitura: true,
    },
  });
  if (!client) return NextResponse.json({ error: "Cliente nao encontrado" }, { status: 404 });
  if (client.plataformaMonitoramento !== "SOLIS" || !client.monitoramentoPlantId) {
    return NextResponse.json({ error: "Cliente nao possui monitoramento Solis configurado" }, { status: 400 });
  }

  try {
    const hist = await coletarHistoricoSolis(client, client.monitoramentoPlantId, 12);

    // Status: best-effort — falhar aqui não invalida a geração gravada.
    let state: number | null = null;
    let currentPowerKw = 0;
    let dayEnergyKwh = 0;
    try {
      const s = await getPlantStatus(client.monitoramentoPlantId);
      state = s.state;
      currentPowerKw = s.currentPowerKw;
      dayEnergyKwh = s.dayPowerKwh;
    } catch {
      // segue com o que a geração diária disse
    }

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
    const [monthAgg, last30Logs] = await Promise.all([
      prisma.monitoringLog.aggregate({
        where: { clientId: id, data: { gte: startOfMonth } },
        _sum: { geracaoDiaria: true },
      }),
      prisma.monitoringLog.findMany({
        where: { clientId: id, data: { gte: thirtyDaysAgo } },
        orderBy: { data: "desc" },
        select: { data: true, geracaoDiaria: true },
      }),
    ]);
    const geracaoMes = monthAgg._sum.geracaoDiaria ?? 0;
    const pr = performanceRatioMesAtual(client, geracaoMes, now);
    const ultimoComGeracao = last30Logs.find((l) => l.geracaoDiaria > 0);
    // Carimbo do último dia COM geração, nunca do clique — ver lib/ultima-leitura.
    const leitura = ultimoComGeracao ? leituraDoLog(ultimoComGeracao.data) : undefined;

    await prisma.brasilSolarClient.update({
      where: { id },
      data: {
        geracaoMesAtual: geracaoMes,
        ultimaGeracao: ultimoComGeracao?.geracaoDiaria ?? null,
        ...avancoDeLeitura(client.ultimaLeitura, leitura),
        performanceRatio: pr,
        // 1 online · 3 alarme · 2 offline (status do próprio portal Solis).
        // Sem resposta do status e sem log: não mexe (não rebaixa para SEM_DADOS).
        statusMonitoramento:
          state === 1 ? "ONLINE" : state === 3 ? "ALERTA" : state === 2 ? "OFFLINE" : last30Logs.length > 0 ? "ALERTA" : undefined,
      },
    });

    let diagnostico: { codigo: string; mensagem: string } | undefined;
    if (hist.gravados === 0) {
      diagnostico = hist.mesesComErro.length
        ? { codigo: "SOLIS_ERRO", mensagem: `A Solis respondeu com erro: ${hist.mesesComErro.join("; ")}` }
        : { codigo: "SOLIS_SEM_GERACAO", mensagem: "A Solis respondeu, mas não há geração nos últimos 12 meses." };
    }

    return NextResponse.json({
      message: "Sincronizacao Solis concluida",
      logsUpserted: hist.gravados,
      kwh12Meses: Math.round(hist.kwh),
      mesesComErro: hist.mesesComErro,
      geracaoMesAtual: geracaoMes,
      performanceRatio: pr,
      isOnline: state === 1,
      currentPowerKw,
      dayEnergyKwh,
      ...(diagnostico ? { diagnostico } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro desconhecido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
