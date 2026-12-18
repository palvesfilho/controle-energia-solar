/**
 * Quem pode ver o Fluxo de Caixa da Associação (/admin/fluxo-caixa).
 *
 * Decisão do Paulo em 17/12/2026: SÓ ele. Não dá para resolver por perfil —
 * há outros ADMIN/GESTOR/FINANCEIRO que enxergam o Faturamento —, então a
 * trava é pelo email do usuário logado, em cima da trava de perfil do proxy.
 *
 * Sem imports de servidor de propósito: o menu (client component) usa a mesma
 * regra para esconder o item.
 */
const EMAILS_FLUXO_CAIXA = ["paulo.alves@redebrasilsolar.com.br"];

export function podeVerFluxoCaixa(email: string | null | undefined): boolean {
  if (!email) return false;
  return EMAILS_FLUXO_CAIXA.includes(email.trim().toLowerCase());
}
