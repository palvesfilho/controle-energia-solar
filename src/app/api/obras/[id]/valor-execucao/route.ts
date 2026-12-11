/**
 * Informa (ou corrige) o valor que a equipe cobra pela execução de uma obra
 * JÁ ACEITA. Desde 11/12/2026 o aceite não exige o valor; ele é exigido antes
 * de a obra ir para "Em execução" (ver lib/execucao-obra-valor.ts).
 *
 * Corrigir é permitido enquanto a obra não começou. Depois de iniciada, o valor
 * combinado fica travado: é ele que o teto protegeu.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { canAccessSection } from "@/lib/roles";
import { validarValorExecucao } from "@/lib/execucao-obra-valor";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const obra = await prisma.obra.findUnique({
    where: { id },
    select: { active: true, aprovacao: true, status: true, valorExecucao: true },
  });
  if (!obra || !obra.active) {
    return NextResponse.json({ error: "Obra não encontrada." }, { status: 404 });
  }
  if (obra.aprovacao !== "ACEITA") {
    return NextResponse.json(
      { error: "A obra ainda não foi aceita: informe o valor na tela de Aprovação de Obras." },
      { status: 409 }
    );
  }
  const iniciada = obra.status !== "PLANEJAMENTO";
  if (iniciada && obra.valorExecucao != null) {
    return NextResponse.json(
      { error: "A execução já começou: o valor combinado não pode mais ser alterado." },
      { status: 409 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const r = await validarValorExecucao(id, body.valorExecucao);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });

  const atualizada = await prisma.obra.update({
    where: { id },
    data: {
      valorExecucao: r.valor,
      tetoExecucao: r.teto,
      valorExecucaoInformadoEm: new Date(),
      valorExecucaoInformadoPor: session.user.name || session.user.email,
    },
    select: { id: true, valorExecucao: true, tetoExecucao: true },
  });
  return NextResponse.json(atualizada);
}
