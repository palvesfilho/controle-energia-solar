/**
 * Endereço da VENDA (adesão do Gerador) → cadastro da UC.
 *
 * 🔑 **Decisão do Paulo, 04/12/2026:** o endereço da UC vem do cadastro da
 * venda feita no Gerador. Até aqui ele chegava na fila (`CrmUcImportada`) e
 * parava ali: o demonstrativo só o usava como reserva e o cadastro da UC ficava
 * vazio. 87 das 133 UCs faturadas estavam sem endereço no PDF.
 *
 * 📏 **Só preenche campo VAZIO**, como o contato (`crm-contato-cadastro.ts`):
 * endereço que alguém corrigiu no Gestor não é desfeito pela próxima rodada do
 * sync. O bairro NÃO é copiado — a UC não tem esse campo, e o demonstrativo já
 * o lê da própria linha do CRM.
 *
 * Chamado em dois pontos: ao VINCULAR a linha da fila a uma UC
 * (`api/crm/ucs/[id]/vincular`) e a cada rodada do sync (`crm-sync.ts`), que
 * cobre as UCs vinculadas antes desta regra existir.
 */
import { prisma } from "@/lib/prisma";

type CampoEndereco = "logradouro" | "numero" | "complemento" | "cidade" | "cep";
const CAMPOS: CampoEndereco[] = ["logradouro", "numero", "complemento", "cidade", "cep"];

export type EnderecoDaVenda = Partial<Record<CampoEndereco, string | null>>;

const limpa = (v: string | null | undefined) => v?.trim() || null;

/**
 * Grava na UC os campos de endereço da venda que lá estiverem vazios.
 * Devolve os campos gravados (vazio = nada mudou).
 *
 * Sem rua na venda, não grava nada: número e cidade soltos, sem logradouro,
 * dariam um cabeçalho pior do que o da reserva que o PDF já faz.
 */
export async function preencherEnderecoDaUcPelaVenda(
  consumerUnitId: string,
  venda: EnderecoDaVenda,
): Promise<CampoEndereco[]> {
  if (!limpa(venda.logradouro)) return [];

  const uc = await prisma.consumerUnit.findUnique({
    where: { id: consumerUnitId },
    select: { logradouro: true, numero: true, complemento: true, cidade: true, cep: true },
  });
  if (!uc) return [];

  const data: Partial<Record<CampoEndereco, string>> = {};
  for (const c of CAMPOS) {
    const novo = limpa(venda[c]);
    if (novo && !limpa(uc[c])) data[c] = novo;
  }
  const gravados = Object.keys(data) as CampoEndereco[];
  if (gravados.length > 0) {
    await prisma.consumerUnit.update({ where: { id: consumerUnitId }, data });
  }
  return gravados;
}

/**
 * Passa por todas as linhas da fila já vinculadas a uma UC e preenche o que
 * faltar. Devolve quantas UCs ganharam algum campo.
 */
export async function preencherEnderecosDasUcsVinculadas(): Promise<number> {
  const linhas = await prisma.crmUcImportada.findMany({
    where: { consumerUnitId: { not: null }, excluidaNoCrmEm: null, logradouro: { not: null } },
    select: {
      consumerUnitId: true, logradouro: true, numero: true, complemento: true, cidade: true, cep: true,
    },
    // A leitura mais recente ganha quando a mesma UC aparece em duas adesões.
    orderBy: { ultimaLeituraEm: "desc" },
  });
  const vistas = new Set<string>();
  let atualizadas = 0;
  for (const l of linhas) {
    const id = l.consumerUnitId!;
    if (vistas.has(id)) continue;
    vistas.add(id);
    const g = await preencherEnderecoDaUcPelaVenda(id, l);
    if (g.length > 0) atualizadas++;
  }
  return atualizadas;
}
