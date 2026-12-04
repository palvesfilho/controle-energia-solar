import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { loadDemonstrativoFaturaData } from "@/lib/demonstrativo-fatura";
import { DemonstrativoFaturaPdf } from "@/components/billing/demonstrativo-fatura-pdf";
import { renderToBuffer } from "@react-pdf/renderer";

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
  const data = await loadDemonstrativoFaturaData(id);
  if (!data) {
    return NextResponse.json({ error: "Cobrança não encontrada" }, { status: 404 });
  }

  const pdfBuffer = await renderToBuffer(DemonstrativoFaturaPdf({ data }));

  const safeMesRef = data.fatura.mesReferencia.replace("/", "-");
  const filename = `demonstrativo-${data.cliente.unidadeConsumidora}-${safeMesRef}.pdf`;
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
