import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  canAccessSection,
  canEnterAdminPanel,
  getHomeRoute,
  type AdminSection,
} from "@/lib/roles";

// Mais específico primeiro. resolveSection() casa o primeiro prefix que bater.
const PATH_SECTIONS: Array<[string, AdminSection]> = [
  ["/admin/usuarios", "usuarios"],
  ["/admin/agenda", "agenda"],
  // Painel do Dia: mesma permissão da Agenda — é o resumo dela e das filas.
  ["/admin/painel-do-dia", "agenda"],
  // Fluxo de Caixa: dinheiro da Associação — mesma permissão do Faturamento.
  ["/admin/fluxo-caixa", "faturamento"],
  ["/admin/investidores", "investidores"],
  ["/admin/usinas", "investidores"],
  ["/admin/consumidores", "clientes"],
  ["/admin/unidades-consumidoras", "clientes"],
  ["/admin/gestao-creditos", "gestaoCreditos"],
  ["/admin/faturas-energia", "faturasEnergia"],
  ["/admin/faturamento", "faturamento"],
  ["/admin/brasil-solar", "brasilSolar"],
  ["/admin/obra", "obra"],
  ["/admin/personalizacoes/obras", "persObras"],
  ["/admin/personalizacoes/equipes", "persEquipes"],
  ["/admin/personalizacoes/codigos-erro-inversor", "persCodigosErroView"],
  ["/admin/personalizacoes/distribuidora-emails", "persDistribuidoraEmails"],
  ["/admin/personalizacoes/documentos-associacao", "persDistribuidoraEmails"],
  ["/admin/personalizacoes/alertas-usinas", "persAlertasUsinas"],
  ["/admin/personalizacoes/relatorio-parametros", "persRelatorioParametros"],
  // Precisa estar ANTES do fallback do hub: `personalizacoesHub` inclui
  // POS_VENDA, e é justamente ele que a trava de frequência não pode afrouxar.
  // Sem esta linha a página abre para quem a API depois recusa — e o operador
  // vê uma tela quebrada em vez de um "não autorizado" honesto.
  ["/admin/personalizacoes/frequencia-mensagens", "persFrequenciaMensagens"],
  ["/admin/personalizacoes", "personalizacoesHub"],
];

function resolveAdminSection(pathname: string): AdminSection | null {
  if (pathname === "/admin" || pathname === "/admin/") return "dashboard";
  for (const [prefix, section] of PATH_SECTIONS) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) {
      return section;
    }
  }
  return null;
}

const isProtected = createRouteMatcher([
  "/admin(.*)",
  "/painel(.*)",
  "/relatorios(.*)",
  "/perfil(.*)",
  "/portal(.*)",
  "/portal-cliente(.*)",
  // "Visão do cliente" (pós-venda): prévia read-only do portal. Exige login; o
  // gate de role (section brasilSolar) é feito na própria página.
  "/visao-cliente(.*)",
]);

const isApi = createRouteMatcher([
  "/api(.*)",
]);

const isPublicApi = createRouteMatcher([
  "/api/webhooks/(.*)",
  // ❌ "/api/auth/(.*)" saiu em 08/08/2026 junto com o login por senha local.
  // Era ele que deixava o endpoint do NextAuth acessível sem sessão — e o
  // handler comparava senha com bcrypt contra User.passwordHash. A rota agora
  // devolve 410, e sem esta entrada nem chega lá: o Clerk barra antes.
  // Server-to-server: porta de entrada de faturas históricas, chamada por um robô
  // de download com a sua PRÓPRIA autenticação (Authorization: Bearer CRON_SECRET).
  // Sem sessão Clerk, então precisa ser pública no middleware — a rota valida o
  // Bearer. Hoje sem chamador: o robô antigo saiu em 05/08/2026 e o novo (serviço
  // `entrega-robos-railway`) ainda não foi integrado.
  "/api/faturas-energia/ingest",
  // Pagamento branded: o cliente paga ANTES de ter conta. A chave é o
  // conviteToken (UUID) na URL — a rota valida o token, não a sessão.
  "/api/portal/cobranca/(.*)",
  // Robô de protocolos da RGE (`protocolos/gestor_rateios.py`), que roda FORA do
  // Railway, na máquina do operador: não tem e nunca terá sessão Clerk. A rota se
  // autentica sozinha por `X-API-Key: $RGE_PROTOCOLOS_API_KEY` e responde 503
  // enquanto a variável não existir — não há modo aberto. Sem esta linha o
  // middleware devolvia 401 "Não autenticado" ANTES do handler, e o robô nunca
  // conseguiria falar com o Gestor por mais certa que estivesse a chave.
  "/api/integracoes/rge/protocolos-rateio",
  // Cifra (o sistema financeiro do Paulo, outro projeto/outro banco) lendo os
  // números fechados das usinas para não digitar duas vezes. Server-to-server:
  // não tem e nunca terá sessão Clerk. As rotas se autenticam por
  // `X-API-Key: $CIFRA_API_KEY` (ver lib/integracao-cifra.ts) e respondem 503
  // enquanto a variável não existir. Mesma história do robô da RGE acima: sem
  // esta linha o 401 do middleware vem ANTES do handler.
  "/api/integracoes/cifra/(.*)",
  // Fatura de energia com a nossa marca: o cliente abre o link do email/WhatsApp
  // e paga sem ter conta. A chave é o `tokenPublico` da cobrança (UUID) na URL —
  // a rota valida o token, não a sessão. Ver lib/fatura-publica.ts.
  "/api/fatura/(.*)",
]);

// Página pública de pagamento branded (/portal-cliente/pagar/<token>): o pagador
// ainda não tem login. Fica FORA do isProtected mesmo casando /portal-cliente(.*).
const isPagamentoPublico = createRouteMatcher([
  "/portal-cliente/pagar/(.*)",
  // Página pública da fatura de energia. Não casa com `isProtected`, mas fica
  // declarada aqui do lado para quem for ler as duas juntas.
  "/fatura/(.*)",
]);

export default clerkMiddleware(async (auth, req) => {
  const pathname = req.nextUrl.pathname;

  // APIs: bloqueia se não autenticado (exceto webhooks e legado)
  if (isApi(req) && !isPublicApi(req)) {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    }
    return;
  }

  // Página de pagamento branded é pública (autenticada pelo token na URL).
  if (isPagamentoPublico(req)) return;

  if (!isProtected(req)) return;

  const { userId, sessionClaims } = await auth();
  if (!userId) {
    // Link de convite emitido antes de 25/09/2026 aponta para a home do role
    // (rota protegida) com `__clerk_ticket` na URL. Redirecionar sem a query
    // jogava o ticket fora e a pessoa caía no login com "usuário não existe".
    // Leva o ticket junto para a tela certa: cadastro se a conta ainda não
    // existe, login se já existe.
    if (req.nextUrl.searchParams.has("__clerk_ticket")) {
      const destino =
        req.nextUrl.searchParams.get("__clerk_status") === "sign_in"
          ? "/login-clerk"
          : "/cadastro-clerk";
      const url = new URL(destino, req.url);
      url.search = req.nextUrl.search;
      return NextResponse.redirect(url);
    }
    return NextResponse.redirect(new URL("/login-clerk", req.url));
  }

  // Role vem do publicMetadata do Clerk. Pra aparecer em sessionClaims,
  // configure Custom Session Token no painel Clerk:
  //   Configure → Sessions → Customize session token
  //   Claims: { "metadata": "{{user.public_metadata}}" }
  // Sem isso, role fica vazio e RBAC redireciona pro home.
  const claims = sessionClaims as Record<string, unknown> | null;
  const metadata = (claims?.metadata ?? claims?.publicMetadata) as { role?: string } | undefined;
  const role = metadata?.role ?? "";

  if (pathname.startsWith("/admin")) {
    if (!canEnterAdminPanel(role)) {
      return NextResponse.redirect(new URL(getHomeRoute(role), req.url));
    }
    const section = resolveAdminSection(pathname);
    if (section && !canAccessSection(role, section)) {
      return NextResponse.redirect(new URL(getHomeRoute(role), req.url));
    }
  }

  if (
    pathname.startsWith("/painel") &&
    (canEnterAdminPanel(role) || role === "CLIENTE_BS")
  ) {
    return NextResponse.redirect(new URL(getHomeRoute(role), req.url));
  }
});

export const config = {
  matcher: [
    // Pula assets internos e arquivos com extensão
    "/((?!_next|.*\\.[\\w]+$).*)",
    // Sempre roda em API
    "/(api|trpc)(.*)",
  ],
};
