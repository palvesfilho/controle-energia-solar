import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { loadDemonstrativoFaturaData } from "@/lib/demonstrativo-fatura";
import { DemonstrativoFaturaPdf } from "@/components/billing/demonstrativo-fatura-pdf";
import { renderToBuffer } from "@react-pdf/renderer";
import { prisma } from "@/lib/prisma";
import { divisaoDaCobranca } from "@/lib/divisao-instantaneo-servidor";
import { gerarESalvarDemonstrativoPagador } from "@/lib/demonstrativo-pdf";
import { nomeArquivoCobranca } from "@/lib/nome-arquivo-cobranca";

export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, ctx: RouteCtx) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await ctx.params;
  // `?pagador=1` = o PDF da outra pessoa de uma cobrança dividida.
  if (req.nextUrl.searchParams.get("pagador") === "1") {
    if (!(await divisaoDaCobranca(id))?.divisao?.valorPagador) {
      return NextResponse.json({ error: "Esta cobrança não tem parte de outra pessoa" }, { status: 404 });
    }
    const pdf = await gerarESalvarDemonstrativoPagador(id, { salvar: false });
    return new NextResponse(new Uint8Array(pdf.buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${pdf.nomeArquivo}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  const data = await loadDemonstrativoFaturaData(id);
  if (!data) {
    return NextResponse.json({ error: "Cobrança não encontrada" }, { status: 404 });
  }

  const pdfBuffer = await renderToBuffer(DemonstrativoFaturaPdf({ data }));

  // Mesmo nome do anexo do email e do link público (`nome-arquivo-cobranca.ts`).
  // Mês/ano vêm do billing, não de `mesReferencia` ("11/26", ano curto).
  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id },
    select: { ano: true, mes: true },
  });
  const filename = nomeArquivoCobranca({
    clienteNome: data.cliente.nome,
    codigoUc: data.cliente.unidadeConsumidora,
    ano: billing?.ano ?? new Date().getFullYear(),
    mes: billing?.mes ?? new Date().getMonth() + 1,
  });
  // `?download=1` = botão de baixar da lista do mês: o navegador salva o
  // arquivo em vez de abrir. Sem o parâmetro segue `inline` (pré-visualização).
  const disposicao = req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
  return new NextResponse(new Uint8Array(pdfBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposicao}; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
