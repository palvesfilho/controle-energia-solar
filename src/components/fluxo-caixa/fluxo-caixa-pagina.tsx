import Link from "next/link";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";

import { calcularFluxoCaixa } from "@/lib/fluxo-caixa";
import { todayInBrasil } from "@/lib/date-only";
import { FluxoCaixaView } from "@/components/fluxo-caixa/fluxo-caixa-view";

/**
 * Corpo da tela Fluxo de Caixa (server component). A rota fica em
 * app/(dashboard)/admin/fluxo-caixa/page.tsx.
 *
 * Fluxo de Caixa da Associação — entradas (boletos emitidos e pagos) e
 * saídas (pagas e projetadas) dia a dia no mês. Regra em `lib/fluxo-caixa.ts`.
 * O mês vive na URL (`?mes=AAAA-MM`).
 */

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

function horaBR(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function chave(ano: number, mes: number): string {
  return `${ano}-${String(mes).padStart(2, "0")}`;
}

function deslocar(ano: number, mes: number, delta: number): { ano: number; mes: number } {
  const idx = ano * 12 + (mes - 1) + delta;
  return { ano: Math.floor(idx / 12), mes: (idx % 12) + 1 };
}

export async function FluxoCaixaPagina({
  mesParam,
  base,
  atualizar = false,
}: {
  mesParam?: string;
  base: string;
  atualizar?: boolean;
}) {
  const params = { mes: mesParam };
  const hoje = todayInBrasil();
  let ano = hoje.getUTCFullYear();
  let mes = hoje.getUTCMonth() + 1;
  const m = params.mes?.match(/^(\d{4})-(\d{2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    ano = Number(m[1]);
    mes = Number(m[2]);
  }

  const fluxo = await calcularFluxoCaixa(ano, mes, { forcarAsaas: atualizar });
  const ant = deslocar(ano, mes, -1);
  const prox = deslocar(ano, mes, 1);
  const ehMesAtual = ano === hoje.getUTCFullYear() && mes === hoje.getUTCMonth() + 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Fluxo de Caixa</h1>
          <p className="text-sm text-muted-foreground">
            Só a conta da Associação no Asaas · o que entrou e saiu (extrato) e o que ainda vence · dia a dia
          </p>
          <p className="text-xs text-muted-foreground">
            {fluxo.fonteEntradas === "ASAAS"
              ? `Entradas lidas do Asaas às ${horaBR(fluxo.asaasConsultadoEm)} · ${fluxo.foraDoSistema} lançamento(s) criados direto no Asaas`
              : "Entradas lidas do banco do sistema (Asaas indisponível)"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`${base}?mes=${chave(ant.ano, ant.mes)}`}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border hover:bg-muted"
            aria-label="Mês anterior"
          >
            <ChevronLeft className="h-4 w-4" />
          </Link>
          <span className="min-w-40 text-center text-sm font-semibold">
            {MESES[mes - 1]} de {ano}
          </span>
          <Link
            href={`${base}?mes=${chave(prox.ano, prox.mes)}`}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border hover:bg-muted"
            aria-label="Próximo mês"
          >
            <ChevronRight className="h-4 w-4" />
          </Link>
          <Link
            href={`${base}?mes=${chave(ano, mes)}&atualizar=1`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted"
            title="Consulta o Asaas de novo agora (sem esperar os 5 minutos do cache)"
          >
            <RefreshCw className="h-4 w-4" />
            Atualizar
          </Link>
          {!ehMesAtual && (
            <Link href={base} className="text-sm font-medium text-primary hover:underline">
              Mês atual
            </Link>
          )}
        </div>
      </div>

      <FluxoCaixaView fluxo={fluxo} />
    </div>
  );
}
