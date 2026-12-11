import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { canAccessSection } from "@/lib/roles";
import { parseObraMeta } from "@/lib/obra-meta";
import { execucaoDasObras } from "@/lib/execucao-obra";

export type ObraStatus =
  | "PLANEJAMENTO"
  | "EM_EXECUCAO"
  | "PAUSADA"
  | "CONCLUIDA"
  | "CANCELADA";

export interface GestaoObraRow {
  id: string;
  nome: string;
  cliente: string | null;
  proprietarioId: string | null;
  proprietarioNome: string | null;
  local: string | null;
  /** Produto da venda no CRM (Ampliação, Inspeção Completa, Aquecimento de Piso…). Null = obra lançada à mão. */
  tipoObra: string | null;
  /** "AAAA-MM-DD", como o vendedor lançou no CRM. */
  dataPagamento: string | null;
  formaPagamento: string | null;
  responsavel: string | null;
  status: ObraStatus;
  progresso: number;
  potenciaKwp: number | null;
  inversorPotenciaKw: number | null;
  dataInicioPrevista: string | null;
  dataFimPrevista: string | null;
  dataFimReal: string | null;
  createdAt: string;
  // Indicam se cada PDF já foi gerado ao menos uma vez (para colorir os ícones)
  documentoPdfGerado: boolean;
  listaMateriaisPdfGerado: boolean;
  // RASCUNHO | LIBERADA | RETIRADA — em que ponto da separação a lista está
  listaMateriaisStatus: ListaMateriaisStatus;
  conferenciaPdfGerado: boolean;
  /** PENDENTE | ACEITA | RECUSADA */
  aprovacao: string;
  /** Valor combinado com a equipe. Null em obra aceita = pendente (trava o início). */
  valorExecucao: number | null;
  /** Máximo que vale para informar o valor agora (null = sem teto). */
  tetoExecucaoAtual: number | null;
  /** Projeto grande sem máximo do admin: o valor não pode ser informado ainda. */
  aguardandoAdminTeto: boolean;
}

export type ListaMateriaisStatus = "RASCUNHO" | "LIBERADA" | "RETIRADA";

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !canAccessSection(session.user.role, "obra")) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const incluirFinalizadas = searchParams.get("finalizadas") === "true";
  const apenasFinalizadas = searchParams.get("apenasFinalizadas") === "true";

  const statusFilter = apenasFinalizadas
    ? { status: { in: ["CONCLUIDA", "CANCELADA"] as ObraStatus[] } }
    : incluirFinalizadas
      ? {}
      : { status: { notIn: ["CONCLUIDA", "CANCELADA"] as ObraStatus[] } };

  try {
    const obras = await prisma.obra.findMany({
      where: {
        active: true,
        ...statusFilter,
      },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: { listaMaterial: { select: { pdfGeradoEm: true, status: true } } },
    });

    // Tipo de obra e pagamento moram na venda do CRM que criou a obra.
    const vendas = obras.length
      ? await prisma.crmVendaImportada.findMany({
          where: { obraId: { in: obras.map((o) => o.id) } },
          select: {
            obraId: true,
            nomeProduto: true,
            cidade: true,
            dataPagamento: true,
            formaPagamento: true,
          },
        })
      : [];
    const vendaPorObra = new Map(vendas.map((v) => [v.obraId, v]));

    const proprietarioIds = new Set<string>();
    const parsed = obras.map((o) => {
      const { meta } = parseObraMeta(o.observacoes);
      if (meta.proprietarioId) proprietarioIds.add(meta.proprietarioId);
      return { obra: o, meta };
    });

    const proprietarios = proprietarioIds.size
      ? await prisma.brasilSolarProprietario.findMany({
          where: { id: { in: Array.from(proprietarioIds) } },
          select: {
            id: true,
            nome: true,
            potenciaInstalada: true,
            inversorPotencia: true,
          },
        })
      : [];
    const proprietarioMap = new Map(proprietarios.map((p) => [p.id, p]));

    // Teto só interessa para obra aceita ainda sem valor (é quando se informa).
    const execucao = await execucaoDasObras(
      obras.filter((o) => o.aprovacao === "ACEITA" && o.valorExecucao == null).map((o) => o.id),
    );

    const rows: GestaoObraRow[] = parsed.map(({ obra, meta }) => {
      const exec = execucao.get(obra.id);
      const prop = meta.proprietarioId
        ? proprietarioMap.get(meta.proprietarioId)
        : null;
      const venda = vendaPorObra.get(obra.id);
      return {
        id: obra.id,
        nome: obra.nome,
        cliente: obra.cliente,
        proprietarioId: meta.proprietarioId ?? null,
        proprietarioNome: prop?.nome ?? null,
        local: obra.local ?? venda?.cidade ?? null,
        tipoObra: venda?.nomeProduto ?? null,
        dataPagamento: venda?.dataPagamento?.toISOString().slice(0, 10) ?? null,
        formaPagamento: venda?.formaPagamento ?? null,
        responsavel: obra.responsavel,
        status: obra.status as ObraStatus,
        progresso: obra.progresso,
        potenciaKwp: meta.potenciaKwp ?? prop?.potenciaInstalada ?? null,
        inversorPotenciaKw:
          meta.inversorPotenciaKw ?? prop?.inversorPotencia ?? null,
        dataInicioPrevista: obra.dataInicioPrevista?.toISOString() ?? null,
        dataFimPrevista: obra.dataFimPrevista?.toISOString() ?? null,
        dataFimReal: obra.dataFimReal?.toISOString() ?? null,
        createdAt: obra.createdAt.toISOString(),
        documentoPdfGerado: obra.documentoPdfGeradoEm != null,
        conferenciaPdfGerado: obra.conferenciaPdfGeradoEm != null,
        listaMateriaisPdfGerado: obra.listaMaterial?.pdfGeradoEm != null,
        listaMateriaisStatus: (obra.listaMaterial?.status ??
          "RASCUNHO") as ListaMateriaisStatus,
        aprovacao: obra.aprovacao,
        valorExecucao: obra.valorExecucao,
        tetoExecucaoAtual: exec?.teto ?? null,
        aguardandoAdminTeto: exec?.aguardandoAdmin ?? false,
      };
    });

    return NextResponse.json({ rows });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[GET /api/admin/obra/gestao-obra]", err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
