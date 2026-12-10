"use client";

/**
 * "Lançar fatura manualmente" — para o cliente que só manda FOTO da conta
 * (sem login na CPFL/RGE). Ver lib/fatura-lancamento-manual.ts.
 *
 * O formulário segue a ordem em que os campos aparecem na fatura da RGE e
 * confere a soma ENQUANTO se digita: se os itens não fecham com o total, falta
 * alguma linha (ou tem dígito trocado). Salvar com diferença exige marcar a
 * caixa de confirmação — e a diferença aparece para quem for conferir.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, PenLine } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  COR_BANDEIRA,
  TOLERANCIA_SOMA,
  conferirSoma,
  errosLeitura,
  type CorBandeira,
  type LancamentoManualInput,
} from "@/lib/fatura-lancamento-manual";

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

/** "1.234,56" / "1234.56" / "1234,5" → número. Vazio → null. */
function numBR(s: string): number | null {
  const t = s.trim().replace(/\s|R\$/g, "");
  if (!t) return null;
  const normal = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normal);
  return Number.isFinite(n) ? Math.abs(n) : null;
}

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type CampoNum =
  | "valorTotal" | "consumoKwh" | "consumoTeValor" | "consumoTusdValor"
  | "bandeiraValor" | "bandeiraCreditoValor"
  | "injetadaOucKwh" | "injetadaOucTeValor" | "injetadaOucTusdValor"
  | "injetadaPropriaKwh" | "injetadaPropriaTeValor" | "injetadaPropriaTusdValor"
  | "ajusteSaldoCredito" | "devolPagamentoIndevido" | "iluminacaoPublicaCip"
  | "outrosAcrescimos" | "outrosCreditos" | "saldoCreditosKwh"
  | "injetadaMedidorKwh";

function mesPadrao() {
  // A fatura que chega agora é, quase sempre, a do mês anterior.
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return { ano: d.getFullYear(), mes: d.getMonth() + 1 };
}

/** Número gravado → texto do campo ("1234,5"). */
const txtNum = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) || n === 0 ? "" : String(n).replace(".", ",");

/** Fatura manual já gravada, para abrir o formulário preenchido. */
export interface EdicaoLancamento {
  billId: string;
  dados: LancamentoManualInput;
}

export function LancarFaturaManualDialog({
  consumerUnitId,
  bloqueio,
  onSalvo,
  edicao,
  exigeLeituras = false,
}: {
  consumerUnitId: string;
  /**
   * A regra da UC cobra o consumo INSTANTÂNEO (DESC_COMPENSADA_INSTANTEO):
   * datas de leitura e injetada do medidor viram obrigatórias — a geração do
   * inversor é buscada exatamente entre as duas leituras.
   */
  exigeLeituras?: boolean;
  /** Texto = UC não pode usar o lançamento manual (Grupo A, Brasil Solar…). */
  bloqueio: string | null;
  onSalvo: () => void;
  /**
   * Presente = EDITAR uma fatura lançada à mão (o botão vira "Editar"). Dá
   * para trocar até o mês de referência: o servidor desfaz a cobrança e o
   * repasse do mês errado e recria no certo (só se nada foi emitido/pago).
   * A foto passa a ser opcional — sem nova foto, fica a que já está.
   */
  edicao?: EdicaoLancamento;
}) {
  const [aberto, setAberto] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const inicial = mesPadrao();
  const [ano, setAno] = useState(inicial.ano);
  const [mes, setMes] = useState(inicial.mes);
  const [vencimento, setVencimento] = useState("");
  const [leituraAnterior, setLeituraAnterior] = useState("");
  const [leituraAtual, setLeituraAtual] = useState("");
  const [bandeira, setBandeira] = useState<CorBandeira>("Verde");
  const [geracaoPropria, setGeracaoPropria] = useState(false);
  const [aceitarDiferenca, setAceitarDiferenca] = useState(false);
  const [foto, setFoto] = useState<File | null>(null);
  const [txt, setTxt] = useState<Partial<Record<CampoNum, string>>>({});

  const n = (c: CampoNum) => numBR(txt[c] ?? "");

  const dados: LancamentoManualInput = useMemo(
    () => ({
      ano,
      mes,
      vencimento,
      bandeira,
      valorTotal: n("valorTotal") as number,
      consumoKwh: n("consumoKwh") as number,
      consumoTeValor: n("consumoTeValor") as number,
      consumoTusdValor: n("consumoTusdValor") as number,
      bandeiraValor: n("bandeiraValor"),
      bandeiraCreditoValor: bandeira === "Verde" ? null : n("bandeiraCreditoValor"),
      injetadaOucKwh: n("injetadaOucKwh") as number,
      injetadaOucTeValor: n("injetadaOucTeValor") as number,
      injetadaOucTusdValor: n("injetadaOucTusdValor") as number,
      injetadaPropriaKwh: geracaoPropria ? n("injetadaPropriaKwh") : null,
      injetadaPropriaTeValor: geracaoPropria ? n("injetadaPropriaTeValor") : null,
      injetadaPropriaTusdValor: geracaoPropria ? n("injetadaPropriaTusdValor") : null,
      ajusteSaldoCredito: n("ajusteSaldoCredito"),
      devolPagamentoIndevido: n("devolPagamentoIndevido"),
      iluminacaoPublicaCip: n("iluminacaoPublicaCip"),
      outrosAcrescimos: n("outrosAcrescimos"),
      outrosCreditos: n("outrosCreditos"),
      saldoCreditosKwh: n("saldoCreditosKwh"),
      dataLeituraAnterior: leituraAnterior || null,
      dataLeituraAtual: leituraAtual || null,
      injetadaMedidorKwh: n("injetadaMedidorKwh"),
      aceitarDiferenca,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ano, mes, vencimento, bandeira, geracaoPropria, aceitarDiferenca, txt, leituraAnterior, leituraAtual],
  );

  const soma = conferirSoma(dados);
  const temTotal = n("valorTotal") != null;
  const fecha = Math.abs(soma.diferenca) <= TOLERANCIA_SOMA;

  const obrigatoriosOk =
    (!!foto || !!edicao) &&
    !!vencimento &&
    (["valorTotal", "consumoKwh", "consumoTeValor", "consumoTusdValor",
      "injetadaOucKwh", "injetadaOucTeValor", "injetadaOucTusdValor"] as CampoNum[])
      .every((c) => n(c) != null);
  const problemasLeitura = errosLeitura(dados, exigeLeituras);
  const podeSalvar =
    obrigatoriosOk && problemasLeitura.length === 0 && (fecha || aceitarDiferenca) && !salvando;

  const abrir = () => {
    if (edicao) {
      const d = edicao.dados;
      setAno(d.ano);
      setMes(d.mes);
      setVencimento(d.vencimento);
      setLeituraAnterior(d.dataLeituraAnterior ?? "");
      setLeituraAtual(d.dataLeituraAtual ?? "");
      setBandeira(d.bandeira);
      setGeracaoPropria(
        !!(d.injetadaPropriaKwh || d.injetadaPropriaTeValor || d.injetadaPropriaTusdValor),
      );
      setAceitarDiferenca(false);
      setFoto(null);
      const campos: CampoNum[] = [
        "valorTotal", "consumoKwh", "consumoTeValor", "consumoTusdValor",
        "bandeiraValor", "bandeiraCreditoValor",
        "injetadaOucKwh", "injetadaOucTeValor", "injetadaOucTusdValor",
        "injetadaPropriaKwh", "injetadaPropriaTeValor", "injetadaPropriaTusdValor",
        "ajusteSaldoCredito", "devolPagamentoIndevido", "iluminacaoPublicaCip",
        "outrosAcrescimos", "outrosCreditos", "saldoCreditosKwh", "injetadaMedidorKwh",
      ];
      const t: Partial<Record<CampoNum, string>> = {};
      for (const c of campos) t[c] = txtNum(d[c] as number | null | undefined);
      // Obrigatório gravado como 0 tem de aparecer "0", não vazio.
      for (const c of ["injetadaOucKwh", "injetadaOucTeValor", "injetadaOucTusdValor"] as CampoNum[]) {
        if (!t[c]) t[c] = "0";
      }
      if (d.injetadaMedidorKwh === 0) t.injetadaMedidorKwh = "0";
      setTxt(t);
    }
    setAberto(true);
  };

  const limpar = () => {
    const p = mesPadrao();
    setAno(p.ano);
    setMes(p.mes);
    setVencimento("");
    setLeituraAnterior("");
    setLeituraAtual("");
    setBandeira("Verde");
    setGeracaoPropria(false);
    setAceitarDiferenca(false);
    setFoto(null);
    setTxt({});
  };

  const salvar = async () => {
    if (!foto && !edicao) return;
    setSalvando(true);
    try {
      const fd = new FormData();
      if (foto) fd.append("foto", foto);
      if (edicao) fd.append("billIdEditando", edicao.billId);
      fd.append("dados", JSON.stringify(dados));
      const res = await fetch(`/api/consumer-units/${consumerUnitId}/bills/lancamento-manual`, {
        method: "POST",
        body: fd,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(j.error ?? "Não foi possível lançar a fatura");
        return;
      }
      toast.success(
        `Fatura ${String(mes).padStart(2, "0")}/${ano} ${
          j.mesAnterior ? `movida de ${j.mesAnterior}` : j.substituiu ? "atualizada" : "lançada"
        }. A cobrança fica travada até alguém conferir na lista do mês.`,
      );
      setAberto(false);
      limpar();
      onSalvo();
    } finally {
      setSalvando(false);
    }
  };

  const campo = (c: CampoNum, rotulo: string, dica?: string) => (
    <div className="space-y-1">
      <Label htmlFor={`lm-${c}`} className="text-xs">
        {rotulo}
      </Label>
      <Input
        id={`lm-${c}`}
        inputMode="decimal"
        placeholder="0,00"
        value={txt[c] ?? ""}
        onChange={(e) => setTxt((t) => ({ ...t, [c]: e.target.value }))}
        className="h-8 text-right tabular-nums"
      />
      {dica && <p className="text-[11px] text-muted-foreground">{dica}</p>}
    </div>
  );

  const secao = (titulo: string) => (
    <p className="col-span-full pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {titulo}
    </p>
  );

  return (
    <>
      {edicao ? (
        <button
          type="button"
          onClick={abrir}
          title="Corrigir a fatura lançada à mão (valores, vencimento ou mês de referência)"
          className="text-blue-600 hover:underline text-xs"
        >
          Editar
        </button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={!!bloqueio}
          title={bloqueio ?? "Digitar a fatura a partir da foto que o cliente mandou"}
          onClick={abrir}
        >
          <PenLine className="h-4 w-4 mr-1" />
          Lançar fatura manualmente
        </Button>
      )}

      <Dialog open={aberto} onOpenChange={(o) => !salvando && setAberto(o)}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {edicao ? "Editar fatura lançada à mão" : "Lançar fatura manualmente (a partir da foto)"}
            </DialogTitle>
            <DialogDescription>
              Digite os valores exatamente como aparecem na fatura, todos positivos — o sistema
              sabe quais são créditos. A cobrança fica travada até alguém conferir com a foto.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="col-span-full space-y-1">
              <Label htmlFor="lm-foto" className="text-xs">
                {edicao
                  ? "Nova foto (opcional — sem ela, fica a foto já anexada)"
                  : "Foto da fatura (JPG, PNG ou PDF) *"}
              </Label>
              <Input
                id="lm-foto"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                onChange={(e) => setFoto(e.target.files?.[0] ?? null)}
                className="h-9"
              />
            </div>

            {secao("Referência")}
            <div className="space-y-1">
              <Label className="text-xs">Mês *</Label>
              <select
                value={mes}
                onChange={(e) => setMes(Number(e.target.value))}
                className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
              >
                {MESES.map((m, i) => (
                  <option key={m} value={i + 1}>{m}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Ano *</Label>
              <Input
                type="number"
                value={ano}
                onChange={(e) => setAno(Number(e.target.value))}
                className="h-8"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lm-venc" className="text-xs">Vencimento *</Label>
              <Input
                id="lm-venc"
                type="date"
                value={vencimento}
                onChange={(e) => setVencimento(e.target.value)}
                className="h-8"
              />
            </div>
            {campo("valorTotal", "Total a pagar (R$) *")}

            {secao(exigeLeituras ? "Leitura do medidor *" : "Leitura do medidor")}
            <p
              className={`col-span-full -mt-1 text-[11px] ${
                exigeLeituras ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"
              }`}
            >
              {exigeLeituras
                ? "Esta UC cobra o consumo instantâneo: a geração do inversor é buscada no monitoramento exatamente entre a leitura anterior e a atual. Copie as datas e a \"Energia Injetada\" do quadro de leitura do medidor."
                : "Opcional. Datas do quadro de leitura do medidor."}
            </p>
            <div className="space-y-1">
              <Label htmlFor="lm-leit-ant" className="text-xs">
                Leitura anterior{exigeLeituras && " *"}
              </Label>
              <Input
                id="lm-leit-ant"
                type="date"
                value={leituraAnterior}
                onChange={(e) => setLeituraAnterior(e.target.value)}
                className="h-8"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lm-leit-atu" className="text-xs">
                Leitura atual{exigeLeituras && " *"}
              </Label>
              <Input
                id="lm-leit-atu"
                type="date"
                value={leituraAtual}
                onChange={(e) => setLeituraAtual(e.target.value)}
                className="h-8"
              />
            </div>
            {campo(
              "injetadaMedidorKwh",
              `Energia injetada no medidor (kWh)${exigeLeituras ? " *" : ""}`,
              "Do quadro de leitura (não das linhas de crédito). Não entra na soma.",
            )}
            {(leituraAnterior || leituraAtual || exigeLeituras) && problemasLeitura.length > 0 && (
              <ul className="col-span-full list-disc pl-5 text-[11px] text-red-700 dark:text-red-300">
                {problemasLeitura.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}

            {secao("Consumo")}
            <p className="col-span-full -mt-1 text-[11px] text-muted-foreground">
              Se houver mais de uma linha de consumo TE ou TUSD (mudança de tarifa no mês), some os
              valores.
            </p>
            {campo("consumoKwh", "Consumo (kWh) *")}
            {campo("consumoTeValor", "Consumo TE (R$) *")}
            {campo("consumoTusdValor", "Consumo TUSD (R$) *")}

            {secao("Energia injetada oUC (crédito da usina)")}
            <p className="col-span-full -mt-1 text-[11px] text-amber-700 dark:text-amber-300">
              Linhas &quot;Energ Atv Inj. oUC&quot;: costuma vir UMA LINHA POR MÊS DE ORIGEM (ex.: SET/24,
              OUT/24). Some todas as linhas TUSD num campo e todas as TE no outro. O kWh é o das
              linhas TUSD somadas.
            </p>
            {campo("injetadaOucKwh", "Injetada oUC (kWh) *", "Use 0 se não houver")}
            {campo("injetadaOucTeValor", "Injetada oUC TE (R$) *", "Aparece com − na fatura")}
            {campo("injetadaOucTusdValor", "Injetada oUC TUSD (R$) *", "Aparece com − na fatura")}

            {secao("Bandeira")}
            <div className="space-y-1">
              <Label className="text-xs">Cor da bandeira</Label>
              <select
                value={bandeira}
                onChange={(e) => setBandeira(e.target.value as CorBandeira)}
                className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
              >
                {COR_BANDEIRA.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            {campo("bandeiraValor", "Adicional de bandeira (R$)")}
            {bandeira !== "Verde" &&
              campo("bandeiraCreditoValor", "Crédito de bandeira (R$)", "Aparece com − na fatura")}

            {secao("Geração própria do cliente")}
            <label className="col-span-full flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={geracaoPropria}
                onChange={(e) => setGeracaoPropria(e.target.checked)}
              />
              A fatura tem linha &quot;Energia Ativa Injetada&quot; SEM oUC (painel do próprio cliente)
            </label>
            {geracaoPropria && (
              <>
                {campo("injetadaPropriaKwh", "Geração própria (kWh)")}
                {campo("injetadaPropriaTeValor", "Geração própria TE (R$)", "Aparece com − na fatura")}
                {campo("injetadaPropriaTusdValor", "Geração própria TUSD (R$)", "Aparece com − na fatura")}
              </>
            )}

            {secao("Outros itens (preencha só se aparecerem)")}
            {campo("ajusteSaldoCredito", "Ajuste de saldo (R$)", "Aparece com − na fatura")}
            {campo("devolPagamentoIndevido", "Devolução pagto. indevido (R$)", "Aparece com − na fatura")}
            {campo("iluminacaoPublicaCip", "Iluminação pública / CIP (R$)")}
            {campo(
              "outrosAcrescimos",
              "Juros, multa, parcelamento e outros (R$)",
              "Ex.: Juros de Mora, Multa, Atualização Monetária, Parcela Art. 321/323",
            )}
            {campo(
              "outrosCreditos",
              "Outros créditos (R$)",
              "Ex.: Ressarcimento DICRI — aparece com − na fatura",
            )}
            {campo("saldoCreditosKwh", "Saldo de créditos (kWh)", "Não entra na soma")}
          </div>

          {temTotal && (
            <div
              className={`rounded border p-3 text-sm ${
                fecha
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"
                  : "border-red-300 bg-red-50 text-red-800 dark:bg-red-950/30 dark:text-red-200"
              }`}
            >
              Soma dos itens: <b>{brl(soma.somaItens)}</b> · Total da fatura:{" "}
              <b>{brl(n("valorTotal") ?? 0)}</b>
              {fecha ? (
                " — fecha ✓"
              ) : (
                <>
                  {" "}— diferença de <b>{brl(soma.diferenca)}</b>.{" "}
                  {soma.diferenca > 0
                    ? "Está faltando algum item cobrado (CIP, juros, multa…)."
                    : "Está faltando algum crédito, ou um valor foi digitado a mais."}
                  <label className="mt-2 flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={aceitarDiferenca}
                      onChange={(e) => setAceitarDiferenca(e.target.checked)}
                    />
                    Conferi a foto e quero salvar mesmo com a diferença (ela aparece para quem for
                    conferir)
                  </label>
                </>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setAberto(false)} disabled={salvando}>
              Cancelar
            </Button>
            <Button onClick={salvar} disabled={!podeSalvar}>
              {salvando && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Salvar fatura
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
