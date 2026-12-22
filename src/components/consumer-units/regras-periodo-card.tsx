"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Plus, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  PAGADORES_FATURA,
  REGRAS_REMUNERACAO,
  percentDbToInput,
  percentInputToDb,
} from "@/components/consumer-units/uc-form";
import { regraCobraInstantaneo } from "@/lib/billing-calculator";
import {
  conferirPeriodos,
  fmtRef,
  refDe,
  somaMeses,
  type PeriodoRegra,
  type Ref,
  type UcComRegras,
} from "@/lib/regra-periodo";

interface Situacao {
  atual: UcComRegras;
  emitidas: Ref[];
  primeiroMes: Ref | null;
}

const CORES = ["bg-emerald-700", "bg-orange-600", "bg-indigo-600", "bg-fuchsia-700", "bg-sky-700", "bg-amber-700"];
const SELECT = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9";
const INICIO_LISTA: Ref = 202001;

const mesAtual = (): Ref => {
  const d = new Date();
  return refDe(d.getFullYear(), d.getMonth() + 1);
};
const distancia = (a: Ref, b: Ref) =>
  Math.floor(b / 100) * 12 + (b % 100) - (Math.floor(a / 100) * 12 + (a % 100));

/** % digitado como inteiro (80) e guardado como fração (0,8). */
function CampoPercent({ id, label, valor, onChange }: {
  id: string;
  label: string;
  valor: number | null;
  onChange: (v: number | null) => void;
}) {
  const [texto, setTexto] = useState(percentDbToInput(valor));
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        min={0}
        max={100}
        step="0.01"
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          const db = percentInputToDb(e.target.value);
          onChange(db === "" ? null : Number(db));
        }}
      />
    </div>
  );
}

type Linha = PeriodoRegra & { chave: number };
let proximaChave = 1;
const comChave = (p: PeriodoRegra): Linha => ({ ...p, chave: proximaChave++ });
const semChave = ({ chave: _c, ...p }: Linha): PeriodoRegra => p;

/**
 * Regras de cobrança por período (de quando até quando). A conferência roda
 * aqui a cada mudança e de novo no servidor ao salvar — ver lib/regra-periodo.ts.
 */
export function RegrasPeriodoCard({ consumerUnitId, onSalvo }: {
  consumerUnitId: string;
  onSalvo: () => void;
}) {
  const [situacao, setSituacao] = useState<Situacao | null>(null);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(() => {
    return fetch(`/api/consumer-units/${consumerUnitId}/regras`)
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then((s: Situacao) => {
        setSituacao(s);
        setLinhas(s.atual.regrasPeriodo.map(comChave));
        setErro("");
      })
      .catch(() => setErro("Não foi possível carregar as regras por período."));
  }, [consumerUnitId]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const muda = (i: number, m: Partial<PeriodoRegra>) =>
    setLinhas((ls) => ls.map((l, k) => (k === i ? { ...l, ...m } : l)));

  const adicionar = () => {
    if (!situacao) return;
    const { atual, emitidas, primeiroMes } = situacao;
    // Primeira divisão: a regra do cadastro vira a Regra 1, desde a 1ª fatura.
    const { regrasPeriodo: _r, ...cadastro } = atual;
    const base = linhas.length
      ? [...linhas].sort((a, b) => a.inicioRef - b.inicioRef)
      : [comChave({ ...cadastro, inicioRef: primeiroMes ?? mesAtual(), fimRef: null })];
    const ultima = base[base.length - 1];
    // Começa depois do último mês emitido; a anterior é encerrada no mês antes.
    const inicio =
      ultima.fimRef !== null
        ? somaMeses(ultima.fimRef, 1)
        : somaMeses(Math.max(ultima.inicioRef, emitidas[emitidas.length - 1] ?? 0), 1);
    setLinhas([
      ...base.slice(0, -1),
      { ...ultima, fimRef: somaMeses(inicio, -1) },
      comChave({ ...semChave(ultima), inicioRef: inicio, fimRef: null }),
    ]);
  };

  const salvar = async () => {
    setSalvando(true);
    try {
      const res = await fetch(`/api/consumer-units/${consumerUnitId}/regras`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ periodos: linhas.map(semChave) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(d.error || "Erro ao salvar as regras");
        return;
      }
      toast.success("Regras salvas", { description: d.avisos?.join(" "), duration: 10000 });
      await carregar();
      onSalvo();
    } catch {
      toast.error("Erro de conexão");
    } finally {
      setSalvando(false);
    }
  };

  const problemas = situacao && linhas.length ? conferirPeriodos(linhas.map(semChave), situacao) : [];
  const temErro = problemas.some((p) => p.tipo === "erro");
  const mudou =
    !!situacao && JSON.stringify(linhas.map(semChave)) !== JSON.stringify(situacao.atual.regrasPeriodo);

  const inicios = linhas.map((l) => l.inicioRef);
  const menor = linhas.length ? Math.min(...inicios) : 0;
  const maior = linhas.length
    ? somaMeses(Math.max(...linhas.map((l) => Math.max(l.inicioRef, l.fimRef ?? somaMeses(l.inicioRef, 5)))), 1)
    : 0;
  const total = linhas.length ? distancia(menor, maior) + 1 : 1;
  const opcoes: Ref[] = [];
  for (let r = INICIO_LISTA; r <= somaMeses(mesAtual(), 60); r = somaMeses(r, 1)) opcoes.push(r);

  return (
    <Card id="regras-por-periodo">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">Regras de cobrança por período</CardTitle>
        <Button type="button" variant="outline" onClick={adicionar} disabled={!situacao || linhas.length >= 12}>
          <Plus className="h-4 w-4 mr-1.5" />
          {linhas.length ? "Adicionar regra" : "Mudar a regra a partir de um mês"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {erro && <p className="text-sm text-destructive">{erro}</p>}
        {situacao && !linhas.length && (
          <p className="text-sm text-muted-foreground">
            Esta UC tem uma regra só, a dos Dados Comerciais, e ela vale para todos os meses. Para mudar a
            regra sem mexer nos meses anteriores, use o botão acima.
          </p>
        )}

        {linhas.map((l, i) => (
          <fieldset key={l.chave} className="rounded-lg border p-4">
            <legend className="px-1 text-sm font-semibold flex items-center gap-2">
              <span className={`inline-block h-3 w-3 rounded-sm ${CORES[i % CORES.length]}`} />
              Regra {i + 1}
            </legend>
            <div className="grid gap-4 md:grid-cols-4">
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor={`rp-regra-${l.chave}`}>Regra de remuneração</Label>
                <select
                  id={`rp-regra-${l.chave}`}
                  className={SELECT}
                  value={l.regraRemuneracao ?? ""}
                  onChange={(e) => muda(i, { regraRemuneracao: e.target.value || null })}
                >
                  <option value="">— Selecione —</option>
                  {l.regraRemuneracao && !REGRAS_REMUNERACAO.some((r) => r.value === l.regraRemuneracao) && (
                    <option value={l.regraRemuneracao}>⚠ Regra desconhecida: {l.regraRemuneracao}</option>
                  )}
                  {REGRAS_REMUNERACAO.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                      {r.calcula ? "" : " (não calcula cobrança)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor={`rp-de-${l.chave}`}>Vale de</Label>
                <select
                  id={`rp-de-${l.chave}`}
                  className={SELECT}
                  value={l.inicioRef}
                  onChange={(e) => muda(i, { inicioRef: Number(e.target.value) })}
                >
                  {opcoes.map((r) => (
                    <option key={r} value={r}>{fmtRef(r)}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor={`rp-ate-${l.chave}`}>Até</Label>
                <select
                  id={`rp-ate-${l.chave}`}
                  className={SELECT}
                  value={l.fimRef ?? ""}
                  onChange={(e) => muda(i, { fimRef: e.target.value ? Number(e.target.value) : null })}
                >
                  <option value="">Sem data final</option>
                  {opcoes.map((r) => (
                    <option key={r} value={r}>{fmtRef(r)}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor={`rp-pag-${l.chave}`}>Quem paga a fatura de energia?</Label>
                <select
                  id={`rp-pag-${l.chave}`}
                  className={SELECT}
                  value={l.pagadorFaturaEnergia}
                  onChange={(e) => muda(i, { pagadorFaturaEnergia: e.target.value })}
                >
                  {PAGADORES_FATURA.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              <CampoPercent
                id={`rp-comp-${l.chave}`}
                label="% cobrado (compensado)"
                valor={l.percentCompensado}
                onChange={(v) => muda(i, { percentCompensado: v })}
              />
              <CampoPercent
                id={`rp-band-${l.chave}`}
                label="% cobrado (bandeira)"
                valor={l.percentBandeira}
                onChange={(v) => muda(i, { percentBandeira: v })}
              />
              {regraCobraInstantaneo(l.regraRemuneracao) && (
                <CampoPercent
                  id={`rp-inst-${l.chave}`}
                  label="% cobrado (instantâneo)"
                  valor={l.percentInstantaneo}
                  onChange={(v) => muda(i, { percentInstantaneo: v })}
                />
              )}
            </div>
            {linhas.length > 1 && (
              <div className="mt-3 text-right">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setLinhas((ls) => ls.filter((_, k) => k !== i))}
                >
                  <Trash2 className="h-4 w-4 mr-1.5" />
                  Remover
                </Button>
              </div>
            )}
          </fieldset>
        ))}

        {linhas.length > 0 && situacao && (
          <>
            <div className="space-y-1.5" aria-hidden="true">
              {linhas.map((l, i) => {
                const meses = distancia(l.inicioRef, l.fimRef ?? maior) + 1;
                return (
                  <div key={l.chave} className="relative h-6 rounded bg-muted">
                    {meses > 0 && (
                      <div
                        className={`absolute inset-y-0 rounded ${CORES[i % CORES.length]}`}
                        style={{
                          left: `${(distancia(menor, l.inicioRef) / total) * 100}%`,
                          width: `${(meses / total) * 100}%`,
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-sm text-muted-foreground">
              {linhas
                .map((l, i) => `Regra ${i + 1}: ${fmtRef(l.inicioRef)} ${l.fimRef === null ? "em diante" : `até ${fmtRef(l.fimRef)}`}`)
                .join(" · ")}
              {situacao.emitidas.length > 0 &&
                ` · Última cobrança emitida: ${fmtRef(situacao.emitidas[situacao.emitidas.length - 1])}`}
            </p>

            {problemas.map((p, k) => (
              <div
                key={k}
                role="alert"
                className={
                  p.tipo === "erro"
                    ? "rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                    : "rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                }
              >
                <p className="flex gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>{p.tipo === "erro" ? "Não pode salvar." : "Atenção."}</strong> {p.mensagem}
                  </span>
                </p>
                {p.correcoes.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {p.correcoes.map((c) => (
                      <Button
                        key={c.texto}
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          muda(c.indice, c.campo === "inicioRef" ? { inicioRef: c.valor as Ref } : { fimRef: c.valor })
                        }
                      >
                        {c.texto}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {!problemas.length && (
              <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                Cada mês tem uma única regra.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" onClick={salvar} disabled={temErro || !mudou || salvando}>
                <Save className="h-4 w-4 mr-1.5" />
                {salvando ? "Salvando..." : "Salvar regras"}
              </Button>
              {mudou && (
                <Button type="button" variant="ghost" onClick={() => carregar()} disabled={salvando}>
                  Desfazer
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
