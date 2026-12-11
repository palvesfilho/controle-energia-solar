import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { canAccessSection } from "@/lib/roles";
import { execucaoDasObras } from "@/lib/execucao-obra";
import { validarValorExecucao } from "@/lib/execucao-obra-valor";

const VALORES_VALIDOS = new Set(["PENDENTE", "ACEITA", "RECUSADA"]);

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const aprovacao = String(body.aprovacao || "").toUpperCase();
  if (!VALORES_VALIDOS.has(aprovacao)) {
    return NextResponse.json(
      { error: "Valor inválido. Use PENDENTE, ACEITA ou RECUSADA." },
      { status: 400 }
    );
  }

  if (aprovacao !== "ACEITA") {
    const obra = await prisma.obra.update({
      where: { id },
      data: { aprovacao },
    });
    return NextResponse.json(obra);
  }

  // Desde 11/12/2026 o aceite NÃO exige o valor: a obra entra no cronograma e
  // o valor é exigido antes de iniciar a execução (execucao-obra-valor.ts).
  // Se vier, vale a mesma conferência de teto. Projeto grande continua
  // precisando do máximo do admin antes do aceite.
  const execucao = (await execucaoDasObras([id])).get(id);
  if (execucao?.aguardandoAdmin) {
    return NextResponse.json(
      {
        error:
          "Projeto grande: o máximo de execução é negociado à parte e definido pelo " +
          "administrador. Peça a autorização antes de aceitar.",
      },
      { status: 422 }
    );
  }

  const informado =
    body.valorExecucao !== undefined && body.valorExecucao !== null && body.valorExecucao !== "";
  let dadosValor = {};
  if (informado) {
    const r = await validarValorExecucao(id, body.valorExecucao);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    dadosValor = {
      valorExecucao: r.valor,
      tetoExecucao: r.teto,
      valorExecucaoInformadoEm: new Date(),
      valorExecucaoInformadoPor: session.user.name || session.user.email,
    };
  }

  const obra = await prisma.obra.update({
    where: { id },
    data: { aprovacao, ...dadosValor },
  });

  return NextResponse.json(obra);
}
