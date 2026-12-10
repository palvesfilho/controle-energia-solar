import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { canAccessSection } from "@/lib/roles";
import { importarPlantasSolis } from "@/lib/solis-import";

/**
 * POST /api/brasil-solar/sync-solis — usinas da conta SolisCloud →
 * BrasilSolarClient. É o 7º portal do botão "Importar Plantas".
 * A regra mora em `@/lib/solis-import` (também usada por script).
 */
// A Solis passa por fila com ~0,6 s entre chamadas; a coleta inicial é 1 chamada por mês.
export const maxDuration = 600;

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !canAccessSection(session.user.role, "brasilSolar")) {
    return NextResponse.json({ error: "Nao autorizado" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const meses = Number.isFinite(body?.meses) ? Math.max(1, Math.min(24, Number(body.meses))) : 2;

  try {
    const resultado = await importarPlantasSolis(meses);
    return NextResponse.json({ message: "Sincronizacao Solis concluida", ...resultado });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro desconhecido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
