import { prisma } from "@/lib/prisma";
import { getAllStations, getDailyGeneration, getPlantStatus } from "@/lib/solis";
import { esperadaDoDiaDaUsina, performanceRatioMesAtual } from "@/lib/geracao-esperada";

/**
 * Importação das usinas da conta SolisCloud para `BrasilSolarClient` — o
 * 7º portal do botão "Importar Plantas". Molde: `growatt-import.ts`.
 *
 * Rota (`/api/brasil-solar/sync-solis`) e script (`scripts/importar-plantas-solis.ts`)
 * chamam ESTA função — duas cópias da regra divergiriam no primeiro ajuste.
 *
 * 🔑 Mesma trava da Growatt: de usina JÁ cadastrada só se atualizam dados de
 * CADASTRO (nome, kWp, UF) e só quando a API traz valor. Status, `ultimaLeitura`
 * e geração são trabalho de quem mede (coletor intradiário e "Atualizar geração
 * e status") — a importação da SolarEdge rebaixou 249 usinas para SEM_DADOS
 * por derivar status aqui.
 */

const TETO_COLETA_INICIAL = 25;

export interface ResultadoImportSolis {
  total: number;
  created: number;
  updated: number;
  errors: number;
  novas: string[];
  /** Cadastro que a chave Solis não lista mais — reportado, nunca desativado. */
  ausentesNaApi: string[];
  avisos: string[];
}

/**
 * @param meses Meses de histórico que as usinas NOVAS trazem já na importação
 *   (1–24). A Solis guarda o histórico diário desde a instalação.
 */
export async function importarPlantasSolis(meses = 2): Promise<ResultadoImportSolis> {
  const estacoes = await getAllStations();

  const existentes = await prisma.brasilSolarClient.findMany({
    where: { plataformaMonitoramento: "SOLIS" },
    select: {
      id: true,
      nome: true,
      uf: true,
      potenciaInstalada: true,
      monitoramentoPlantId: true,
      geracaoMediaEsperada: true,
      geracaoAnualEsperada: true,
    },
  });
  const porPlantId = new Map(
    existentes.filter((c) => c.monitoramentoPlantId).map((c) => [c.monitoramentoPlantId as string, c]),
  );

  let created = 0;
  let updated = 0;
  let errors = 0;
  const novas: string[] = [];
  const avisos: string[] = [];
  let coletaInicialFeita = 0;

  for (const st of estacoes) {
    try {
      const existente = porPlantId.get(st.plantId);

      if (existente) {
        const dados: Record<string, unknown> = {};
        if (st.name && st.name !== existente.nome) dados.nome = st.name;
        if (st.capacityKwp > 0 && st.capacityKwp !== existente.potenciaInstalada) {
          dados.potenciaInstalada = st.capacityKwp;
        }
        // UF só preenche vazio — nunca sobrescreve o que alguém acertou à mão.
        if (st.uf && !existente.uf) dados.uf = st.uf;
        if (Object.keys(dados).length > 0) {
          await prisma.brasilSolarClient.update({ where: { id: existente.id }, data: dados });
          updated++;
        }
        continue;
      }

      const criado = await prisma.brasilSolarClient.create({
        data: {
          nome: st.name,
          plataformaMonitoramento: "SOLIS",
          monitoramentoPlantId: st.plantId,
          inversorMarca: "Solis",
          statusContrato: "ATIVO",
          // Nasce SEM_DADOS: enquanto ninguém LEU a geração, "não sei" é a verdade.
          statusMonitoramento: "SEM_DADOS",
          ...(st.uf ? { uf: st.uf } : {}),
          ...(st.capacityKwp > 0 ? { potenciaInstalada: st.capacityKwp } : {}),
          observacoesInternas:
            `Importada da SolisCloud em ${new Date().toLocaleDateString("pt-BR")}` +
            (st.localidade ? ` · localidade na Solis: "${st.localidade}" (conferir cidade)` : ""),
        },
        select: { id: true, geracaoMediaEsperada: true, geracaoAnualEsperada: true },
      });
      created++;
      novas.push(`${st.name} (${st.plantId})`);
      // A Solis não dá cidade confiável (vem estado ou bairro) — fica para o cadastro.
      avisos.push(`${st.name}: conferir CIDADE e vínculo de proprietário no cadastro`);

      if (coletaInicialFeita < TETO_COLETA_INICIAL) {
        coletaInicialFeita++;
        const r = await coletaInicial(criado, st.plantId, meses);
        if (r.aviso) avisos.push(`${st.name}: ${r.aviso}`);
      } else {
        avisos.push(`${st.name}: cadastrada sem geração (teto de ${TETO_COLETA_INICIAL} por rodada)`);
      }
    } catch (e) {
      errors++;
      avisos.push(`${st.name}: FALHOU — ${e instanceof Error ? e.message : "erro desconhecido"}`);
    }
  }

  // Some da API também quando a usina sai da chave/conta — nunca desativar calado.
  const idsDaApi = new Set(estacoes.map((s) => s.plantId));
  const ausentesNaApi = existentes
    .filter((c) => c.monitoramentoPlantId && !idsDaApi.has(c.monitoramentoPlantId))
    .map((c) => `${c.nome} (${c.monitoramentoPlantId})`);

  return { total: estacoes.length, created, updated, errors, novas, ausentesNaApi, avisos: avisos.slice(0, 30) };
}

/**
 * Histórico diário de uma usina: grava `MonitoringLog` dos últimos `meses`.
 * Exportado para o botão da tela de detalhe e para o backfill por script.
 *
 * Só grava dia que a Solis DEVOLVEU. Dia ausente não vira zero.
 */
export async function coletarHistoricoSolis(
  cliente: { id: string; geracaoMediaEsperada?: number | null; geracaoAnualEsperada?: number | null },
  plantId: string,
  meses: number,
): Promise<{ gravados: number; kwh: number; ultimoDia: Date | null; ultimaGeracao: number | null; mesesComErro: string[] }> {
  const agora = new Date();
  let gravados = 0;
  let kwh = 0;
  let ultimoDia: Date | null = null;
  let ultimaGeracao: number | null = null;
  const mesesComErro: string[] = [];

  for (let i = 0; i < meses; i++) {
    const ref = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
    const year = ref.getFullYear();
    const month = ref.getMonth() + 1;
    try {
      const serie = await getDailyGeneration(plantId, year, month);
      for (const dia of serie) {
        const data = new Date(Date.UTC(year, month - 1, dia.day, 12, 0, 0));
        if (data.getTime() > agora.getTime() + 12 * 3600_000) continue; // dia futuro
        await prisma.monitoringLog.upsert({
          where: { clientId_data: { clientId: cliente.id, data } },
          update: { origem: "API", geracaoDiaria: dia.energyKwh },
          create: {
            clientId: cliente.id,
            data,
            geracaoDiaria: dia.energyKwh,
            geracaoEsperada: esperadaDoDiaDaUsina(cliente, data),
          },
        });
        gravados++;
        kwh += dia.energyKwh;
        if (dia.energyKwh > 0 && (!ultimoDia || data > ultimoDia)) {
          ultimoDia = data;
          ultimaGeracao = dia.energyKwh;
        }
      }
    } catch (e) {
      mesesComErro.push(`${String(month).padStart(2, "0")}/${year}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { gravados, kwh, ultimoDia, ultimaGeracao, mesesComErro };
}

async function coletaInicial(
  cliente: { id: string; geracaoMediaEsperada?: number | null; geracaoAnualEsperada?: number | null },
  plantId: string,
  meses: number,
): Promise<{ aviso?: string }> {
  const r = await coletarHistoricoSolis(cliente, plantId, meses);
  const erro = r.mesesComErro.length ? ` · meses NÃO lidos: ${r.mesesComErro.join("; ")}` : "";

  if (!r.ultimoDia) {
    return { aviso: `cadastrada em Sem dados — a Solis não devolveu geração no período${erro}` };
  }

  // Status pelo portal quando ele responde; senão pela energia (mesmo critério
  // da Growatt/WEG): gerou ontem/hoje = ONLINE, até 3 dias = ALERTA, além = OFFLINE.
  const agora = new Date();
  let statusMonitoramento: string;
  try {
    const s = await getPlantStatus(plantId);
    statusMonitoramento = s.state === 1 ? "ONLINE" : s.state === 3 ? "ALERTA" : "OFFLINE";
  } catch {
    const hojeMeioDia = Date.UTC(agora.getFullYear(), agora.getMonth(), agora.getDate(), 12, 0, 0);
    const diasParado = Math.round((hojeMeioDia - r.ultimoDia.getTime()) / 86_400_000);
    statusMonitoramento = diasParado <= 1 ? "ONLINE" : diasParado <= 3 ? "ALERTA" : "OFFLINE";
  }

  const inicioMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));
  const soma = await prisma.monitoringLog.aggregate({
    where: { clientId: cliente.id, data: { gte: inicioMes } },
    _sum: { geracaoDiaria: true },
  });
  const geracaoMesAtual = soma._sum.geracaoDiaria ?? 0;

  await prisma.brasilSolarClient.update({
    where: { id: cliente.id },
    data: {
      statusMonitoramento,
      // Último dia MEDIDO, nunca "agora" — alimenta o alerta de mudez.
      ultimaLeitura: r.ultimoDia,
      ultimaGeracao: r.ultimaGeracao,
      geracaoMesAtual,
      performanceRatio: performanceRatioMesAtual(cliente, geracaoMesAtual, agora),
    },
  });

  return erro ? { aviso: `${r.gravados} dia(s) gravados${erro}` } : {};
}
