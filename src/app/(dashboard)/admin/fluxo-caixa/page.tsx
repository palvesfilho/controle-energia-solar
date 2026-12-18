import { notFound } from "next/navigation";

import { FluxoCaixaPagina } from "@/components/fluxo-caixa/fluxo-caixa-pagina";
import { getServerSession } from "@/lib/auth-compat";
import { podeVerFluxoCaixa } from "@/lib/acesso-fluxo-caixa";

/** Fluxo de Caixa da Associação. Regra em `lib/fluxo-caixa.ts`; o mês vive na URL (`?mes=AAAA-MM`). */
export default async function FluxoCaixaPage({ searchParams }: { searchParams: Promise<{ mes?: string; atualizar?: string }> }) {
  // Só o Paulo (lib/acesso-fluxo-caixa.ts). Os demais recebem 404 — nem
  // ficam sabendo que a tela existe.
  const session = await getServerSession();
  if (!podeVerFluxoCaixa(session?.user.email)) notFound();

  const { mes, atualizar } = await searchParams;
  return <FluxoCaixaPagina mesParam={mes} base="/admin/fluxo-caixa" atualizar={atualizar === "1"} />;
}
