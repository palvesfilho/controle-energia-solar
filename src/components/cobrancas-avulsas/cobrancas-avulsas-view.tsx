"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ExportarTabela } from "@/components/ui/exportar-tabela";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatBRL } from "@/lib/formatters";
import type { ResultadoSyncAvulsas, SituacaoAvulsa } from "@/lib/cobrancas-avulsas";

export interface LinhaAvulsa {
  id: string;
  asaasPaymentId: string;
  cliente: string;
  nomeAsaas: string | null;
  consumerId: string | null;
  cpfCnpj: string | null;
  origem: string;
  descricao: string | null;
  valor: number;
  vencimento: string; // YYYY-MM-DD
  pagoEm: string | null;
  situacao: SituacaoAvulsa;
  diasAtraso: number;
  invoiceUrl: string | null;
  parcelado: boolean;
}

const SITUACAO: Record<SituacaoAvulsa, { rotulo: string; classe: string }> = {
  VENCIDO: { rotulo: "Vencido", classe: "bg-red-100 text-red-800" },
  A_RECEBER: { rotulo: "A receber", classe: "bg-emerald-100 text-emerald-800" },
  RECEBIDO: { rotulo: "Recebido", classe: "bg-slate-100 text-slate-700" },
  CANCELADO: { rotulo: "Cancelado/estornado", classe: "bg-zinc-100 text-zinc-500 line-through" },
};

type Filtro = "ABERTO" | SituacaoAvulsa | "TODAS";

function dataBR(key: string | null): string {
  if (!key) return "—";
  const [a, m, d] = key.split("-");
  return `${d}/${m}/${a}`;
}

function docBR(d: string | null): string {
  if (!d) return "—";
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return d;
}

function quando(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function CobrancasAvulsasView({ linhas, ultima }: { linhas: LinhaAvulsa[]; ultima: ResultadoSyncAvulsas | null }) {
  const router = useRouter();
  const [filtro, setFiltro] = useState<Filtro>("ABERTO");
  const [busca, setBusca] = useState("");
  const [soSemCliente, setSoSemCliente] = useState(false);
  const [atualizando, setAtualizando] = useState(false);

  const ativas = linhas.filter((l) => l.situacao !== "CANCELADO");
  const soma = (s: SituacaoAvulsa) => ativas.filter((l) => l.situacao === s);
  const vencidas = soma("VENCIDO");
  const aReceber = soma("A_RECEBER");
  const mesAtual = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
  const recebidasMes = soma("RECEBIDO").filter((l) => l.pagoEm?.startsWith(mesAtual));
  const semCliente = ativas.filter((l) => !l.consumerId);
  const total = (xs: LinhaAvulsa[]) => xs.reduce((a, l) => a + l.valor, 0);

  const visiveis = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const qDig = q.replace(/\D/g, "");
    return linhas
      .filter((l) =>
        filtro === "TODAS"
          ? true
          : filtro === "ABERTO"
            ? l.situacao === "VENCIDO" || l.situacao === "A_RECEBER"
            : l.situacao === filtro,
      )
      .filter((l) => !soSemCliente || !l.consumerId)
      .filter(
        (l) =>
          !q ||
          l.cliente.toLowerCase().includes(q) ||
          (l.nomeAsaas ?? "").toLowerCase().includes(q) ||
          (l.descricao ?? "").toLowerCase().includes(q) ||
          (qDig.length >= 3 && (l.cpfCnpj ?? "").includes(qDig)),
      )
      // Vencidas primeiro (mais atrasada no topo), depois por vencimento.
      .sort((a, b) =>
        a.situacao === "VENCIDO" && b.situacao !== "VENCIDO"
          ? -1
          : b.situacao === "VENCIDO" && a.situacao !== "VENCIDO"
            ? 1
            : a.vencimento.localeCompare(b.vencimento),
      );
  }, [linhas, filtro, busca, soSemCliente]);

  const atualizar = async () => {
    setAtualizando(true);
    try {
      const r = await fetch("/api/admin/faturamento/cobrancas-avulsas/sync", { method: "POST" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `erro ${r.status}`);
      const x = j as ResultadoSyncAvulsas;
      toast.success(
        `Asaas conferido: ${x.avulsas} avulsa(s) — ${x.novas} nova(s), ${x.atualizadas} atualizada(s)` +
          (x.removidas ? `, ${x.removidas} excluída(s) no Asaas` : ""),
      );
      router.refresh();
    } catch (e) {
      toast.error(`Não foi possível consultar o Asaas: ${e instanceof Error ? e.message : e}`);
    } finally {
      setAtualizando(false);
    }
  };

  const FILTROS: Array<[Filtro, string, number]> = [
    ["ABERTO", "Em aberto", vencidas.length + aReceber.length],
    ["VENCIDO", "Vencidas", vencidas.length],
    ["A_RECEBER", "A receber", aReceber.length],
    ["RECEBIDO", "Recebidas", soma("RECEBIDO").length],
    ["CANCELADO", "Canceladas", linhas.length - ativas.length],
    ["TODAS", "Todas", linhas.length],
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className={cn(vencidas.length > 0 && "border-red-200 bg-red-50/50")}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Vencidas (inadimplência)</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-red-700">{formatBRL(total(vencidas))}</p>
            <p className="text-xs text-muted-foreground">{vencidas.length} cobrança(s)</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">A receber</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-emerald-700">{formatBRL(total(aReceber))}</p>
            <p className="text-xs text-muted-foreground">{aReceber.length} cobrança(s) no prazo</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Recebido neste mês</p>
            <p className="mt-1 text-xl font-bold tabular-nums">{formatBRL(total(recebidasMes))}</p>
            <p className="text-xs text-muted-foreground">{recebidasMes.length} cobrança(s)</p>
          </CardContent>
        </Card>
        <Card className={cn(semCliente.length > 0 && "border-amber-200 bg-amber-50/50")}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Cliente não cadastrado</p>
            <p className="mt-1 text-xl font-bold tabular-nums">
              {new Set(semCliente.map((l) => l.cpfCnpj ?? l.cliente)).size} cliente(s)
            </p>
            <p className="text-xs text-muted-foreground">
              {semCliente.length} cobrança(s) com CPF/CNPJ que não existe no gestor
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="space-y-3 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">
              Cobranças
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {visiveis.length} · {formatBRL(total(visiveis))}
              </span>
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {ultima ? `Conferência completa: ${quando(ultima.em)}` : "Ainda não conferido com o Asaas"}
              </span>
              <Button size="sm" variant="outline" onClick={atualizar} disabled={atualizando}>
                {atualizando ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
                Atualizar agora
              </Button>
              <ExportarTabela tabela="cobrancas-avulsas" nome="cobrancas-avulsas" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {FILTROS.map(([k, r, n]) => (
              <button
                key={k}
                onClick={() => setFiltro(k)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs",
                  filtro === k ? "border-foreground bg-muted font-medium" : "hover:bg-muted",
                )}
              >
                {r} <span className="text-muted-foreground">({n})</span>
              </button>
            ))}
            <label className="ml-1 flex cursor-pointer items-center gap-1.5 text-xs">
              <input type="checkbox" checked={soSemCliente} onChange={(e) => setSoSemCliente(e.target.checked)} />
              Só cliente não cadastrado
            </label>
            <div className="relative ml-auto w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Cliente, descrição ou CPF/CNPJ"
                className="h-9 pl-8"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {visiveis.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {linhas.length === 0
                ? "Nenhuma cobrança avulsa registrada ainda. Clique em “Atualizar agora” para buscar no Asaas."
                : "Nenhuma cobrança com estes filtros."}
            </p>
          ) : (
            <Table data-tabela="cobrancas-avulsas">
              <TableHeader>
                <TableRow>
                  <TableHead>Cliente</TableHead>
                  <TableHead className="w-40">CPF/CNPJ</TableHead>
                  <TableHead>Descrição</TableHead>
                  <TableHead className="w-28">Vencimento</TableHead>
                  <TableHead className="w-36">Situação</TableHead>
                  <TableHead className="w-32 text-right">Valor</TableHead>
                  <TableHead className="w-16 text-center">Boleto</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visiveis.map((l) => (
                  <TableRow key={l.id} className={cn(l.situacao === "CANCELADO" && "opacity-60")}>
                    <TableCell className="max-w-[300px] whitespace-normal text-sm">
                      {l.consumerId ? (
                        <Link href={`/admin/consumidores/${l.consumerId}`} className="font-medium hover:underline">
                          {l.cliente}
                        </Link>
                      ) : (
                        <span className="font-medium">{l.cliente}</span>
                      )}
                      {!l.consumerId && (
                        <span
                          className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800"
                          title="Nenhum cliente do gestor tem este CPF/CNPJ"
                        >
                          cliente não cadastrado
                        </span>
                      )}
                      {l.origem === "ACESSO_PORTAL" && (
                        <span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-medium text-violet-800">
                          plano do Portal
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs tabular-nums text-muted-foreground">{docBR(l.cpfCnpj)}</TableCell>
                    <TableCell className="max-w-[340px] truncate text-sm" title={l.descricao ?? undefined}>
                      {l.descricao ?? "—"}
                      {l.parcelado && <span className="ml-2 text-[10px] text-muted-foreground">(parcela)</span>}
                    </TableCell>
                    <TableCell className="tabular-nums">{dataBR(l.vencimento)}</TableCell>
                    <TableCell>
                      <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", SITUACAO[l.situacao].classe)}>
                        {SITUACAO[l.situacao].rotulo}
                      </span>
                      {l.situacao === "VENCIDO" && (
                        <span className="ml-1.5 text-xs text-red-700">{l.diasAtraso} dia(s)</span>
                      )}
                      {l.situacao === "RECEBIDO" && l.pagoEm && (
                        <span className="ml-1.5 text-xs text-muted-foreground">{dataBR(l.pagoEm)}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatBRL(l.valor)}</TableCell>
                    <TableCell className="text-center">
                      {l.invoiceUrl ? (
                        <a
                          href={l.invoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex text-muted-foreground hover:text-foreground"
                          title="Abrir o boleto no Asaas (atenção: o Asaas avisa o cliente que a fatura foi aberta)"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
