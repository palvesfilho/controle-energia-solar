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

/**
 * Tela do Fluxo de Caixa — layout escolhido pelo Paulo em 12/12/2026 (de 3
 * opções): barras por dia + linhas de saldo em cima, EXTRATO do mês embaixo
 * (dia a dia, com saldo corrido e a coluna "Se emitir").
 *
 * Linha VERDE-ESCURA tracejada = saldo se as cobranças ainda não emitidas
 * forem emitidas e pagas na data de vencimento prevista (tipo A_EMITIR).
 * Clicar num dia do gráfico abre esse dia no extrato.
 */

const COR: Record<FluxoTipo | "saldo" | "projetado", string> = {
  RECEBIDO: "#059669",
  A_RECEBER: "#6ee7b7",
  VENCIDO: "#f59e0b",
  PAGO: "#dc2626",
  A_PAGAR: "#fca5a5",
  A_EMITIR: "#14532d",
  saldo: "#1e3a8a",
  projetado: "#14532d",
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
        {comConta ? "Saldo da conta Asaas (real até hoje, depois previsto)" : "Saldo acumulado (sem saldo inicial)"}
      </span>
      <span className="flex items-center gap-1.5 font-medium text-emerald-900">
        <TracoLinha cor={COR.projetado} tracejada />
        Saldo se emitir as cobranças pendentes nas datas previstas
      </span>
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
        Saldo: <span className="font-semibold tabular-nums">{formatBRL(l.saldo)}</span>
      </p>
      <p className="text-emerald-900">
        Se emitir as pendentes: <span className="font-semibold tabular-nums">{formatBRL(l.projetado)}</span>
      </p>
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
// Conta Asaas
// ─────────────────────────────────────────────────────────────────────────────

function horaBR(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function somaItens(itens: FluxoItem[], cat: FluxoCategoria | null, tipo: FluxoTipo): number {
  return itens.filter((i) => (cat === null || i.categoria === cat) && i.tipo === tipo).reduce((a, i) => a + i.valor, 0);
}

function ContaAsaas({ fluxo }: { fluxo: FluxoCaixa }) {
  const conta = fluxo.conta;
  if (!conta) return null;
  const t = fluxo.totais;
  const hojeNoMes = fluxo.dias.some((d) => d.data === fluxo.hoje);
  const mesPassado = !hojeNoMes && conta.saldoInicioMes != null;
  // Conferência: saldo do início + o que o extrato mostra até hoje = saldo de agora.
  const ateHoje = fluxo.itens.filter((i) => i.data <= fluxo.hoje);
  const entrou = somaItens(ateHoje, null, "RECEBIDO");
  const saiu = somaItens(ateHoje, null, "PAGO");
  const fecha = conta.saldoInicioMes != null && Math.abs(conta.saldoInicioMes + entrou - saiu - conta.saldoAgora) < 0.01;
  return (
    <Card className="border-blue-200 bg-blue-50/40">
      <CardHeader className="pb-2">
        <CardTitle className="text-base text-blue-950">Conta da Associação no Asaas</CardTitle>
        <p className="text-xs text-muted-foreground">
          Saldo e extrato lidos do Asaas às {horaBR(conta.consultadoEm)}. Só esta conta: o que foi pago ou recebido por
          outro banco (C6, Pix direto, dinheiro) não entra.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {conta.saldoInicioMes != null && (
            <Kpi rotulo="Saldo no início do mês" valor={conta.saldoInicioMes} cor={COR.saldo} tracejado />
          )}
          {!mesPassado && <Kpi rotulo="Saldo na conta agora" valor={conta.saldoAgora} cor={COR.saldo} />}
          <Kpi
            rotulo={mesPassado ? "Saldo no fim do mês" : "Saldo previsto no fim do mês"}
            valor={t.saldo}
            cor={COR.saldo}
            detalhe={
              mesPassado
                ? `+ ${formatBRL(t.recebido)} entrou − ${formatBRL(t.pago)} saiu`
                : `+ ${formatBRL(t.aReceber)} a receber − ${formatBRL(t.aPagar)} a pagar`
            }
          />
          {!mesPassado && (
            <Kpi
              rotulo="… e se emitir as pendentes"
              valor={t.saldoProjetado}
              cor={COR.projetado}
              tracejado
              destaque
              detalhe={`+ ${formatBRL(t.aEmitir)} a emitir`}
            />
          )}
        </div>
        {conta.saldoInicioMes != null && !mesPassado && (
          <p className={cn("text-xs", fecha ? "text-blue-950" : "text-amber-800")}>
            {formatBRL(conta.saldoInicioMes)} no início + {formatBRL(entrou)} que entrou − {formatBRL(saiu)} que saiu
            (extrato até hoje) = {formatBRL(conta.saldoInicioMes + entrou - saiu)}
            {fecha ? " ✓ bate com o saldo de agora." : ` — não bate com o saldo de agora (${formatBRL(conta.saldoAgora)}).`}
            {" "}Vencido em aberto ({formatBRL(t.vencido)}) fica fora da previsão: não tem data para cair.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Previsto × Realizado
// ─────────────────────────────────────────────────────────────────────────────

interface LinhaPxR {
  rotulo: string;
  nota?: string;
  previsto: number | null;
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

function PrevistoRealizado({ fluxo }: { fluxo: FluxoCaixa }) {
  const it = fluxo.itens;
  const t = fluxo.totais;
  const sr = fluxo.saidasSemRegistro;
  const doExtrato = !!fluxo.conta;

  const recBoleto = somaItens(it, "BOLETO", "RECEBIDO");
  const recOutro = somaItens(it, "OUTRO", "RECEBIDO");
  const ceP = somaItens(it, "CONTA_ENERGIA", "PAGO");
  const ceA = somaItens(it, "CONTA_ENERGIA", "A_PAGAR");
  const invP = somaItens(it, "INVESTIDOR", "PAGO");
  const invA = somaItens(it, "INVESTIDOR", "A_PAGAR");
  const outP = somaItens(it, "OUTRO", "PAGO");
  const taxP = somaItens(it, "TAXA", "PAGO");

  const linhas: LinhaPxR[] = [
    {
      rotulo: "Boletos e Pix de clientes",
      previsto: recBoleto + t.aReceber + t.vencido,
      realizado: recBoleto,
      aindaVai: t.aReceber,
      atrasado: t.vencido,
      atrasadoRotulo: "vencido em aberto",
    },
    {
      rotulo: "Contas de energia (RGE)",
      nota: doExtrato ? "realizado = pago pela conta no mês, de qualquer vencimento" : undefined,
      previsto: ceP + ceA + sr.contasEnergia,
      realizado: ceP,
      aindaVai: ceA,
      atrasado: sr.contasEnergia,
      atrasadoRotulo: "venceu sem pagamento registrado",
      saida: true,
    },
    {
      rotulo: "Repasses aos investidores",
      previsto: invP + invA + sr.investidores,
      realizado: invP,
      aindaVai: invA,
      atrasado: sr.investidores,
      atrasadoRotulo: "data passou sem pagamento registrado",
      saida: true,
    },
  ];
  if (outP) linhas.push({ rotulo: "Outras saídas", nota: "transferências sem conta/repasse identificado", previsto: null, realizado: outP, aindaVai: 0, atrasado: 0, atrasadoRotulo: "", saida: true });
  if (taxP) linhas.push({ rotulo: "Taxas do Asaas", previsto: null, realizado: taxP, aindaVai: 0, atrasado: 0, atrasadoRotulo: "", saida: true });
  if (recOutro) linhas.push({ rotulo: "Outros créditos", previsto: null, realizado: recOutro, aindaVai: 0, atrasado: 0, atrasadoRotulo: "" });

  const sinal = (l: LinhaPxR) => (l.saida ? -1 : 1);
  const resultado: LinhaPxR = {
    rotulo: "Resultado do mês (entra − sai)",
    previsto: linhas.reduce((a, l) => a + sinal(l) * (l.previsto ?? l.realizado), 0),
    realizado: linhas.reduce((a, l) => a + sinal(l) * l.realizado, 0),
    aindaVai: linhas.reduce((a, l) => a + sinal(l) * l.aindaVai, 0),
    atrasado: linhas.reduce((a, l) => a + sinal(l) * l.atrasado, 0),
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
  const todas = [...linhas, resultado, naoEmitidas];
  const v = (n: number, saida?: boolean) => (n === 0 ? "—" : `${saida ? "− " : ""}${formatBRL(n)}`);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Previsto × Realizado</CardTitle>
        <p className="text-xs text-muted-foreground">
          Previsto = o que era esperado no mês (boletos com vencimento no mês, contas de energia e repasses com data no
          mês). Realizado = {doExtrato ? "o que entrou e saiu da conta Asaas no mês (extrato)" : "o que foi marcado como pago/recebido no Gestor"}.
        </p>
      </CardHeader>
      <CardContent>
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
            {todas.map((l) => (
              <TableRow
                key={l.rotulo}
                className={cn(l.total && "border-t-2 bg-slate-50 font-semibold", l.italico && "italic text-emerald-900")}
              >
                <TableCell>
                  {l.rotulo}
                  {l.nota && <span className="block text-[11px] font-normal text-muted-foreground">{l.nota}</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {l.previsto == null ? <span className="text-muted-foreground">sem previsão</span> : l.total ? formatBRL(l.previsto) : v(l.previsto, l.saida)}
                </TableCell>
                <TableCell className={cn("text-right tabular-nums", !l.total && (l.saida ? "text-red-700" : "text-emerald-700"))}>
                  {l.total ? formatBRL(l.realizado) : v(l.realizado, l.saida)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {l.total ? formatBRL(l.aindaVai) : v(l.aindaVai, l.saida)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-amber-700">
                  {l.total ? formatBRL(l.atrasado) : v(l.atrasado, l.saida)}
                  {!l.total && l.atrasado !== 0 && (
                    <span className="block text-[10px] font-normal text-muted-foreground">{l.atrasadoRotulo}</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {l.total || l.italico || l.previsto == null ? null : <Pct realizado={l.realizado} previsto={l.previsto} />}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {fluxo.conta?.saldoInicioMes != null && (
          <p className="mt-3 text-xs text-muted-foreground">
            O realizado é a variação da conta no mês: {formatBRL(fluxo.conta.saldoInicioMes)} no início
            {" "}{resultado.realizado >= 0 ? "+" : "−"} {formatBRL(Math.abs(resultado.realizado))} ={" "}
            {formatBRL(fluxo.conta.saldoInicioMes + resultado.realizado)}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tela
// ─────────────────────────────────────────────────────────────────────────────

export function FluxoCaixaView({ fluxo }: { fluxo: FluxoCaixa }) {
  const [abertos, setAbertos] = useState<Set<string>>(() => new Set());
  const t = fluxo.totais;

  const dados: LinhaDia[] = useMemo(
    () =>
      fluxo.dias.map((d) => ({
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
      })),
    [fluxo.dias],
  );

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
      <ContaAsaas fluxo={fluxo} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Kpi rotulo="Recebido" valor={t.recebido} cor={COR.RECEBIDO} />
        <Kpi rotulo="A receber (emitido)" valor={t.aReceber} cor={COR.A_RECEBER} />
        <Kpi rotulo="Vencido em aberto" valor={t.vencido} cor={COR.VENCIDO} />
        <Kpi rotulo="A emitir (projeção)" valor={t.aEmitir} cor={COR.A_EMITIR} tracejado />
        <Kpi rotulo="Pago" valor={t.pago} cor={COR.PAGO} />
        <Kpi rotulo="A pagar (projeção)" valor={t.aPagar} cor={COR.A_PAGAR} />
      </div>
      {!fluxo.conta && (
        <div className="grid grid-cols-2 gap-3">
          <Kpi rotulo="Saldo do mês (sem saldo inicial)" valor={t.saldo} cor={COR.saldo} detalhe="recebido + a receber − pago − a pagar" />
          <Kpi rotulo="Saldo se emitir tudo" valor={t.saldoProjetado} cor={COR.projetado} detalhe={`+ ${formatBRL(t.aEmitir)} a emitir`} destaque />
        </div>
      )}

      <Avisos avisos={fluxo.avisos} />

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Entradas e saídas por dia</CardTitle>
          <p className="text-xs text-muted-foreground">
            Entradas acima do zero, saídas abaixo. Barras tracejadas = cobranças ainda não emitidas, no vencimento
            previsto.{" "}
            {fluxo.conta
              ? "Linha azul = saldo da conta Asaas (real até hoje, depois previsto)."
              : "Linha azul = resultado do mês, começando do zero (Asaas indisponível)."}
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
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legenda comConta={!!fluxo.conta} />
        </CardContent>
      </Card>

      <PrevistoRealizado fluxo={fluxo} />

      <ExtratoMes fluxo={fluxo} abertos={abertos} setAbertos={setAbertos} />
    </div>
  );
}
