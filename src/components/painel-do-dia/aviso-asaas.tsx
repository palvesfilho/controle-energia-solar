import { AlertTriangle } from "lucide-react";
import { ultimaConferencia } from "@/lib/asaas-conferencia";
import { TZ_BRASIL } from "@/lib/date-only";

/** Sem rodada boa há mais que isto (o maior intervalo normal é 14 h) = parada. */
const ATRASO_MS = 20 * 60 * 60 * 1000;

async function lerAviso() {
  const { resultado, erro } = await ultimaConferencia();
  const parada = !resultado || Date.now() - new Date(resultado.em).getTime() > ATRASO_MS;
  return { r: resultado, erro, parada };
}

/**
 * Aviso do Asaas no Painel do Dia: fila do webhook pausada, conferência que não
 * roda e cobranças em que Gestor e Asaas discordam. Sem problema, não aparece.
 */
export async function AvisoAsaas() {
  const { r, erro, parada } = await lerAviso();
  if (!r && !erro) return null; // nunca rodou (ambiente novo)
  if (!erro && !parada && !r?.fila && !r?.divergencias.length) return null;

  const quando = r
    ? new Date(r.em).toLocaleString("pt-BR", {
        timeZone: TZ_BRASIL,
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 space-y-1">
        {r?.fila && (
          <p>
            <strong>{r.fila}</strong> Pagamentos podem não dar baixa na hora. No Asaas: Integrações →
            Webhooks → editar → ligar &quot;Fila de sincronização ativada?&quot; → Salvar.
          </p>
        )}
        {(erro || parada) && (
          <p>
            <strong>A conferência com o Asaas não está rodando.</strong>{" "}
            {quando ? `Última vez: ${quando}.` : "Ainda não rodou nenhuma vez."}
            {erro ? ` Erro: ${erro}` : ""}
          </p>
        )}
        {r && r.divergencias.length > 0 && (
          <div>
            <strong>
              {r.divergencias.length === 1
                ? "1 cobrança diferente entre o Gestor e o Asaas:"
                : `${r.divergencias.length} cobranças diferentes entre o Gestor e o Asaas:`}
            </strong>
            <ul className="list-disc pl-5">
              {r.divergencias.map((d, i) => (
                <li key={`${d.billingId}-${i}`}>
                  {d.cobranca}: {d.texto}
                </li>
              ))}
            </ul>
          </div>
        )}
        {quando && (
          <p className="text-xs opacity-80">Conferido em {quando} · roda às 8h e às 18h.</p>
        )}
      </div>
    </div>
  );
}
