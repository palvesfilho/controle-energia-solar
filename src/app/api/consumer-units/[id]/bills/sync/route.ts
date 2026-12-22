import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import { decrypt } from "@/lib/crypto";
import { saveBufferToStorage } from "@/lib/file-storage";
import {
  consultarFatura,
  parseBillData,
  InfosimplesApiError,
  descreverErroInfosimples,
} from "@/lib/infosimples";
import { enrichBillFromPdfFallback, describeFallback } from "@/lib/infosimples-pdf-fallback";
import { conferirEGravar } from "@/lib/fatura-conferencia";
import { syncInvestorPayablesFromBill } from "@/lib/investor-payables";
import { populateBillingFromBill } from "@/lib/billing-populate";

async function persistPdf(
  consumerUnitId: string,
  ano: number,
  mes: number,
  sourceUrl: string | null | undefined,
): Promise<string | null> {
  if (!sourceUrl) return null;
  try {
    const res = await fetch(sourceUrl);
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    const fileName = `${ano}-${String(mes).padStart(2, "0")}.pdf`;
    const subdir = `bills/${consumerUnitId}`;
    await saveBufferToStorage(buffer, subdir, fileName);
    return `/api/files/${subdir}/${fileName}`;
  } catch {
    return null;
  }
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const credential = await prisma.cpflCredential.findUnique({
    where: { consumerUnitId: id },
    // CPF/CNPJ do titular: o portal pede para escolher o perfil quando o login
    // enxerga vários titulares (ver consultarFatura).
    include: { consumerUnit: { select: { cpfCnpj: true } } },
  });

  if (!credential) {
    return NextResponse.json(
      { error: "Credenciais CPFL/RGE não cadastradas para esta unidade" },
      { status: 400 }
    );
  }

  if (!credential.active) {
    return NextResponse.json({ error: "Credenciais desativadas" }, { status: 400 });
  }

  // ultimaTentativaSync marca a hora da TENTATIVA. Sem ela o erro aparece na
  // tela com a data do último sucesso e parece que ninguém tentou desde então.
  await prisma.cpflCredential.update({
    where: { consumerUnitId: id },
    data: { statusSync: "PENDING", erroSync: null, ultimaTentativaSync: new Date() },
  });

  try {
    const senha = decrypt(credential.senhaCpfl);

    const faturas = await consultarFatura({
      email: credential.emailCpfl,
      senha,
      instalacao: credential.instalacao,
      documentoTitular: credential.consumerUnit?.cpfCnpj,
      ultimoErro: credential.erroSync,
      documentoAcesso: credential.documentoAcesso,
      onDocumentoAcesso: (documentoAcesso) =>
        prisma.cpflCredential.update({ where: { consumerUnitId: id }, data: { documentoAcesso } }),
    });

    if (!faturas || faturas.length === 0) {
      await prisma.cpflCredential.update({
        where: { consumerUnitId: id },
        data: {
          statusSync: "SUCCESS",
          ultimaSync: new Date(),
          ultimaTentativaSync: new Date(),
          erroSync: "Nenhuma fatura encontrada",
        },
      });
      return NextResponse.json({
        success: true,
        message: "Consulta realizada, mas nenhuma fatura encontrada",
        synced: 0,
      });
    }

    // ConsumerBill.plantId = "fatura DA usina" (conta da UC geradora), NÃO "fatura
    // de UC que faz rateio com a usina". Copiar ConsumerUnit.plantId aqui fazia a
    // conta do CLIENTE virar a fatura da usina (taxa mínima e kWh injetado errados
    // na usina do Amélio, MIO3K etc. — 11 faturas corrigidas em 01/12/2026).
    // Mesma regra do "Sincronizar todas". O plantId existente não é tocado.
    let syncedCount = 0;

    for (const fatura of faturas) {
      const billDataRaw = parseBillData(fatura);

      const sourceUrl = fatura.pdf_url || fatura.site_receipts?.[0] || null;
      const persistedUrl = await persistPdf(
        id,
        billDataRaw.anoReferencia,
        billDataRaw.mesReferencia,
        sourceUrl,
      );
      billDataRaw.pdfUrl = persistedUrl;

      const fallback = await enrichBillFromPdfFallback(
        billDataRaw as unknown as Record<string, unknown>,
        billDataRaw.pdfUrl,
        `/api/files/bills/${id}/${billDataRaw.anoReferencia}-${String(billDataRaw.mesReferencia).padStart(2, "0")}.pdf`,
      );
      const billData = fallback.enriched as typeof billDataRaw;
      if (fallback.usedFallback || fallback.reason) {
        console.info(
          `[bills/sync] PDF aplicado em UC=${id} ${billData.anoReferencia}-${String(billData.mesReferencia).padStart(2, "0")}: ${describeFallback(fallback)}`,
        );
      }

      // Preserva pdfUrl existente quando Infosimples não devolveu sourceUrl
      // ou o fetch falhou. Senão, cada re-sync flaky zeraria o vínculo
      // mesmo com o arquivo já no R2.
      const { pdfUrl: nextPdfUrl, ...billDataNoPdf } = billData;
      const upserted = await prisma.consumerBill.upsert({
        where: {
          consumerUnitId_anoReferencia_mesReferencia: {
            consumerUnitId: id,
            anoReferencia: billData.anoReferencia,
            mesReferencia: billData.mesReferencia,
          },
        },
        update: {
          ...billDataNoPdf,
          ...(nextPdfUrl ? { pdfUrl: nextPdfUrl } : {}),
          syncedAt: new Date(),
        },
        create: {
          consumerUnitId: id,
          ...billDataNoPdf,
          pdfUrl: nextPdfUrl ?? null,
          syncedAt: new Date(),
        },
      });
      // 🔒 DUPLA CONFERÊNCIA — Infosimples × PDF. Divergência trava a cobrança
      // (lib/fatura-conferencia.ts). Falhar aqui NÃO pode derrubar a sync.
      await conferirEGravar(upserted.id).catch((e) =>
        console.error("[consumer-units bills sync] conferirEGravar falhou:", e),
      );
      // Preenche ConsumerUnitBilling (aba "Valores da Cobrança"), igual ao
      // "Sincronizar todas" e ao upload. Sem isto a fatura sincronizada por
      // aqui ficava SEM valor de cobrança — calado (caso TAMARA VOLCATO 10/26).
      await populateBillingFromBill(upserted.id).catch((e) =>
        console.error("[consumer-units bills sync] populateBillingFromBill falhou:", e),
      );
      await syncInvestorPayablesFromBill(upserted.id).catch((e) =>
        console.error("[consumer-units bills sync] syncInvestorPayablesFromBill falhou:", e),
      );
      syncedCount++;
    }

    await prisma.cpflCredential.update({
      where: { consumerUnitId: id },
      data: {
        statusSync: "SUCCESS",
        ultimaSync: new Date(),
        ultimaTentativaSync: new Date(),
        erroSync: null,
      },
    });

    return NextResponse.json({
      success: true,
      message: `${syncedCount} fatura(s) sincronizada(s) com sucesso`,
      synced: syncedCount,
    });
  } catch (error) {
    const errorMessage =
      error instanceof InfosimplesApiError
        ? descreverErroInfosimples(error)
        : error instanceof Error
          ? error.message
          : "Erro desconhecido na sincronização";

    await prisma.cpflCredential.update({
      where: { consumerUnitId: id },
      data: {
        statusSync: "ERROR",
        erroSync: errorMessage,
        ultimaTentativaSync: new Date(),
      },
    });

    return NextResponse.json(
      { error: errorMessage, success: false },
      { status: 500 }
    );
  }
}
