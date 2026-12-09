/**
 * POST /api/consumer-units/[id]/bills/lancamento-manual
 * multipart/form-data: `foto` (imagem ou PDF escaneado) + `dados` (JSON de
 * `LancamentoManualInput`).
 *
 * Grava a fatura da distribuidora DIGITADA a partir da foto que o cliente
 * mandou — ver lib/fatura-lancamento-manual.ts. A fatura nasce TRAVADA
 * (`MANUAL_A_CONFERIR`) e só vira cobrança depois que alguém conferir os
 * números contra a foto na lista do mês.
 *
 * Relançar a mesma competência substitui o lançamento anterior — é assim que se
 * corrige um erro de digitação — mas SÓ enquanto a fatura do mês for manual e a
 * cobrança não tiver sido emitida. Fatura que veio da Infosimples ou de PDF
 * nunca é sobrescrita por digitação.
 *
 * Quem pode: FULL_ADMIN_TRIO (isAdminRole).
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { saveBufferToStorage } from "@/lib/file-storage";
import { populateBillingFromBill } from "@/lib/billing-populate";
import { syncInvestorPayablesFromBill } from "@/lib/investor-payables";
import {
  FONTE_LANCAMENTO_MANUAL,
  TOLERANCIA_SOMA,
  camposDaFatura,
  conferirSoma,
  motivoNaoPodeLancar,
  resumoParaConferencia,
  validarLancamento,
  type LancamentoManualInput,
} from "@/lib/fatura-lancamento-manual";

const TIPOS_ACEITOS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
const TAMANHO_MAX = 15 * 1024 * 1024;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const quem = session.user.name ?? session.user.email ?? "—";

  const uc = await prisma.consumerUnit.findUnique({
    where: { id },
    select: { id: true, codigoUc: true, origem: true, grupo: true, modalidadeTarifaria: true },
  });
  if (!uc) return NextResponse.json({ error: "UC não encontrada" }, { status: 404 });
  const motivo = motivoNaoPodeLancar(uc);
  if (motivo) return NextResponse.json({ error: motivo }, { status: 400 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envie a foto e os dados como formulário" }, { status: 400 });
  }
  const foto = form.get("foto");
  if (!(foto instanceof File) || foto.size === 0) {
    return NextResponse.json({ error: "Anexe a foto da fatura" }, { status: 400 });
  }
  const ext = TIPOS_ACEITOS[foto.type];
  if (!ext) {
    return NextResponse.json({ error: "A foto precisa ser JPG, PNG, WEBP ou PDF" }, { status: 400 });
  }
  if (foto.size > TAMANHO_MAX) {
    return NextResponse.json({ error: "Arquivo acima de 15 MB" }, { status: 400 });
  }

  let dados: LancamentoManualInput;
  try {
    dados = JSON.parse(String(form.get("dados") ?? ""));
  } catch {
    return NextResponse.json({ error: "Dados da fatura inválidos" }, { status: 400 });
  }
  const erros = validarLancamento(dados);
  if (erros.length) return NextResponse.json({ error: erros.join(" "), erros }, { status: 400 });

  const soma = conferirSoma(dados);
  if (Math.abs(soma.diferenca) > TOLERANCIA_SOMA && !dados.aceitarDiferenca) {
    return NextResponse.json(
      {
        error: `A soma dos itens (R$ ${soma.somaItens.toFixed(2)}) não fecha com o total da fatura — diferença de R$ ${soma.diferenca.toFixed(2)}.`,
        ...soma,
      },
      { status: 422 },
    );
  }

  // Competência já tem fatura? Só substitui lançamento manual ainda não cobrado.
  const existente = await prisma.consumerBill.findUnique({
    where: {
      consumerUnitId_anoReferencia_mesReferencia: {
        consumerUnitId: id,
        anoReferencia: dados.ano,
        mesReferencia: dados.mes,
      },
    },
    select: { id: true, fonteConsulta: true },
  });
  if (existente && existente.fonteConsulta !== FONTE_LANCAMENTO_MANUAL) {
    return NextResponse.json(
      {
        error: `Já existe fatura de ${String(dados.mes).padStart(2, "0")}/${dados.ano} para esta UC (veio por ${existente.fonteConsulta ?? "outra fonte"}). Lançamento manual não sobrescreve fatura lida da distribuidora.`,
      },
      { status: 409 },
    );
  }
  if (existente) {
    const cobranca = await prisma.consumerUnitBilling.findFirst({
      where: { consumerUnitId: id, ano: dados.ano, mes: dados.mes, asaasChargeId: { not: null } },
      select: { id: true },
    });
    if (cobranca) {
      return NextResponse.json(
        { error: "A cobrança deste mês já foi emitida no Asaas — cancele a cobrança antes de relançar a fatura." },
        { status: 409 },
      );
    }
  }

  const comp = `${dados.ano}-${String(dados.mes).padStart(2, "0")}`;
  const subdir = `bills/${id}`;
  const fileName = `${comp}-foto-${Date.now()}.${ext}`;
  await saveBufferToStorage(Buffer.from(await foto.arrayBuffer()), subdir, fileName);
  const pdfUrl = `/api/files/${subdir}/${fileName}`;

  const agora = new Date();
  const campos = camposDaFatura(dados);
  const conferencia = {
    fonteConsulta: FONTE_LANCAMENTO_MANUAL,
    pdfUrl,
    instalacao: uc.codigoUc,
    rawJson: JSON.stringify({ lancamentoManual: dados, por: quem, em: agora.toISOString() }),
    syncedAt: agora,
    conferenciaStatus: "MANUAL_A_CONFERIR",
    conferenciaDivergencias: JSON.stringify({
      divergencias: [],
      erro: null,
      lancamento: {
        por: quem,
        em: agora.toISOString(),
        somaItens: soma.somaItens,
        diferenca: soma.diferenca,
        linhas: resumoParaConferencia(dados),
      },
    }),
    conferenciaEm: agora,
    conferenciaLiberadaPor: null,
    conferenciaLiberadaEm: null,
  };

  // plantId fica NULL de propósito: fatura de cliente nunca é fatura da usina
  // (ver o bug de 01/12 em que o sync copiava o plantId da UC).
  const bill = await prisma.consumerBill.upsert({
    where: {
      consumerUnitId_anoReferencia_mesReferencia: {
        consumerUnitId: id,
        anoReferencia: dados.ano,
        mesReferencia: dados.mes,
      },
    },
    update: { ...campos, ...conferencia },
    create: { consumerUnitId: id, plantId: null, ...campos, ...conferencia },
  });

  // Calcula a cobrança (fica travada até a conferência). Falha aqui não
  // invalida a fatura gravada — mesmo padrão do upload de PDF.
  await populateBillingFromBill(bill.id).catch((e) =>
    console.error("[lancamento-manual] populateBillingFromBill falhou:", e),
  );
  await syncInvestorPayablesFromBill(bill.id).catch((e) =>
    console.error("[lancamento-manual] syncInvestorPayablesFromBill falhou:", e),
  );

  return NextResponse.json({
    ok: true,
    billId: bill.id,
    substituiu: !!existente,
    ...soma,
  });
}
