import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { lerPagadorInstantaneo } from "@/lib/divisao-instantaneo";
import { isAdminRole } from "@/lib/roles";
import { normalizeCodigoUc, whereCodigoUc } from "@/lib/uc-codigo";
import { encrypt } from "@/lib/crypto";
import { acessoPendente } from "@/lib/uc-acesso-prazo";
import { normalizeConcessionaria } from "@/lib/concessionarias";
import { SELECT_BILL_FASE, calcularFases } from "@/lib/uc-implantacao";
import { SEM_UC_BRASIL_SOLAR } from "@/lib/uc-origem";
import { VINCULO_VAZIO, vinculosPorRateio } from "@/lib/uc-vinculo-rateio";

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const consumerId = searchParams.get("consumerId");
  const plantId = searchParams.get("plantId");
  const distribuidora = searchParams.get("distribuidora");
  const status = searchParams.get("status");
  const codigoUc = searchParams.get("codigoUc");

  const where: Record<string, unknown> = {};
  if (consumerId) where.consumerId = consumerId;
  if (plantId) where.plantId = plantId;
  if (distribuidora) where.distribuidora = distribuidora;
  if (status) where.statusContrato = status;
  // Busca por código: normaliza (formato pontuado → dígitos) e casa pelo novo OU
  // pelo antigo, pra achar a UC independentemente do formato/versão informada.
  if (codigoUc) {
    const norm = normalizeCodigoUc(codigoUc);
    where.OR = [{ codigoUc: norm }, { codigoUcAntigo: norm }];
  }

  // Esconde UCs que representam usinas sem investidor (são da área Brasil
  // Solar, não devem aparecer em Clientes). UCs com cliente físico vinculado
  // (consumerId) ou sem plant continuam visíveis. Override com ?showAll=1.
  // Também esconde UCs de cliente Brasil Solar (titular + beneficiárias):
  // elas têm gestão própria na área Brasil Solar e não devem poluir a tela
  // de gestão de UCs que recebem créditos de investidor.
  //
  // Consultas POR codigoUc específico não aplicam esses filtros — quem busca
  // um código quer aquela UC exata (usado p/ ex. pela página do proprietário
  // Brasil Solar pra achar a UC titular).
  const showAll = searchParams.get("showAll") === "1";
  if (!showAll && !codigoUc) {
    where.AND = [
      {
        OR: [
          { plantId: null },
          { consumerId: { not: null } },
          { plant: { usinaDeInvestidor: true } },
        ],
      },
      // A regra mora em `@/lib/uc-origem`. Antes era uma cópia literal do
      // array aqui — cópia é o que faz a regra divergir sem ninguém ver.
      SEM_UC_BRASIL_SOLAR,
    ];
  }

  // origem-ok: o filtro está no `where.AND` montado logo acima — só cai com
  // ?showAll=1 ou busca por codigoUc exato, que são pedidos explícitos.
  const units = await prisma.consumerUnit.findMany({
    where,
    include: {
      consumer: { select: { id: true, name: true } },
      plant: { select: { id: true, name: true } },
      cpflCredential: { select: { id: true } },
    },
    orderBy: { nome: "asc" },
  });

  // Fase de cada UC (em implantação × faturando), derivada das faturas — a tela
  // separa as duas listas com isto. Uma consulta só pras faturas de todas as
  // UCs da resposta; por UC seriam ~110 idas ao banco pra montar uma tela.
  const bills = units.length
    ? await prisma.consumerBill.findMany({
        where: { consumerUnitId: { in: units.map((u) => u.id) } },
        select: SELECT_BILL_FASE,
      })
    : [];
  const fases = calcularFases(units, bills);
  // Usina de onde a UC compensa, lida dos RATEIOS — `plant` acima é só o campo
  // do cadastro, que o aceite do rateio não atualiza. Ver lib/uc-vinculo-rateio.
  const vinculos = await vinculosPorRateio(units.map((u) => u.id));

  return NextResponse.json(
    units.map(({ cpflCredential, ...u }) => ({
      ...u,
      // Campos antigos, com senha em texto puro — a lista nunca os usou.
      loginDistribuidora: undefined,
      senhaDistribuidora: undefined,
      implantacao: fases.get(u.id) ?? null,
      vinculo: vinculos.get(u.id) ?? VINCULO_VAZIO,
      acessoPendente: acessoPendente(u.acessoPrazoEm, !!cpflCredential),
    })),
  );
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();

  if (!body.nome || !body.codigoUc) {
    return NextResponse.json(
      { error: "Nome e Código da UC são obrigatórios" },
      { status: 400 }
    );
  }

  const codigoUc = normalizeCodigoUc(body.codigoUc);
  const codigoUcAntigo = normalizeCodigoUc(body.codigoUcAntigo) || null;

  // Duplicata: procura pelo código novo E pelo antigo, nos DOIS campos. Antes era um
  // `findUnique` só em `codigoUc`, e a RGE trocou os números das UCs (REN 1095/24): a
  // UC que já existe guarda o código velho em `codigoUcAntigo`, então cadastrar com o
  // número que a fatura ainda mostra passava batido e criava uma SEGUNDA UC da mesma
  // unidade — uma com o histórico, outra vazia. Aconteceu duas vezes (ROSELAINE e
  // JEFERSON, 12/08/2026). `whereCodigoUc` é a regra única de código→UC.
  const informados = [codigoUc, codigoUcAntigo].filter(Boolean) as string[];
  for (const informado of informados) {
    const existing = await prisma.consumerUnit.findFirst({
      where: whereCodigoUc(informado),
      select: { id: true, nome: true, codigoUc: true, codigoUcAntigo: true },
    });
    if (existing) {
      const porQual =
        normalizeCodigoUc(existing.codigoUc) === normalizeCodigoUc(informado)
          ? "código atual"
          : "código antigo";
      return NextResponse.json(
        {
          error:
            `Já existe uma UC com esse código: "${existing.nome}" ` +
            `(${existing.codigoUc}${existing.codigoUcAntigo ? ` / antigo ${existing.codigoUcAntigo}` : ""}) ` +
            `— casou pelo ${porQual}. Se for a mesma unidade com número novo da RGE, ` +
            `edite a UC existente e preencha o "código antigo" em vez de criar outra.`,
        },
        { status: 400 }
      );
    }
  }

  const allowedOrigem = new Set([
    "PADRAO",
    "BRASIL_SOLAR_TITULAR",
    "BRASIL_SOLAR_BENEFICIARIA",
  ]);
  const origem =
    typeof body.origem === "string" && allowedOrigem.has(body.origem)
      ? body.origem
      : "PADRAO";

  const pagadorInstantaneo = lerPagadorInstantaneo(body, [body.cpfCnpj]);
  if (pagadorInstantaneo.erro !== null) {
    return NextResponse.json({ error: pagadorInstantaneo.erro }, { status: 400 });
  }

  const unit = await prisma.consumerUnit.create({
    data: {
      ...pagadorInstantaneo.campos,
      nome: body.nome,
      codigoUc: codigoUc!,
      codigoUcAntigo,
      origem,
      consumerId: body.consumerId || null,
      plantId: body.plantId || null,
      cpfCnpj: body.cpfCnpj || null,
      distribuidora: body.distribuidora || null,
      grupo: body.grupo || null,
      subGrupo: body.subGrupo || null,
      modalidade: body.modalidade || null,
      consumoMedio: body.consumoMedio ? Number(body.consumoMedio) : null,
      cep: body.cep || null,
      logradouro: body.logradouro || null,
      complemento: body.complemento || null,
      numero: body.numero || null,
      cidade: body.cidade || null,
      consultor: body.consultor || null,
      comissao: body.comissao || null,
      metodoPagamento: body.metodoPagamento || null,
      regraRemuneracao: body.regraRemuneracao || null,
      // NOT NULL no banco: sem valor no corpo, cai no default GESTORA.
      pagadorFaturaEnergia: body.pagadorFaturaEnergia || "GESTORA",
      percentCompensado: body.percentCompensado ? Number(body.percentCompensado) : null,
      percentBandeira: body.percentBandeira ? Number(body.percentBandeira) : null,
      percentInstantaneo: body.percentInstantaneo ? Number(body.percentInstantaneo) : null,
      regraVencimento: body.regraVencimento || null,
      valorVencimento: body.valorVencimento ? Number(body.valorVencimento) : null,
      statusContrato: body.statusContrato || null,
      vigenciaCompensacao: body.vigenciaCompensacao || null,
      dataInicioContrato: body.dataInicioContrato ? new Date(body.dataInicioContrato) : null,
      temGeracaoPropria: !!body.temGeracaoPropria,
    },
  });

  // Login e senha do formulário viram a CREDENCIAL da UC — a mesma do card
  // "Status e acesso à concessionária", que é a que o robô de faturas lê. Antes
  // iam para `loginDistribuidora`/`senhaDistribuidora`, campos que nada no
  // sistema consulta: o acesso ficava digitado e a UC seguia sem sincronizar.
  const login = typeof body.loginDistribuidora === "string" ? body.loginDistribuidora.trim() : "";
  const senha = typeof body.senhaDistribuidora === "string" ? body.senhaDistribuidora : "";
  if (login && senha) {
    await prisma.cpflCredential.create({
      data: {
        consumerUnitId: unit.id,
        emailCpfl: login,
        senhaCpfl: encrypt(senha),
        instalacao: unit.codigoUc,
        distribuidora: normalizeConcessionaria(unit.distribuidora) ?? "RGE/CPFL",
        statusSync: "PENDING",
      },
    });
  }

  return NextResponse.json(unit, { status: 201 });
}
