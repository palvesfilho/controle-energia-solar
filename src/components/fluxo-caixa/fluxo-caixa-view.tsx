"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatBRL } from "@/lib/formatters";
import type { FluxoCaixa, FluxoCategoria, FluxoItem, FluxoTipo } from "@/lib/fluxo-caixa";
import type { ContaAsaasMes } from "@/lib/fluxo-caixa-conta";

/**
 * Tela do Fluxo de Caixa — layout escolhido pelo Paulo em 12/12/2026 (de 3
 * opções): barras por dia + linhas de saldo em cima, EXTRATO do mês embaixo
 * (dia a dia, com saldo corrido e a coluna "Se emitir").
 *
 * Linha VERDE-ESCURA tracejada = saldo se as cobranças ainda não emitidas
 * forem emitidas e pagas na data de vencimento prevista (tipo A_EMITIR).
 * Clicar num dia do gráfico abre esse dia no extrato.
 */

const COR: Record<FluxoTipo | "saldo" | "projetado" | "conta", string> = {
  RECEBIDO: "#059669",
  A_RECEBER: "#6ee7b7",
  VENCIDO: "#f59e0b",
  PAGO: "#dc2626",
  A_PAGAR: "#fca5a5",
  A_EMITIR: "#14532d",
  saldo: "#1e3a8a",
  projetado: "#14532d",
  conta: "#7c3aed",
};

const ROTULO: Record<FluxoTipo, string> = {
  RECEBIDO: "Recebido",
  A_RECEBER: "A receber (emitido)",
  VENCIDO: "Vencido em aberto",
  PAGO: "Pago",
  A_PAGAR: "A pagar (projeção)",
  A_EMITIR: "A emitir (projeção)",
};

const TIPOS: FluxoTipo[] = ["RECEBIDO", "A_RECEBER", "VENCIDO", "A_EMITIR", "PAGO", "A_PAGAR"];

const ehSaida = (t: FluxoTipo) => t === "PAGO" || t === "A_PAGAR";

function diaBR(key: string): string {
  const [, m, d] = key.split("-");
  return `${d}/${m}`;
}

const DIA_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function diaSemana(key: string): string {
  return DIA_SEMANA[new Date(`${key}T12:00:00Z`).getUTCDay()];
}

function compacto(v: number): string {
  const a = Math.abs(v);
  if (a >= 1000) return `${v < 0 ? "-" : ""}${(a / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return v.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
}

// ─────────────────────────────────────────────────────────────────────────────
// Peças
// ─────────────────────────────────────────────────────────────────────────────

function Quadradinho({ cor, tracejado }: { cor: string; tracejado?: boolean }) {
  return (
    <span
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
      style={tracejado ? { border: `1.5px dashed ${cor}`, background: "white" } : { background: cor }}
    />
  );
}

function TracoLinha({ cor, tracejada }: { cor: string; tracejada?: boolean }) {
  return <span className="inline-block w-5" style={{ borderTop: `2.5px ${tracejada ? "dashed" : "solid"} ${cor}` }} />;
}

function Kpi({
  rotulo,
  valor,
  detalhe,
  cor,
  tracejado,
  destaque,
}: {
  rotulo: string;
  valor: number;
  detalhe?: string;
  cor: string;
  tracejado?: boolean;
  destaque?: boolean;
}) {
  return (
    <Card className={cn(destaque && "border-emerald-900/40 bg-emerald-50/60")}>
      <CardContent className="p-4">
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Quadradinho cor={cor} tracejado={tracejado} />
          {rotulo}
        </p>
        <p className={cn("mt-1 text-xl font-bold tabular-nums", destaque && "text-emerald-900")}>{formatBRL(valor)}</p>
        {detalhe && <p className="text-xs text-muted-foreground">{detalhe}</p>}
      </CardContent>
    </Card>
  );
}

function Avisos({ avisos }: { avisos: string[] }) {
  const [aberto, setAberto] = useState(false);
  if (avisos.length === 0) return null;
  const mostra = aberto ? avisos : avisos.slice(0, 3);
  return (
    <Card className="border-amber-200 bg-amber-50">
      <CardContent className="space-y-1 p-4 text-sm text-amber-900">
        {mostra.map((a) => (
          <p key={a} className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {a}
          </p>
        ))}
        {avisos.length > 3 && (
          <button onClick={() => setAberto((v) => !v)} className="pl-6 text-xs font-medium underline">
            {aberto ? "mostrar menos" : `mais ${avisos.length - 3} aviso(s)`}
          </button>
        )}
      </CardContent>
    </Card>
  );
}

function Legenda({ comConta }: { comConta: boolean }) {
  return (
    <div className="mt-3 flex flex-wrap gap-4 text-xs">
      {TIPOS.map((k) => (
        <span key={k} className="flex items-center gap-1.5">
          <Quadradinho cor={COR[k]} tracejado={k === "A_EMITIR"} />
          {ROTULO[k]}
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <TracoLinha cor={COR.saldo} />
        Saldo acumulado (só o emitido)
      </span>
      <span className="flex items-center gap-1.5 font-medium text-emerald-900">
        <TracoLinha cor={COR.projetado} tracejada />
        Saldo se emitir as cobranças pendentes nas datas previstas
      </span>
      {comConta && (
        <span className="flex items-center gap-1.5 font-medium text-violet-800">
          <TracoLinha cor={COR.conta} />
          Saldo na conta Asaas (real até ontem, tracejado = previsto)
        </span>
      )}
    </div>
  );
}

function DescricaoItem({ i }: { i: FluxoItem }) {
  const texto = i.href?.startsWith("http") ? (
    <a href={i.href} target="_blank" rel="noreferrer" className="hover:underline">
      {i.descricao}
    </a>
  ) : i.href ? (
    <Link href={i.href} className="hover:underline">
      {i.descricao}
    </Link>
  ) : (
    i.descricao
  );
  return (
    <>
      {texto}
      {i.foraDoSistema && (
        <span
          className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-medium text-violet-800"
          title="Cobrança criada direto no painel do Asaas, sem fatura vinculada no sistema"
        >
          fora do sistema
        </span>
      )}
    </>
  );
}

function Valor({ i }: { i: FluxoItem }) {
  const saida = ehSaida(i.tipo);
  return (
    <span
      className={cn(
        "font-medium tabular-nums",
        saida ? "text-red-700" : i.tipo === "A_EMITIR" ? "italic text-emerald-900" : "text-emerald-700",
      )}
    >
      {saida ? "− " : ""}
      {formatBRL(i.valor)}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Gráfico por dia
// ─────────────────────────────────────────────────────────────────────────────

interface LinhaDia {
  data: string;
  dia: string;
  RECEBIDO: number;
  A_RECEBER: number;
  VENCIDO: number;
  A_EMITIR: number;
  PAGO: number;
  A_PAGAR: number;
  saldo: number;
  projetado: number;
  contaReal?: number | null;
  contaPrevista?: number | null;
}

function DicaDia({ active, payload }: { active?: boolean; payload?: Array<{ payload: LinhaDia }> }) {
  if (!active || !payload?.length) return null;
  const l = payload[0].payload;
  const linhas: Array<[FluxoTipo, number]> = [
    ["RECEBIDO", l.RECEBIDO],
    ["A_RECEBER", l.A_RECEBER],
    ["VENCIDO", l.VENCIDO],
    ["A_EMITIR", l.A_EMITIR],
    ["PAGO", l.PAGO],
    ["A_PAGAR", l.A_PAGAR],
  ];
  return (
    <div className="rounded-lg border bg-background p-3 text-xs shadow-md">
      <p className="mb-1 font-semibold">
        {diaBR(l.data)} · {diaSemana(l.data)}
      </p>
      {linhas
        .filter(([, v]) => v !== 0)
        .map(([k, v]) => (
          <p key={k} className="flex items-center gap-2">
            <Quadradinho cor={COR[k]} tracejado={k === "A_EMITIR"} />
            {ROTULO[k]}: <span className="font-medium tabular-nums">{formatBRL(v)}</span>
          </p>
        ))}
      <p className="mt-1 border-t pt-1">
        Saldo acumulado: <span className="font-semibold tabular-nums">{formatBRL(l.saldo)}</span>
      </p>
      <p className="text-emerald-900">
        Se emitir as pendentes: <span className="font-semibold tabular-nums">{formatBRL(l.projetado)}</span>
      </p>
      {(l.contaReal ?? l.contaPrevista) != null && (
        <p className="text-violet-800">
          Conta Asaas{l.contaReal == null ? " (previsto)" : ""}:{" "}
          <span className="font-semibold tabular-nums">{formatBRL((l.contaReal ?? l.contaPrevista)!)}</span>
        </p>
      )}
      <p className="mt-1 text-muted-foreground">Clique para abrir o dia no extrato</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Extrato do mês
// ─────────────────────────────────────────────────────────────────────────────

function ExtratoMes({
  fluxo,
  abertos,
  setAbertos,
}: {
  fluxo: FluxoCaixa;
  abertos: Set<string>;
  setAbertos: (f: (s: Set<string>) => Set<string>) => void;
}) {
  const [tipo, setTipo] = useState<FluxoTipo | null>(null);
  const diasComMov = fluxo.dias.filter((d) => fluxo.itens.some((i) => i.data === d.data && (!tipo || i.tipo === tipo)));
  const alternar = (k: string) =>
    setAbertos((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Extrato do mês</CardTitle>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setAbertos(() => new Set(diasComMov.map((d) => d.data)))}
              className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted"
            >
              Abrir todos
            </button>
            <button onClick={() => setAbertos(() => new Set())} className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted">
              Fechar todos
            </button>
            {TIPOS.map((k) => (
              <button
                key={k}
                onClick={() => setTipo((atual) => (atual === k ? null : k))}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs",
                  tipo === k ? "border-foreground bg-muted font-medium" : "hover:bg-muted",
                )}
              >
                <Quadradinho cor={COR[k]} tracejado={k === "A_EMITIR"} />
                {ROTULO[k]}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-28">Dia</TableHead>
              <TableHead>Movimento</TableHead>
              <TableHead className="w-32 text-right">Entra</TableHead>
              <TableHead className="w-32 text-right">Sai</TableHead>
              <TableHead className="w-36 text-right">Saldo</TableHead>
              <TableHead className="w-40 text-right text-emerald-900">Se emitir</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {diasComMov.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                  Nenhum lançamento.
                </TableCell>
              </TableRow>
            )}
            {diasComMov.map((d) => {
              const doDia = fluxo.itens.filter((i) => i.data === d.data && (!tipo || i.tipo === tipo));
              const entra = doDia.filter((i) => !ehSaida(i.tipo) && i.tipo !== "A_EMITIR").reduce((a, i) => a + i.valor, 0);
              const emitir = doDia.filter((i) => i.tipo === "A_EMITIR").reduce((a, i) => a + i.valor, 0);
              const sai = doDia.filter((i) => ehSaida(i.tipo)).reduce((a, i) => a + i.valor, 0);
              const aberto = abertos.has(d.data);
              const ehHoje = d.data === fluxo.hoje;
              return (
                <Fragment key={d.data}>
                  <TableRow
                    id={`extrato-${d.data}`}
                    className={cn("cursor-pointer scroll-mt-24 font-medium hover:bg-muted/50", ehHoje && "bg-blue-50")}
                    onClick={() => alternar(d.data)}
                  >
                    <TableCell className="tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        {aberto ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        {diaBR(d.data)} <span className="text-xs font-normal text-muted-foreground">{diaSemana(d.data)}</span>
                      </span>
                      {ehHoje && <span className="ml-1 rounded bg-blue-900 px-1 text-[10px] text-white">hoje</span>}
                    </TableCell>
                    <TableCell className="text-xs font-normal text-muted-foreground">
                      {doDia.length} lançamento(s)
                      {emitir > 0 && <span className="ml-2 italic text-emerald-900">+ {formatBRL(emitir)} a emitir</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-emerald-700">{entra ? formatBRL(entra) : ""}</TableCell>
                    <TableCell className="text-right tabular-nums text-red-700">{sai ? `− ${formatBRL(sai)}` : ""}</TableCell>
                    <TableCell className="text-right tabular-nums text-blue-900">{formatBRL(d.saldoAcumulado)}</TableCell>
                    <TableCell className="text-right tabular-nums text-emerald-900">{formatBRL(d.saldoProjetado)}</TableCell>
                  </TableRow>
                  {aberto &&
                    doDia.map((i, idx) => (
                      <TableRow key={`${d.data}-${idx}`} className={cn("text-sm", i.tipo === "A_EMITIR" && "bg-emerald-50/40")}>
                        <TableCell />
                        <TableCell colSpan={3}>
                          <span className="inline-flex items-center gap-1.5">
                            <Quadradinho cor={COR[i.tipo]} tracejado={i.tipo === "A_EMITIR"} />
                            <span className="text-xs text-muted-foreground">{ROTULO[i.tipo]} ·</span>
                            <span>
                              <DescricaoItem i={i} />
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <Valor i={i} />
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Conta Asaas (o dinheiro de verdade)
// ─────────────────────────────────────────────────────────────────────────────

function horaBR(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function ContaAsaas({ conta, erro, fluxo }: { conta: ContaAsaasMes | null; erro: string | null; fluxo: FluxoCaixa }) {
  if (!conta) {
    return (
      <Card className="border-violet-200 bg-violet-50/50">
        <CardContent className="p-4 text-sm text-violet-900">
          Saldo da conta Asaas indisponível agora{erro ? ` (${erro})` : ""}. O resto da tela segue normal.
        </CardContent>
      </Card>
    );
  }
  const m = conta.movimentos;
  const t = fluxo.totais;
  return (
    <Card className="border-violet-200 bg-violet-50/40">
      <CardHeader className="pb-2">
        <CardTitle className="text-base text-violet-900">Conta Asaas — o dinheiro de verdade</CardTitle>
        <p className="text-xs text-muted-foreground">
          Saldo e extrato lidos do Asaas às {horaBR(conta.consultadoEm)}. Diferente dos cartões abaixo (resultado do
          mês, que começa do zero e conta boleto em aberto), aqui só entra o que já caiu ou saiu da conta.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi rotulo="Saldo na conta agora" valor={conta.saldoAgora} cor={COR.conta} />
          {conta.saldoInicioMes != null && (
            <Kpi rotulo="Saldo no início do mês" valor={conta.saldoInicioMes} cor={COR.conta} tracejado />
          )}
          <Kpi
            rotulo={conta.fimMesEhPrevisto ? "Saldo previsto no fim do mês" : "Saldo no fim do mês"}
            valor={conta.saldoFimMes}
            cor={COR.conta}
            tracejado={conta.fimMesEhPrevisto}
            detalhe={
              conta.fimMesEhPrevisto
                ? `agora + ${formatBRL(t.aReceber)} a receber − ${formatBRL(t.aPagar)} a pagar`
                : undefined
            }
          />
          {conta.fimMesEhPrevisto && (
            <Kpi
              rotulo="… e se emitir as pendentes"
              valor={conta.saldoFimMes + t.aEmitir}
              cor={COR.projetado}
              tracejado
              detalhe={`+ ${formatBRL(t.aEmitir)} a emitir`}
            />
          )}
        </div>
        {conta.saldoInicioMes != null && (
          <p className="text-xs text-violet-900">
            Extrato do mês: <b className="tabular-nums">{formatBRL(conta.saldoInicioMes)}</b> no início
            {" "}+ <span className="tabular-nums">{formatBRL(m.recebimentos)}</span> recebidos
            {" "}− <span className="tabular-nums">{formatBRL(-m.transferencias)}</span> transferidos/pagos
            {" "}− <span className="tabular-nums">{formatBRL(-m.taxas)}</span> de taxas
            {m.outros !== 0 && (
              <>
                {" "}{m.outros > 0 ? "+" : "−"} <span className="tabular-nums">{formatBRL(Math.abs(m.outros))}</span> outros
              </>
            )}
            . Vencido em aberto ({formatBRL(t.vencido)}) não entra no previsto: não tem data para cair.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Previsto × Realizado
// ─────────────────────────────────────────────────────────────────────────────

function somaItens(itens: FluxoItem[], cat: FluxoCategoria, tipo: FluxoTipo): number {
  return itens.filter((i) => i.categoria === cat && i.tipo === tipo).reduce((a, i) => a + i.valor, 0);
}

interface LinhaPxR {
  rotulo: string;
  previsto: number;
  realizado: number;
  aindaVai: number;
  atrasado: number;
  atrasadoRotulo: string;
  saida?: boolean;
  total?: boolean;
  italico?: boolean;
}

function Pct({ realizado, previsto }: { realizado: number; previsto: number }) {
  if (!previsto) return <span className="text-muted-foreground">—</span>;
  const p = Math.round((realizado / previsto) * 100);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200">
        <span className="block h-full rounded-full bg-slate-600" style={{ width: `${Math.min(100, Math.max(0, p))}%` }} />
      </span>
      <span className="w-10 text-right tabular-nums">{p}%</span>
    </span>
  );
}

function PrevistoRealizado({ fluxo, conta }: { fluxo: FluxoCaixa; conta: ContaAsaasMes | null }) {
  const it = fluxo.itens;
  const t = fluxo.totais;
  const sr = fluxo.saidasSemRegistro;

  const ceP = somaItens(it, "CONTA_ENERGIA", "PAGO");
  const ceA = somaItens(it, "CONTA_ENERGIA", "A_PAGAR");
  const invP = somaItens(it, "INVESTIDOR", "PAGO");
  const invA = somaItens(it, "INVESTIDOR", "A_PAGAR");

  const boletos: LinhaPxR = {
    rotulo: "Boletos (entradas)",
    previsto: t.recebido + t.aReceber + t.vencido,
    realizado: t.recebido,
    aindaVai: t.aReceber,
    atrasado: t.vencido,
    atrasadoRotulo: "vencido em aberto",
  };
  const contas: LinhaPxR = {
    rotulo: "Contas de energia da gestora",
    previsto: ceP + ceA + sr.contasEnergia,
    realizado: ceP,
    aindaVai: ceA,
    atrasado: sr.contasEnergia,
    atrasadoRotulo: "venceu sem pagamento registrado",
    saida: true,
  };
  const repasses: LinhaPxR = {
    rotulo: "Repasses aos investidores",
    previsto: invP + invA + sr.investidores,
    realizado: invP,
    aindaVai: invA,
    atrasado: sr.investidores,
    atrasadoRotulo: "data passou sem pagamento registrado",
    saida: true,
  };
  const resultado: LinhaPxR = {
    rotulo: "Resultado do mês (entradas − saídas)",
    previsto: boletos.previsto - contas.previsto - repasses.previsto,
    realizado: boletos.realizado - contas.realizado - repasses.realizado,
    aindaVai: boletos.aindaVai - contas.aindaVai - repasses.aindaVai,
    atrasado: boletos.atrasado - contas.atrasado - repasses.atrasado,
    atrasadoRotulo: "",
    total: true,
  };
  const naoEmitidas: LinhaPxR = {
    rotulo: "Cobranças ainda não emitidas",
    previsto: t.aEmitir,
    realizado: 0,
    aindaVai: t.aEmitir,
    atrasado: 0,
    atrasadoRotulo: "",
    italico: true,
  };
  const linhas = [boletos, contas, repasses, resultado, naoEmitidas];

  const v = (n: number, saida?: boolean) => (n === 0 ? "—" : `${saida ? "− " : ""}${formatBRL(n)}`);

  const pagoGestor = t.pago;
  const saiuAsaas = conta ? -conta.movimentos.transferencias : 0;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Previsto × Realizado</CardTitle>
        <p className="text-xs text-muted-foreground">
          Previsto = tudo o que era esperado no mês (boletos com vencimento no mês, contas de energia e repasses com
          data no mês). Realizado = o que já foi pago/recebido.
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead className="text-right">Previsto</TableHead>
              <TableHead className="text-right">Realizado</TableHead>
              <TableHead className="text-right">Ainda vai vencer</TableHead>
              <TableHead className="text-right">Atrasado / sem registro</TableHead>
              <TableHead className="w-36 text-right">% realizado</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((l) => (
              <TableRow
                key={l.rotulo}
                className={cn(l.total && "border-t-2 bg-slate-50 font-semibold", l.italico && "italic text-emerald-900")}
              >
                <TableCell>{l.rotulo}</TableCell>
                <TableCell className="text-right tabular-nums">{l.total ? formatBRL(l.previsto) : v(l.previsto, l.saida)}</TableCell>
                <TableCell className={cn("text-right tabular-nums", !l.total && (l.saida ? "text-red-700" : "text-emerald-700"))}>
                  {l.total ? formatBRL(l.realizado) : v(l.realizado, l.saida)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {l.total ? formatBRL(l.aindaVai) : v(l.aindaVai, l.saida)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-amber-700" title={l.atrasadoRotulo}>
                  {l.total ? formatBRL(l.atrasado) : v(l.atrasado, l.saida)}
                  {!l.total && l.atrasado !== 0 && (
                    <span className="block text-[10px] font-normal text-muted-foreground">{l.atrasadoRotulo}</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {l.total || l.italico ? null : <Pct realizado={l.realizado} previsto={l.previsto} />}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {conta && conta.saldoInicioMes != null && (
          <div>
            <p className="mb-2 text-sm font-medium">Realizado no Gestor × extrato da conta Asaas</p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead />
                  <TableHead className="text-right">No Gestor (Fluxo)</TableHead>
                  <TableHead className="text-right">Na conta Asaas</TableHead>
                  <TableHead className="text-right">Diferença</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>
                    Recebido
                    <span className="block text-[11px] text-muted-foreground">
                      Gestor inclui baixa manual (Pix direto, dinheiro) e cartão aprovado ainda não creditado
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(t.recebido)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(conta.movimentos.recebimentos)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(t.recebido - conta.movimentos.recebimentos)}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>
                    Saiu
                    <span className="block text-[11px] text-muted-foreground">
                      Gestor = contas e repasses marcados como pagos (de qualquer conta, ex.: C6); Asaas = transferências e
                      pagamentos feitos pela conta Asaas
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(pagoGestor)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(saiuAsaas)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(pagoGestor - saiuAsaas)}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Taxas do Asaas</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">não entra</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(-conta.movimentos.taxas)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatBRL(conta.movimentos.taxas)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tela
// ─────────────────────────────────────────────────────────────────────────────

export function FluxoCaixaView({
  fluxo,
  conta = null,
  contaErro = null,
}: {
  fluxo: FluxoCaixa;
  conta?: ContaAsaasMes | null;
  contaErro?: string | null;
}) {
  const [abertos, setAbertos] = useState<Set<string>>(() => new Set());
  const t = fluxo.totais;

  const dados: LinhaDia[] = useMemo(() => {
    // Conta Asaas: linha cheia até o último dia real, tracejada daí em diante
    // (o último dia real repete na tracejada para as duas se encontrarem).
    const porDia = new Map((conta?.porDia ?? []).map((p) => [p.data, p]));
    const ultimoReal = [...(conta?.porDia ?? [])].reverse().find((p) => !p.previsto)?.data;
    return fluxo.dias.map((d) => {
      const c = porDia.get(d.data);
      return {
        data: d.data,
        dia: d.data.slice(8, 10),
        RECEBIDO: d.recebido,
        A_RECEBER: d.aReceber,
        VENCIDO: d.vencido,
        A_EMITIR: d.aEmitir,
        // Saídas para baixo do eixo.
        PAGO: -d.pago,
        A_PAGAR: -d.aPagar,
        saldo: d.saldoAcumulado,
        projetado: d.saldoProjetado,
        contaReal: c && !c.previsto ? c.saldo : null,
        contaPrevista: c && (c.previsto || c.data === ultimoReal) ? c.saldo : null,
      };
    });
  }, [fluxo.dias, conta]);

  const hojeNoMes = fluxo.dias.some((d) => d.data === fluxo.hoje);

  // Clique no gráfico: abre o dia no extrato e rola até ele.
  const abrirDia = (estado: unknown) => {
    const e = estado as { activeLabel?: string | number; activeIndex?: number | string } | null;
    const idx = e?.activeIndex != null ? Number(e.activeIndex) : -1;
    const linha = idx >= 0 ? dados[idx] : dados.find((d) => d.dia === String(e?.activeLabel));
    if (!linha) return;
    if (!fluxo.itens.some((i) => i.data === linha.data)) return;
    setAbertos((s) => new Set(s).add(linha.data));
    requestAnimationFrame(() =>
      document.getElementById(`extrato-${linha.data}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  return (
    <div className="space-y-6">
      <ContaAsaas conta={conta} erro={contaErro} fluxo={fluxo} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi rotulo="Recebido" valor={t.recebido} cor={COR.RECEBIDO} />
        <Kpi rotulo="A receber (emitido)" valor={t.aReceber} cor={COR.A_RECEBER} />
        <Kpi rotulo="Vencido em aberto" valor={t.vencido} cor={COR.VENCIDO} />
        <Kpi rotulo="A emitir (projeção)" valor={t.aEmitir} cor={COR.A_EMITIR} tracejado />
        <Kpi rotulo="Pago" valor={t.pago} cor={COR.PAGO} />
        <Kpi rotulo="A pagar (projeção)" valor={t.aPagar} cor={COR.A_PAGAR} />
        <Kpi
          rotulo="Saldo do mês (emitido)"
          valor={t.saldo}
          cor={COR.saldo}
          detalhe={`${formatBRL(t.entradas)} entram − ${formatBRL(t.saidas)} saem`}
        />
        <Kpi
          rotulo="Saldo se emitir tudo"
          valor={t.saldoProjetado}
          cor={COR.projetado}
          detalhe={`+ ${formatBRL(t.aEmitir)} a emitir`}
          destaque
        />
      </div>

      <Avisos avisos={fluxo.avisos} />

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Entradas e saídas por dia</CardTitle>
          <p className="text-xs text-muted-foreground">
            Entradas acima do zero, saídas abaixo. Barras tracejadas = cobranças ainda não emitidas, no vencimento
            previsto. Linhas azul e verde = resultado do mês (começa do zero); linha roxa = saldo de verdade na conta
            Asaas.
          </p>
        </CardHeader>
        <CardContent>
          <div className="h-96">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={dados} stackOffset="sign" margin={{ top: 10, right: 10, left: 10, bottom: 0 }} onClick={abrirDia}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="dia" fontSize={11} tickLine={false} axisLine={false} interval={0} />
                <YAxis fontSize={11} tickLine={false} axisLine={false} tickFormatter={compacto} width={60} />
                <Tooltip content={<DicaDia />} cursor={{ fill: "rgba(148,163,184,0.15)" }} />
                <ReferenceLine y={0} stroke="#64748b" />
                {hojeNoMes && (
                  <ReferenceLine
                    x={fluxo.hoje.slice(8, 10)}
                    stroke="#1e3a8a"
                    strokeDasharray="4 4"
                    label={{ value: "hoje", position: "top", fontSize: 11, fill: "#1e3a8a" }}
                  />
                )}
                <Bar dataKey="RECEBIDO" stackId="f" fill={COR.RECEBIDO} cursor="pointer" />
                <Bar dataKey="VENCIDO" stackId="f" fill={COR.VENCIDO} cursor="pointer" />
                <Bar dataKey="A_RECEBER" stackId="f" fill={COR.A_RECEBER} cursor="pointer" />
                <Bar
                  dataKey="A_EMITIR"
                  stackId="f"
                  fill="#ecfdf5"
                  stroke={COR.A_EMITIR}
                  strokeDasharray="4 2"
                  strokeWidth={1.5}
                  cursor="pointer"
                />
                <Bar dataKey="PAGO" stackId="f" fill={COR.PAGO} cursor="pointer" />
                <Bar dataKey="A_PAGAR" stackId="f" fill={COR.A_PAGAR} cursor="pointer" />
                <Line type="monotone" dataKey="saldo" stroke={COR.saldo} strokeWidth={2} dot={false} />
                <Line
                  type="monotone"
                  dataKey="projetado"
                  stroke={COR.projetado}
                  strokeWidth={2.5}
                  strokeDasharray="7 4"
                  dot={false}
                />
                {conta && (
                  <Line type="monotone" dataKey="contaReal" stroke={COR.conta} strokeWidth={2.5} dot={false} connectNulls={false} />
                )}
                {conta && (
                  <Line
                    type="monotone"
                    dataKey="contaPrevista"
                    stroke={COR.conta}
                    strokeWidth={2}
                    strokeDasharray="3 3"
                    dot={false}
                    connectNulls={false}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legenda comConta={!!conta} />
        </CardContent>
      </Card>

      <PrevistoRealizado fluxo={fluxo} conta={conta} />

      <ExtratoMes fluxo={fluxo} abertos={abertos} setAbertos={setAbertos} />
    </div>
  );
}
