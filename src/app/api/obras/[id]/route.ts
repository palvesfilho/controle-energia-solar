import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { canAccessSection } from "@/lib/roles";
import { parseDateOnly } from "@/lib/obra-calendario";
import { mesclarObservacoes } from "@/lib/obra-meta";
import { bloqueioPorValorExecucao } from "@/lib/execucao-obra-valor";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const obra = await prisma.obra.findUnique({
    where: { id },
    include: {
      tarefas: {
        orderBy: [{ ordem: "asc" }, { dataInicioPlan: "asc" }],
        include: {
          dependencias: {
            include: {
              dependeDe: { select: { id: true, nome: true } },
            },
          },
        },
      },
    },
  });

  if (!obra) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(obra);
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();

  const bloqueioValor = await bloqueioPorValorExecucao(id, body.status);
  if (bloqueioValor) {
    return NextResponse.json({ error: bloqueioValor }, { status: 422 });
  }

  // As telas mandam só o texto; o #OBRA_META do banco é preservado.
  const observacoesAtuais =
    body.observacoes !== undefined
      ? (await prisma.obra.findUnique({ where: { id }, select: { observacoes: true } }))?.observacoes
      : null;

  await prisma.obra.update({
    where: { id },
    data: {
      ...(body.nome !== undefined && { nome: body.nome }),
      ...(body.descricao !== undefined && { descricao: body.descricao || null }),
      ...(body.responsavel !== undefined && { responsavel: body.responsavel || null }),
      ...(body.cliente !== undefined && { cliente: body.cliente || null }),
      ...(body.local !== undefined && { local: body.local || null }),
      ...(body.status !== undefined && { status: body.status }),
      ...(body.dataInicioPrevista !== undefined && {
        dataInicioPrevista: parseDateOnly(body.dataInicioPrevista),
      }),
      ...(body.dataFimPrevista !== undefined && {
        dataFimPrevista: parseDateOnly(body.dataFimPrevista),
      }),
      ...(body.dataInicioReal !== undefined && {
        dataInicioReal: parseDateOnly(body.dataInicioReal),
      }),
      ...(body.dataFimReal !== undefined && {
        dataFimReal: parseDateOnly(body.dataFimReal),
      }),
      ...(body.progresso !== undefined && { progresso: Number(body.progresso) }),
      ...(body.plantId !== undefined && { plantId: body.plantId || null }),
      ...(body.brasilSolarClientId !== undefined && { brasilSolarClientId: body.brasilSolarClientId || null }),
      ...(body.observacoes !== undefined && {
        observacoes: mesclarObservacoes(observacoesAtuais, body.observacoes),
      }),
      ...(body.active !== undefined && { active: body.active }),
    },
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await prisma.obra.update({
    where: { id },
    data: { active: false },
  });

  return NextResponse.json({ success: true });
}
