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
import type { FluxoCaixa, FluxoItem, FluxoTipo } from "@/lib/fluxo-caixa";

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

function Legenda() {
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
        Saldo acumulado: <span className="font-semibold tabular-nums">{formatBRL(l.saldo)}</span>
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
            previsto. Saldo sem o saldo inicial da conta.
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
          <Legenda />
        </CardContent>
      </Card>

      <ExtratoMes fluxo={fluxo} abertos={abertos} setAbertos={setAbertos} />
    </div>
  );
}
