import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { canAccessSection } from "@/lib/roles";
import { bloqueioPorValorExecucao } from "@/lib/execucao-obra-valor";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const { id } = await params;
  const obra = await prisma.obra.findUnique({ where: { id } });
  if (!obra) {
    return NextResponse.json({ error: "Obra não encontrada" }, { status: 404 });
  }

  const bloqueioValor = await bloqueioPorValorExecucao(id, "CONCLUIDA");
  if (bloqueioValor) {
    return NextResponse.json({ error: bloqueioValor }, { status: 422 });
  }

  const updated = await prisma.obra.update({
    where: { id },
    data: {
      status: "CONCLUIDA",
      progresso: 100,
      dataFimReal: obra.dataFimReal ?? new Date(),
    },
  });

  return NextResponse.json({ success: true, obra: updated });
}
