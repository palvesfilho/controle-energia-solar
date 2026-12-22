import { avisoRecalculo, recalcularCobrancasPendentes } from "@/lib/cobranca-recalculo";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { lerPagadorInstantaneo } from "@/lib/divisao-instantaneo";
import { isAdminRole } from "@/lib/roles";
import { normalizeCodigoUc } from "@/lib/uc-codigo";
import {
  avisosDaPropagacao,
  propagarCodigosDaConsumerUnit,
} from "@/lib/codigo-uc-propagacao";
import { avaliarExclusaoUc } from "@/lib/consumer-unit-exclusao";
import { computarVencimento } from "@/lib/billing-populate";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const unit = await prisma.consumerUnit.findUnique({
    where: { id },
    include: {
      consumer: { select: { id: true, name: true } },
      plant: { select: { id: true, name: true } },
      // Auditoria do liga/desliga — mesma leitura da tela da usina.
      statusChanges: { orderBy: { createdAt: "desc" }, take: 20 },
      regrasPeriodo: { orderBy: { inicioRef: "asc" } },
    },
  });

  if (!unit) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(unit);
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();

  const existing = await prisma.consumerUnit.findUnique({
    where: { id },
    include: { _count: { select: { regrasPeriodo: true } } },
  });
  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // UC com regras por período: estes campos são cópia do último período e só o
  // PUT /regras os grava. Um formulário aberto antes da divisão mandaria os
  // valores antigos por cima — por isso são descartados aqui também.
  if (existing._count.regrasPeriodo > 0) {
    for (const campo of [
      "regraRemuneracao",
      "percentCompensado",
      "percentBandeira",
      "percentInstantaneo",
      "pagadorFaturaEnergia",
    ]) {
      delete body[campo];
    }
  }

  // Outra pessoa que paga parte do instantâneo (lib/divisao-instantaneo.ts).
  let pagadorInstantaneo = {};
  if (body.instantaneoPagadorCpfCnpj !== undefined) {
    const titular = existing.consumerId
      ? await prisma.consumer.findUnique({ where: { id: existing.consumerId }, select: { cpfCnpj: true, document: true } })
      : null;
    const lido = lerPagadorInstantaneo(body, [body.cpfCnpj ?? existing.cpfCnpj, titular?.cpfCnpj, titular?.document]);
    if (lido.erro !== null) return NextResponse.json({ error: lido.erro }, { status: 400 });
    pagadorInstantaneo = lido.campos;
  }

  const codigoUc = normalizeCodigoUc(body.codigoUc);
  const codigoUcAntigo = normalizeCodigoUc(body.codigoUcAntigo);

  // Verifica código duplicado
  if (codigoUc && codigoUc !== existing.codigoUc) {
    const dup = await prisma.consumerUnit.findUnique({
      where: { codigoUc },
    });
    if (dup) {
      return NextResponse.json(
        { error: "Já existe uma UC com esse código" },
        { status: 400 }
      );
    }
  }

  await prisma.consumerUnit.update({
    where: { id },
    data: {
      ...pagadorInstantaneo,
      ...(body.nome !== undefined && { nome: body.nome }),
      ...(codigoUc ? { codigoUc } : {}),
      ...(body.codigoUcAntigo !== undefined && { codigoUcAntigo: codigoUcAntigo || null }),
      ...(body.consumerId !== undefined && { consumerId: body.consumerId || null }),
      ...(body.plantId !== undefined && { plantId: body.plantId || null }),
      ...(body.cpfCnpj !== undefined && { cpfCnpj: body.cpfCnpj || null }),
      ...(body.distribuidora !== undefined && { distribuidora: body.distribuidora || null }),
      ...(body.grupo !== undefined && { grupo: body.grupo || null }),
      ...(body.subGrupo !== undefined && { subGrupo: body.subGrupo || null }),
      ...(body.modalidade !== undefined && { modalidade: body.modalidade || null }),
      ...(body.consumoMedio !== undefined && {
        consumoMedio: body.consumoMedio ? Number(body.consumoMedio) : null,
      }),
      ...(body.cep !== undefined && { cep: body.cep || null }),
      ...(body.logradouro !== undefined && { logradouro: body.logradouro || null }),
      ...(body.complemento !== undefined && { complemento: body.complemento || null }),
      ...(body.numero !== undefined && { numero: body.numero || null }),
      ...(body.cidade !== undefined && { cidade: body.cidade || null }),
      ...(body.consultor !== undefined && { consultor: body.consultor || null }),
      ...(body.comissao !== undefined && { comissao: body.comissao || null }),
      ...(body.metodoPagamento !== undefined && { metodoPagamento: body.metodoPagamento || null }),
      ...(body.regraRemuneracao !== undefined && { regraRemuneracao: body.regraRemuneracao || null }),
      ...(body.pagadorFaturaEnergia !== undefined && {
        pagadorFaturaEnergia: body.pagadorFaturaEnergia || "GESTORA",
      }),
      ...(body.percentCompensado !== undefined && {
        percentCompensado: body.percentCompensado ? Number(body.percentCompensado) : null,
      }),
      ...(body.percentBandeira !== undefined && {
        percentBandeira: body.percentBandeira ? Number(body.percentBandeira) : null,
      }),
      ...(body.percentInstantaneo !== undefined && {
        percentInstantaneo: body.percentInstantaneo ? Number(body.percentInstantaneo) : null,
      }),
      ...(body.regraVencimento !== undefined && { regraVencimento: body.regraVencimento || null }),
      ...(body.valorVencimento !== undefined && {
        valorVencimento: body.valorVencimento ? Number(body.valorVencimento) : null,
      }),
      ...(body.statusContrato !== undefined && { statusContrato: body.statusContrato || null }),
      ...(body.vigenciaCompensacao !== undefined && { vigenciaCompensacao: body.vigenciaCompensacao || null }),
      ...(body.dataInicioContrato !== undefined && { dataInicioContrato: body.dataInicioContrato ? new Date(body.dataInicioContrato) : null }),
      ...(body.loginDistribuidora !== undefined && { loginDistribuidora: body.loginDistribuidora || null }),
      ...(body.senhaDistribuidora !== undefined && { senhaDistribuidora: body.senhaDistribuidora || null }),
      ...(body.temGeracaoPropria !== undefined && { temGeracaoPropria: !!body.temGeracaoPropria }),
      // `active` NÃO entra aqui de propósito: ativar/desativar exige motivo e
      // grava auditoria, e isso mora em POST /api/consumer-units/[id]/status.
      // Mesma regra da usina — aceitar o campo neste PUT genérico abriria um
      // caminho sem rastro.
    },
  });

  // Sentido inverso da propagação: corrigir o código aqui também acerta a ficha
  // do proprietário Brasil Solar. Sem os dois sentidos a correção falha calada
  // de um dos lados — [[feedback_correcao_pela_metade_falha_calada]].
  let avisos: string[] = [];
  try {
    avisos = avisosDaPropagacao(await propagarCodigosDaConsumerUnit(id));
  } catch (e) {
    console.error("[PUT /consumer-units] propagação de código falhou:", e);
    avisos = [
      "A UC foi salva, mas o código não pôde ser replicado no cadastro Brasil Solar. Confira lá.",
    ];
  }

  // Regra de vencimento mudou → recalcula as cobranças ainda NÃO emitidas.
  // Sem isto a data só era calculada quando a fatura era (re)processada, e a
  // janela de emissão abria em branco logo após o operador trocar a regra
  // (caso Mayana, 07/12/2026). Emitidas e datas digitadas à mão ficam como estão.
  const depois = await prisma.consumerUnit.findUnique({
    where: { id },
    select: { regraVencimento: true, valorVencimento: true },
  });
  if (
    depois &&
    (depois.regraVencimento !== existing.regraVencimento ||
      depois.valorVencimento !== existing.valorVencimento)
  ) {
    try {
      const n = await recalcularVencimentosPendentes(id);
      if (n > 0) avisos.push(`Vencimento recalculado em ${n} cobrança(s) ainda não emitida(s).`);
    } catch (e) {
      console.error("[PUT /consumer-units] recálculo de vencimento falhou:", e);
      avisos.push("A UC foi salva, mas o vencimento das cobranças pendentes não foi recalculado.");
    }
  }

  // Regra de cobrança ou percentuais mudaram → recalcula as cobranças
  // pendentes dos últimos meses (lib/cobranca-recalculo.ts). Caso EDGAR,
  // 10/12/2026: percentual trocado depois do cálculo, cobrança ficou velha.
  const cobrancaDepois = await prisma.consumerUnit.findUnique({
    where: { id },
    select: { regraRemuneracao: true, percentCompensado: true, percentBandeira: true, percentInstantaneo: true },
  });
  if (
    cobrancaDepois &&
    (cobrancaDepois.regraRemuneracao !== existing.regraRemuneracao ||
      cobrancaDepois.percentCompensado !== existing.percentCompensado ||
      cobrancaDepois.percentBandeira !== existing.percentBandeira ||
      cobrancaDepois.percentInstantaneo !== existing.percentInstantaneo)
  ) {
    try {
      const aviso = avisoRecalculo(await recalcularCobrancasPendentes(id));
      if (aviso) avisos.push(aviso);
    } catch (e) {
      console.error("[PUT /consumer-units] recálculo de cobrança falhou:", e);
      avisos.push(
        "A UC foi salva, mas as cobranças pendentes não foram recalculadas — a emissão vai recalcular e avisar.",
      );
    }
  }

  return NextResponse.json({ success: true, avisos });
}

async function recalcularVencimentosPendentes(consumerUnitId: string): Promise<number> {
  const uc = await prisma.consumerUnit.findUnique({
    where: { id: consumerUnitId },
    select: { regraVencimento: true, valorVencimento: true },
  });
  if (!uc) return 0;
  const pendentes = await prisma.consumerUnitBilling.findMany({
    where: { consumerUnitId, asaasChargeId: null, status: "PENDENTE", dataVencimentoManual: false },
    select: { id: true, ano: true, mes: true, dataVencimento: true },
  });
  let alteradas = 0;
  for (const b of pendentes) {
    const fatura = await prisma.consumerBill.findFirst({
      where: { consumerUnitId, anoReferencia: b.ano, mesReferencia: b.mes },
      orderBy: { createdAt: "desc" },
      select: { vencimento: true },
    });
    const nova = computarVencimento(uc.regraVencimento, uc.valorVencimento, b.ano, b.mes, fatura?.vencimento ?? null);
    if ((nova?.getTime() ?? null) === (b.dataVencimento?.getTime() ?? null)) continue;
    await prisma.consumerUnitBilling.update({ where: { id: b.id }, data: { dataVencimento: nova } });
    alteradas++;
  }
  return alteradas;
}

// Exclusão permanente da UC. Recusa (409) enquanto existir histórico
// financeiro/energético apontando pra ela — nesses casos o caminho é desativar
// (POST /api/consumer-units/[id]/status), não apagar.
//
// ⚠️ Sem esta guarda o delete PASSAVA: as faturas, os faturamentos e os itens de
// rateio da UC são `onDelete: Cascade`, então o banco os apagava em silêncio,
// sem erro nenhum. Mesma proteção que a usina já tinha.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const impacto = await avaliarExclusaoUc(id);
  if (!impacto) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (impacto.bloqueios.length > 0) {
    return NextResponse.json(
      {
        error: "UC possui histórico e não pode ser excluída",
        details: impacto.bloqueios,
      },
      { status: 409 },
    );
  }

  try {
    await prisma.consumerUnit.delete({ where: { id } });
  } catch {
    // Rede de segurança: alguma relação nova sem cascade que o preview ainda
    // não conhece. Melhor 409 legível do que 500.
    return NextResponse.json(
      {
        error: "UC possui vínculos e não pode ser excluída",
        details: ["Registros vinculados impedem a exclusão"],
      },
      { status: 409 },
    );
  }

  return NextResponse.json({ message: "UC removida com sucesso" });
}
