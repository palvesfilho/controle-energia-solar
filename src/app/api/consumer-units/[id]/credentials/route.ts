import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import { encrypt } from "@/lib/crypto";
import { normalizeCodigoUc } from "@/lib/uc-codigo";
import { normalizeConcessionaria } from "@/lib/concessionarias";
import { lerDocumentoAcesso } from "@/lib/documento";
import {
  propagarCredencialParaBeneficiarias,
  resumoPropagacao,
} from "@/lib/credencial-beneficiarias";

/**
 * A concessionária da credencial NÃO é escolhida à parte: ela é sempre a mesma
 * do cadastro da UC. Ler dali evita o estado que existia antes, em que a UC
 * dizia "NOVA PALMA" e a credencial dizia "RGE" na mesma tela. O valor da
 * própria credencial só entra como último recurso, para cadastro legado.
 */
function concessionariaDaUc(
  ucDistribuidora: string | null,
  credDistribuidora?: string | null,
): string {
  return (
    normalizeConcessionaria(ucDistribuidora) ??
    normalizeConcessionaria(credDistribuidora) ??
    "RGE/CPFL"
  );
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const credential = await prisma.cpflCredential.findUnique({
    where: { consumerUnitId: id },
    include: { consumerUnit: { select: { distribuidora: true } } },
  });

  if (!credential) {
    return NextResponse.json(null);
  }

  return NextResponse.json({
    id: credential.id,
    consumerUnitId: credential.consumerUnitId,
    emailCpfl: credential.emailCpfl,
    instalacao: credential.instalacao,
    distribuidora: concessionariaDaUc(
      credential.consumerUnit?.distribuidora ?? null,
      credential.distribuidora,
    ),
    ultimaSync: credential.ultimaSync,
    statusSync: credential.statusSync,
    erroSync: credential.erroSync,
    documentoAcesso: credential.documentoAcesso,
    active: credential.active,
    hasSenha: true,
    createdAt: credential.createdAt,
    updatedAt: credential.updatedAt,
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const unit = await prisma.consumerUnit.findUnique({ where: { id } });
  if (!unit) {
    return NextResponse.json({ error: "Unidade consumidora não encontrada" }, { status: 404 });
  }

  const body = await req.json();
  const { emailCpfl, senhaCpfl } = body;
  // Derivada do cadastro da UC — a tela não pergunta mais.
  const distribuidora = concessionariaDaUc(unit.distribuidora);
  // A tela exibe o código no padrão da concessionária (3.562.981.001-26); o
  // portal/Infosimples é chaveado por dígitos.
  const instalacao = normalizeCodigoUc(body.instalacao);

  if (!emailCpfl || !instalacao) {
    return NextResponse.json(
      { error: "Email e instalação são obrigatórios" },
      { status: 400 }
    );
  }

  // Documento do PERFIL no portal — só para baixar a fatura; nunca vai no boleto.
  // Ausente no body = não mexer (o sync pode ter acabado de aprender um).
  const acesso =
    body.documentoAcesso === undefined ? null : lerDocumentoAcesso(body.documentoAcesso);
  if (acesso?.erro) {
    return NextResponse.json({ error: acesso.erro }, { status: 400 });
  }

  const existing = await prisma.cpflCredential.findUnique({
    where: { consumerUnitId: id },
  });

  if (existing) {
    const data: Record<string, unknown> = {
      emailCpfl,
      instalacao,
      distribuidora,
    };
    if (senhaCpfl) data.senhaCpfl = encrypt(senhaCpfl);
    if (acesso) data.documentoAcesso = acesso.valor;

    const updated = await prisma.cpflCredential.update({
      where: { consumerUnitId: id },
      data,
    });

    // Se esta UC é titular de um proprietário Brasil Solar, as beneficiárias
    // usam o MESMO login — a senha nova precisa chegar nelas, senão passam a
    // falhar sozinhas. Ver `credencial-beneficiarias`.
    const propagacao = await propagarCredencialParaBeneficiarias(id);

    return NextResponse.json({
      id: updated.id,
      emailCpfl: updated.emailCpfl,
      instalacao: updated.instalacao,
      distribuidora: updated.distribuidora,
      active: updated.active,
      beneficiarias: resumoPropagacao(propagacao),
    });
  }

  if (!senhaCpfl) {
    return NextResponse.json(
      { error: "Senha é obrigatória para criar credencial" },
      { status: 400 }
    );
  }

  const credential = await prisma.cpflCredential.create({
    data: {
      consumerUnitId: id,
      emailCpfl,
      senhaCpfl: encrypt(senhaCpfl),
      instalacao,
      distribuidora,
      documentoAcesso: acesso?.valor ?? null,
      statusSync: "PENDING",
    },
  });

  // Cadastrar o acesso DEPOIS de salvar as beneficiárias era a janela morta que
  // deixava a UC da beneficiária sem credencial para sempre.
  const propagacao = await propagarCredencialParaBeneficiarias(id);

  return NextResponse.json(
    {
      id: credential.id,
      emailCpfl: credential.emailCpfl,
      instalacao: credential.instalacao,
      distribuidora: credential.distribuidora,
      active: credential.active,
      beneficiarias: resumoPropagacao(propagacao),
    },
    { status: 201 }
  );
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const credential = await prisma.cpflCredential.findUnique({
    where: { consumerUnitId: id },
  });

  if (!credential) {
    return NextResponse.json({ error: "Credencial não encontrada" }, { status: 404 });
  }

  await prisma.cpflCredential.delete({ where: { consumerUnitId: id } });

  return NextResponse.json({ success: true });
}
