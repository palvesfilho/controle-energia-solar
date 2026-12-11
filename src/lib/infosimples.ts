/**
 * Cliente da API Infosimples para consulta de faturas CPFL/RGE Sul
 *
 * Servicos utilizados:
 * - contas/cpfl/download-ocr: Download da fatura + leitura OCR dos dados
 * - contas/cpfl/download: Apenas download da fatura PDF
 *
 * A RGE Sul faz parte do grupo CPFL, entao usa o mesmo endpoint.
 * A API retorna dados da fatura mais recente da instalacao,
 * incluindo consumo, valores, creditos GD e codigo de barras.
 */

import { EMPTY_GRUPO_A_BILL_FIELDS } from "./fatura-pdf-parser-grupo-a";
import { parseDateOnlyBR, parseDateOnlyISO } from "./date-only";
import { postoDoRotulo, saldoPostosDoTexto, somarConsumoPostos } from "./postos-tarifarios";

const INFOSIMPLES_BASE_URL = "https://api.infosimples.com/api/v2/consultas/contas/cpfl/download-ocr";

export interface InfosimplesBillResponse {
  code: number;
  code_message: string;
  header: Record<string, unknown>;
  data: InfosimplesBillData[];
  errors: string[];
  site_receipts: string[];
}

/**
 * Resposta do endpoint download-ocr:
 * - Campos do download (conta_paga, instalacao, mes, nome, valor, vencimento)
 * - Campos do OCR dentro do array "ocr" (cliente, codigo_barras, energia, leituras, tributos, etc.)
 *
 * IMPORTANTE: ocr vem como ARRAY (múltiplas páginas/faturas OCR'd), não objeto.
 */
export interface InfosimplesOcrConsumoItem {
  descricao?: string;
  unidade?: string;
  quantidade_faturada?: string;
  tarifa_aneel?: string;
  tarifa_com_tributos?: string;
  valor_total?: string;
  base_icms?: string;
  aliquota_icms?: string;
  icms?: string;
  pis?: string;
  cofins?: string;
  [key: string]: unknown;
}

export interface InfosimplesOcrItem {
  cliente?: Record<string, unknown>;
  leituras?: {
    leitura_anterior_data?: string;
    leitura_atual_data?: string;
    proxima_leitura_data?: string;
    dias_leitura?: string;
  };
  mes?: number;
  ano?: number;
  valor_total?: string;
  normalizado_valor_total?: number | string;
  vencimento?: string;
  aviso?: string;
  energia?: {
    consumo?: InfosimplesOcrConsumoItem[];
    outros_debitos?: Array<{ descricao?: string; valor_total?: string | null }>;
    historico_consumo?: Array<{ mes_ano?: string; kwh?: string; dias?: string }>;
    medidor?: Array<{
      numero_medidor?: string;
      leitura_anterior?: string;
      leitura_atual?: string;
      consumo_kwh?: string;
      constante_medidor?: string;
      grandeza?: string;
      postos_horarios?: string; // "ponta" | "intermediário" | "fora ponta" | "único"
    }>;
  };
  tributos?: Array<{
    tributo?: string;
    base_calculo?: string;
    aliquota?: string;
    valor_total?: string;
  }>;
  codigo_barras?: string;
  ref_mes?: string;
  ref_ano?: string;
  nota_fiscal?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface InfosimplesBillData {
  // Campos do download
  conta_paga: boolean | string;
  instalacao: string;
  mes: string;               // "01/04/2026"
  nome: string;
  valor: string;             // "R$ 125,50"
  normalizado_valor: number | string;
  vencimento: string;        // "15/03/2026"
  normalizado_vencimento: string; // "2026-03-15"

  // OCR vem como array
  ocr?: InfosimplesOcrItem[];

  pdf_url?: string;
  site_receipt?: string;
  site_receipts?: string[];

  [key: string]: unknown;
}

export interface InfosimplesRequest {
  email: string;
  senha: string;
  instalacao: string;
  /**
   * CPF ou CNPJ do titular da instalação (com ou sem pontuação). Só é enviado
   * quando o portal pede para escolher o perfil — ver `consultarFatura`.
   */
  documentoTitular?: string | null;
  /**
   * `erroSync` da última tentativa desta credencial. Se o portal já pediu o
   * perfil antes, o documento vai logo na PRIMEIRA entrada — ver
   * `consultarFatura`.
   */
  ultimoErro?: string | null;
  /**
   * `CpflCredential.documentoAcesso`: documento do perfil que funcionou da
   * última vez. Se existir, a consulta já sai com ele (uma consulta só).
   */
  documentoAcesso?: string | null;
  /**
   * Chamado quando o documento de acesso muda: o que funcionou (gravar) ou
   * null (o gravado não serve mais / não é preciso). Quem chama grava na
   * credencial.
   */
  onDocumentoAcesso?: (documento: string | null) => unknown;
}

/**
 * O portal recusa com 609 ("tentativas excedidas") a segunda entrada feita
 * logo depois da primeira (UNINGÁ, 26/11/2026: duas vezes seguidas). Então,
 * quando a credencial já levou o pedido de perfil, não adianta entrar sem
 * documento de novo: entra direto com ele, num login só.
 */
function portalJaPediuPerfil(ultimoErro: string | null | undefined): boolean {
  return /selecionar o perfil|instala[çc][ãa]o .* n[ãa]o foi encontrada|consulta (repetida|feita direto) com o (CPF|CNPJ)/i.test(ultimoErro ?? "");
}

/**
 * Desde nov/2026 o portal da CPFL/RGE pede "Informe o CPF ou CNPJ do titular
 * para selecionar o perfil" quando o MESMO login enxerga vários titulares
 * (ex.: o login do financeiro da Dommo, que administra UCs de vários donos).
 */
function pedeSelecaoDePerfil(error: InfosimplesApiError): boolean {
  const msgs = (error.errors ?? []).map(String);
  if (error.code === 608 && msgs.some((e) => /selecionar o perfil/i.test(e))) return true;
  // Desde dez/2026 o portal não pede mais o perfil: sem documento o login cai
  // num perfil padrão e responde 612 "A instalação 'X' não foi encontrada"
  // (CLÍNICA RAD. CARIDADE, 11/12/2026: com o CNPJ dela a mesma consulta baixa).
  return error.code === 612 && msgs.some((e) => /instala[çc][ãa]o .* n[ãa]o foi encontrada/i.test(e));
}

export class InfosimplesApiError extends Error {
  constructor(
    message: string,
    public code: number,
    public errors: string[],
    /**
     * `header.billable` da resposta: false = a consulta falhou ANTES de ser
     * cobrada (erro do lado da Infosimples ao raspar o portal). Serve pra
     * separar "queimou crédito" de "falhou de graça" ao diagnosticar em lote.
     */
    public billable?: boolean,
  ) {
    super(message);
    this.name = "InfosimplesApiError";
  }
}

/**
 * Texto do erro para a tela e para `erroSync`. A frase do código é genérica
 * ("A consulta não foi validada...") e quem explica o motivo é `errors`
 * ("Não há suporte para seleção de faixa de tensão..."), então vão os dois.
 */
export function descreverErroInfosimples(error: InfosimplesApiError): string {
  const base = `${error.message} (code: ${error.code})`;
  const motivos = (error.errors ?? [])
    .map((e) => String(e ?? "").trim())
    // HTTP_500 e MISSING_TOKEN são marcas nossas, não explicação da Infosimples.
    .filter((e) => e && e !== error.message && !/^(HTTP_\d+|MISSING_TOKEN)$/.test(e));
  return motivos.length ? `${base} — ${[...new Set(motivos)].join(" ")}` : base;
}

/**
 * Consulta as faturas. Primeiro SEM documento (é como todas as credenciais
 * funcionaram até out/2026); se o portal pedir para selecionar o perfil,
 * repete com `cpf` ou `cnpj` do titular. Não manda o documento de saída
 * porque o cadastro tem documento errado em parte das usinas (CNPJ da
 * gestora) e isso poderia derrubar logins que hoje funcionam.
 */
export async function consultarFatura(
  params: InfosimplesRequest
): Promise<InfosimplesBillData[]> {
  const docCadastro = String(params.documentoTitular ?? "").replace(/\D/g, "");
  const docAcesso = String(params.documentoAcesso ?? "").replace(/\D/g, "");
  const docValido = (d: string) => d.length === 11 || d.length === 14;
  const lembrar = async (doc: string | null) => {
    if ((doc ?? "") === docAcesso || !params.onDocumentoAcesso) return;
    try {
      await params.onDocumentoAcesso(doc);
    } catch (e) {
      console.error("[infosimples] falha ao gravar documento de acesso:", e);
    }
  };

  if (docValido(docAcesso)) {
    try {
      return await requisitarFatura(params, docAcesso);
    } catch (error) {
      if (error instanceof InfosimplesApiError) {
        // 612 = o documento gravado não abre mais esta instalação: esquece,
        // e a próxima tentativa volta ao caminho normal.
        if (error.code === 612) await lembrar(null);
        error.errors = [
          ...(error.errors ?? []),
          `(consulta com o documento de acesso gravado ${docAcesso.slice(0, 3)}…)`,
        ];
      }
      throw error;
    }
  }

  if (portalJaPediuPerfil(params.ultimoErro) && docValido(docCadastro)) {
    try {
      const r = await requisitarFatura(params, docCadastro);
      await lembrar(docCadastro);
      return r;
    } catch (error) {
      if (error instanceof InfosimplesApiError) {
        error.errors = [
          ...(error.errors ?? []),
          `(consulta feita direto com o ${docCadastro.length === 11 ? "CPF" : "CNPJ"} do titular ${docCadastro.slice(0, 3)}…)`,
        ];
      }
      throw error;
    }
  }
  try {
    const r = await requisitarFatura(params, null);
    await lembrar(null);
    return r;
  } catch (error) {
    if (!(error instanceof InfosimplesApiError) || !pedeSelecaoDePerfil(error)) throw error;
    const doc = String(params.documentoTitular ?? "").replace(/\D/g, "");
    if (doc.length !== 11 && doc.length !== 14) {
      error.errors = [
        ...(error.errors ?? []),
        doc
          ? `O CPF/CNPJ do titular cadastrado (${doc.length} dígitos) é inválido — corrija no cadastro para o sistema escolher o perfil.`
          : "Cadastre o CPF/CNPJ do titular nesta UC/usina para o sistema escolher o perfil.",
      ];
      throw error;
    }
    try {
      const r = await requisitarFatura(params, doc);
      await lembrar(doc);
      return r;
    } catch (retryError) {
      if (retryError instanceof InfosimplesApiError) {
        retryError.errors = [
          ...(retryError.errors ?? []),
          `(consulta repetida com o ${doc.length === 11 ? "CPF" : "CNPJ"} do titular ${doc.slice(0, 3)}…)`,
        ];
      }
      throw retryError;
    }
  }
}

async function requisitarFatura(
  params: InfosimplesRequest,
  documento: string | null,
): Promise<InfosimplesBillData[]> {
  const token = process.env.INFOSIMPLES_API_TOKEN;
  if (!token) {
    throw new InfosimplesApiError(
      "Token da API Infosimples nao configurado. Configure INFOSIMPLES_API_TOKEN no .env",
      0,
      ["MISSING_TOKEN"]
    );
  }

  const body = new URLSearchParams({
    token,
    email: params.email,
    senha: params.senha,
    instalacao: params.instalacao,
    timeout: "300",
  });
  if (documento) body.set(documento.length === 11 ? "cpf" : "cnpj", documento);

  const response = await fetch(INFOSIMPLES_BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new InfosimplesApiError(
      `Erro HTTP ${response.status} na API Infosimples`,
      response.status,
      [`HTTP_${response.status}`]
    );
  }

  const result: InfosimplesBillResponse = await response.json();

  // Codigos da Infosimples: 200 = sucesso, outros = erro
  if (result.code !== 200) {
    const billable =
      typeof result.header?.billable === "boolean"
        ? (result.header.billable as boolean)
        : undefined;
    throw new InfosimplesApiError(
      result.code_message || "Erro na consulta Infosimples",
      result.code,
      result.errors || [],
      billable,
    );
  }

  // A API coloca site_receipts (URLs dos PDFs) no nível raiz da resposta,
  // não dentro de cada item de data. Aqui propagamos para cada fatura:
  // pareando por índice quando possível, caindo no primeiro receipt como fallback.
  const receipts = result.site_receipts ?? [];
  return result.data.map((d, i) => ({
    ...d,
    site_receipts: d.site_receipts ?? (receipts[i] ? [receipts[i]] : receipts.length > 0 ? [receipts[0]] : undefined),
  }));
}

/**
 * Converte dados da API Infosimples para o formato do banco de dados (ConsumerBill).
 *
 * Estrutura real da resposta CPFL/RGE:
 * - `ocr` é um ARRAY; geralmente só item [0] interessa.
 * - `ocr[0].energia.consumo` é um ARRAY de itens (Consumo TUSD/TE, Energ Atv Inj, bandeiras, etc).
 * - `ocr[0].energia.medidor[0].consumo_kwh` traz o consumo agregado do mês.
 * - `ocr[0].aviso` é um texto livre onde aparece "Saldo em Energia da Instalação: ... kWh".
 * - `ocr[0].tributos` é um ARRAY com ICMS, PIS/PASEP, COFINS.
 */
export function parseBillData(data: InfosimplesBillData) {
  const ocr = Array.isArray(data.ocr) ? data.ocr[0] : undefined;

  // Referencia
  const refMesStr = ocr?.ref_mes ? String(ocr.ref_mes) : "";
  const refAno = ocr?.ref_ano ? parseInt(String(ocr.ref_ano)) : 0;
  const refMesNum = ocr?.mes ?? parseMesAbreviado(refMesStr);
  const anoOcr = ocr?.ano ?? refAno;
  const { mes, ano } = (refMesNum && anoOcr)
    ? { mes: refMesNum, ano: anoOcr }
    : parseReferencia(data.mes || "");

  // Valores / vencimento
  const valorTotal = parseNum(ocr?.normalizado_valor_total)
    ?? parseNum(ocr?.valor_total)
    ?? parseNum(data.normalizado_valor);
  const vencimento = parseDate(ocr?.vencimento)
    ?? parseDateISO(data.normalizado_vencimento)
    ?? parseDate(data.vencimento);

  // Energia — trabalhar com arrays
  const energia = ocr?.energia;
  const consumoItems = energia?.consumo ?? [];
  const medidores = energia?.medidor ?? [];
  // Medidor "principal" (Energia Ativa): primeiro que não for injetada.
  const medidor = medidores.find((m) => !normDesc(m?.grandeza).includes("inj")) ?? medidores[0];
  // Medidor de injeção (fatura de usina): grandeza contém "injetada".
  const medidorInj = medidores.find((m) => normDesc(m?.grandeza).includes("inj"));
  const leituras = ocr?.leituras;

  // Consumo: preferir medidor, fallback para primeiro item "Consumo"
  // Tarifa Branca: o medidor vem com UMA linha de energia ativa por posto
  // (ponta / intermediário / fora ponta) e o consumo é a SOMA. Pegar só a
  // primeira dava o de ponta (CAUZZO JÚLIO DE CASTILHOS set/26: 27 de 450 kWh).
  // O par de leituras de um posto não explica o total: fica nulo.
  // Ver lib/postos-tarifarios.ts.
  const consumoPostos = somarConsumoPostos(
    medidores.flatMap((m) => {
      const g = normDesc(m?.grandeza);
      if (!g.includes("ativa") || g.includes("inj") || g.includes("reativ")) return [];
      const posto = postoDoRotulo(m?.postos_horarios);
      const kwh = parseNum(m?.consumo_kwh);
      return posto && kwh != null ? [{ posto, consumoKwh: kwh }] : [];
    }),
  );
  const consumoKwh =
    consumoPostos
    ?? parseNum(medidor?.consumo_kwh)
    ?? parseConsumoFromItems(consumoItems);

  // Leituras
  const leituraAnterior = consumoPostos != null ? null : parseNum(medidor?.leitura_anterior);
  const leituraAtual = consumoPostos != null ? null : parseNum(medidor?.leitura_atual);
  const diasFaturamento = parseIntSafe(leituras?.dias_leitura);
  const proximaLeitura = parseDate(leituras?.proxima_leitura_data);
  // Datas do ciclo de leitura — janela real da fatura, não coincide com mês calendário.
  const dataLeituraAnterior = parseDate(leituras?.leitura_anterior_data);
  const dataLeituraAtual = parseDate(leituras?.leitura_atual_data);

  // Consumo faturado TE e TUSD (quantidade + valor do mês atual)
  const consumoDetalhado = parseConsumoDetalhado(consumoItems);

  // Custo de Disp. Energia (fatura de usina / B3 mínimo de 100 kWh)
  const custoDisp = parseCustoDisp(consumoItems);

  // Leituras de injeção do medidor (fatura de usina)
  const leituraInjetadaAnterior = parseNum(medidorInj?.leitura_anterior);
  const leituraInjetadaAtual = parseNum(medidorInj?.leitura_atual);
  const constanteMedidorInjetada = parseNum(medidorInj?.constante_medidor);
  const energiaInjetadaMedidorKwh = parseNum(medidorInj?.consumo_kwh);

  // Geração própria do cliente (linhas "Energia Ativa Injetada" SEM "oUC").
  const propria = parseInjetadaPropria(consumoItems);

  // Energia TOTAL injetada/compensada = rateio da usina (oUC) + geração própria
  // do painel do cliente. É todo o crédito que abateu o consumo. A própria segue
  // separada em energiaInjetadaPropria* (o cálculo do investidor subtrai a
  // própria pra isolar só o rateio). TE e TUSD dão a mesma qtd; em OCR corrompido
  // um lado pode vir incompleto, por isso pegamos o maior dos dois.
  const injetada = parseInjetadaOuc(consumoItems);
  const totalTusd = (injetada.tusdKwh ?? 0) + (propria.tusdKwh ?? 0);
  const totalTe = (injetada.teKwh ?? 0) + (propria.teKwh ?? 0);
  const energiaInjetada = maxLado(totalTusd || null, totalTe || null);
  const energiaCompensada = energiaInjetada;

  // Tarifas: pegar tarifa_aneel (base) e tarifa_com_tributos das linhas Consumo TE/TUSD
  const { tarifaTE, tarifaTUSD, tarifaTeComTributos, tarifaTusdComTributos } =
    parseTarifas(consumoItems);

  // Bandeira: procurar linhas de bandeira em consumo; default Verde se nenhuma aparece
  const bandeiraTarifaria = parseBandeira(consumoItems);
  const bandeiras = parseBandeiraValores(consumoItems);
  const bandeiraValor = bandeiras.bandeiraValor;
  const bandeiraAmarelaValor = bandeiras.bandeiraAmarelaValor;
  const bandeiraVermelhaValor = bandeiras.bandeiraVermelhaValor;
  const bandeiraVermelha2Valor = bandeiras.bandeiraVermelha2Valor;
  const bandeiraAmarelaCreditoValor = bandeiras.bandeiraAmarelaCreditoValor;
  const bandeiraVermelhaCreditoValor = bandeiras.bandeiraVermelhaCreditoValor;
  const bandeiraVermelha2CreditoValor = bandeiras.bandeiraVermelha2CreditoValor;

  // Aviso: saldo, participação, saldo a expirar
  const saldoCreditos = parseSaldoCreditos(ocr?.aviso);
  const saldoInstalacaoKwh = saldoCreditos;
  const saldoExpirarProxMesKwh = parseSaldoExpirar(ocr?.aviso);
  const participacaoGeracaoPct = parseParticipacaoGeracao(ocr?.aviso);

  // Tributos (array)
  const tributos = ocr?.tributos ?? [];
  const icms = parseTributo(tributos, "ICMS");
  const pis = parseTributo(tributos, "PIS");
  const cofins = parseTributo(tributos, "COFINS");

  // Outros débitos: juros, multa, atualização, IP/CIP, ajuste de saldo
  const outrosDebitos = ocr?.energia?.outros_debitos ?? [];
  const encargos = parseEncargos(outrosDebitos, consumoItems);

  // Histórico de consumo (13 meses)
  const historicoConsumo = parseHistoricoConsumo(ocr?.energia?.historico_consumo);

  return {
    mesReferencia: mes,
    anoReferencia: ano,
    instalacao: data.instalacao || null,
    valorTotal,
    vencimento,
    contaPaga: data.conta_paga === true || data.conta_paga === "true" || data.conta_paga === "sim",
    codigoBarras: ocr?.codigo_barras ?? null,
    consumoKwh,
    leituraAnterior,
    leituraAtual,
    diasFaturamento,
    proximaLeitura,
    dataLeituraAnterior,
    dataLeituraAtual,

    // Novos: consumo faturado TE/TUSD
    consumoTeKwh: consumoDetalhado.teKwh,
    consumoTeValor: consumoDetalhado.teValor,
    consumoTusdKwh: consumoDetalhado.tusdKwh,
    consumoTusdValor: consumoDetalhado.tusdValor,

    // GD
    energiaInjetada,
    energiaCompensada,
    saldoCreditos,

    // Novos: injetada oUC agregada + detalhamento por mês de origem
    injetadaOucTeKwh: injetada.teKwh,
    injetadaOucTeValor: injetada.teValor,
    injetadaOucTusdKwh: injetada.tusdKwh,
    injetadaOucTusdValor: injetada.tusdValor,
    injetadaDetalhes: injetada.detalhes.length > 0 ? JSON.stringify(injetada.detalhes) : null,

    // Geração própria do cliente (Lei 14.300)
    energiaInjetadaPropriaTeKwh: propria.teKwh,
    energiaInjetadaPropriaTeValor: propria.teValor,
    energiaInjetadaPropriaTusdKwh: propria.tusdKwh,
    energiaInjetadaPropriaTusdValor: propria.tusdValor,

    // Novos: histórico 13 meses
    historicoConsumo: historicoConsumo ? JSON.stringify(historicoConsumo) : null,

    // Novos: saldo detalhado
    saldoInstalacaoKwh,
    saldoExpirarProxMesKwh,
    participacaoGeracaoPct,

    // Novos: leitura física da injeção (usina)
    energiaInjetadaMedidorKwh,
    leituraInjetadaAnterior,
    leituraInjetadaAtual,
    constanteMedidorInjetada,

    // Novos: Custo de Disponibilidade (B3 trifásico 100 kWh)
    custoDispTusdKwh: custoDisp.tusdKwh,
    custoDispTusdValor: custoDisp.tusdValor,
    custoDispTeKwh: custoDisp.teKwh,
    custoDispTeValor: custoDisp.teValor,

    tarifaTE,
    tarifaTUSD,
    tarifaTeComTributos,
    tarifaTusdComTributos,
    bandeiraTarifaria,
    bandeiraValor,
    bandeiraAmarelaValor,
    bandeiraVermelhaValor,
    bandeiraVermelha2Valor,
    bandeiraAmarelaCreditoValor,
    bandeiraVermelhaCreditoValor,
    bandeiraVermelha2CreditoValor,
    icms,
    pis,
    cofins,

    // Novos: encargos
    jurosMora: encargos.jurosMora,
    multaAtraso: encargos.multaAtraso,
    atualizacaoMonetaria: encargos.atualizacaoMonetaria,
    iluminacaoPublicaCip: encargos.iluminacaoPublicaCip,
    ajusteSaldoCredito: encargos.ajusteSaldoCredito,
    devolPagamentoIndevido: encargos.devolPagamentoIndevido,

    pdfUrl: data.pdf_url || data.site_receipt || data.site_receipts?.[0] || null,
    fonteConsulta: "INFOSIMPLES" as const,
    rawJson: JSON.stringify(data),

    // Grupo A — placeholder até confirmarmos o formato do payload OCR Infosimples
    // pra Grupo A. Quando o primeiro payload chegar, popular com extração análoga
    // ao parseBillData (consumo, demanda, ultrapassagem, TUSD-G, reativo, saldo P/FP).
    // Veja: src/lib/fatura-pdf-parser-grupo-a.ts (referência da estrutura).
    ...EMPTY_GRUPO_A_BILL_FIELDS,
  };
}

/** Normaliza descrição para matching case/acento-insensitive. */
function normDesc(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** "ABR" → 4, "JAN" → 1. */
function parseMesAbreviado(s: string): number {
  const map: Record<string, number> = {
    jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6,
    jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12,
  };
  const key = normDesc(s).slice(0, 3);
  return map[key] ?? 0;
}

/** Soma não funciona (duplicaria TUSD+TE). Pega só o primeiro item "Consumo". */
function parseConsumoFromItems(items: InfosimplesOcrConsumoItem[]): number | null {
  for (const it of items) {
    const d = normDesc(it.descricao);
    if (d.startsWith("consumo") && !d.includes("inj") && !d.includes("bandeira")) {
      return parseNum(it.quantidade_faturada);
    }
  }
  return null;
}

/** Retorna true se a linha for um "Energ Atv Inj. oUC" (compensação da nossa
 *  usina via rateio). "oUC" = "outra UC" no jargão da concessionária. */
function isInjecaoOuc(it: InfosimplesOcrConsumoItem): boolean {
  const d = normDesc(it.descricao);
  return d.includes("energ") && d.includes("inj") && d.includes("ouc");
}

/** Retorna true se a linha for "Energia Ativa Injetada TE/TUSD" SEM "oUC" —
 *  ou seja, geração do painel solar PRÓPRIO do cliente (Lei 14.300). */
function isInjecaoPropria(it: InfosimplesOcrConsumoItem): boolean {
  const d = normDesc(it.descricao);
  return d.includes("energ") && d.includes("inj") && !d.includes("ouc");
}

/**
 * Detecta linhas de injeção com OCR "deslocado": em algumas faturas RGE Sul com múltiplos
 * meses de origem, o Infosimples retorna linhas onde as colunas estão deslocadas 2 posições
 * à esquerda — a descricao vira a tarifa_aneel, unidade vira tarifa_com_tributos, e
 * quantidade_faturada vira o valor_total (negativo, indicando crédito).
 * Nesse caso o kWh real precisa ser recalculado como |valor_total| / tarifa_com_tributos.
 */
function looksLikeShiftedInjectionOuc(it: InfosimplesOcrConsumoItem): boolean {
  const desc = String(it.descricao ?? "").trim();
  const unid = String(it.unidade ?? "").trim();
  const qtd = String(it.quantidade_faturada ?? "").trim();
  // descricao deve ser só um número de tarifa (ex.: "0,30445000")
  if (!/^0[.,]\d{3,}$/.test(desc)) return false;
  // unidade também (tarifa_com_tributos)
  if (!/^0[.,]\d{3,}$/.test(unid)) return false;
  // quantidade_faturada deve ser valor negativo (acaba com "-")
  if (!qtd.endsWith("-")) return false;
  return true;
}

/** "MAR/26", "Jun/2025" → "MAR/26" uppercase curto. Extrai do final da descrição. */
function extractMesOrigem(desc: unknown): string | null {
  const s = String(desc ?? "").toUpperCase();
  const m = s.match(/([A-Z]{3})\/(\d{2}(?:\d{2})?)/);
  if (!m) return null;
  const mes = m[1];
  const ano = m[2].length === 4 ? m[2].slice(-2) : m[2];
  return `${mes}/${ano}`;
}

export interface InjetadaDetalhe {
  mesOrigem: string;
  teKwh: number | null;
  teValor: number | null;
  tusdKwh: number | null;
  tusdValor: number | null;
}

interface InjetadaResumo {
  teKwh: number | null;
  teValor: number | null;
  tusdKwh: number | null;
  tusdValor: number | null;
  detalhes: InjetadaDetalhe[];
}

/**
 * Processa todas as linhas "Energ Atv Inj. oUC ..." agrupando por mês de origem.
 * Cada origem aparece em duas linhas (TUSD + TE).
 * Totais = soma por lado (TE e TUSD dão a mesma qtd somada).
 */
interface InjetadaPropriaResumo {
  teKwh: number | null;
  teValor: number | null;
  tusdKwh: number | null;
  tusdValor: number | null;
}

/** Extrai geração própria do cliente das linhas "Energia Ativa Injetada TE/TUSD".
 *  Não aplica lógica de shift (não vi essas linhas com OCR corrompido). */
function parseInjetadaPropria(items: InfosimplesOcrConsumoItem[]): InjetadaPropriaResumo {
  const result: InjetadaPropriaResumo = {
    teKwh: null, teValor: null, tusdKwh: null, tusdValor: null,
  };
  for (const it of items) {
    if (!isInjecaoPropria(it)) continue;
    const d = normDesc(it.descricao);
    const qtd = parseNum(it.quantidade_faturada);
    const valor = parseNum(it.valor_total);
    const qtdAbs = qtd != null ? Math.abs(qtd) : null;
    const valorAbs = valor != null ? Math.abs(valor) : null;
    if (d.includes("tusd")) {
      if (qtdAbs != null) result.tusdKwh = (result.tusdKwh ?? 0) + qtdAbs;
      if (valorAbs != null) result.tusdValor = (result.tusdValor ?? 0) + valorAbs;
    } else if (d.includes(" te ") || d.endsWith(" te") || d.includes("- te")) {
      if (qtdAbs != null) result.teKwh = (result.teKwh ?? 0) + qtdAbs;
      if (valorAbs != null) result.teValor = (result.teValor ?? 0) + valorAbs;
    }
  }
  return result;
}

function parseInjetadaOuc(items: InfosimplesOcrConsumoItem[]): InjetadaResumo {
  const byOrigem = new Map<string, InjetadaDetalhe>();
  let teKwhTotal = 0, teValorTotal = 0, tusdKwhTotal = 0, tusdValorTotal = 0;
  let temTe = false, temTusd = false;
  let lastOrigem: string | null = null;
  let shiftedIdx = 0;

  for (const it of items) {
    const isValid = isInjecaoOuc(it);
    const isShifted = !isValid && looksLikeShiftedInjectionOuc(it);
    if (!isValid && !isShifted) continue;

    let qtd: number | null;
    let valor: number | null;
    let origem: string;
    let isTusd: boolean;
    let isTe: boolean;

    if (isValid) {
      const d = normDesc(it.descricao);
      qtd = parseNum(it.quantidade_faturada);
      valor = parseNum(it.valor_total);
      origem = extractMesOrigem(it.descricao) ?? "SEM_ORIGEM";
      isTusd = d.includes("tusd");
      isTe = !isTusd && (d.includes(" te ") || d.endsWith(" te") || d.includes("- te") || d.includes("-te"));
      lastOrigem = origem;
    } else {
      // Linha com colunas deslocadas: descricao=tarifa_aneel, unidade=tarifa_com_tributos, qtd=valor_total
      const tarifaAneel = parseNum(it.descricao);
      const tarifaTrib = parseNum(it.unidade);
      valor = parseNum(it.quantidade_faturada);
      qtd = tarifaTrib && valor != null ? Math.abs(valor) / tarifaTrib : null;
      // Lado: tarifa_aneel ~0.30 = TE; ~0.33+ = TUSD
      isTe = tarifaAneel != null && tarifaAneel < 0.32;
      isTusd = tarifaAneel != null && tarifaAneel >= 0.32;
      // Origem não recuperável — usa chave sintética para não colidir com entradas válidas
      origem = `SHIFTED_${shiftedIdx++}`;
    }

    const entry = byOrigem.get(origem) ?? {
      mesOrigem: origem,
      teKwh: null,
      teValor: null,
      tusdKwh: null,
      tusdValor: null,
    };

    if (isTusd) {
      entry.tusdKwh = qtd;
      entry.tusdValor = valor;
      if (qtd != null) { tusdKwhTotal += qtd; temTusd = true; }
      if (valor != null) tusdValorTotal += valor;
    } else if (isTe) {
      entry.teKwh = qtd;
      entry.teValor = valor;
      if (qtd != null) { teKwhTotal += qtd; temTe = true; }
      if (valor != null) teValorTotal += valor;
    }
    byOrigem.set(origem, entry);
  }

  // evita "unused var" warning (lastOrigem fica disponível pra futura associação por proximidade)
  void lastOrigem;

  // Pós-processamento: funde linhas SHIFTED_* com origens válidas quando o kWh bate com o
  // lado faltante (ex.: SET/25 TUSD=1590,23 + SHIFTED_0 TE=1590,23 → fundir em SET/25).
  const KWH_TOLERANCE = 0.5;
  const valids: InjetadaDetalhe[] = [];
  const shifteds: InjetadaDetalhe[] = [];
  for (const entry of byOrigem.values()) {
    (entry.mesOrigem.startsWith("SHIFTED_") ? shifteds : valids).push(entry);
  }
  const mergedShiftedKeys = new Set<string>();
  for (const s of shifteds) {
    const sKwh = s.teKwh ?? s.tusdKwh;
    if (sKwh == null) continue;
    const match = valids.find((v) => {
      if (s.teKwh != null && v.teKwh == null && v.tusdKwh != null) {
        return Math.abs(v.tusdKwh - sKwh) < KWH_TOLERANCE;
      }
      if (s.tusdKwh != null && v.tusdKwh == null && v.teKwh != null) {
        return Math.abs(v.teKwh - sKwh) < KWH_TOLERANCE;
      }
      return false;
    });
    if (match) {
      if (s.teKwh != null) { match.teKwh = s.teKwh; match.teValor = s.teValor; }
      if (s.tusdKwh != null) { match.tusdKwh = s.tusdKwh; match.tusdValor = s.tusdValor; }
      mergedShiftedKeys.add(s.mesOrigem);
    }
  }
  const detalhes = [
    ...valids,
    ...shifteds.filter((s) => !mergedShiftedKeys.has(s.mesOrigem)),
  ];

  return {
    teKwh: temTe ? teKwhTotal : null,
    teValor: temTe ? teValorTotal : null,
    tusdKwh: temTusd ? tusdKwhTotal : null,
    tusdValor: temTusd ? tusdValorTotal : null,
    detalhes,
  };
}

interface ConsumoDetalhado {
  teKwh: number | null;
  teValor: number | null;
  tusdKwh: number | null;
  tusdValor: number | null;
}

/** Extrai quantidade e valor_total das linhas "Consumo - TE" e "Consumo ... TUSD" do mês atual. */
function parseConsumoDetalhado(items: InfosimplesOcrConsumoItem[]): ConsumoDetalhado {
  const out: ConsumoDetalhado = { teKwh: null, teValor: null, tusdKwh: null, tusdValor: null };
  for (const it of items) {
    const d = normDesc(it.descricao);
    if (!d.startsWith("consumo") || d.includes("inj") || d.includes("bandeira")) continue;
    const qtd = parseNum(it.quantidade_faturada);
    const valor = parseNum(it.valor_total);
    if (d.includes("tusd")) {
      if (out.tusdKwh == null) out.tusdKwh = qtd;
      if (out.tusdValor == null) out.tusdValor = valor;
    } else if (d.includes(" te ") || d.endsWith(" te") || d.includes("- te") || d.includes("-te")) {
      if (out.teKwh == null) out.teKwh = qtd;
      if (out.teValor == null) out.teValor = valor;
    }
  }
  return out;
}

/**
 * Custo de Disponibilidade (fatura de usina / B3 mínimo de 100 kWh).
 * Linhas "Custo de Disp. Energia TUSD" / "Custo de Disp. Energia - TE".
 */
function parseCustoDisp(items: InfosimplesOcrConsumoItem[]): ConsumoDetalhado {
  const out: ConsumoDetalhado = { teKwh: null, teValor: null, tusdKwh: null, tusdValor: null };
  for (const it of items) {
    const d = normDesc(it.descricao);
    if (!d.includes("disp") || !d.includes("energ") || d.includes("inj")) continue;
    const qtd = parseNum(it.quantidade_faturada);
    const valor = parseNum(it.valor_total);
    if (d.includes("tusd")) {
      if (out.tusdKwh == null) out.tusdKwh = qtd;
      if (out.tusdValor == null) out.tusdValor = valor;
    } else if (d.includes(" te ") || d.endsWith(" te") || d.includes("- te") || d.includes("-te")) {
      if (out.teKwh == null) out.teKwh = qtd;
      if (out.teValor == null) out.teValor = valor;
    }
  }
  return out;
}

export interface HistoricoConsumoItem {
  mesAno: string;
  consumoKwh: number | null;
  dias: number | null;
  // Grupo A: o painel traz três séries no mesmo mês. `consumoKwh` continua
  // sendo o total (ponta + fora ponta) pra não quebrar quem já lê o campo.
  pontaKwh?: number | null;
  foraPontaKwh?: number | null;
  demandaKw?: number | null;
}

/** Converte energia.historico_consumo em array limpo. */
function parseHistoricoConsumo(
  historico: Array<{ mes_ano?: string; kwh?: string; dias?: string }> | undefined,
): HistoricoConsumoItem[] | null {
  if (!historico || historico.length === 0) return null;
  return historico.map((h) => ({
    mesAno: String(h.mes_ano ?? "").toUpperCase().replace(/\s+/g, "/").replace(/\/+/g, "/"),
    consumoKwh: parseNum(h.kwh),
    dias: parseIntSafe(h.dias),
  }));
}

interface Encargos {
  jurosMora: number | null;
  multaAtraso: number | null;
  atualizacaoMonetaria: number | null;
  iluminacaoPublicaCip: number | null;
  ajusteSaldoCredito: number | null;
  /** "Devol Pagamento Indevido" — crédito da seção CRÉDITOS / DEVOLUÇÕES (negativo). */
  devolPagamentoIndevido: number | null;
}

/**
 * Extrai encargos de outros_debitos e consumo_items (RGE às vezes joga juros/multa
 * na seção "Descrição da operação", não em outros_debitos).
 */
function parseEncargos(
  outros: Array<{ descricao?: string; valor_total?: string | null }>,
  items: InfosimplesOcrConsumoItem[],
): Encargos {
  const out: Encargos = {
    jurosMora: null,
    multaAtraso: null,
    atualizacaoMonetaria: null,
    iluminacaoPublicaCip: null,
    ajusteSaldoCredito: null,
    devolPagamentoIndevido: null,
  };

  const scan = (desc: unknown, valor: unknown) => {
    const d = normDesc(desc);
    const v = parseNum(valor);
    if (v == null) return;
    if (d.includes("juros") && d.includes("mora")) out.jurosMora ??= v;
    else if (d.includes("multa") && d.includes("atraso")) out.multaAtraso ??= v;
    else if (d.includes("atualizacao") && d.includes("monetaria")) out.atualizacaoMonetaria ??= v;
    else if ((d.includes("ilumin") && d.includes("public")) || d.includes("cip") || d.includes("custeio ip"))
      out.iluminacaoPublicaCip ??= v;
    else if (d.includes("ajuste") && d.includes("saldo")) out.ajusteSaldoCredito ??= v;
    // Devolução de valor pago a maior em conta anterior. Vem negativa e já está
    // abatida do valor impresso — volta a somar no repasse (billing-calculator).
    else if (d.includes("devol") && d.includes("indevid")) out.devolPagamentoIndevido ??= v;
  };

  for (const it of outros) scan(it.descricao, it.valor_total);
  // OCR deslocado na seção CRÉDITOS / DEVOLUÇÕES: o rótulo cai no `valor_total`
  // e o valor vira a `descricao` da linha seguinte (CATTO AP 02 10/2026:
  // {"valor_total":"Ajuste Saldo"}, {"descricao":"48,95-"}). Sem isto o ajuste
  // de saldo some calado e a cobrança sai menor.
  for (let i = 0; i + 1 < outros.length; i++) {
    const rotulo = outros[i].valor_total;
    const prox = outros[i + 1];
    if (parseNum(rotulo) == null && prox.valor_total == null && parseNum(prox.descricao) != null) {
      scan(rotulo, prox.descricao);
    }
  }
  for (const it of items) scan(it.descricao, it.valor_total);

  return out;
}

/** Regex no aviso: "Saldo a expirar próximo mês: 0,0000000000 kWh" */
function parseSaldoExpirar(aviso: string | undefined): number | null {
  if (!aviso) return null;
  const m = aviso.match(/saldo a expirar[^0-9]*([\d.]+(?:,\d+)?)\s*kwh?/i);
  if (!m) return null;
  return parseNum(m[1]);
}

/** Regex no aviso: "Participação na geração 42.0000%" */
function parseParticipacaoGeracao(aviso: string | undefined): number | null {
  if (!aviso) return null;
  const m = aviso.match(/participac[aã]o na gerac[aã]o[^0-9]*([\d.,]+)\s*%?/i);
  if (!m) return null;
  return parseNum(m[1]);
}

/** Extrai tarifas TE e TUSD das linhas de Consumo — ambas as variantes:
 *  - tarifa_aneel: base sem impostos
 *  - tarifa_com_tributos: com ICMS+PIS+COFINS aplicados (o que o cliente paga
 *    de fato por kWh). Usada no cálculo de consumo instantâneo de UC geradora
 *    DESCONTADO. */
function parseTarifas(items: InfosimplesOcrConsumoItem[]): {
  tarifaTE: number | null;
  tarifaTUSD: number | null;
  tarifaTeComTributos: number | null;
  tarifaTusdComTributos: number | null;
} {
  let tarifaTE: number | null = null;
  let tarifaTUSD: number | null = null;
  let tarifaTeComTributos: number | null = null;
  let tarifaTusdComTributos: number | null = null;
  for (const it of items) {
    const d = normDesc(it.descricao);
    if (!d.startsWith("consumo") || d.includes("inj") || d.includes("bandeira")) continue;
    const vAneel = parseNum(it.tarifa_aneel);
    const vComTrib = parseNum(it.tarifa_com_tributos);
    const isTUSD = d.includes("tusd");
    const isTE = d.includes(" te ") || d.endsWith(" te") || d.includes("- te");
    if (isTUSD) {
      if (tarifaTUSD == null && vAneel != null) tarifaTUSD = vAneel;
      if (tarifaTusdComTributos == null && vComTrib != null) tarifaTusdComTributos = vComTrib;
    } else if (isTE) {
      if (tarifaTE == null && vAneel != null) tarifaTE = vAneel;
      if (tarifaTeComTributos == null && vComTrib != null) tarifaTeComTributos = vComTrib;
    }
  }
  return { tarifaTE, tarifaTUSD, tarifaTeComTributos, tarifaTusdComTributos };
}

/** Procura linhas de bandeira nos consumo items. Ausência = Verde. */
function parseBandeira(items: InfosimplesOcrConsumoItem[]): string | null {
  for (const it of items) {
    const d = normDesc(it.descricao);
    if (!d.includes("bandeira")) continue;
    if (d.includes("vermelha 2")) return "Vermelha 2";
    if (d.includes("vermelha")) return "Vermelha 1";
    if (d.includes("amarela")) return "Amarela";
    if (d.includes("verde")) return "Verde";
  }
  return "Verde";
}

/**
 * Soma o valor em R$ de todas as linhas de bandeira. Pode haver mais de uma
 * (ex.: transição de bandeira no mês). Retorna null se nenhuma linha aparece.
 */
interface BandeiraValores {
  bandeiraValor: number | null;
  bandeiraAmarelaValor: number | null;
  bandeiraVermelhaValor: number | null;
  bandeiraVermelha2Valor: number | null;
  bandeiraAmarelaCreditoValor: number | null;
  bandeiraVermelhaCreditoValor: number | null;
  bandeiraVermelha2CreditoValor: number | null;
}

/** Extrai R$ das linhas de bandeira (cobrança e crédito) por cor.
 *  A API Infosimples mapeia mal as colunas dessas linhas: o `valor_total`
 *  vem como o ICMS, não como o R$ real da bandeira. O valor real está em
 *  `quantidade_faturada` (mesma convenção que o PDF parser usa em lc.qtd).
 *
 *  Cobrança: "Adicional de Bandeira <cor> MES/AA" → positivo
 *  Crédito: "Cred Adc Band <cor> MES/AA" → vem com "-" no final, parseNum
 *           já entrega negativo. */
function parseBandeiraValores(items: InfosimplesOcrConsumoItem[]): BandeiraValores {
  const result: BandeiraValores = {
    bandeiraValor: null,
    bandeiraAmarelaValor: null,
    bandeiraVermelhaValor: null,
    bandeiraVermelha2Valor: null,
    bandeiraAmarelaCreditoValor: null,
    bandeiraVermelhaCreditoValor: null,
    bandeiraVermelha2CreditoValor: null,
  };
  for (const it of items) {
    const d = normDesc(it.descricao);
    const isCreditoBandeira =
      (d.includes("cred") || d.includes("credito")) && d.includes("band");
    const isBandeira = d.includes("bandeira") || isCreditoBandeira;
    if (!isBandeira) continue;
    let cor: "amarela" | "vermelha" | "vermelha2" | "verde" | null = null;
    if (d.includes("vermelha 2") || d.includes("vermelha2") || d.includes("vermelha p2")) {
      cor = "vermelha2";
    } else if (d.includes("vermelha")) {
      cor = "vermelha";
    } else if (d.includes("amarela")) {
      cor = "amarela";
    } else if (d.includes("verde")) {
      cor = "verde";
    }
    // R$ real na coluna "quantidade_faturada" (colunas mal mapeadas no JSON).
    const v = parseNum(it.quantidade_faturada);
    if (v == null) continue;
    if (isCreditoBandeira) {
      if (cor === "amarela") {
        result.bandeiraAmarelaCreditoValor = (result.bandeiraAmarelaCreditoValor ?? 0) + v;
      } else if (cor === "vermelha") {
        result.bandeiraVermelhaCreditoValor = (result.bandeiraVermelhaCreditoValor ?? 0) + v;
      } else if (cor === "vermelha2") {
        result.bandeiraVermelha2CreditoValor = (result.bandeiraVermelha2CreditoValor ?? 0) + v;
      }
    } else {
      if (cor === "amarela") {
        result.bandeiraAmarelaValor = (result.bandeiraAmarelaValor ?? 0) + v;
      } else if (cor === "vermelha") {
        result.bandeiraVermelhaValor = (result.bandeiraVermelhaValor ?? 0) + v;
      } else if (cor === "vermelha2") {
        result.bandeiraVermelha2Valor = (result.bandeiraVermelha2Valor ?? 0) + v;
      }
      // bandeiraValor genérico = soma das cobranças (não dos créditos).
      result.bandeiraValor = (result.bandeiraValor ?? 0) + v;
    }
  }
  return result;
}

/** Regex no texto "aviso" para "Saldo em Energia da Instalação: ... 1.059,0000 kWh".
 *  A RGE imprime a unidade das duas formas: "kWh" e, em boa parte das faturas,
 *  só "kW" ("... Convencional 61.344,6000000000 kW"). Exigir o "h" descartava o
 *  saldo CALADO — a fatura ficava com `saldoCreditos = null` e o Balanço Mensal
 *  mostrava "-". O parser de PDF (`fatura-pdf-parser.ts`) já aceitava as duas;
 *  o caminho Infosimples tinha ficado para trás. */
function parseSaldoCreditos(aviso: string | undefined): number | null {
  if (!aviso) return null;
  // Tarifa Branca / Grupo A: saldo por posto — soma (ver lib/postos-tarifarios.ts).
  const porPosto = saldoPostosDoTexto(aviso);
  if (porPosto) return porPosto.totalKwh;
  const m = aviso.match(/saldo em energia[^0-9]*([\d.]+(?:,\d+)?)\s*kwh?/i);
  if (!m) return null;
  return parseNum(m[1]);
}

/** Extrai valor_total de um tributo do array (match por prefixo). */
function parseTributo(
  tributos: Array<{ tributo?: string; valor_total?: string }>,
  prefix: string
): number | null {
  const p = normDesc(prefix);
  for (const t of tributos) {
    if (normDesc(t.tributo).startsWith(p)) return parseNum(t.valor_total);
  }
  return null;
}

function parseNum(val: unknown): number | null {
  if (val == null || val === "") return null;
  if (typeof val === "number") return isNaN(val) ? null : val;
  // Tratar formatos brasileiros: "1.234,56" -> 1234.56 e "R$ 125,50" -> 125.50
  let str = String(val).replace(/[R$\s]/g, "");
  // Trailing "-" means negative (ex.: "116,81-")
  let negative = false;
  if (str.endsWith("-")) {
    negative = true;
    str = str.slice(0, -1);
  }
  // Formato BR com vírgula decimal: remove pontos (milhar), troca vírgula por ponto
  if (str.includes(",")) {
    const normalized = str.replace(/\./g, "").replace(",", ".");
    const num = parseFloat(normalized);
    return isNaN(num) ? null : negative ? -num : num;
  }
  // Sem vírgula: se tem ponto seguido de exatamente 3 dígitos em qualquer posição,
  // trata todos os pontos como separador de milhar BR ("3.414" -> 3414, "1.234.567" -> 1234567).
  if (/\.\d{3}(?:\.|$)/.test(str)) {
    const num = parseInt(str.replace(/\./g, ""), 10);
    return isNaN(num) ? null : negative ? -num : num;
  }
  const num = parseFloat(str);
  return isNaN(num) ? null : negative ? -num : num;
}

/** Retorna o maior dos dois valores, ignorando null. */
function maxLado(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

function parseIntSafe(val: unknown): number | null {
  if (val == null || val === "") return null;
  const num = parseInt(String(val));
  return isNaN(num) ? null : num;
}

function parseReferencia(ref: string): { mes: number; ano: number } {
  if (!ref) return { mes: 1, ano: new Date().getFullYear() };

  // Tentar formato "03/2026" ou "3/2026"
  const numericMatch = ref.match(/(\d{1,2})\/?(\d{4})/);
  if (numericMatch) {
    return { mes: parseInt(numericMatch[1]), ano: parseInt(numericMatch[2]) };
  }

  // Tentar formato "janeiro/2026" ou "marco/2026"
  const meses: Record<string, number> = {
    janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
    julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  };
  const parts = ref.toLowerCase().split("/");
  if (parts.length === 2 && meses[parts[0]]) {
    return { mes: meses[parts[0]], ano: parseInt(parts[1]) };
  }

  return { mes: 1, ano: new Date().getFullYear() };
}

// Vencimento e leituras são datas-calendário: ancoram em 12:00 UTC (ver
// date-only.ts). Antes usavam `new Date(y, m, d)` — meia-noite LOCAL, que
// gravava 03:00Z rodando no Brasil e 00:00Z rodando no Railway (UTC). O
// segundo caso exibia o dia anterior na tela do operador.
function parseDate(dateStr: string | undefined | null): Date | null {
  // Formato "15/01/2026"
  return parseDateOnlyBR(dateStr);
}

function parseDateISO(dateStr: string | undefined | null): Date | null {
  // Formato "2026-03-15"
  return parseDateOnlyISO(dateStr);
}
