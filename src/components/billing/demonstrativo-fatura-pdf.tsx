import React from "react";
import { descricaoNegocio, emailSuporte, nomeRemetente } from "@/lib/identidade-remetente";
import { logoEmpresaDataUri, LOGO_EMPRESA_RATIO } from "@/lib/logo-empresa";
import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
  Svg,
  Rect,
  Text as SvgText,
  Line,
} from "@react-pdf/renderer";
import type {
  DemonstrativoFaturaData,
  DemonstrativoFaturaBoleto,
} from "@/lib/demonstrativo-fatura";
import type { DemonstrativoPagadorData } from "@/lib/demonstrativo-pagador";
import { formatCodigoUc } from "@/lib/uc-codigo";
import { formatCpfCnpj } from "@/lib/documento";

// Paleta do handoff Brasil Solar
const C = {
  teal800: "#1B5E54",
  teal500: "#3BAE99",
  teal100: "#D7ECE8",
  teal50: "#ECF6F3",
  peach: "#FCE5D5",
  peachInk: "#7A3A14",
  peachLabel: "#A85427",
  orange: "#EA6E2C",
  orange2: "#C95A20",
  alertBg: "#FEF6D7",
  alertBorder: "#F0D97A",
  alertInk: "#6B4F0B",
  alertInkStrong: "#5A3F00",
  ink: "#111827",
  ink2: "#374151",
  muted: "#6B7280",
  muted2: "#9CA3AF",
  line: "#E5E7EB",
  line2: "#D1D5DB",
  white: "#FFFFFF",
  paper: "#FFFFFF",
};

// A4 retrato = 595 × 842 pontos no @react-pdf
const PAGE_W = 595;
const PAGE_H = 842;
const PAGE_PAD_H = 34;
const PAGE_PAD_T = 24;
const PAGE_PAD_B = 22;

const fmtBRL = (v: number): string =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2 });

const fmtKwh = (v: number): string =>
  `${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} kWh`;

// Saldo de créditos: mesmas 3 casas que a RGE imprime (899,368 kWh).
const fmtKwhSaldo = (v: number): string =>
  `${v.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kWh`;

const fmtTarifa = (v: number): string =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 3 });

const s = StyleSheet.create({
  page: {
    paddingTop: PAGE_PAD_T,
    paddingHorizontal: PAGE_PAD_H,
    paddingBottom: PAGE_PAD_B,
    fontSize: 8,
    color: C.ink,
    fontFamily: "Helvetica",
    backgroundColor: C.white,
    flexDirection: "column",
  },

  // Barra superior degradê (3 segmentos horizontais com fade — abordagem
  // sem SVG, evita problemas de viewBox no @react-pdf/renderer).
  topStripeWrap: {
    flexDirection: "row",
    // 13/11/2026: 8 → 24pt (+200%), teste do Paulo.
    height: 24,
    marginLeft: -PAGE_PAD_H,
    marginRight: -PAGE_PAD_H,
    marginTop: -PAGE_PAD_T,
    marginBottom: 10,
  },
  topStripeSeg1: { flex: 0.4, backgroundColor: C.teal800 },
  topStripeSeg2: { flex: 0.3, backgroundColor: C.teal500 },
  topStripeSeg3: { flex: 0.3, backgroundColor: C.orange },

  // Topbar
  topbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    marginBottom: 8,
  },
  clienteNome: { fontSize: 10, fontFamily: "Helvetica-Bold", color: C.ink, textTransform: "uppercase" },
  clienteSub: { fontSize: 7.5, color: C.muted, marginTop: 1 },
  brandWrap: { alignItems: "flex-end" },
  // 96pt de largura: a folha A4 tem 595pt e o timbre não pode competir com o
  // nome do cliente à esquerda. A altura sai da proporção do arquivo — chutar
  // um valor aqui esticaria o logotipo.
  // 13/11/2026: 96pt → 67pt (−30%), a pedido do Paulo.
  brandLogo: { width: 67, height: 67 / LOGO_EMPRESA_RATIO },
  brandNome: { fontSize: 9, fontFamily: "Helvetica-Bold", color: C.teal800 },
  brandSub: { fontSize: 6.5, color: C.muted, marginTop: 1 },

  // Hero
  hero: {
    backgroundColor: C.teal800,
    borderRadius: 6,
    padding: 12,
    marginBottom: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    // Topo, não centro: os rótulos EMISSÃO / VENCIMENTO / A PAGAR ficam na
    // mesma linha (pedido do Paulo em 13/11/2026).
    alignItems: "flex-start",
  },
  heroDatas: { flexDirection: "row", gap: 22 },
  heroDataCol: { alignItems: "flex-start" },
  heroPagar: { flexDirection: "column", alignItems: "flex-end" },
  heroLbl: { color: "rgba(255,255,255,0.78)", fontSize: 7, letterSpacing: 1, fontFamily: "Helvetica-Bold" },
  heroAmount: { color: C.white, fontSize: 22, fontFamily: "Helvetica-Bold", marginTop: 3 },

  // Strip band (UC, mês, bandeira, desconto)
  stripband: {
    flexDirection: "row",
    backgroundColor: "#F3F4F6",
    borderRadius: 5,
    padding: 8,
    marginBottom: 10,
  },
  stripcell: { flex: 1, paddingHorizontal: 8 },
  stripcellBorder: { borderLeftWidth: 1, borderLeftColor: "#CBD5E1" },
  striplbl: { fontSize: 6.5, color: C.muted, fontFamily: "Helvetica-Bold", marginBottom: 2, letterSpacing: 0.8 },
  stripval: { fontSize: 8.5, color: C.ink, fontFamily: "Helvetica-Bold" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.teal100,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    alignSelf: "flex-start",
  },
  pillDot: { width: 4, height: 4, borderRadius: 2, marginRight: 4 },
  pillText: { fontSize: 7.5, color: C.teal800, fontFamily: "Helvetica-Bold" },

  // Section title
  sectionTitle: {
    fontSize: 7.5,
    fontFamily: "Helvetica-Bold",
    color: C.muted,
    letterSpacing: 1,
    textTransform: "uppercase",
    marginTop: 4,
    marginBottom: 5,
    paddingBottom: 2,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },

  // Cards 4
  cards4: { flexDirection: "row", gap: 6, marginBottom: 6 },
  card: {
    flex: 1,
    borderRadius: 6,
    padding: 8,
    minHeight: 55,
    justifyContent: "space-between",
  },
  cardLbl: { fontSize: 6, fontFamily: "Helvetica-Bold", letterSpacing: 0.3, lineHeight: 1.15 },
  // 13/11/2026: valor dos cards do Resumo do Mês à direita (teste do Paulo).
  cardVal: { fontSize: 13, fontFamily: "Helvetica-Bold", marginTop: 4, textAlign: "right" },
  cardSub: { fontSize: 6.5, marginTop: 2, opacity: 0.85, textAlign: "right" },

  // Split (energia + chart)
  split: { flexDirection: "row", gap: 10, marginTop: 6, marginBottom: 8 },
  splitCol: { flex: 1, flexDirection: "column" },
  splitColChart: { flex: 1.15 },

  // Stat (linhas de energia)
  statsWrap: { flexDirection: "column", gap: 5 },
  stat: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 5,
    padding: 7,
    flexDirection: "column",
  },
  statLbl: { fontSize: 6.5, color: C.muted, fontFamily: "Helvetica-Bold", letterSpacing: 0.5, marginBottom: 3 },
  statRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  statVal: { fontSize: 11, color: C.ink, fontFamily: "Helvetica-Bold" },
  statValAccent: { color: C.teal800 },
  statSub: { fontSize: 6.5, color: C.muted },

  // Chart card
  chartCard: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 6,
    padding: 8,
    flex: 1,
  },
  chartHd: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  chartTtl: { fontSize: 8, color: C.ink, fontFamily: "Helvetica-Bold" },
  chartLegend: { flexDirection: "row", alignItems: "center" },
  chartLegendSwatch: { width: 7, height: 7, borderRadius: 1, backgroundColor: C.orange, marginRight: 4 },
  chartLegendTxt: { fontSize: 7, color: C.ink2 },

  // Boletos
  // 13/11/2026: respiro entre o título "Pagamentos do período" e o 1º boleto.
  boletoWrap: { flexDirection: "column", gap: 6, marginTop: 5 },
  boletoBase: {
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
    flexDirection: "column",
  },
  boletoAssoc: { borderColor: C.teal500, backgroundColor: C.teal50 },
  boletoRow1: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  // 14/11/2026: +20% (6,5 → 7,8) a pedido do Paulo, para o cliente achar
  // de cara qual boleto é qual.
  boletoWho: { fontSize: 7.8, fontFamily: "Helvetica-Bold", letterSpacing: 0.5 },
  boletoWhoAssoc: { color: C.teal800 },
  boletoAmount: { fontSize: 11, fontFamily: "Helvetica-Bold" },
  boletoAmountAssoc: { color: C.teal800 },
  boletoMeta: { fontSize: 7, color: C.ink2, marginBottom: 4 },
  boletoMetaStrong: { fontFamily: "Helvetica-Bold", color: C.ink },
  barcodeArea: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 3,
    padding: 4,
  },
  barcodePng: { height: 28, width: "100%" },
  barcodeLine: {
    fontSize: 7,
    color: C.ink2,
    textAlign: "center",
    marginTop: 3,
  },
  barcodePlaceholder: {
    fontSize: 7,
    color: C.muted,
    fontStyle: "italic",
    textAlign: "center",
    paddingVertical: 8,
  },

  // Alerta
  alert: {
    marginTop: 6,
    padding: 6,
    backgroundColor: C.alertBg,
    borderWidth: 1,
    borderColor: C.alertBorder,
    borderLeftWidth: 3,
    borderLeftColor: "#D4A52D",
    borderRadius: 4,
    fontSize: 7,
    color: C.alertInk,
  },
  alertStrong: { fontFamily: "Helvetica-Bold", color: C.alertInkStrong },

});

// ─── Gráfico de barras horizontais (SVG @react-pdf) ───
function BarChart({ data }: { data: { m: string; consumo: number }[] }) {
  const W = 320;
  // Fonte 10 no viewBox ≈ 8pt no papel (o SVG é reduzido a ~80% na coluna).
  const padL = 46;
  const padR = 40;
  const padT = 14;
  const padB = 6;
  // Altura dinâmica: barras crescem pra ocupar o card mesmo quando há poucas
  // amostras (cliente novo na base) — gráfico nunca fica "perdido" num quadro
  // vazio. Alvo: ~180 unidades de viewBox (matching split-col left).
  const INNER_ALVO = 180;
  const n = Math.max(1, data.length);
  const gap = n > 8 ? 2 : n > 4 ? 4 : 6;
  const rowH = Math.max(14, Math.min(40, (INNER_ALVO - (n - 1) * gap) / n));
  // Espessura da barra: cresce com rowH até um limite (não fica "cobra
  // gorda" quando há poucos meses).
  const barH = Math.max(6, Math.min(16, rowH * 0.5));
  const innerW = W - padL - padR;
  const innerH = n * rowH + (n - 1) * gap;
  const H = padT + innerH + padB;

  // 13/11/2026 — a escala era arredondada para múltiplos de 2.000 kWh, então
  // uma casa de ~500 kWh usava ~20% da largura. Agora o maior mês ocupa a
  // largura útil inteira (as guias não têm rótulo, a escala não aparece).
  const maxV = Math.max(...data.map((d) => d.consumo), 1);
  const xMax = maxV;
  const x = (v: number) => padL + (v / xMax) * innerW;

  return (
    <Svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
      {/* gridlines verticais (4 ticks) */}
      {[0, 0.25, 0.5, 0.75, 1].map((t, i) => (
        <Line
          key={i}
          x1={padL + t * innerW}
          x2={padL + t * innerW}
          y1={padT}
          y2={padT + innerH}
          stroke={C.line}
          strokeWidth={0.5}
          strokeDasharray={i === 0 ? "" : "1 2"}
        />
      ))}

      {data.map((d, i) => {
        const by = padT + i * (rowH + gap);
        const isLast = i === data.length - 1;
        const bw = Math.max(x(d.consumo) - padL, 0.5);
        return (
          <React.Fragment key={d.m}>
            <SvgText
              x={padL - 4}
              y={by + rowH / 2 + 3.5}
              textAnchor="end"
              fill={isLast ? C.ink : C.ink2}
              style={{ fontSize: 10, fontFamily: isLast ? "Helvetica-Bold" : "Helvetica" }}
            >
              {d.m}
            </SvgText>
            <Rect
              x={padL}
              y={by + (rowH - barH) / 2}
              width={bw}
              height={barH}
              fill={isLast ? C.orange2 : C.orange}
              rx={1.5}
            />
            <SvgText
              x={x(d.consumo) + 3}
              y={by + rowH / 2 + 3.5}
              textAnchor="start"
              fill={isLast ? C.orange2 : C.ink2}
              style={{ fontSize: 10, fontFamily: isLast ? "Helvetica-Bold" : "Helvetica" }}
            >
              {d.consumo.toLocaleString("pt-BR")}
            </SvgText>
          </React.Fragment>
        );
      })}

      {/* baseline */}
      <Line x1={padL} x2={padL} y1={padT} y2={padT + innerH} stroke={C.line2} strokeWidth={0.5} />
    </Svg>
  );
}

// ─── Pagamento: Pix do Asaas em destaque + boleto (layout B, 26/11/2026) ───
const pixSrc = (png: string | null | undefined): string | null =>
  !png ? null : png.startsWith("data:") ? png : `data:image/png;base64,${png}`;

const sp = StyleSheet.create({
  // Comuns
  qrBox: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 4,
    padding: 4,
    alignItems: "center",
  },
  pixTag: {
    backgroundColor: C.teal800,
    color: C.white,
    fontSize: 7,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  copiaLbl: { fontSize: 6.5, fontFamily: "Helvetica-Bold", color: C.muted, letterSpacing: 0.5, marginBottom: 2 },
  copiaTxt: { fontSize: 6, color: C.ink2, fontFamily: "Courier", lineHeight: 1.25 },
  copiaBox: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.line,
    borderStyle: "dashed",
    borderRadius: 3,
    padding: 4,
    marginTop: 6,
  },

  bTop: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  bQrImg: { width: 88, height: 88 },
  bCol: { flex: 1 },
  bPasso: { flexDirection: "row", alignItems: "flex-start", marginBottom: 1 },
  bNum: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: C.orange,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 5,
  },
  bNumTxt: { color: C.white, fontSize: 6.5, fontFamily: "Helvetica-Bold" },
  bPassoTxt: { fontSize: 7.5, color: C.ink2, flex: 1 },
  bDiv: { flexDirection: "row", alignItems: "center", marginTop: 3, marginBottom: 2 },
  bDivLine: { flex: 1, height: 1, backgroundColor: C.line2 },
  bDivTxt: { fontSize: 6.5, fontFamily: "Helvetica-Bold", color: C.muted, marginHorizontal: 6, letterSpacing: 0.5 },

});

function CopiaECola({ payload }: { payload: string }) {
  return (
    <View style={sp.copiaBox}>
      <Text style={sp.copiaLbl}>PIX COPIA E COLA</Text>
      {/* Quebra em linhas fixas: o código é uma "palavra" só, e o @react-pdf
          mede errado texto longo sem espaço — sobrava uma 2ª página. */}
      {(payload.match(/.{1,110}/g) ?? []).map((l, i) => (
        <Text key={i} style={sp.copiaTxt}>{l}</Text>
      ))}
    </View>
  );
}

function CabecalhoAssoc({ b }: { b: DemonstrativoFaturaBoleto }) {
  return (
    <>
      <View style={s.boletoRow1}>
        <Text style={[s.boletoWho, s.boletoWhoAssoc]}>{b.titulo.toUpperCase()}</Text>
        <Text style={[s.boletoAmount, s.boletoAmountAssoc]}>{fmtBRL(b.valor)}</Text>
      </View>
      <Text style={s.boletoMeta}>
        Vencimento <Text style={s.boletoMetaStrong}>{b.vencimento}</Text> · {b.observacao}
      </Text>
    </>
  );
}

function CodigoBarras({ b, alto }: { b: DemonstrativoFaturaBoleto; alto?: number }) {
  return (
    <View style={s.barcodeArea}>
      {b.codigoBarrasPng ? (
        // eslint-disable-next-line jsx-a11y/alt-text
        <Image src={b.codigoBarrasPng} style={alto ? [s.barcodePng, { height: alto }] : s.barcodePng} />
      ) : null}
      {b.codigoBarras ? (
        <Text style={s.barcodeLine}>{b.codigoBarras}</Text>
      ) : (
        <Text style={s.barcodePlaceholder}>
          {b.codigoBarrasPlaceholder ?? "Código de barras ainda não gerado."}
        </Text>
      )}
    </View>
  );
}

// Pix em destaque (QR grande + passo a passo); boleto vira alternativa.
function PagamentoPix({ b }: { b: DemonstrativoFaturaBoleto }) {
  const qr = pixSrc(b.pixQrCodePng);
  return (
    <View style={[s.boletoBase, s.boletoAssoc, { marginTop: 5 }]}>
      <CabecalhoAssoc b={b} />
      <View style={sp.bTop}>
        {qr ? (
          <View style={sp.qrBox}>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            <Image src={qr} style={sp.bQrImg} />
          </View>
        ) : null}
        <View style={sp.bCol}>
          {qr ? (
            <>
              <Text style={[sp.pixTag, { alignSelf: "flex-start", marginBottom: 3 }]}>PAGUE COM PIX</Text>
              {[
                "Abra o app do seu banco e escolha Pix.",
                "Leia o QR Code ao lado ou use o Pix copia e cola abaixo.",
                "Confira o valor e o recebedor (Associação Brasil Solar) e confirme.",
              ].map((p, i) => (
                <View key={i} style={sp.bPasso}>
                  <View style={sp.bNum}>
                    <Text style={sp.bNumTxt}>{i + 1}</Text>
                  </View>
                  <Text style={sp.bPassoTxt}>{p}</Text>
                </View>
              ))}
            </>
          ) : null}
          <View style={sp.bDiv}>
            <View style={sp.bDivLine} />
            <Text style={sp.bDivTxt}>{qr ? "OU PAGUE PELO BOLETO" : "BOLETO"}</Text>
            <View style={sp.bDivLine} />
          </View>
          <CodigoBarras b={b} alto={16} />
        </View>
      </View>
      {qr && b.pixPayload ? <CopiaECola payload={b.pixPayload} /> : null}
    </View>
  );
}

// ─── Documento principal ───
export function DemonstrativoFaturaPdf({ data }: { data: DemonstrativoFaturaData }) {
  const logo = logoEmpresaDataUri();
  return (
    <Document>
      <Page size="A4" style={s.page}>
        <View style={s.topStripeWrap}>
          <View style={s.topStripeSeg1} />
          <View style={s.topStripeSeg2} />
          <View style={s.topStripeSeg3} />
        </View>

        {/* TOPBAR */}
        <View style={s.topbar}>
          <View style={{ flex: 1 }}>
            <Text style={s.clienteNome}>{data.cliente.nome}</Text>
            {data.cliente.cnpj ? <Text style={s.clienteSub}>CPF/CNPJ {formatCpfCnpj(data.cliente.cnpj)}</Text> : null}
            {/* 13/11/2026: nome · CPF/CNPJ · rua+nº+compl. · bairro · cidade,
                uma por linha, à esquerda e centralizado na altura da marca. */}
            {data.cliente.enderecoLinhas.map((l, i) => (
              <Text key={i} style={s.clienteSub}>{l}</Text>
            ))}
          </View>
          <View style={s.brandWrap}>
            {/* 🎨 A marca no timbre, desde 06/09/2026 — o mesmo logotipo da
                página pública da fatura, para quem recebe o PDF por email e
                depois abre o link reconhecer o documento.
                ⚠️ `null` quando o arquivo não está no `public/` do deploy: o
                cabeçalho cai no nome em texto em vez de derrubar o PDF. */}
            {/* 13/11/2026 — Paulo: o timbre é SÓ a marca. Nome, descrição e
                email saíram do cabeçalho; o texto só volta se o logotipo
                faltar no deploy, para o PDF não sair sem identificação. */}
            {logo ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- este `Image` é o do @react-pdf/renderer, que desenha no PDF e não aceita `alt`
              <Image src={logo} style={s.brandLogo} />
            ) : (
              <>
                <Text style={s.brandNome}>{nomeRemetente()}</Text>
                <Text style={s.brandSub}>{descricaoNegocio()}</Text>
                <Text style={s.brandSub}>{emailSuporte()}</Text>
              </>
            )}
          </View>
        </View>

        {/* HERO */}
        {/* 13/11/2026 — Paulo: a ordem da tarja é EMISSÃO → VENCIMENTO → A PAGAR,
            da esquerda para a direita. */}
        <View style={s.hero}>
          <View style={s.heroDatas}>
            <View style={s.heroDataCol}>
              <Text style={s.heroLbl}>EMISSÃO</Text>
              <Text style={s.heroAmount}>{data.fatura.emissao}</Text>
            </View>
            <View style={s.heroDataCol}>
              <Text style={s.heroLbl}>VENCIMENTO</Text>
              <Text style={s.heroAmount}>{data.pagamento.vencimento}</Text>
            </View>
          </View>
          <View style={s.heroPagar}>
            <Text style={s.heroLbl}>A PAGAR · ASSOCIAÇÃO DE ENERGIA BRASIL SOLAR</Text>
            <Text style={s.heroAmount}>{fmtBRL(data.pagamento.valorAPagar)}</Text>
          </View>
        </View>

        {/* STRIPBAND */}
        <View style={s.stripband}>
          <View style={s.stripcell}>
            <Text style={s.striplbl}>UNID. CONSUMIDORA</Text>
            <Text style={s.stripval}>{formatCodigoUc(data.cliente.unidadeConsumidora)}</Text>
          </View>
          <View style={[s.stripcell, s.stripcellBorder]}>
            <Text style={s.striplbl}>MÊS DE REFERÊNCIA</Text>
            <Text style={s.stripval}>{data.fatura.mesReferencia}</Text>
          </View>
          <View style={[s.stripcell, s.stripcellBorder]}>
            <Text style={s.striplbl}>BANDEIRA</Text>
            <View style={s.pill}>
              <View
                style={[
                  s.pillDot,
                  {
                    backgroundColor: bandeiraColor(data.fatura.bandeira),
                  },
                ]}
              />
              <Text style={s.pillText}>{data.fatura.bandeira}</Text>
            </View>
          </View>
          <View style={[s.stripcell, s.stripcellBorder]}>
            <Text style={s.striplbl}>DESCONTO TOTAL</Text>
            <Text style={s.stripval}>{data.fatura.descontoTotalPercentual}%</Text>
          </View>
        </View>

        {/* RESUMO DO MÊS */}
        <Text style={s.sectionTitle}>RESUMO DO MÊS</Text>
        <View style={s.cards4}>
          <View style={[s.card, { backgroundColor: C.peach }]}>
            <Text style={[s.cardLbl, { color: C.peachLabel }]}>CUSTO TOTAL SEM DESCONTO</Text>
            <View>
              <Text style={[s.cardVal, { color: C.peachInk }]}>
                {fmtBRL(data.resumoDoMes.custoTotalSemDesconto.valor)}
              </Text>
              <Text style={[s.cardSub, { color: C.peachInk }]}>
                {data.resumoDoMes.custoTotalSemDesconto.obs}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal800 }]}>
            <Text style={[s.cardLbl, { color: "rgba(255,255,255,0.78)" }]}>CUSTO COM DESCONTO</Text>
            <View>
              <Text style={[s.cardVal, { color: C.white }]}>
                {fmtBRL(data.resumoDoMes.custoEnergiaComDesconto.valor)}
              </Text>
              <Text style={[s.cardSub, { color: C.white }]}>
                {data.resumoDoMes.custoEnergiaComDesconto.obs}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal100 }]}>
            <Text style={[s.cardLbl, { color: C.teal800 }]}>ECONOMIA MENSAL</Text>
            <View>
              <Text style={[s.cardVal, { color: C.teal800 }]}>
                {fmtBRL(data.resumoDoMes.economiaMensal.valor)}
              </Text>
              <Text style={[s.cardSub, { color: C.teal800 }]}>
                {data.resumoDoMes.economiaMensal.obs}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal800 }]}>
            <Text style={[s.cardLbl, { color: "rgba(255,255,255,0.78)" }]}>ECONOMIA TOTAL ACUMULADA</Text>
            <View>
              <Text style={[s.cardVal, { color: C.white }]}>
                {fmtBRL(data.resumoDoMes.economiaTotalAcumulada.valor)}
              </Text>
              <Text style={[s.cardSub, { color: C.white }]}>
                {data.resumoDoMes.economiaTotalAcumulada.obs}
              </Text>
            </View>
          </View>
        </View>

        {/* SPLIT: ENERGIA + CHART */}
        <View style={s.split}>
          <View style={s.splitCol}>
            <Text style={s.sectionTitle}>ENERGIA · VALORES DO MÊS</Text>
            <View style={s.statsWrap}>
              <View style={s.stat}>
                <Text style={s.statLbl}>CONSUMO TOTAL DE ENERGIA</Text>
                <View style={s.statRow}>
                  <Text style={s.statVal}>{fmtKwh(data.energia.consumoTotalDeEnergiaKwh)}</Text>
                  <Text style={s.statSub}>{data.energia.consumoObs}</Text>
                </View>
              </View>
              <View style={s.stat}>
                <Text style={s.statLbl}>CRÉDITO TOTAL RECEBIDO</Text>
                <View style={s.statRow}>
                  <Text style={[s.statVal, s.statValAccent]}>{fmtKwh(data.energia.creditoTotalRecebidoKwh)}</Text>
                  <Text style={s.statSub}>{data.energia.creditoRecebidoObs}</Text>
                </View>
              </View>
              <View style={s.stat}>
                <Text style={s.statLbl}>CRÉDITO TOTAL ACUMULADO</Text>
                <View style={s.statRow}>
                  <Text style={s.statVal}>{fmtKwhSaldo(data.energia.creditoTotalAcumuladoKwh)}</Text>
                  <Text style={s.statSub}>{data.energia.creditoAcumuladoObs}</Text>
                </View>
              </View>
              <View style={s.stat}>
                <Text style={s.statLbl}>CUSTO DO KWH NA CONCESSIONÁRIA</Text>
                <View style={s.statRow}>
                  <Text style={s.statVal}>{fmtTarifa(data.energia.custoKwhConcessionaria)}</Text>
                  <Text style={s.statSub}>{data.energia.custoKwhObs}</Text>
                </View>
              </View>
            </View>
          </View>
          <View style={[s.splitCol, s.splitColChart]}>
            <Text style={s.sectionTitle}>HISTÓRICO · ÚLTIMOS 12 MESES</Text>
            <View style={s.chartCard}>
              <View style={s.chartHd}>
                <Text style={s.chartTtl}>Consumo (kWh)</Text>
                <View style={s.chartLegend}>
                  <View style={s.chartLegendSwatch} />
                  <Text style={s.chartLegendTxt}>Consumo</Text>
                </View>
              </View>
              <BarChart data={data.historico12Meses} />
            </View>
          </View>
        </View>

        {/* BOLETOS */}
        <Text style={s.sectionTitle}>PAGAMENTOS DO PERÍODO</Text>
        {/* 26/11/2026 — Paulo escolheu o layout B: o boleto da RGE saiu do
            demonstrativo; fica só a cobrança da associação, com o Pix do
            Asaas em destaque (QR + passo a passo) e o boleto como alternativa. */}
        {data.boletos
          .filter((b) => b.tipo === "associacao")
          .map((b, i) => (
            <PagamentoPix key={i} b={b} />
          ))}

        {/* ALERTA */}
        <View style={s.alert} wrap={false}>
          <Text>
            <Text style={s.alertStrong}>Atenção:</Text> Pague em dia esta fatura para garantir seus
            benefícios, evitando a incidência de multas e juros conforme contrato, bem como sua
            negativação.
          </Text>
        </View>

        {/* 13/11/2026 — Paulo: o demonstrativo é de UMA página; o rodapé
            (nome · email · "Demonstrativo UC · mês · emitido") saiu. */}
      </Page>
    </Document>
  );
}

// ─── Documento da OUTRA PESSOA que paga parte do instantâneo ───
// Só a parte dela (lib/demonstrativo-pagador.ts): nada do titular aparece aqui.
export function DemonstrativoPagadorPdf({ data }: { data: DemonstrativoPagadorData }) {
  const logo = logoEmpresaDataUri();
  const d = data.divisao;
  const kwh = `${d.kwh.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh`;
  const linhas: [string, string][] = [
    ["Energia instantânea consumida", kwh],
    [
      "Tarifa da concessionária, com tributos",
      `${d.precoKwh.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 5 })} / kWh`,
    ],
    ["Valor sem desconto", fmtBRL(d.valorCheio)],
    [
      `Desconto (${((1 - d.percent) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%)`,
      `- ${fmtBRL(d.valorCheio - d.valorPagador)}`,
    ],
    ["Valor a pagar", fmtBRL(d.valorPagador)],
  ];
  return (
    <Document>
      <Page size="A4" style={s.page}>
        <View style={s.topStripeWrap}>
          <View style={s.topStripeSeg1} />
          <View style={s.topStripeSeg2} />
          <View style={s.topStripeSeg3} />
        </View>
        <View style={s.topbar}>
          <View style={{ flex: 1 }}>
            <Text style={s.clienteNome}>{data.pagador.nome}</Text>
            <Text style={s.clienteSub}>CPF/CNPJ {formatCpfCnpj(data.pagador.cpfCnpj)}</Text>
          </View>
          <View style={s.brandWrap}>
            {logo ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- `Image` do @react-pdf/renderer não aceita `alt`
              <Image src={logo} style={s.brandLogo} />
            ) : (
              <Text style={s.brandNome}>{nomeRemetente()}</Text>
            )}
          </View>
        </View>
        <View style={s.hero}>
          <View style={s.heroDatas}>
            <View style={s.heroDataCol}>
              <Text style={s.heroLbl}>EMISSÃO</Text>
              <Text style={s.heroAmount}>{data.emissao}</Text>
            </View>
            <View style={s.heroDataCol}>
              <Text style={s.heroLbl}>VENCIMENTO</Text>
              <Text style={s.heroAmount}>{data.vencimento}</Text>
            </View>
          </View>
          <View style={s.heroPagar}>
            <Text style={s.heroLbl}>A PAGAR · ASSOCIAÇÃO DE ENERGIA BRASIL SOLAR</Text>
            <Text style={s.heroAmount}>{fmtBRL(d.valorPagador)}</Text>
          </View>
        </View>
        <View style={s.stripband}>
          <View style={s.stripcell}>
            <Text style={s.striplbl}>UNID. CONSUMIDORA</Text>
            <Text style={s.stripval}>{formatCodigoUc(data.codigoUc)}</Text>
          </View>
          <View style={[s.stripcell, s.stripcellBorder]}>
            <Text style={s.striplbl}>MÊS DE REFERÊNCIA</Text>
            <Text style={s.stripval}>{`${String(data.mes).padStart(2, "0")}/${data.ano}`}</Text>
          </View>
        </View>
        <Text style={s.sectionTitle}>COMO O VALOR FOI CALCULADO</Text>
        <View style={[s.statsWrap, { marginBottom: 8 }]}>
          {linhas.map(([rotulo, valor]) => (
            <View key={rotulo} style={[s.stat, s.statRow]}>
              <Text style={{ fontSize: 9, color: C.ink2 }}>{rotulo}</Text>
              <Text style={s.statVal}>{valor}</Text>
            </View>
          ))}
        </View>
        <Text style={s.sectionTitle}>PAGAMENTO</Text>
        <PagamentoPix b={data.boleto} />
      </Page>
    </Document>
  );
}

function bandeiraColor(b: string): string {
  const n = b.toLowerCase();
  if (n.includes("vermelha")) return "#DC2626";
  if (n.includes("amarela")) return "#F59E0B";
  return C.teal500;
}
