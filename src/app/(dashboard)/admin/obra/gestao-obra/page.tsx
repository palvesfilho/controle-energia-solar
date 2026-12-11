"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  FileText,
  HardHat,
  Loader2,
  Package,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Users,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useFiltroTabela, type Faceta } from "@/lib/filtro-tabela";
import { ExportarTabela } from "@/components/ui/exportar-tabela";
import { FiltroColuna } from "@/components/ui/filtro-coluna";
import type {
  GestaoObraRow,
  ObraStatus,
} from "@/app/api/admin/obra/gestao-obra/route";

const STATUS_UI: Record<
  ObraStatus,
  { label: string; cls: string }
> = {
  PLANEJAMENTO: {
    label: "Planejamento",
    cls: "bg-slate-100 text-slate-700 dark:bg-slate-900/40 dark:text-slate-300",
  },
  EM_EXECUCAO: {
    label: "Em execução",
    cls: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  },
  PAUSADA: {
    label: "Pausada",
    cls: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  },
  CONCLUIDA: {
    label: "Concluída",
    cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  },
  CANCELADA: {
    label: "Cancelada",
    cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  },
};

const selectClass =
  "text-sm border rounded-lg px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all";

const SEM_VENDA = "Sem venda no CRM";

/** "AAAA-MM-DD" → "DD/MM/AAAA" sem passar por Date (nada de fuso comendo o dia). */
function formatData(v: string | null): string {
  if (!v) return "—";
  const [a, m, d] = v.split("-");
  return `${d}/${m}/${a}`;
}

/** Fora do componente para a identidade do array não mudar a cada render. */
const FACETAS: Faceta<GestaoObraRow>[] = [
  {
    chave: "status",
    label: "Status",
    valor: (r) => STATUS_UI[r.status]?.label ?? r.status,
  },
  {
    chave: "tipo",
    label: "Tipo de obra",
    valor: (r) => r.tipoObra ?? SEM_VENDA,
  },
  { chave: "local", label: "Cidade", valor: (r) => r.local },
  {
    chave: "valorExecucao",
    label: "Valor execução",
    valor: (r) =>
      r.aprovacao !== "ACEITA"
        ? "Aguardando aprovação"
        : r.valorExecucao == null
          ? "Valor pendente"
          : "Informado",
  },
  {
    chave: "responsavel",
    label: "Responsável",
    semColuna: true,
    valor: (r) => r.responsavel,
  },
];

function StatusBadge({ status }: { status: ObraStatus }) {
  const it = STATUS_UI[status] ?? STATUS_UI.PLANEJAMENTO;
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-xs ${it.cls}`}
    >
      {it.label}
    </span>
  );
}

interface ActionButtonProps {
  title: string;
  icon: React.ElementType;
  onClick?: () => void;
  href?: string;
  sameTab?: boolean;
  loading?: boolean;
  done?: boolean;
  disabled?: boolean;
}

function ActionButton({
  title,
  icon: Icon,
  onClick,
  href,
  sameTab,
  loading,
  done,
  disabled,
}: ActionButtonProps) {
  const cls = `inline-flex h-8 items-center justify-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors disabled:opacity-50 ${
    done
      ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
      : "hover:bg-muted"
  }`;
  const content = loading ? (
    <Loader2 className="h-3.5 w-3.5 animate-spin" />
  ) : (
    <Icon className="h-3.5 w-3.5" />
  );
  if (href) {
    const targetProps = sameTab
      ? {}
      : { target: "_blank", rel: "noopener noreferrer" };
    return (
      <a
        href={href}
        {...targetProps}
        title={title}
        className={cls}
        onClick={onClick}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled || loading}
      className={cls}
    >
      {content}
    </button>
  );
}

function formatarReais(valor: number): string {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "1.234,56" ou "1234.56" → número. Vazio ou inválido → null. */
function lerValor(texto: string): number | null {
  const limpo = texto.trim().replace(/\s|R\$/g, "");
  if (!limpo) return null;
  const normalizado =
    limpo.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(limpo)
      ? limpo.replace(/\./g, "").replace(",", ".")
      : limpo;
  const n = Number(normalizado);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Obra aceita sem o valor combinado com a equipe: não pode iniciar. */
function valorPendente(r: GestaoObraRow): boolean {
  return r.aprovacao === "ACEITA" && r.valorExecucao == null;
}

/**
 * Valor da execução na linha. Aceita sem valor → selo + campo para informar
 * (o início da obra fica travado até isso). Desde 11/12/2026 o aceite não
 * exige mais o valor.
 */
function CelulaValorExecucao({ row, onSalvo }: { row: GestaoObraRow; onSalvo: () => void }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState("");
  const [salvando, setSalvando] = useState(false);

  if (row.aprovacao !== "ACEITA") {
    return <span className="text-xs text-muted-foreground">Aguardando aprovação</span>;
  }
  if (row.valorExecucao != null) {
    return <span className="tabular-nums whitespace-nowrap">{formatarReais(row.valorExecucao)}</span>;
  }

  const valor = lerValor(texto);
  const teto = row.tetoExecucaoAtual;
  const acima = valor != null && teto != null && valor > teto;

  async function salvar() {
    if (valor == null || acima) return;
    setSalvando(true);
    try {
      const res = await fetch(`/api/obras/${row.id}/valor-execucao`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ valorExecucao: valor }),
      });
      const dados = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(dados.error ?? `HTTP ${res.status}`);
      toast.success("Valor da execução informado.");
      setEditando(false);
      setTexto("");
      onSalvo();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  if (!editando) {
    return (
      <div className="flex flex-col items-start gap-1">
        <span
          className="inline-flex items-center rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
          title="Sem o valor combinado com a equipe a obra não pode ir para Em execução"
        >
          Valor pendente
        </span>
        {row.aguardandoAdminTeto ? (
          <span className="text-xs text-amber-700">Projeto grande: aguardando o admin definir o máximo</span>
        ) : (
          <button
            type="button"
            onClick={() => setEditando(true)}
            className="text-xs font-medium text-orange-700 hover:underline"
          >
            Informar valor
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <input
          autoFocus
          inputMode="decimal"
          placeholder="R$ 0,00"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") salvar();
            if (e.key === "Escape") setEditando(false);
          }}
          className={`h-8 w-28 rounded-md border px-2 text-sm ${acima ? "border-red-500" : ""}`}
        />
        <button
          type="button"
          disabled={salvando || valor == null || acima}
          onClick={salvar}
          className="h-8 rounded-md bg-orange-600 px-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {salvando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Salvar"}
        </button>
        <button
          type="button"
          onClick={() => setEditando(false)}
          className="h-8 rounded-md border px-2 text-xs"
        >
          Cancelar
        </button>
      </div>
      <span className={`text-xs ${acima ? "font-medium text-red-600" : "text-muted-foreground"}`}>
        {teto == null
          ? "Sem valor máximo para esta obra"
          : acima
            ? `Acima do máximo de ${formatarReais(teto)}`
            : `Máximo: ${formatarReais(teto)}`}
      </span>
    </div>
  );
}

export default function GestaoObraPage() {
  const [rows, setRows] = useState<GestaoObraRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const filtro = useFiltroTabela(rows, {
    busca: (r) => [
      r.nome,
      r.cliente,
      r.proprietarioNome,
      r.tipoObra,
      r.local,
      r.responsavel,
    ],
    facetas: FACETAS,
  });
  const [finalizandoId, setFinalizandoId] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setError(null);
    fetch("/api/admin/obra/gestao-obra")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Falha ao carregar"))))
      .then((data) => setRows(data.rows ?? []))
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  async function handleFinalizar(row: GestaoObraRow) {
    if (!confirm(`Marcar a obra "${row.nome}" como concluída?`)) return;
    setFinalizandoId(row.id);
    try {
      const res = await fetch(`/api/admin/obra/${row.id}/finalizar`, {
        method: "POST",
      });
      if (!res.ok) {
        const dados = await res.json().catch(() => ({}));
        throw new Error(dados.error ?? `HTTP ${res.status}`);
      }
      toast.success("Obra finalizada com sucesso");
      load();
    } catch (e) {
      toast.error("Falha ao finalizar obra", {
        description: (e as Error).message,
      });
    } finally {
      setFinalizandoId(null);
    }
  }

  const filtered = filtro.filtrados;

  // Os KPIs contam sobre o conjunto FILTRADO: o número em cima da tela tem que
  // descrever a lista que está embaixo dela.
  const totals = useMemo(() => {
    const t: Record<ObraStatus, number> = {
      PLANEJAMENTO: 0,
      EM_EXECUCAO: 0,
      PAUSADA: 0,
      CONCLUIDA: 0,
      CANCELADA: 0,
    };
    for (const r of filtered) t[r.status]++;
    return t;
  }, [filtered]);
  const totalValorPendente = useMemo(
    () => filtered.filter((r) => valorPendente(r) && r.status !== "CANCELADA").length,
    [filtered],
  );

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-orange-500 to-amber-600 text-white">
            <HardHat className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Gestão de Obras</h1>
            <p className="text-sm text-muted-foreground">
              Clientes com obras a executar. Gere documentos, lista de
              materiais, conferência e marque como finalizada.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/personalizacoes/obras"
            title="Editar padrões de materiais"
            className="inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <Settings2 className="h-4 w-4" />
            <span className="hidden sm:inline">Padrões</span>
          </Link>
          <Link
            href="/admin/personalizacoes/equipes"
            title="Gerenciar equipes de execução"
            className="inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <Users className="h-4 w-4" />
            <span className="hidden sm:inline">Equipes</span>
          </Link>
          <Link
            href="/admin/obra/cronograma/nova"
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-orange-600 px-3 text-sm font-medium text-white hover:bg-orange-700 transition-colors"
          >
            <Plus className="h-4 w-4" />
            Nova obra
          </Link>
        </div>
      </div>

      <Card>
        <CardContent className="p-3">
          <div className="flex flex-wrap items-end gap-3">
            {/* Facetas que a tabela não tem coluna para mostrar: o funil delas
                fica aqui, com o rótulo à vista. */}
            {filtro.facetas
              .filter((f) => f.semColuna)
              .map((f) => (
                <span
                  key={f.chave}
                  className="inline-flex h-9 items-center gap-0.5 self-end rounded-lg border px-2 text-xs text-muted-foreground"
                >
                  {f.label}
                  <FiltroColuna filtro={filtro} chave={f.chave} />
                </span>
              ))}
            <div className="space-y-1.5 flex-1 min-w-[220px]">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                Buscar
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={filtro.busca}
                  onChange={(e) => filtro.setBusca(e.target.value)}
                  placeholder="Cliente, proprietário, tipo de obra, cidade..."
                  className={`${selectClass} w-full pl-9`}
                />
              </div>
            </div>
            <Link
              href="/admin/obra/finalizadas"
              className="h-9 inline-flex items-center gap-1 px-3 text-sm font-medium border rounded-lg hover:bg-muted/50 transition-colors"
            >
              <CheckCircle2 className="h-4 w-4" />
              Ver finalizadas
            </Link>
            <button
              type="button"
              onClick={load}
              className="h-9 inline-flex items-center gap-1 px-3 text-sm font-medium border rounded-lg hover:bg-muted/50 transition-colors"
            >
              <RefreshCw className="h-4 w-4" />
              Atualizar
            </button>
            <ExportarTabela
              tabela="gestao-obra"
              nome="obras"
              aba="Obras"
              className="h-9"
            />
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiCard
          label="Planejamento"
          value={totals.PLANEJAMENTO}
          dotCls="bg-slate-500"
        />
        <KpiCard
          label="Em execução"
          value={totals.EM_EXECUCAO}
          dotCls="bg-blue-500"
        />
        <KpiCard label="Pausadas" value={totals.PAUSADA} dotCls="bg-amber-500" />
        <KpiCard
          label="Finalizadas"
          value={totals.CONCLUIDA}
          dotCls="bg-emerald-500"
        />
        <KpiCard
          label="Aceitas sem valor"
          value={totalValorPendente}
          dotCls="bg-orange-500"
        />
      </div>

      {loading && (
        <Card>
          <CardContent className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Carregando...
          </CardContent>
        </Card>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && !error && (
        <Card>
          <CardContent className="p-3">
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-tabela="gestao-obra">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Cliente / Proprietário
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Tipo de Obra
                      <FiltroColuna filtro={filtro} chave="tipo" />
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Data do
                      <br />
                      Pagamento
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Cidade
                      <FiltroColuna filtro={filtro} chave="local" />
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Status
                      <FiltroColuna filtro={filtro} chave="status" />
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Valor
                      <br />
                      Execução
                      <FiltroColuna filtro={filtro} chave="valorExecucao" />
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Documento
                      <br />
                      de Obra
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Lista de
                      <br />
                      Materiais
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Conferência
                      <br />
                      de Obra
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Obra
                      <br />
                      Finalizada
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => {
                    const concluida = r.status === "CONCLUIDA";
                    return (
                      <tr
                        key={r.id}
                        className="border-b last:border-0 hover:bg-muted/30 transition-colors"
                      >
                        <td className="px-3 py-2.5">
                          <div className="font-medium">
                            {r.proprietarioNome ?? r.cliente ?? "—"}
                          </div>
                          {r.proprietarioNome && r.cliente && r.proprietarioNome !== r.cliente && (
                            <div className="text-xs text-muted-foreground">
                              {r.cliente}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <Link
                            href={`/admin/obra/cronograma/${r.id}`}
                            title={r.nome}
                            className={`hover:underline ${r.tipoObra ? "" : "italic text-muted-foreground"}`}
                          >
                            {r.tipoObra ?? SEM_VENDA}
                          </Link>
                          {r.responsavel && (
                            <div className="text-xs text-muted-foreground">
                              Resp.: {r.responsavel}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums whitespace-nowrap">
                          {formatData(r.dataPagamento)}
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground">
                          {r.local ?? "—"}
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="px-3 py-2.5">
                          <CelulaValorExecucao row={r} onSalvo={load} />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <ActionButton
                            title={
                              r.documentoPdfGerado
                                ? "Documento de Obra (PDF) — já gerado, clique para gerar novamente"
                                : "Gerar Documento de Obra (PDF)"
                            }
                            icon={FileText}
                            href={`/api/admin/obra/${r.id}/documento-pdf`}
                            done={r.documentoPdfGerado}
                            onClick={() => setTimeout(load, 1500)}
                          />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <ActionButton
                            title={
                              r.listaMateriaisStatus === "RETIRADA"
                                ? "Lista de Materiais — retirada fechada e assinada"
                                : r.listaMateriaisStatus === "LIBERADA"
                                  ? "Lista de Materiais — liberada, aguardando separação do gestor de obras"
                                  : "Editar Lista de Materiais (ainda não liberada)"
                            }
                            icon={
                              r.listaMateriaisStatus === "RETIRADA"
                                ? PackageCheck
                                : Package
                            }
                            href={`/admin/obra/${r.id}/lista-materiais`}
                            done={r.listaMateriaisStatus !== "RASCUNHO"}
                            sameTab
                          />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <ActionButton
                            title={
                              r.conferenciaPdfGerado
                                ? "Conferência de Obra (PDF) — já gerada, clique para gerar novamente"
                                : "Gerar Conferência de Obra (PDF)"
                            }
                            icon={ClipboardCheck}
                            href={`/api/admin/obra/${r.id}/conferencia-pdf`}
                            done={r.conferenciaPdfGerado}
                            onClick={() => setTimeout(load, 1500)}
                          />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <ActionButton
                            title={
                              concluida
                                ? "Obra finalizada"
                                : "Marcar obra como finalizada"
                            }
                            icon={concluida ? CheckCircle2 : ClipboardList}
                            onClick={
                              concluida ? undefined : () => handleFinalizar(r)
                            }
                            loading={finalizandoId === r.id}
                            done={concluida}
                            disabled={concluida}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {filtered.length === 0 && (
                    <tr>
                      <td
                        colSpan={10}
                        className="px-3 py-8 text-center text-sm text-muted-foreground"
                      >
                        Nenhuma obra encontrada.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  dotCls,
}: {
  label: string;
  value: number;
  dotCls: string;
}) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">
          <span className={`h-2.5 w-2.5 rounded-full ${dotCls}`} />
          {label}
        </div>
        <div className="mt-1 text-2xl font-bold">{value}</div>
      </CardContent>
    </Card>
  );
}
