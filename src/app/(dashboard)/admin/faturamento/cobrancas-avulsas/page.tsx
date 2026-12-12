import { prisma } from "@/lib/prisma";
import { dateOnlyKey, diffDaysOnly, todayInBrasil } from "@/lib/date-only";
import { situacaoAvulsa, ultimaSyncAvulsas } from "@/lib/cobrancas-avulsas";
import { CobrancasAvulsasView, type LinhaAvulsa } from "@/components/cobrancas-avulsas/cobrancas-avulsas-view";

/**
 * Cobranças AVULSAS: as do Asaas sem fatura de UC no sistema (criadas direto
 * no painel). Espelho atualizado pelo webhook e pela varredura das 7h — regras
 * em `lib/cobrancas-avulsas.ts`.
 */
export const dynamic = "force-dynamic";

export default async function CobrancasAvulsasPage() {
  const hoje = todayInBrasil();
  const hojeKey = dateOnlyKey(hoje);
  const [rows, ultima] = await Promise.all([
    prisma.cobrancaAvulsa.findMany({
      orderBy: [{ vencimento: "asc" }],
      include: { consumer: { select: { id: true, name: true } } },
    }),
    ultimaSyncAvulsas(),
  ]);

  const linhas: LinhaAvulsa[] = rows.map((r) => {
    const situacao = situacaoAvulsa(r, hojeKey);
    return {
      id: r.id,
      asaasPaymentId: r.asaasPaymentId,
      cliente: r.consumer?.name ?? r.clienteNome ?? "(sem nome no Asaas)",
      nomeAsaas: r.clienteNome,
      consumerId: r.consumer?.id ?? null,
      cpfCnpj: r.cpfCnpj,
      origem: r.origem,
      descricao: r.descricao,
      valor: r.valor,
      vencimento: dateOnlyKey(r.vencimento),
      pagoEm: r.pagoEm ? dateOnlyKey(r.pagoEm) : null,
      situacao,
      diasAtraso: situacao === "VENCIDO" ? diffDaysOnly(r.vencimento, hoje) : 0,
      invoiceUrl: r.invoiceUrl,
      parcelado: !!r.parcelamentoId,
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Cobranças avulsas</h1>
        <p className="text-sm text-muted-foreground">
          Cobranças criadas direto no Asaas, sem fatura de UC no sistema (acordos, parcelamentos, plano do Portal…).
          Atualizadas na hora pelo Asaas e numa conferência completa todo dia às 7h.
        </p>
      </div>
      <CobrancasAvulsasView linhas={linhas} ultima={ultima} />
    </div>
  );
}
