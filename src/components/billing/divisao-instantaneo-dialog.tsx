"use client";

/**
 * Janela "kWh da outra pessoa" da lista do mês: quanto do consumo instantâneo
 * outra pessoa paga NESTE mês. Regra: lib/divisao-instantaneo.ts.
 */
import { useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { calcularDivisao, type EstadoDivisao } from "@/lib/divisao-instantaneo";
import { formatBRL } from "@/lib/formatters";
import { formatCodigoUc } from "@/lib/uc-codigo";

export interface AlvoDivisao {
  billingId: string;
  codigoUc: string;
  nome: string;
  competencia: string;
  divisao: EstadoDivisao;
}

const num = (n: number, casas = 2) => n.toLocaleString("pt-BR", { maximumFractionDigits: casas });

/** "1.234,5" e "1234.5" → 1234.5. Vazio ou texto → null. */
function lerKwh(texto: string): number | null {
  const t = texto.trim();
  if (!t) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : null;
}

export function DivisaoInstantaneoDialog({
  alvo,
  onClose,
  onDone,
}: {
  alvo: AlvoDivisao;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { base, pagador } = alvo.divisao;
  const [texto, setTexto] = useState(alvo.divisao.kwh == null ? "" : num(alvo.divisao.kwh, 4));
  const [salvando, setSalvando] = useState(false);
  const kwh = lerKwh(texto);
  const calc = base && kwh != null ? calcularDivisao(base, kwh) : null;

  const salvar = async () => {
    setSalvando(true);
    try {
      const res = await fetch(`/api/admin/faturamento/unidades-consumidoras/${alvo.billingId}/divisao`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kwh }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error("Não foi possível salvar", { description: d.error });
        return;
      }
      toast.success("Divisão salva — confira e valide o demonstrativo");
      await onDone();
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => !salvando && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="titulo-divisao"
        className="bg-background rounded-lg shadow-xl w-full max-w-md border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b">
          <div>
            <h2 id="titulo-divisao" className="text-base font-semibold">Dividir o consumo instantâneo</h2>
            <p className="text-xs text-muted-foreground">
              UC {formatCodigoUc(alvo.codigoUc)} — {alvo.nome} · {alvo.competencia}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={salvando} aria-label="Fechar" className="p-1 rounded hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4 text-sm">
          {!base ? (
            <p className="text-red-700 dark:text-red-300">{alvo.divisao.erro}</p>
          ) : (
            <>
              <div>
                <label htmlFor="kwh-pagador" className="block font-medium mb-1">
                  kWh do instantâneo pagos por {pagador.nome}
                </label>
                <input
                  id="kwh-pagador"
                  inputMode="decimal"
                  autoFocus
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border bg-background px-3 py-1.5 tabular-nums"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Instantâneo do mês: {num(base.kwhInstantaneo)} kWh · {formatBRL(base.precoKwh * base.percent)} por kWh, já com
                  desconto. Digite 0 se não paga nada neste mês.
                </p>
                {calc?.erro && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{calc.erro}</p>}
              </div>
              {calc?.divisao && (
                <dl className="rounded-lg border divide-y tabular-nums">
                  {[
                    [pagador.nome, calc.divisao.valorPagador],
                    [alvo.nome, calc.divisao.valorTitular],
                    ["Total", base.total],
                  ].map(([rotulo, valor]) => (
                    <div key={String(rotulo)} className="flex justify-between gap-3 px-3 py-2 last:font-semibold">
                      <dt>{rotulo}</dt>
                      <dd>{formatBRL(Number(valor))}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t bg-muted/30">
          <button type="button" onClick={onClose} disabled={salvando} className="px-3 py-1.5 text-sm rounded-lg border hover:bg-muted">
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void salvar()}
            disabled={salvando || !calc?.divisao}
            className="px-3 py-1.5 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {salvando ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </div>
    </div>
  );
}
