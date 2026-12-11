/**
 * Valor que a equipe cobra pela execução: QUANDO ele é exigido.
 *
 * Decisão do Paulo em 11/12/2026: o aceite NÃO exige mais o valor. Muitas vezes
 * o preço ainda não está fechado quando a obra é aceita, e sem aceite a obra
 * some do cronograma. A trava foi para o INÍCIO da execução: a obra só passa
 * para "Em execução" (ou "Concluída") com o valor informado e dentro do teto.
 * Depois de feito, não há mais como renegociar, então informar só no fim
 * tiraria o sentido do teto (decisão de 28/10/2026, ver execucao-obra.ts).
 *
 * REGRA ÚNICA: toda rota que muda status ou grava o valor passa por aqui.
 */
import { prisma } from "@/lib/prisma";
import { execucaoDasObras } from "@/lib/execucao-obra";

/** Status que só podem ser alcançados com o valor da execução informado. */
export const STATUS_EXIGEM_VALOR_EXECUCAO = ["EM_EXECUCAO", "CONCLUIDA"] as const;

function formatarReais(valor: number): string {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export type ResultadoValorExecucao =
  | { ok: true; valor: number; teto: number | null }
  | { ok: false; status: number; error: string };

/** Confere o valor contra o teto da obra (mesma regra que valia no aceite). */
export async function validarValorExecucao(
  obraId: string,
  valorBruto: unknown,
): Promise<ResultadoValorExecucao> {
  const valor = Number(valorBruto);
  if (!Number.isFinite(valor) || valor <= 0) {
    return { ok: false, status: 400, error: "Informe o valor que a equipe cobrou pela execução." };
  }
  const execucao = (await execucaoDasObras([obraId])).get(obraId);
  if (execucao?.aguardandoAdmin) {
    return {
      ok: false,
      status: 422,
      error:
        "Projeto grande: o máximo de execução é negociado à parte e definido pelo " +
        "administrador. Peça a autorização antes de informar o valor.",
    };
  }
  const teto = execucao?.teto ?? null;
  if (teto != null && valor > teto) {
    return {
      ok: false,
      status: 422,
      error:
        `O valor de ${formatarReais(valor)} passa do máximo de ${formatarReais(teto)} ` +
        "aceito para esta obra. Negocie com a equipe ou peça ao administrador um máximo maior.",
    };
  }
  return { ok: true, valor: Math.round(valor * 100) / 100, teto };
}

/**
 * Mensagem de bloqueio se a mudança para `novoStatus` exige o valor e ele
 * falta; null se pode seguir. Só trava a TRANSIÇÃO: obra que já está no
 * status (legado) não é bloqueada por continuar nele.
 */
export async function bloqueioPorValorExecucao(
  obraId: string,
  novoStatus: string | null | undefined,
): Promise<string | null> {
  if (!novoStatus || !(STATUS_EXIGEM_VALOR_EXECUCAO as readonly string[]).includes(novoStatus)) {
    return null;
  }
  const obra = await prisma.obra.findUnique({
    where: { id: obraId },
    select: { status: true, valorExecucao: true },
  });
  if (!obra || obra.status === novoStatus || obra.valorExecucao != null) return null;
  const acao = novoStatus === "CONCLUIDA" ? "concluir" : "iniciar";
  return (
    `Informe o valor cobrado pela equipe antes de ${acao} esta obra ` +
    "(Gestão de Obras → coluna \"Valor execução\")."
  );
}
