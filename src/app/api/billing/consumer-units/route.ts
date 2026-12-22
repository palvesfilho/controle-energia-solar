import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { divisoesDoMes } from "@/lib/divisao-instantaneo-servidor";
import { isAdminRole } from "@/lib/roles";
import { SEM_UC_BRASIL_SOLAR } from "@/lib/uc-origem";
import { ucsLiberadasParaFaturar } from "@/lib/uc-trava-faturamento";
import { contatosDasUcs, travaContatoAtiva } from "@/lib/uc-trava-contato";
import { STATUS_TRAVA_CONFERENCIA } from "@/lib/fatura-conferencia";
import { SELECT_BLOQUEIO_UC, bloqueioVigente } from "@/lib/cobranca-bloqueio";

/**
 * GET /api/billing/consumer-units?ano=2026&mes=4  → lista do mês
 * GET /api/billing/consumer-units?meses=1         → lista de meses distintos
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const listMeses = searchParams.get("meses");

  if (listMeses) {
    const rows = await prisma.consumerUnitBilling.findMany({
      select: { ano: true, mes: true },
      orderBy: [{ ano: "desc" }, { mes: "desc" }],
    });
    const seen = new Set<string>();
    const meses = rows
      .filter((r) => {
        const key = `${r.ano}-${r.mes}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((r) => ({ ano: r.ano, mes: r.mes }));
    return NextResponse.json(meses);
  }

  const ano = Number(searchParams.get("ano"));
  const mes = Number(searchParams.get("mes"));
  if (!ano || !mes) {
    return NextResponse.json({ error: "ano e mes são obrigatórios" }, { status: 400 });
  }

  const [units, billings, consumerBills] = await Promise.all([
    prisma.consumerUnit.findMany({
      // Faturamento é do fluxo do investidor (Associação): UCs do módulo
      // Brasil Solar não são cobradas por aqui.
      where: { active: true, ...SEM_UC_BRASIL_SOLAR },
      orderBy: { nome: "asc" },
      select: {
        id: true,
        nome: true,
        codigoUc: true,
        cpfCnpj: true,
        distribuidora: true,
        ...SELECT_BLOQUEIO_UC,
        consumer: {
          select: {
            id: true,
            name: true,
            email: true,
            emailsRecebimento: true,
            phone: true,
          },
        },
      },
    }),
    prisma.consumerUnitBilling.findMany({ where: { ano, mes } }),
    prisma.consumerBill.findMany({
      where: { anoReferencia: ano, mesReferencia: mes },
      select: {
        id: true,
        consumerUnitId: true,
        pdfUrl: true,
        conferenciaStatus: true,
        conferenciaDivergencias: true,
        conferenciaLiberadaPor: true,
        conferenciaLiberadaEm: true,
      },
    }),
  ]);

  const billingByUc = new Map(billings.map((b) => [b.consumerUnitId, b]));
  const faturaByUc = new Map(
    consumerBills
      .filter((b) => !!b.consumerUnitId)
      .map((b) => [b.consumerUnitId as string, b]),
  );
  const ucsComFatura = new Set(
    consumerBills
      .map((b) => b.consumerUnitId)
      .filter((id): id is string => !!id),
  );

  // 🔒 TRAVA DE FATURAMENTO — quem nunca compensou não é faturável.
  // A recusa dura mora no servidor (lib/uc-trava-faturamento.ts); isto aqui é
  // só para a tela desabilitar o botão em vez de deixar clicar e falhar. Uma
  // consulta para todas as UCs do mês, não uma por linha.
  // FAT_UNICA fica fora da trava (cobra a fatura RGE cheia) — ver ucLiberadaParaFaturar.
  const jaCompensaram = await ucsLiberadasParaFaturar(units.map((u) => u.id), ano, mes);

  // 🔒 TRAVA DE CONTATO — mesma ideia: a recusa dura mora no servidor
  // (lib/uc-trava-contato.ts); isto aqui é para a tela mostrar O QUE FALTA e
  // desabilitar o botão, em vez de deixar clicar e receber 409. Uma consulta
  // para todas as UCs do mês.
  const contatos = await contatosDasUcs(units.map((u) => u.id));
  const travaContato = travaContatoAtiva();

  // Cobranças com parte do instantâneo paga por outra pessoa.
  const divisoes = await divisoesDoMes(ano, mes);

  const data = units.map((u) => ({
    consumerUnit: u,
    billing: billingByUc.get(u.id) ?? null,
    divisao: divisoes.get(billingByUc.get(u.id)?.id ?? "") ?? null,
    status: billingByUc.get(u.id)?.status ?? "PENDENTE",
    faturaDistribuidoraDisponivel: ucsComFatura.has(u.id),
    // PDF da fatura de energia (RGE/CPFL) do mês — o "olho" da coluna Cobrança.
    faturaPdfUrl: faturaByUc.get(u.id)?.pdfUrl ?? null,
    emImplantacao: !jaCompensaram.has(u.id),
    // 🔒 BLOQUEIO MANUAL (lib/cobranca-bloqueio.ts) — o da competência vence o da UC.
    bloqueio: bloqueioVigente(billingByUc.get(u.id), u),
    // 🔒 DUPLA CONFERÊNCIA (lib/fatura-conferencia.ts) — a recusa dura mora no
    // servidor; aqui a tela mostra O QUE divergiu e deixa o operador escolher.
    conferencia: (() => {
      const f = faturaByUc.get(u.id);
      if (!f?.conferenciaStatus) return null;
      const det = f.conferenciaDivergencias
        ? (JSON.parse(f.conferenciaDivergencias) as {
            divergencias?: unknown[];
            erro?: string | null;
            // Fatura DIGITADA a partir de foto (lib/fatura-lancamento-manual.ts).
            lancamento?: unknown;
          })
        : null;
      return {
        billId: f.id,
        pdfUrl: f.pdfUrl,
        status: f.conferenciaStatus,
        trava: STATUS_TRAVA_CONFERENCIA.includes(
          f.conferenciaStatus as (typeof STATUS_TRAVA_CONFERENCIA)[number],
        ),
        divergencias: det?.divergencias ?? [],
        erro: det?.erro ?? null,
        lancamento: det?.lancamento ?? null,
        liberadaPor: f.conferenciaLiberadaPor,
        liberadaEm: f.conferenciaLiberadaEm,
      };
    })(),
    contato: (() => {
      const c = contatos.get(u.id);
      // 🪤 NÃO usar `c?.pendencia ?? "..."`: em UC com cadastro COMPLETO a
      // pendência é `null`, e o `??` trocava esse null pela frase de erro —
      // a tela chegou a dizer "135 UCs precisam de cadastro de contato" quando
      // eram 5. O fallback vale só quando a UC nem voltou da consulta.
      const pendencia = c ? c.pendencia : "a UC não tem cliente vinculado";
      return {
        temEmail: c?.temEmail ?? false,
        temTelefone: c?.temTelefone ?? false,
        emails: c?.emails ?? [],
        telefone: c?.telefone ?? null,
        telefoneCadastrado: c?.telefoneCadastrado ?? null,
        pendencia,
        // Separado de `pendencia` de propósito: com a trava desligada a
        // pendência continua aparecendo na tela, mas não impede cobrar.
        bloqueia: travaContato && !!pendencia,
      };
    })(),
  }));

  return NextResponse.json(data);
}

/**
 * POST /api/billing/consumer-units
 * Body: { consumerUnitId, ano, mes }
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const { consumerUnitId, ano, mes } = body;
  if (!consumerUnitId || !ano || !mes) {
    return NextResponse.json(
      { error: "consumerUnitId, ano e mes são obrigatórios" },
      { status: 400 },
    );
  }

  const billing = await prisma.consumerUnitBilling.upsert({
    where: {
      consumerUnitId_ano_mes: {
        consumerUnitId,
        ano: Number(ano),
        mes: Number(mes),
      },
    },
    create: {
      consumerUnitId,
      ano: Number(ano),
      mes: Number(mes),
      status: "PENDENTE",
    },
    update: {},
  });

  return NextResponse.json(billing);
}
