import { FluxoCaixaPagina } from "@/components/fluxo-caixa/fluxo-caixa-pagina";

/** Fluxo de Caixa da Associação. Regra em `lib/fluxo-caixa.ts`; o mês vive na URL (`?mes=AAAA-MM`). */
export default async function FluxoCaixaPage({ searchParams }: { searchParams: Promise<{ mes?: string; atualizar?: string }> }) {
  const { mes, atualizar } = await searchParams;
  return <FluxoCaixaPagina mesParam={mes} base="/admin/fluxo-caixa" atualizar={atualizar === "1"} />;
}
