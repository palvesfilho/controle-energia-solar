/**
 * Nome do arquivo PDF da cobrança — o MESMO em todo lugar onde o PDF sai:
 * botão Baixar/Visualizar da lista do mês (admin), anexo do email e link
 * público do WhatsApp.
 *
 * Formato pedido pelo Paulo (06/12/2026), tudo em maiúsculo:
 *   `COBRANCA - NOME DO CLIENTE - 1.578.042.001-04 - 11-2026.pdf`
 *
 * 📏 Sem acento e só ASCII de propósito: o nome vai no header
 * `Content-Disposition` (que não aceita UTF-8 cru em `filename=`) e no anexo do
 * email. Caracteres proibidos em nome de arquivo no Windows (`\ / : * ? " < > |`)
 * caem fora — um "/" no nome de uma empresa viraria pasta ao salvar.
 *
 * Puro (sem prisma): pode ser importado de qualquer lugar.
 */
import { formatCodigoUc } from "@/lib/uc-codigo";

function limpar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

export function nomeArquivoCobranca(ctx: {
  clienteNome: string | null | undefined;
  codigoUc: string;
  ano: number;
  mes: number;
}): string {
  const mesAno = `${String(ctx.mes).padStart(2, "0")}-${ctx.ano}`;
  const partes = [
    "COBRANCA",
    limpar(ctx.clienteNome ?? ""),
    limpar(formatCodigoUc(ctx.codigoUc) ?? ctx.codigoUc),
    mesAno,
  ].filter(Boolean);
  return `${partes.join(" - ")}.pdf`;
}
