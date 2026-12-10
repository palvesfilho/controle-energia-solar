/**
 * Importa as usinas da conta SolisCloud → BrasilSolarClient, pela MESMA função
 * da rota `/api/brasil-solar/sync-solis` (lib/solis-import.ts).
 *
 * Uso:
 *   npx tsx scripts/importar-plantas-solis.ts --dry-run          (só mostra)
 *   npx tsx scripts/importar-plantas-solis.ts --meses=12         (grava)
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { getAllStations } from "../src/lib/solis";
import { importarPlantasSolis } from "../src/lib/solis-import";

const DRY = process.argv.includes("--dry-run");
const meses = Number(process.argv.find((a) => a.startsWith("--meses="))?.split("=")[1] ?? 2);

(async () => {
  if (DRY) {
    const estacoes = await getAllStations();
    const existentes = await prisma.brasilSolarClient.findMany({
      where: { plataformaMonitoramento: "SOLIS" },
      select: { nome: true, monitoramentoPlantId: true },
    });
    const ids = new Set(existentes.map((e) => e.monitoramentoPlantId));
    console.log(`Solis: ${estacoes.length} usinas · cadastro SOLIS: ${existentes.length}`);
    for (const s of estacoes) {
      console.log(`${ids.has(s.plantId) ? "atualizaria" : "CRIARIA    "} ${s.name} | ${s.plantId} | ${s.capacityKwp} kWp | UF ${s.uf ?? "-"} | estado ${s.state}`);
    }
    console.log(`\nDRY-RUN — nada gravado. Coleta inicial seria de ${meses} mês(es).`);
  } else {
    const r = await importarPlantasSolis(meses);
    console.log(JSON.stringify(r, null, 2));
  }
  await prisma.$disconnect();
})();
