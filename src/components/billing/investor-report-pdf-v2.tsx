/**
 * Relatório do investidor — layout v2 (09/12/2026).
 *
 * Mesmo "esqueleto" do demonstrativo do cliente (`demonstrativo-fatura-pdf`):
 * faixa colorida, timbre da associação, tarja com o valor, 4 cartões, energia
 * + gráfico de 12 meses e, embaixo, o extrato que comprova o número.
 *
 * Decisões do Paulo (09/12/2026): sem capa; tarja só com EMISSÃO (sem
 * "pagamento até"); marca da associação; acumulado = soma do "a receber" dos
 * relatórios publicados; gráfico em kWh; relatórios já publicados continuam
 * no layout antigo (o dispatcher em `investor-report-pdf.tsx` decide).
 *
 * ⚠️ Helvetica do PDF não desenha `≥ − ⚠ →`: usar "-" ASCII nos sinais.
 * Os NÚMEROS são os do snapshot — este arquivo não recalcula nada.
 */
import React from "react";
import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
  Svg,
  Rect,
  Line,
  Text as SvgText,
} from "@react-pdf/renderer";
import type { InvestorReportData } from "./investor-report-pdf";
import { logoEmpresaDataUri, LOGO_EMPRESA_RATIO } from "@/lib/logo-empresa";
import { nomeRemetente } from "@/lib/identidade-remetente";
import { formatCodigoUc } from "@/lib/uc-codigo";
import { formatCpfCnpjComRotulo } from "@/lib/documento";

// Paleta do demonstrativo do cliente (handoff Brasil Solar)
const C = {
  teal800: "#1B5E54",
  teal500: "#3BAE99",
  teal100: "#D7ECE8",
  teal50: "#ECF6F3",
  peach: "#FCE5D5",
  peachInk: "#7A3A14",
  peachLabel: "#A85427",
  orange: "#EA6E2C",
  red: "#B91C1C",
  alertBg: "#FEF6D7",
  alertBorder: "#F0D97A",
  alertInk: "#6B4F0B",
  alertInkStrong: "#5A3F00",
  ink: "#111827",
  ink2: "#374151",
  muted: "#6B7280",
  line: "#E5E7EB",
  gray50: "#F3F4F6",
  white: "#FFFFFF",
};

const PAD_H = 34;
const PAD_T = 24;

const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

const brl = (v: number | null | undefined): string =>
  v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2 });
const kwh = (v: number | null | undefined): string =>
  v == null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} kWh`;
// Tarifa de contrato pode ter 5 casas (0,43215): mostra o que existe, mínimo 2.
const tarifa = (v: number | null | undefined): string =>
  v == null
    ? "—"
    : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 5 });
const menos = (v: number): string => (v > 0.009 ? `- ${brl(v)}` : brl(0));

const s = StyleSheet.create({
  page: {
    paddingTop: PAD_T,
    paddingHorizontal: PAD_H,
    paddingBottom: 22,
    fontSize: 8,
    color: C.ink,
    fontFamily: "Helvetica",
    backgroundColor: C.white,
  },
  stripe: { flexDirection: "row", height: 24, marginLeft: -PAD_H, marginRight: -PAD_H, marginTop: -PAD_T, marginBottom: 10 },
  topbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    marginBottom: 8,
  },
  nome: { fontSize: 10, fontFamily: "Helvetica-Bold", textTransform: "uppercase" },
  sub: { fontSize: 7.5, color: C.muted, marginTop: 1 },
  brandLogo: { width: 67, height: 67 / LOGO_EMPRESA_RATIO },
  brandNome: { fontSize: 9, fontFamily: "Helvetica-Bold", color: C.teal800 },

  hero: {
    backgroundColor: C.teal800,
    borderRadius: 6,
    padding: 12,
    marginBottom: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  heroLbl: { color: "rgba(255,255,255,0.78)", fontSize: 7, letterSpacing: 1, fontFamily: "Helvetica-Bold" },
  heroVal: { color: C.white, fontSize: 22, fontFamily: "Helvetica-Bold", marginTop: 3 },

  strip: { flexDirection: "row", backgroundColor: C.gray50, borderRadius: 5, padding: 8, marginBottom: 10 },
  cell: { flex: 1, paddingHorizontal: 8 },
  cellB: { borderLeftWidth: 1, borderLeftColor: "#CBD5E1" },
  cellLbl: { fontSize: 6.5, color: C.muted, fontFamily: "Helvetica-Bold", marginBottom: 2, letterSpacing: 0.8 },
  cellVal: { fontSize: 8.5, fontFamily: "Helvetica-Bold" },

  secT: {
    fontSize: 7.5,
    fontFamily: "Helvetica-Bold",
    color: C.muted,
    letterSpacing: 1,
    marginTop: 4,
    marginBottom: 5,
    paddingBottom: 2,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },

  cards: { flexDirection: "row", gap: 6, marginBottom: 6 },
  card: { flex: 1, borderRadius: 6, padding: 8, minHeight: 55, justifyContent: "space-between" },
  cardLbl: { fontSize: 6, fontFamily: "Helvetica-Bold", letterSpacing: 0.3, lineHeight: 1.15 },
  cardVal: { fontSize: 13, fontFamily: "Helvetica-Bold", marginTop: 4, textAlign: "right" },
  cardSub: { fontSize: 6.5, marginTop: 2, opacity: 0.85, textAlign: "right" },

  split: { flexDirection: "row", gap: 10, marginTop: 6, marginBottom: 8 },
  stat: { borderWidth: 1, borderColor: C.line, borderRadius: 5, padding: 7, marginBottom: 5 },
  statLbl: { fontSize: 6.5, color: C.muted, fontFamily: "Helvetica-Bold", letterSpacing: 0.5, marginBottom: 3 },
  statRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  statVal: { fontSize: 11, fontFamily: "Helvetica-Bold" },
  statSub: { fontSize: 6.5, color: C.muted },

  chartCard: { borderWidth: 1, borderColor: C.line, borderRadius: 6, padding: 8, flex: 1 },
  chartHd: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 },
  chartTtl: { fontSize: 8, fontFamily: "Helvetica-Bold" },
  legend: { flexDirection: "row", alignItems: "center" },
  legendSw: { width: 7, height: 7, borderRadius: 1, marginRight: 3 },
  legendTxt: { fontSize: 7, color: C.ink2 },
  chartVazio: { fontSize: 7.5, color: C.muted, textAlign: "center", paddingVertical: 40 },

  ext: { borderWidth: 1, borderColor: C.teal500, backgroundColor: C.teal50, borderRadius: 6, padding: 8 },
  extRow: { flexDirection: "row", paddingVertical: 2.5, borderBottomWidth: 0.5, borderBottomColor: C.line },
  extSubRow: { flexDirection: "row", paddingVertical: 1.5, paddingLeft: 12 },
  extDesc: { flex: 3 },
  extCalc: { flex: 1.5, textAlign: "right", color: C.muted },
  extVal: { flex: 1, textAlign: "right", fontFamily: "Helvetica-Bold" },
  extTot: { flexDirection: "row", paddingTop: 5, marginTop: 3, borderTopWidth: 1, borderTopColor: C.teal800 },
  extTotTxt: { fontFamily: "Helvetica-Bold", color: C.teal800, fontSize: 9 },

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
  alertRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 2 },
  nota: { marginTop: 6, fontSize: 7, color: C.muted },
  obs: { marginTop: 6, padding: 6, borderWidth: 1, borderColor: C.line, borderRadius: 4, fontSize: 7.5, color: C.ink2 },
});

type Historico = NonNullable<InvestorReportData["historico12Meses"]>;

function Chart({ hist }: { hist: Historico }) {
  const W = 320;
  const H = 190;
  const padL = 34;
  const padR = 6;
  const padT = 6;
  const padB = 16;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const max = Math.max(1, ...hist.map((h) => Math.max(h.injetado ?? 0, h.compensado ?? 0)));
  // Escala "redonda" para as guias: passo de 500, 1.000, 2.000, 5.000...
  const passos = [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000];
  const passo = passos.find((p) => p * 4 >= max) ?? Math.ceil(max / 4);
  const top = passo * 4;
  const n = hist.length;
  const slot = innerW / n;
  const bw = slot * 0.32;
  const y = (v: number) => padT + innerH - (v / top) * innerH;
  const rotulo = (v: number) =>
    v >= 1000 ? `${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : String(v);

  return (
    <Svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H * 0.78}>
      {[0, 1, 2, 3, 4].map((i) => (
        <React.Fragment key={i}>
          <Line x1={padL} x2={W - padR} y1={y(passo * i)} y2={y(passo * i)} stroke={C.line} strokeWidth={0.5} />
          <SvgText x={padL - 3} y={y(passo * i) + 3} textAnchor="end" style={{ fontSize: 7, fill: C.muted }}>
            {rotulo(passo * i)}
          </SvgText>
        </React.Fragment>
      ))}
      {hist.map((h, i) => {
        const x0 = padL + i * slot + slot * 0.18;
        const last = i === n - 1;
        const inj = Math.max(0, h.injetado ?? 0);
        const comp = Math.max(0, h.compensado ?? 0);
        return (
          <React.Fragment key={i}>
            {inj > 0 && <Rect x={x0} y={y(inj)} width={bw} height={padT + innerH - y(inj)} fill={C.teal500} />}
            {comp > 0 && <Rect x={x0 + bw} y={y(comp)} width={bw} height={padT + innerH - y(comp)} fill={C.orange} />}
            <SvgText
              x={x0 + bw}
              y={H - 4}
              textAnchor="middle"
              style={{ fontSize: 7, fill: last ? C.ink : C.muted, fontFamily: last ? "Helvetica-Bold" : "Helvetica" }}
            >
              {`${MES_CURTO[h.mes - 1]}/${String(h.ano).slice(-2)}`}
            </SvgText>
          </React.Fragment>
        );
      })}
    </Svg>
  );
}

export function InvestorReportPDFv2({ data }: { data: InvestorReportData }) {
  const logo = logoEmpresaDataUri();
  const hist = data.historico12Meses ?? [];

  const conta = data.valorContaUcUsina ?? 0;
  const gestao = data.gestaoFixaMensal ?? 0;
  const ajustes = data.valorAjustesGerais ?? 0;
  const descontos = conta + gestao + ajustes;
  // Mesma conta da rota: bruto - conta - gestão - abatimentos. Negativo vira
  // saldo devedor (valorSaldoCarregadoProximo) e o "a receber" fica em zero.
  const resultadoMes = data.valorBruto - descontos;
  const negativo = resultadoMes < -0.009;

  const ucs = data.ucsCompensacao ?? [];
  const nUcs = ucs.length;
  const injetado12 = hist.reduce((acc, h) => acc + (h.injetado ?? 0), 0);
  const compensado12 = hist.reduce((acc, h) => acc + (h.compensado ?? 0), 0);

  const devedorRestante = Math.max(data.debitoPanel?.restante ?? 0, 0) + (data.valorSaldoCarregadoProximo ?? 0);
  const temRepresado = data.kwhRepresadoCompensacao > 0 || data.kwhRepresadoInadimplencia > 0;
  const faturasMultiplas = data.faturasUsinaDescontadas.length > 1;
  const pctLiquido = data.valorBruto > 0.009 ? Math.round((data.valorReceber / data.valorBruto) * 100) : null;

  return (
    <Document title={`Relatório do investidor - ${data.plantName} - ${data.mesLabel}`}>
      <Page size="A4" style={s.page}>
        <View style={s.stripe}>
          <View style={{ flex: 0.4, backgroundColor: C.teal800 }} />
          <View style={{ flex: 0.3, backgroundColor: C.teal500 }} />
          <View style={{ flex: 0.3, backgroundColor: C.orange }} />
        </View>

        {/* CABEÇALHO — investidor à esquerda, marca da associação à direita */}
        <View style={s.topbar}>
          <View style={{ flex: 1 }}>
            <Text style={s.nome}>{data.investorName}</Text>
            {data.investorDoc ? <Text style={s.sub}>{formatCpfCnpjComRotulo(data.investorDoc)}</Text> : null}
            <Text style={s.sub}>
              Usina {data.plantName}
              {data.numeroUsina ? ` · Nº ${data.numeroUsina}` : ""}
            </Text>
            <Text style={s.sub}>
              Relatório de remuneração da usina{data.reportNumero ? ` · Nº ${data.reportNumero}` : ""}
            </Text>
          </View>
          {logo ? (
            // eslint-disable-next-line jsx-a11y/alt-text -- Image do @react-pdf/renderer não aceita `alt`
            <Image src={logo} style={s.brandLogo} />
          ) : (
            <Text style={s.brandNome}>{nomeRemetente()}</Text>
          )}
        </View>

        {/* TARJA — só emissão + valor (decisão 09/12/2026: sem "pagamento até") */}
        <View style={s.hero}>
          <View>
            <Text style={s.heroLbl}>EMISSÃO</Text>
            <Text style={s.heroVal}>{data.emissao}</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.heroLbl}>A RECEBER · REMUNERAÇÃO DO MÊS</Text>
            <Text style={s.heroVal}>{brl(data.valorReceber)}</Text>
          </View>
        </View>

        <View style={s.strip}>
          <View style={s.cell}>
            <Text style={s.cellLbl}>USINA Nº</Text>
            <Text style={s.cellVal}>{data.numeroUsina ?? "—"}</Text>
          </View>
          <View style={[s.cell, s.cellB]}>
            <Text style={s.cellLbl}>MÊS DE REFERÊNCIA</Text>
            <Text style={s.cellVal}>{data.mesLabel}</Text>
          </View>
          <View style={[s.cell, s.cellB]}>
            <Text style={s.cellLbl}>VALOR DO kWh (CONTRATO)</Text>
            <Text style={s.cellVal}>{tarifa(data.valorKwhContrato)}</Text>
          </View>
          <View style={[s.cell, s.cellB]}>
            <Text style={s.cellLbl}>UCs COMPENSADAS</Text>
            <Text style={s.cellVal}>{data.ucsCompensacao ? `${nUcs} ${nUcs === 1 ? "unidade" : "unidades"}` : "—"}</Text>
          </View>
        </View>

        {/* RESUMO DO MÊS */}
        <Text style={s.secT}>RESUMO DO MÊS</Text>
        <View style={s.cards}>
          <View style={[s.card, { backgroundColor: C.peach }]}>
            <Text style={[s.cardLbl, { color: C.peachLabel }]}>VALOR BRUTO DO MÊS</Text>
            <View>
              <Text style={[s.cardVal, { color: C.peachInk }]}>{brl(data.valorBruto)}</Text>
              <Text style={[s.cardSub, { color: C.peachInk }]}>
                {kwh(data.kwhCompensado)} × {tarifa(data.valorKwhContrato)}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal800 }]}>
            <Text style={[s.cardLbl, { color: "rgba(255,255,255,0.78)" }]}>DESCONTOS DO MÊS</Text>
            <View>
              <Text style={[s.cardVal, { color: C.white }]}>{brl(descontos)}</Text>
              <Text style={[s.cardSub, { color: C.white }]}>
                {ajustes > 0.009 ? "conta da usina, gestão e débitos" : "conta da usina + gestão"}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal100 }]}>
            <Text style={[s.cardLbl, { color: C.teal800 }]}>REMUNERAÇÃO LÍQUIDA</Text>
            <View>
              <Text style={[s.cardVal, { color: C.teal800 }]}>{brl(data.valorReceber)}</Text>
              <Text style={[s.cardSub, { color: C.teal800 }]}>
                {pctLiquido != null ? `${pctLiquido}% do bruto` : "sem compensação no mês"}
              </Text>
            </View>
          </View>
          <View style={[s.card, { backgroundColor: C.teal800 }]}>
            <Text style={[s.cardLbl, { color: "rgba(255,255,255,0.78)" }]}>TOTAL RECEBIDO ACUMULADO</Text>
            <View>
              <Text style={[s.cardVal, { color: C.white }]}>{brl(data.recebidoAcumulado ?? null)}</Text>
              <Text style={[s.cardSub, { color: C.white }]}>
                {data.recebidoDesde
                  ? `desde ${data.recebidoDesde} (${data.mesesComRecebimento} ${data.mesesComRecebimento === 1 ? "mês" : "meses"})`
                  : "relatórios publicados"}
              </Text>
            </View>
          </View>
        </View>

        {/* ENERGIA + GRÁFICO */}
        <View style={s.split}>
          <View style={{ flex: 1 }}>
            <Text style={s.secT}>ENERGIA · VALORES DO MÊS</Text>
            <View style={s.stat}>
              <Text style={s.statLbl}>ENERGIA INJETADA PELA USINA</Text>
              <View style={s.statRow}>
                <Text style={s.statVal}>{kwh(data.kwhInjetado)}</Text>
                <Text style={s.statSub}>disponível para o rateio</Text>
              </View>
            </View>
            <View style={s.stat}>
              <Text style={s.statLbl}>CRÉDITO COMPENSADO NAS UCs</Text>
              <View style={s.statRow}>
                <Text style={[s.statVal, { color: C.teal800 }]}>{kwh(data.kwhCompensado)}</Text>
                <Text style={s.statSub}>é o que gera a remuneração</Text>
              </View>
            </View>
            <View style={s.stat}>
              <Text style={s.statLbl}>SALDO DE CRÉDITO ACUMULADO</Text>
              <View style={s.statRow}>
                <Text style={s.statVal}>{kwh(data.saldoCreditoFinal)}</Text>
                <Text style={s.statSub}>era {kwh(data.saldoCreditoAnterior)}</Text>
              </View>
            </View>
            <View style={s.stat}>
              <Text style={s.statLbl}>ENERGIA INJETADA ({hist.length || 12} MESES)</Text>
              <View style={s.statRow}>
                <Text style={s.statVal}>{hist.length ? kwh(injetado12) : "—"}</Text>
                <Text style={s.statSub}>{hist.length ? `${kwh(compensado12)} compensados` : ""}</Text>
              </View>
            </View>
          </View>
          <View style={{ flex: 1.15 }}>
            <Text style={s.secT}>HISTÓRICO · ÚLTIMOS 12 MESES</Text>
            <View style={s.chartCard}>
              <View style={s.chartHd}>
                <Text style={s.chartTtl}>Injetado × Compensado (kWh)</Text>
                <View style={s.legend}>
                  <View style={[s.legendSw, { backgroundColor: C.teal500 }]} />
                  <Text style={s.legendTxt}>Injetado</Text>
                  <View style={[s.legendSw, { backgroundColor: C.orange, marginLeft: 6 }]} />
                  <Text style={s.legendTxt}>Compensado</Text>
                </View>
              </View>
              {hist.length ? <Chart hist={hist} /> : <Text style={s.chartVazio}>Histórico ainda não disponível.</Text>}
            </View>
          </View>
        </View>

        {/* EXTRATO — o lugar do "Pagamentos do período" do cliente */}
        <Text style={s.secT}>EXTRATO DO MÊS · DE ONDE VEM O VALOR</Text>
        <View style={s.ext}>
          {ucs.length > 0 ? (
            ucs.map((u, i) => (
              <View key={i} style={s.extRow} wrap={false}>
                <Text style={s.extDesc}>
                  (+) UC {formatCodigoUc(u.codigoUc) ?? "—"}
                  {u.nome ? ` · ${u.nome.replace(/\s+/g, " ").trim()}` : ""}
                </Text>
                <Text style={s.extCalc}>
                  {kwh(u.kwh)} × {tarifa(u.valorKwh ?? data.valorKwhContrato)}
                </Text>
                <Text style={s.extVal}>{brl(u.valor)}</Text>
              </View>
            ))
          ) : (
            <View style={s.extRow}>
              <Text style={s.extDesc}>(+) Crédito compensado nas UCs do rateio</Text>
              <Text style={s.extCalc}>
                {kwh(data.kwhCompensado)} × {tarifa(data.valorKwhContrato)}
              </Text>
              <Text style={s.extVal}>{brl(data.valorBruto)}</Text>
            </View>
          )}

          <View style={s.extRow} wrap={false}>
            <Text style={s.extDesc}>
              (-) Conta de energia da usina
              {faturasMultiplas ? " (1º relatório: faturas do período sem rateio)" : ""}
            </Text>
            <Text style={s.extCalc} />
            <Text style={[s.extVal, conta > 0.009 ? { color: C.red } : {}]}>{menos(conta)}</Text>
          </View>
          {faturasMultiplas &&
            data.faturasUsinaDescontadas.map((f, i) => (
              <View key={i} style={s.extSubRow} wrap={false}>
                <Text style={[s.extDesc, { color: C.muted }]}>
                  fatura {MES_CURTO[f.mes - 1]}/{String(f.ano).slice(-2)}
                </Text>
                <Text style={[s.extCalc]}>{brl(f.valor)}</Text>
                <Text style={s.extVal} />
              </View>
            ))}

          <View style={s.extRow} wrap={false}>
            <Text style={s.extDesc}>(-) Gestão de energia</Text>
            <Text style={s.extCalc} />
            <Text style={[s.extVal, gestao > 0.009 ? { color: C.red } : {}]}>{menos(gestao)}</Text>
          </View>

          {ajustes > 0.009 && (
            <View style={s.extRow} wrap={false}>
              <Text style={s.extDesc}>(-) Abatimento de débitos anteriores</Text>
              <Text style={s.extCalc} />
              <Text style={[s.extVal, { color: C.red }]}>{menos(ajustes)}</Text>
            </View>
          )}

          <View style={s.extTot} wrap={false}>
            <Text style={[s.extTotTxt, { flex: 4.5 }]}>
              {negativo ? "= RESULTADO DO MÊS (NEGATIVO)" : "= A RECEBER NO MÊS"}
            </Text>
            <Text style={[s.extTotTxt, { flex: 1, textAlign: "right" }, negativo ? { color: C.red } : {}]}>
              {negativo ? `- ${brl(-resultadoMes)}` : brl(data.valorReceber)}
            </Text>
          </View>
        </View>

        {/* SALDO DEVEDOR — o que segue para os próximos meses */}
        {devedorRestante > 0.009 && (
          <View style={s.alert} wrap={false}>
            <Text>
              <Text style={s.alertStrong}>Saldo devedor de {brl(devedorRestante)} segue para os próximos meses.</Text>{" "}
              Ele será abatido automaticamente nas próximas remunerações, sempre limitado ao valor bruto de cada mês.
            </Text>
            {data.debitoPanel?.itens.map((it, i) => (
              <View key={i} style={s.alertRow}>
                <Text>{it.label}</Text>
                <Text style={s.alertStrong}>{brl(it.valor)}</Text>
              </View>
            ))}
          </View>
        )}

        {/* SALDO REPRESADO — o "aviso amarelo" do investidor */}
        {temRepresado ? (
          <View style={s.alert} wrap={false}>
            <Text>
              <Text style={s.alertStrong}>Saldo represado.</Text> Valores deste período que ainda não estão
              disponíveis. Entram nos próximos relatórios conforme se resolvem.
            </Text>
            {data.kwhRepresadoCompensacao > 0 && (
              <View style={s.alertRow}>
                <Text>Aguardando compensação na fatura do cliente · {kwh(data.kwhRepresadoCompensacao)}</Text>
                <Text style={s.alertStrong}>{brl(data.valorRepresadoCompensacao)}</Text>
              </View>
            )}
            {data.kwhRepresadoInadimplencia > 0 && (
              <View style={s.alertRow}>
                <Text>Aguardando pagamento do cliente · {kwh(data.kwhRepresadoInadimplencia)}</Text>
                <Text style={s.alertStrong}>{brl(data.valorRepresadoInadimplencia)}</Text>
              </View>
            )}
            {data.ucsRepresadasInadimplencia.map((uc, i) => (
              <Text key={i} style={{ marginTop: 1, paddingLeft: 8 }}>
                • UC {formatCodigoUc(uc.codigoUc) ?? "—"}
                {uc.nome ? ` (${uc.nome})` : ""} · {kwh(uc.kwh)} · {brl(uc.valor)}
              </Text>
            ))}
          </View>
        ) : (
          <Text style={s.nota}>
            Saldo represado: nenhum neste mês. Quando houver UC com fatura em aberto ou crédito ainda não compensado,
            o valor aparece aqui.
          </Text>
        )}

        {data.observacoes ? (
          <View style={s.obs} wrap={false}>
            <Text>
              <Text style={{ fontFamily: "Helvetica-Bold" }}>Observações: </Text>
              {data.observacoes}
            </Text>
          </View>
        ) : null}
      </Page>
    </Document>
  );
}
