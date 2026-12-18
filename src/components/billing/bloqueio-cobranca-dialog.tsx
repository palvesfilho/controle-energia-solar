"use client";

/**
 * Janelas do BLOQUEIO MANUAL DE COBRANÇA da lista do mês
 * (Faturamento › Unidades consumidoras). Regra: lib/cobranca-bloqueio.ts.
 *   - <BloquearCobrancaDialog>  → escolhe motivo, explica, "rever em", escopo.
 *   - <VerBloqueioDialog>       → mostra o bloqueio vigente + histórico da UC.
 */
import { useEffect, useState } from "react";
import { Lock, X } from "lucide-react";
import { toast } from "sonner";
import { formatCodigoUc } from "@/lib/uc-codigo";
import { formatBRL } from "@/lib/formatters";

// Espelho de MOTIVOS_BLOQUEIO (lib/cobranca-bloqueio.ts) — o servidor valida a chave.
const MOTIVOS: { key: string; label: string }[] = [
  { key: "NEGOCIACAO", label: "Cliente em negociação" },
  { key: "RGE_CONTESTACAO", label: "Fatura da RGE em contestação" },
  { key: "VALOR_A_CONFERIR", label: "Valor da cobrança a conferir" },
  { key: "CANCELAMENTO", label: "UC em cancelamento / rescisão" },
  { key: "AGUARDANDO_RATEIO", label: "Aguardando rateio / protocolo" },
  { key: "OUTRO", label: "Outro motivo" },
];

export interface BloqueioRow {
  escopo: "MES" | "UC";
  motivo: string;
  motivoTexto: string;
  explicacao: string | null;
  por: string | null;
  em: string;
  reverEm: string | null;
}

export interface AlvoBloqueio {
  billingId: string;
  codigoUc: string;
  nome: string;
  competencia: string; // "11/2026"
  valor: number | null;
}

const fmtData = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const fmtYmd = (ymd: string) => ymd.split("-").reverse().join("/");

function Moldura({
  titulo,
  subtitulo,
  onClose,
  children,
  rodape,
}: {
  titulo: string;
  subtitulo: string;
  onClose: () => void;
  children: React.ReactNode;
  rodape: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bloqueio-titulo"
        className="bg-background rounded-xl shadow-xl w-full max-w-xl max-h-[92vh] border flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 px-5 py-4 border-b">
          <div className="flex-none h-10 w-10 rounded-lg bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300 flex items-center justify-center">
            <Lock className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 id="bloqueio-titulo" className="text-base font-semibold">{titulo}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{subtitulo}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="p-1.5 rounded text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4 overflow-y-auto flex flex-col gap-4">{children}</div>
        <div className="px-5 py-3 border-t flex flex-wrap justify-end gap-2">{rodape}</div>
      </div>
    </div>
  );
}

export function BloquearCobrancaDialog({
  alvo,
  onClose,
  onDone,
}: {
  alvo: AlvoBloqueio;
  onClose: () => void;
  onDone: () => void;
}) {
  const [motivo, setMotivo] = useState("NEGOCIACAO");
  const [explicacao, setExplicacao] = useState("");
  const [reverEm, setReverEm] = useState("");
  const [escopo, setEscopo] = useState<"MES" | "UC">("MES");
  const [salvando, setSalvando] = useState(false);
  const explicacaoOk = explicacao.trim().length >= 5;

  async function confirmar() {
    if (!explicacaoOk) {
      toast.error("Explique o motivo do bloqueio.");
      return;
    }
    setSalvando(true);
    try {
      const res = await fetch(
        `/api/admin/faturamento/unidades-consumidoras/${alvo.billingId}/bloqueio`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ motivo, explicacao, reverEm: reverEm || null, escopo }),
        },
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error("Não foi possível bloquear", { description: d.error });
        return;
      }
      toast.success(escopo === "UC" ? "UC bloqueada até desbloquear" : "Cobrança bloqueada");
      onDone();
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Moldura
      titulo="Bloquear cobrança"
      subtitulo={`${alvo.nome} · UC ${formatCodigoUc(alvo.codigoUc)} · ${alvo.competencia}${
        alvo.valor != null ? ` · ${formatBRL(alvo.valor)}` : ""
      }`}
      onClose={onClose}
      rodape={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-md border text-sm font-medium hover:bg-muted"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={confirmar}
            disabled={salvando || !explicacaoOk}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-red-700 text-white text-sm font-semibold hover:bg-red-800 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {salvando ? "Bloqueando…" : "Bloquear cobrança"}
          </button>
        </>
      }
    >
      <div className="rounded-md border border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-200 px-3 py-2 text-xs leading-relaxed">
        Enquanto estiver bloqueada, esta cobrança <strong>não pode ser emitida</strong> (nem
        sozinha, nem no lote) e o cliente <strong>não recebe</strong> email nem WhatsApp. A fatura
        da RGE continua aparecendo para pagamento.
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-semibold mb-2">Motivo do bloqueio</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {MOTIVOS.map((m) => {
            const sel = motivo === m.key;
            return (
              <button
                key={m.key}
                type="button"
                aria-pressed={sel}
                onClick={() => setMotivo(m.key)}
                className={`text-left px-3 py-2.5 rounded-md border text-sm min-h-11 transition-colors ${
                  sel
                    ? "border-blue-600 bg-blue-50 font-semibold dark:bg-blue-950/40"
                    : "hover:bg-muted"
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="bloqueio-expl" className="text-sm font-semibold">
          Explique o motivo <span className="text-red-600">*</span>
        </label>
        <textarea
          id="bloqueio-expl"
          rows={4}
          value={explicacao}
          onChange={(e) => setExplicacao(e.target.value)}
          placeholder="Ex.: cliente contestou o consumo de outubro; aguardando refaturamento da RGE (protocolo nº …)"
          className="rounded-md border bg-background px-3 py-2 text-sm resize-y"
        />
        <span className="text-xs text-muted-foreground">
          Obrigatório. Fica gravado no histórico da UC, com o seu nome e a data.
        </span>
      </div>

      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5 flex-[1_1_200px]">
          <label htmlFor="bloqueio-rever" className="text-sm font-semibold">
            Rever em (opcional)
          </label>
          <input
            id="bloqueio-rever"
            type="date"
            value={reverEm}
            onChange={(e) => setReverEm(e.target.value)}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          />
          <span className="text-xs text-muted-foreground">Cria um lembrete na Agenda nessa data.</span>
        </div>
        <fieldset className="flex flex-col gap-1.5 flex-[1_1_200px]">
          <legend className="text-sm font-semibold mb-1.5">Vale para</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="bloqueio-escopo"
              checked={escopo === "MES"}
              onChange={() => setEscopo("MES")}
              className="h-4 w-4 accent-blue-600"
            />
            Só {alvo.competencia}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="bloqueio-escopo"
              checked={escopo === "UC"}
              onChange={() => setEscopo("UC")}
              className="h-4 w-4 accent-blue-600"
            />
            Esta UC, até desbloquear
          </label>
        </fieldset>
      </div>
    </Moldura>
  );
}

interface LogItem {
  id: string;
  acao: string;
  escopo: string;
  motivoTexto: string | null;
  explicacao: string | null;
  usuario: string;
  createdAt: string;
  ano: number | null;
  mes: number | null;
}

export function VerBloqueioDialog({
  alvo,
  bloqueio,
  onClose,
  onDesbloquear,
}: {
  alvo: AlvoBloqueio;
  bloqueio: BloqueioRow;
  onClose: () => void;
  onDesbloquear: () => void;
}) {
  const [historico, setHistorico] = useState<LogItem[] | null>(null);
  useEffect(() => {
    fetch(`/api/admin/faturamento/unidades-consumidoras/${alvo.billingId}/bloqueio`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setHistorico)
      .catch(() => setHistorico([]));
  }, [alvo.billingId]);

  return (
    <Moldura
      titulo="Cobrança bloqueada"
      subtitulo={`${alvo.nome} · UC ${formatCodigoUc(alvo.codigoUc)} · ${alvo.competencia}`}
      onClose={onClose}
      rodape={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-md border text-sm font-medium hover:bg-muted"
          >
            Fechar
          </button>
          <button
            type="button"
            onClick={onDesbloquear}
            className="px-4 py-2 rounded-md border border-green-300 text-green-800 dark:text-green-300 text-sm font-semibold hover:bg-green-50 dark:hover:bg-green-950/40"
          >
            Desbloquear
          </button>
        </>
      }
    >
      <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Motivo</dt>
        <dd className="font-semibold">{bloqueio.motivoTexto}</dd>
        <dt className="text-muted-foreground">Explicação</dt>
        <dd className="leading-relaxed whitespace-pre-line">{bloqueio.explicacao ?? "—"}</dd>
        <dt className="text-muted-foreground">Bloqueado por</dt>
        <dd>
          {bloqueio.por ?? "—"} em {fmtData(bloqueio.em)}
        </dd>
        <dt className="text-muted-foreground">Vale para</dt>
        <dd>{bloqueio.escopo === "UC" ? "Esta UC, até desbloquear" : `Só ${alvo.competencia}`}</dd>
        <dt className="text-muted-foreground">Rever em</dt>
        <dd>{bloqueio.reverEm ? fmtYmd(bloqueio.reverEm) : "—"}</dd>
      </dl>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Histórico da UC</h3>
        {historico === null ? (
          <p className="text-xs text-muted-foreground">Carregando…</p>
        ) : historico.length === 0 ? (
          <p className="text-xs text-muted-foreground">Sem registros.</p>
        ) : (
          <ul className="flex flex-col gap-1.5 text-xs">
            {historico.map((h) => (
              <li key={h.id} className="rounded border px-2.5 py-1.5">
                <span className={h.acao === "BLOQUEIO" ? "text-red-700 dark:text-red-300 font-semibold" : "text-green-700 dark:text-green-300 font-semibold"}>
                  {h.acao === "BLOQUEIO" ? "Bloqueio" : "Desbloqueio"}
                </span>{" "}
                {h.escopo === "UC" ? "(UC inteira)" : h.mes ? `(${String(h.mes).padStart(2, "0")}/${h.ano})` : ""} ·{" "}
                {h.usuario} · {fmtData(h.createdAt)}
                {h.motivoTexto ? ` · ${h.motivoTexto}` : ""}
                {h.explicacao ? <span className="block text-muted-foreground mt-0.5">{h.explicacao}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Moldura>
  );
}
