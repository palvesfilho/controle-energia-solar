/**
 * Sincronização de leitura CRM → Gestor.
 *
 * O que faz, a cada rodada:
 *   1. garante o de-para produto → destino (só cria o que falta; nunca
 *      sobrescreve o que o operador editou na tela);
 *   2. lê as vendas GANHAS e as adesões do CRM;
 *   3. classifica cada venda e grava/atualiza uma linha em CrmVendaImportada;
 *   4. cria a Obra com aprovacao=PENDENTE quando o produto gera obra.
 *
 * Idempotente por `propostaIdCrm`: rodar de novo não duplica obra nem fila.
 * Nada é escrito no CRM.
 *
 * O que ele deliberadamente NÃO faz: vincular a obra a um cliente Brasil Solar.
 * Os 1.819 `brasil_solar_clients` estão sem CPF/CNPJ, então casar por nome
 * criaria vínculo errado em silêncio. O vínculo é escolha de quem aprova.
 */
import { prisma } from "@/lib/prisma";
import {
  crmConfigurado,
  descontoDaProposta,
  extrairUnidades,
  listarAdesoes,
  listarClientes,
  listarEnvelopesAssinatura,
  listarProdutos,
  listarPropostasPorIds,
  listarUsuarios,
  listarVendasGanhas,
  type AdesaoCrm,
  type EnvelopeAssinaturaCrm,
  type PropostaCrm,
} from "@/lib/crm-supabase";
import { quantidadeExecucao } from "@/lib/execucao-obra-regras";
import { preencherEnderecosDasUcsVinculadas } from "@/lib/crm-endereco-uc";

export type TipoObra = "INSTALACAO" | "MANUTENCAO";
export type DestinoGestao = "NENHUM" | "ADESAO" | "USINA_UC" | "MONITORAMENTO";

export type SituacaoImportacao =
  | "PENDENTE"
  | "CONCLUIDA"
  | "IGNORADA"
  | "NAO_CLASSIFICADO"
  | "ASSINADA_SEM_VENDA";

interface LinhaDePara {
  codigoProduto: string;
  nomeProduto: string;
  geraObra: boolean;
  tipoObra: TipoObra | null;
  destinoGestao: DestinoGestao;
}

/**
 * De-para inicial, fechado com o Paulo em 02/08/2026.
 *
 * É só a SEMENTE: uma vez criada a linha, quem manda é a tela. Produto do CRM
 * que não estiver aqui nem na tabela cai em NAO_CLASSIFICADO e aparece pro
 * operador — nunca some em silêncio.
 */
export const DE_PARA_PADRAO: LinhaDePara[] = [
  // Obra de instalação
  { codigoProduto: "solar_fotovoltaica", nomeProduto: "Energia Solar Fotovoltaica", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "NENHUM" },
  { codigoProduto: "ampliacao_fv", nomeProduto: "Ampliação de Sistema Fotovoltaico", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "NENHUM" },
  { codigoProduto: "piso_aquecido", nomeProduto: "Aquecimento de Piso", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "NENHUM" },
  { codigoProduto: "aquecimento_solar", nomeProduto: "Aquecimento Solar para Banho", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "NENHUM" },
  { codigoProduto: "trocador_piscina", nomeProduto: "Trocador de Calor para Piscina", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "NENHUM" },

  // Obra de manutenção / serviço em campo
  { codigoProduto: "inspecao_completa", nomeProduto: "Inspeção Completa", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },
  { codigoProduto: "produtos_avulsos", nomeProduto: "Produto Avulso", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },
  { codigoProduto: "troca_local_fv", nomeProduto: "Troca de Local de Sistema Fotovoltaico", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },
  { codigoProduto: "vistoria", nomeProduto: "Vistoria", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },
  { codigoProduto: "inspecao", nomeProduto: "Inspeção", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },
  { codigoProduto: "auditoria", nomeProduto: "Auditoria", geraObra: true, tipoObra: "MANUTENCAO", destinoGestao: "NENHUM" },

  // Gestão de créditos
  { codigoProduto: "simulacao_desconto", nomeProduto: "Desconto na Fatura de Energia", geraObra: false, tipoObra: null, destinoGestao: "ADESAO" },
  // Cliente cede o telhado: vira usina E UC pra gestão, e gera obra em ~90%
  // dos casos. Os 10% que não geram são resolvidos na própria fila de
  // aprovação — o gestor de obras recusa.
  { codigoProduto: "desconto_fatura_telhado", nomeProduto: "Proposta Desconto Fatura Telhado", geraObra: true, tipoObra: "INSTALACAO", destinoGestao: "USINA_UC" },
  { codigoProduto: "acompanhamento_performance", nomeProduto: "Acompanhamento Mensal de Performance", geraObra: false, tipoObra: null, destinoGestao: "MONITORAMENTO" },

  // Não entram no Gestor (tarefa administrativa ou estudo)
  { codigoProduto: "cotacao_seguro", nomeProduto: "Cotação de Seguro", geraObra: false, tipoObra: null, destinoGestao: "NENHUM" },
  { codigoProduto: "estudo_fluxo_inverso", nomeProduto: "Estudo de Viabilidade — Fluxo Inverso", geraObra: false, tipoObra: null, destinoGestao: "NENHUM" },
  { codigoProduto: "consultoria", nomeProduto: "Consultoria", geraObra: false, tipoObra: null, destinoGestao: "NENHUM" },
  { codigoProduto: "homologacao_concessionaria", nomeProduto: "Homologar Projeto na Concessionária", geraObra: false, tipoObra: null, destinoGestao: "NENHUM" },
  { codigoProduto: "dimensionamento_bateria", nomeProduto: "Dimensionamento de Baterias", geraObra: false, tipoObra: null, destinoGestao: "NENHUM" },
];

export interface ResultadoSync {
  rodou: boolean;
  motivo?: string;
  vendasGanhas: number;
  linhasNovas: number;
  linhasAtualizadas: number;
  obrasCriadas: number;
  naoClassificados: string[];
  assinadasSemVenda: number;
  /** UCs assinadas gravadas em CrmUcImportada (uma linha por UC). */
  ucsNovas: number;
  ucsAtualizadas: number;
  /** Adesões cujos arrays UC × kWh não bateram: a média saiu null. */
  ucsSemMediaConfiavel: number;
  /** UCs cuja proposta não trouxe o desconto combinado — cadastro fica em branco. */
  ucsSemDesconto: number;
  /** UCs que existiam aqui e sumiram do CRM nesta rodada (marcadas agora). */
  ucsExcluidasNoCrm: number;
  /** Vendas cuja proposta/adesão sumiu do CRM nesta rodada (marcadas agora). */
  vendasExcluidasNoCrm: number;
  /** Total de UCs marcadas como excluídas no CRM ainda à espera de decisão. */
  ucsExcluidasPendentes: number;
  /** Linhas sem venda ganha retiradas porque o termo não está assinado. */
  semAssinaturaRetiradas: number;
  /** UCs vinculadas que ganharam endereço da venda nesta rodada (só campo vazio). */
  ucsEnderecoPreenchido: number;
  /**
   * Correções de nome/email feitas no gerador que chegaram à obra ou ao
   * cadastro do cliente nesta rodada. Ver `seguirCorrecaoDoCrm`.
   */
  correcoesDoCrmAplicadas: number;
  erros: string[];
}

/** `envelopes_assinatura.status` de quem assinou no ClickSign. */
const ENVELOPE_ASSINADO = "assinado";

// VENDA_PERDIDA: a proposta existe, mas foi ganha e depois marcada como
// perdida no gerador (caso IC-0242, 28/10/2026). O negócio foi desfeito do
// mesmo jeito que numa exclusão — a obra daqui não deve seguir sem conferir.
export type MotivoExclusaoCrm =
  | "PROPOSTA_EXCLUIDA"
  | "ADESAO_EXCLUIDA"
  | "UC_RETIRADA_DA_ADESAO"
  | "VENDA_PERDIDA";

/** Cria as linhas do de-para que ainda não existem. Nunca sobrescreve edição. */
export async function garantirDeParaPadrao(): Promise<number> {
  const existentes = await prisma.crmProdutoDestino.findMany({
    select: { codigoProduto: true },
  });
  const jaTem = new Set(existentes.map((e) => e.codigoProduto));
  const faltando = DE_PARA_PADRAO.filter((l) => !jaTem.has(l.codigoProduto));

  if (faltando.length > 0) {
    await prisma.crmProdutoDestino.createMany({
      data: faltando.map((l) => ({
        codigoProduto: l.codigoProduto,
        nomeProduto: l.nomeProduto,
        geraObra: l.geraObra,
        tipoObra: l.tipoObra,
        destinoGestao: l.destinoGestao,
      })),
      skipDuplicates: true,
    });
  }

  return faltando.length;
}

function primeiraDataValida(...valores: (string | null | undefined)[]): Date | null {
  for (const valor of valores) {
    if (!valor) continue;
    const data = new Date(valor);
    if (!Number.isNaN(data.getTime())) return data;
  }
  return null;
}

/**
 * Coluna `date` do CRM ("AAAA-MM-DD") → Date ao meio-dia UTC, para o dia não
 * escorregar para o anterior no fuso de São Paulo. Inválida → null.
 */
function dataDoCrm(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v ?? "");
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  return Number.isNaN(d.getTime()) ? null : d;
}

function nomeDaObra(nomeProduto: string, clienteNome: string): string {
  return `${nomeProduto} — ${clienteNome}`.slice(0, 200);
}

/*
 * Correção feita no gerador (nome/email do cliente) segue para o Gestor.
 *
 * Regra única dos dois helpers abaixo: o campo daqui só é trocado se AINDA
 * ESPELHA o valor antigo do CRM. Se alguém editou à mão (ex.: TONETO, que
 * cobra no financeiro@ e não no vendas@ da adesão), o campo já não bate com o
 * antigo e fica como está. Assim a correção do gerador chega sozinha sem
 * atropelar ajuste feito aqui. Caso de origem: ANDERSON CASSOL DA CUNHA LTDA →
 * ANDERSON CASSOL DA CUNHA (proposta AF-0108, 11/12/2026).
 */
const mesmoTexto = (a?: string | null, b?: string | null) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

async function seguirCorrecaoNaObra(
  obraId: string,
  c: { nomeAntigo: string; nomeNovo: string; produtoAntigo: string; produtoNovo: string },
): Promise<number> {
  const obra = await prisma.obra.findUnique({
    where: { id: obraId },
    select: { nome: true, cliente: true },
  });
  if (!obra) return 0;

  const data: { nome?: string; cliente?: string } = {};
  if (mesmoTexto(obra.cliente, c.nomeAntigo)) data.cliente = c.nomeNovo;
  if (obra.nome === nomeDaObra(c.produtoAntigo, c.nomeAntigo)) {
    data.nome = nomeDaObra(c.produtoNovo, c.nomeNovo);
  }
  if (Object.keys(data).length === 0) return 0;

  await prisma.obra.update({ where: { id: obraId }, data });
  console.log(`[crm-sync] obra ${obraId}: cliente "${c.nomeAntigo}" → "${c.nomeNovo}" (corrigido no gerador)`);
  return 1;
}

async function seguirCorrecaoNoCliente(
  consumerUnitId: string,
  c: { nomeAntigo: string; nomeNovo: string; emailAntigo: string | null; emailNovo: string | null },
): Promise<number> {
  const nomeMudou = !mesmoTexto(c.nomeAntigo, c.nomeNovo) && !!c.nomeNovo?.trim();
  const emailMudou = !mesmoTexto(c.emailAntigo, c.emailNovo) && !!c.emailNovo?.trim();
  if (!nomeMudou && !emailMudou) return 0;

  const uc = await prisma.consumerUnit.findUnique({
    where: { id: consumerUnitId },
    select: { consumer: { select: { id: true, name: true, email: true } } },
  });
  const cliente = uc?.consumer;
  if (!cliente) return 0;

  const data: { name?: string; email?: string } = {};
  if (nomeMudou && mesmoTexto(cliente.name, c.nomeAntigo)) data.name = c.nomeNovo.trim();
  // Email vazio aqui não é "espelho do antigo": quem preenche vazio é o vínculo.
  if (emailMudou && c.emailAntigo?.trim() && mesmoTexto(cliente.email, c.emailAntigo)) {
    data.email = c.emailNovo!.trim();
  }
  if (Object.keys(data).length === 0) return 0;

  await prisma.consumer.update({ where: { id: cliente.id }, data });
  console.log(
    `[crm-sync] cliente ${cliente.id}: ${JSON.stringify({ de: { name: cliente.name, email: cliente.email }, para: data })} (corrigido no gerador)`,
  );
  return 1;
}

export async function sincronizarCrm(): Promise<ResultadoSync> {
  const base: ResultadoSync = {
    rodou: false,
    vendasGanhas: 0,
    linhasNovas: 0,
    linhasAtualizadas: 0,
    obrasCriadas: 0,
    naoClassificados: [],
    assinadasSemVenda: 0,
    ucsNovas: 0,
    ucsAtualizadas: 0,
    ucsSemMediaConfiavel: 0,
    ucsSemDesconto: 0,
    ucsExcluidasNoCrm: 0,
    vendasExcluidasNoCrm: 0,
    ucsExcluidasPendentes: 0,
    semAssinaturaRetiradas: 0,
    ucsEnderecoPreenchido: 0,
    correcoesDoCrmAplicadas: 0,
    erros: [],
  };

  if (!crmConfigurado()) {
    return {
      ...base,
      motivo:
        "CRM_SUPABASE_URL / CRM_SUPABASE_SERVICE_KEY não configuradas — sync não executado.",
    };
  }

  await garantirDeParaPadrao();

  const [produtos, ganhas, clientes, adesoes, usuarios, envelopes, dePara] = await Promise.all([
    listarProdutos(),
    listarVendasGanhas(),
    listarClientes(),
    listarAdesoes(),
    listarUsuarios(),
    listarEnvelopesAssinatura(),
    prisma.crmProdutoDestino.findMany(),
  ]);

  const produtoPorId = new Map(produtos.map((p) => [p.id, p]));
  const clientePorId = new Map(clientes.map((c) => [c.id, c]));
  const emailPorUsuarioId = new Map(usuarios.map((u) => [u.id, u.email ?? null]));
  // `usuarios.nome` no CRM já vem completo e em caixa alta ("CAROLINA MORCELLI").
  const nomePorUsuarioId = new Map(usuarios.map((u) => [u.id, u.nome?.trim() || null]));
  const deParaPorCodigo = new Map(dePara.map((d) => [d.codigoProduto, d]));

  // Uma adesão pode ter mais de um envelope (cancelou e reenviou): o assinado
  // vence, senão um cancelado posterior esconderia a assinatura.
  const envelopePorAdesao = new Map<number, EnvelopeAssinaturaCrm>();
  for (const e of envelopes) {
    if (e.adesao_id == null) continue;
    if (envelopePorAdesao.get(e.adesao_id)?.status === ENVELOPE_ASSINADO) continue;
    envelopePorAdesao.set(e.adesao_id, e);
  }
  const adesaoAssinada = (a: AdesaoCrm) =>
    envelopePorAdesao.get(a.id)?.status === ENVELOPE_ASSINADO;

  // LISTA por proposta, não uma adesão só. Aqui havia um `Map.set` que
  // sobrescrevia calado: uma proposta pode ter VÁRIAS adesões assinadas (o
  // INSTITUTO ELEVA tem duas, a PONTELLI JOALHERIA tem quatro) e só a última
  // sobrevivia. Em 15/08/2026 isso escondia 5 das 35 UCs assinadas.
  const adesoesPorProposta = new Map<number, AdesaoCrm[]>();
  for (const a of adesoes) {
    if (a.proposta_id == null) continue;
    const lista = adesoesPorProposta.get(a.proposta_id);
    if (lista) lista.push(a);
    else adesoesPorProposta.set(a.proposta_id, [a]);
  }
  // Ordem estável e previsível: a mais antiga primeiro.
  for (const lista of adesoesPorProposta.values()) {
    lista.sort((x, y) => String(x.criado_em ?? "").localeCompare(String(y.criado_em ?? "")));
  }

  // Adesões assinadas cuja proposta NÃO está entre as ganhas: precisam
  // aparecer numa caixa própria em vez de sumir.
  //
  // ASSINADA de verdade: envelope com status "assinado" no ClickSign. A linha
  // em `adesoes` nasce quando o vendedor gera o termo, ANTES da assinatura —
  // até 23/09/2026 bastava ela existir, e a caixa "Assinadas sem venda ganha"
  // enchia de negociação comum (VINICIUS BORBA PAZ LEAO sem envelope nenhum,
  // ROGERIO CHARÃO LEÃO com envelope cancelado).
  const idsGanhas = new Set(ganhas.map((p) => p.id));
  const idsAdesaoSemGanha = adesoes
    .filter(adesaoAssinada)
    .map((a) => a.proposta_id)
    .filter((id): id is number => id != null && !idsGanhas.has(id));
  const propostasSemGanha = await listarPropostasPorIds(idsAdesaoSemGanha);

  const resultado: ResultadoSync = { ...base, rodou: true, vendasGanhas: ganhas.length };
  const naoClassificados = new Set<string>();

  // O que esta rodada ENXERGOU no CRM. Tudo que existe aqui e não está nestes
  // conjuntos foi excluído lá — ver `marcarExcluidasNoCrm` no fim.
  const propostasLidas = new Set<number>();
  const propostasComErro = new Set<number>();
  const ucsLidas = new Set<string>();

  const processar = async (proposta: PropostaCrm, ehVendaGanha: boolean) => {
    const produto = proposta.produto_id != null ? produtoPorId.get(proposta.produto_id) : undefined;
    const codigoProduto = produto?.codigo ?? `produto_id_${proposta.produto_id ?? "desconhecido"}`;
    const nomeProduto = produto?.nome ?? "(produto desconhecido no CRM)";

    const cliente = proposta.cliente_id != null ? clientePorId.get(proposta.cliente_id) : undefined;
    // Sem venda ganha, só a adesão assinada tem motivo de estar aqui: uma
    // segunda adesão ainda em assinatura na mesma proposta não entra.
    const adesoesDaProposta = (adesoesPorProposta.get(proposta.id) ?? []).filter(
      (a) => ehVendaGanha || adesaoAssinada(a),
    );
    // A mais recente manda nos dados de cabeçalho (é a última versão assinada
    // do cadastro); as UCs, porém, vêm de TODAS elas.
    const adesao = adesoesDaProposta[adesoesDaProposta.length - 1];

    const clienteNome = adesao?.cliente_nome ?? cliente?.nome ?? "(sem cliente)";
    const documento =
      adesao?.cliente_documento ?? cliente?.cpf ?? cliente?.cnpj ?? cliente?.documento ?? null;

    // Todas as UCs de todas as adesões da proposta, já pareadas com o kWh.
    const unidades = adesoesDaProposta.flatMap((a) =>
      extrairUnidades(a.unidades_consumidoras, a.medias_mensais_kwh, a.media_mensal_kwh).map(
        (u) => ({ ...u, adesao: a }),
      ),
    );
    const codigosUc = [...new Set(unidades.map((u) => u.codigo))];

    // O que foi combinado na apresentação da proposta. Vale para todas as UCs
    // da proposta: a simulação de desconto é uma só, e as adesões que saem
    // dela são o mesmo negócio repartido por unidade.
    const desconto = descontoDaProposta(proposta);

    const execucao = quantidadeExecucao(codigoProduto, proposta);

    const regra = deParaPorCodigo.get(codigoProduto);
    const geraObra = ehVendaGanha && (regra?.ativo ?? false) && regra!.geraObra;
    const destinoGestao = (regra?.ativo ? regra.destinoGestao : "NENHUM") as DestinoGestao;

    let situacao: SituacaoImportacao;
    if (!ehVendaGanha) {
      situacao = "ASSINADA_SEM_VENDA";
    } else if (!regra) {
      situacao = "NAO_CLASSIFICADO";
      naoClassificados.add(`${codigoProduto} (${nomeProduto})`);
    } else if (!regra.ativo || (!regra.geraObra && destinoGestao === "NENHUM")) {
      situacao = "IGNORADA";
    } else if (destinoGestao === "NENHUM") {
      // Só gera obra: quando a obra existir, não sobra trabalho nesta ponta.
      situacao = "CONCLUIDA";
    } else {
      situacao = "PENDENTE";
    }

    const dados = {
      numeroProposta: proposta.numero,
      codigoProduto,
      nomeProduto,
      clienteNome,
      clienteDocumento: documento,
      clienteIdCrm: proposta.cliente_id,
      cidade: adesao?.cidade ?? proposta.cidade_instalacao ?? cliente?.cidade ?? null,
      vendedorEmail: proposta.vendedor_id ? emailPorUsuarioId.get(proposta.vendedor_id) ?? null : null,
      vendedorNome: proposta.vendedor_id ? nomePorUsuarioId.get(proposta.vendedor_id) ?? null : null,
      valorInvestimento: proposta.valor_investimento,
      fechadoEm: primeiraDataValida(proposta.fechado_em, proposta.data_fechamento),
      statusNegocio: proposta.status_negocio ?? "desconhecido",
      dataPagamento: dataDoCrm(proposta.venda_data_pagamento),
      formaPagamento: proposta.venda_forma_pagamento?.trim() || null,
      // Voltou a aparecer no CRM: a marca de exclusão cai sozinha.
      excluidaNoCrmEm: null,
      motivoExclusaoCrm: null,
      adesaoIdCrm: adesao?.id ?? null,
      concessionaria: adesao?.concessionaria ?? proposta.concessionaria ?? null,
      codigosUc: codigosUc.length > 0 ? codigosUc.join(",") : null,
      // Soma das UCs: nesta linha o número representa a venda inteira. O kWh
      // de cada UC vive em CrmUcImportada, que é onde ele é usado para
      // dimensionar. Null quando nenhuma UC tem média confiável, nunca 0 —
      // zero aqui passaria por "consumo zero" em vez de "não sabemos".
      mediaMensalKwh:
        unidades.some((u) => u.mediaKwh != null)
          ? unidades.reduce((s, u) => s + (u.mediaKwh ?? 0), 0)
          : null,
      qtdExecucao: execucao?.quantidade ?? null,
      unidadeExecucao: execucao?.unidade ?? null,
    };

    const existente = await prisma.crmVendaImportada.findUnique({
      where: { propostaIdCrm: proposta.id },
      select: {
        id: true,
        obraId: true,
        situacao: true,
        processadaEm: true,
        clienteNome: true,
        nomeProduto: true,
      },
    });

    // Já processada à mão nesta ponta? Não mexe na situação — só atualiza os
    // dados vindos do CRM, pra não desfazer o trabalho de quem cadastrou.
    const jaProcessada = existente?.processadaEm != null;

    if (!existente) {
      await prisma.crmVendaImportada.create({
        data: { propostaIdCrm: proposta.id, situacao, ...dados },
      });
      resultado.linhasNovas += 1;
    } else {
      await prisma.crmVendaImportada.update({
        where: { propostaIdCrm: proposta.id },
        data: jaProcessada ? dados : { situacao, ...dados },
      });
      resultado.linhasAtualizadas += 1;

      // Nome do cliente corrigido no gerador → a obra criada lá atrás segue,
      // desde que ainda esteja com o texto que o próprio sync gravou.
      if (existente.obraId && existente.clienteNome !== clienteNome) {
        resultado.correcoesDoCrmAplicadas += await seguirCorrecaoNaObra(existente.obraId, {
          nomeAntigo: existente.clienteNome,
          nomeNovo: clienteNome,
          produtoAntigo: existente.nomeProduto,
          produtoNovo: nomeProduto,
        });
      }
    }

    if (!ehVendaGanha) resultado.assinadasSemVenda += 1;

    // Uma linha por UC assinada. É esta tabela que o operador usa: a UC é o
    // que vai ser interligado com a usina, e o cadastro é decidido UC a UC.
    for (const u of unidades) {
      const a = u.adesao;
      const envelope = envelopePorAdesao.get(a.id);
      if (u.mediaKwh == null) resultado.ucsSemMediaConfiavel += 1;
      if (desconto.percentual == null) resultado.ucsSemDesconto += 1;

      const dadosUc = {
        propostaIdCrm: proposta.id,
        // Ordem do CRM, para a fila daqui bater com a lista de lá.
        adesaoCriadaEm: primeiraDataValida(a.criado_em),
        ordemNaAdesao: u.ordem,
        // Do CRM, e por isso reescritos a cada rodada. Fechou a venda lá, a UC
        // entra na fila principal aqui sozinha. `situacao` fica de fora — é do
        // operador, e o sync não a toca.
        vendaGanha: ehVendaGanha,
        statusNegocio: proposta.status_negocio ?? null,
        codigoUcBruto: u.bruto || null,
        mediaMensalKwh: u.mediaKwh,
        // Também do CRM: se o vendedor corrigir o desconto na proposta, a
        // próxima rodada traz o valor novo para a fila.
        descontoPercent: desconto.percentual,
        planoContrato: desconto.plano,
        fidelidadeMeses: desconto.fidelidadeMeses,
        // Quem fechou o negócio é o vendedor da PROPOSTA. O da adesão é quem
        // emitiu o termo, e só viaja quando é outra pessoa — assim a tela
        // mostra a diferença em vez de esconder uma das duas.
        vendedorNome: dados.vendedorNome,
        vendedorEmail: dados.vendedorEmail,
        vendedorAdesaoNome:
          a.vendedor_id && a.vendedor_id !== proposta.vendedor_id
            ? nomePorUsuarioId.get(a.vendedor_id) ?? null
            : null,
        clienteNome: a.cliente_nome ?? clienteNome,
        clienteDocumento: a.cliente_documento ?? documento,
        clienteTipo: a.cliente_tipo,
        clienteEmail: a.cliente_email,
        clienteTelefone: a.cliente_telefone,
        cep: a.cep,
        logradouro: a.endereco,
        numero: a.numero,
        complemento: a.complemento,
        bairro: a.bairro,
        cidade: a.cidade ?? dados.cidade,
        representanteNome: a.representante_nome,
        representanteCpf: a.representante_cpf,
        representanteCargo: a.representante_cargo,
        concessionaria: a.concessionaria ?? dados.concessionaria,
        proprietarioUsina: a.proprietario_usina ?? false,
        assinaturaStatus: envelope?.status ?? null,
        assinadoEm: primeiraDataValida(envelope?.assinado_em),
        envelopeIdCrm: envelope?.id ?? null,
        excluidaNoCrmEm: null,
        motivoExclusaoCrm: null,
      };
      ucsLidas.add(`${a.id}:${u.codigo}`);

      // Só a existência importa: `dadosUc` não carrega `situacao`, então uma
      // re-sincronização atualiza os dados do CRM sem nunca devolver a UC para
      // PENDENTE. Quem marcou como cadastrada não vê o trabalho voltar.
      const jaTem = await prisma.crmUcImportada.findUnique({
        where: { adesaoIdCrm_codigoUc: { adesaoIdCrm: a.id, codigoUc: u.codigo } },
        select: { id: true, clienteNome: true, clienteEmail: true, consumerUnitId: true },
      });

      if (!jaTem) {
        await prisma.crmUcImportada.create({
          data: { adesaoIdCrm: a.id, codigoUc: u.codigo, ...dadosUc },
        });
        resultado.ucsNovas += 1;
      } else {
        // Mesma regra da linha de venda: quem já cadastrou a UC aqui não tem
        // o trabalho desfeito por uma re-sincronização.
        await prisma.crmUcImportada.update({
          where: { adesaoIdCrm_codigoUc: { adesaoIdCrm: a.id, codigoUc: u.codigo } },
          data: dadosUc,
        });
        resultado.ucsAtualizadas += 1;

        // Nome/email corrigidos no gerador → o cadastro do cliente segue.
        if (jaTem.consumerUnitId) {
          resultado.correcoesDoCrmAplicadas += await seguirCorrecaoNoCliente(jaTem.consumerUnitId, {
            nomeAntigo: jaTem.clienteNome,
            nomeNovo: dadosUc.clienteNome,
            emailAntigo: jaTem.clienteEmail,
            emailNovo: dadosUc.clienteEmail,
          });
        }
      }
    }

    // Obra: cria uma única vez por proposta.
    if (geraObra && !existente?.obraId) {
      const obra = await prisma.obra.create({
        data: {
          nome: nomeDaObra(nomeProduto, clienteNome),
          descricao:
            regra?.tipoObra === "MANUTENCAO"
              ? "Serviço de manutenção originado de venda ganha no CRM."
              : "Instalação originada de venda ganha no CRM.",
          cliente: clienteNome,
          local: dados.cidade,
          status: "PLANEJAMENTO",
          aprovacao: "PENDENTE",
          observacoes: [
            `Origem: CRM, proposta ${proposta.numero ?? proposta.id}`,
            // Nome na frente, e-mail entre parênteses: quem lê a observação da
            // obra reconhece a pessoa, não o endereço dela.
            dados.vendedorNome || dados.vendedorEmail
              ? `Vendedor: ${[dados.vendedorNome, dados.vendedorEmail && `(${dados.vendedorEmail})`]
                  .filter(Boolean)
                  .join(" ")}`
              : null,
            documento ? `Documento do cliente: ${documento}` : null,
            codigosUc.length > 0 ? `UC(s): ${codigosUc.join(", ")}` : null,
          ]
            .filter(Boolean)
            .join(" · "),
        },
      });

      await prisma.crmVendaImportada.update({
        where: { propostaIdCrm: proposta.id },
        data: { obraId: obra.id },
      });
      resultado.obrasCriadas += 1;
    }
  };

  for (const proposta of ganhas) {
    propostasLidas.add(proposta.id);
    try {
      await processar(proposta, true);
    } catch (err) {
      propostasComErro.add(proposta.id);
      const msg = err instanceof Error ? err.message : String(err);
      resultado.erros.push(`proposta ${proposta.id}: ${msg}`);
    }
  }

  for (const proposta of propostasSemGanha) {
    propostasLidas.add(proposta.id);
    try {
      await processar(proposta, false);
    } catch (err) {
      propostasComErro.add(proposta.id);
      const msg = err instanceof Error ? err.message : String(err);
      resultado.erros.push(`proposta ${proposta.id} (adesão sem venda): ${msg}`);
    }
  }

  // ANTES de marcar excluídas: senão a linha não assinada, que agora não é
  // mais lida, viraria "proposta excluída" em vermelho.
  try {
    await retirarNaoAssinadas({
      resultado,
      adesoes: adesoes.filter((a) => !adesaoAssinada(a)),
      propostasComAdesaoAssinada: new Set(
        adesoes
          .filter(adesaoAssinada)
          .map((a) => a.proposta_id)
          .filter((id): id is number => id != null),
      ),
      propostasLidas,
      propostasComErro,
      ucsLidas,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    resultado.erros.push(`retirada das não assinadas: ${msg}`);
  }

  try {
    await marcarExcluidasNoCrm({
      resultado,
      adesoes,
      propostasLidas,
      propostasComErro,
      ucsLidas,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    resultado.erros.push(`marcação de excluídas no CRM: ${msg}`);
  }

  // Endereço da venda → cadastro da UC (só campo vazio). Ver lib/crm-endereco-uc.ts.
  try {
    resultado.ucsEnderecoPreenchido = await preencherEnderecosDasUcsVinculadas();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    resultado.erros.push(`endereço da venda nas UCs: ${msg}`);
  }

  resultado.naoClassificados = [...naoClassificados];
  return resultado;
}

/**
 * Tira da fila o que entrou como "assinada sem venda ganha" sem estar assinado.
 *
 * Diferente de `marcarExcluidasNoCrm`, aqui APAGA: a adesão continua no CRM,
 * só não foi assinada — não há nada a avisar em vermelho. A linha era espelho
 * puro do CRM e volta sozinha no sync em que o envelope for assinado.
 *
 * Só apaga o que ninguém tocou (UC PENDENTE e sem cadastro vinculado; venda
 * não processada e sem obra). O que já tem trabalho do operador fica como
 * está e entra em `ucsLidas`, para não ser pintado de "excluída".
 */
async function retirarNaoAssinadas(ctx: {
  resultado: ResultadoSync;
  /** Adesões que existem no CRM e NÃO estão assinadas. */
  adesoes: AdesaoCrm[];
  propostasComAdesaoAssinada: Set<number>;
  propostasLidas: Set<number>;
  propostasComErro: Set<number>;
  ucsLidas: Set<string>;
}): Promise<void> {
  const { resultado, adesoes, propostasComAdesaoAssinada, propostasLidas, propostasComErro, ucsLidas } =
    ctx;
  const idsAdesao = adesoes.map((a) => a.id);
  if (idsAdesao.length === 0) return;

  const ucs = await prisma.crmUcImportada.findMany({
    where: { adesaoIdCrm: { in: idsAdesao }, vendaGanha: false, excluidaNoCrmEm: null },
    select: { id: true, adesaoIdCrm: true, codigoUc: true, propostaIdCrm: true, situacao: true, consumerUnitId: true },
  });
  const apagarUcs: string[] = [];
  for (const u of ucs) {
    const chave = `${u.adesaoIdCrm}:${u.codigoUc}`;
    if (ucsLidas.has(chave) || propostasComErro.has(u.propostaIdCrm)) continue;
    if (u.situacao === "PENDENTE" && u.consumerUnitId == null) apagarUcs.push(u.id);
    else ucsLidas.add(chave);
  }
  if (apagarUcs.length > 0) {
    const r = await prisma.crmUcImportada.deleteMany({ where: { id: { in: apagarUcs } } });
    resultado.semAssinaturaRetiradas += r.count;
  }

  const propostasNaoAssinadas = [
    ...new Set(
      adesoes
        .map((a) => a.proposta_id)
        .filter(
          (id): id is number =>
            id != null && !propostasComAdesaoAssinada.has(id) && !propostasLidas.has(id),
        ),
    ),
  ];
  if (propostasNaoAssinadas.length === 0) return;
  const r = await prisma.crmVendaImportada.deleteMany({
    where: {
      propostaIdCrm: { in: propostasNaoAssinadas },
      situacao: "ASSINADA_SEM_VENDA",
      processadaEm: null,
      obraId: null,
      excluidaNoCrmEm: null,
    },
  });
  resultado.semAssinaturaRetiradas += r.count;
}

/**
 * Marca o que existe aqui e SUMIU do CRM.
 *
 * O sync só lia o que existe lá. Adesão gerada no gerador e depois excluída
 * deixava as UCs dela aqui, congeladas, com cara de trabalho pendente — e nada
 * na tela dizia que a origem tinha ido embora.
 *
 * Nunca apaga: o operador pode já ter cadastrado a UC, vinculado a uma usina ou
 * aprovado a obra. Só marca `excluidaNoCrmEm` + motivo; a tela avisa em
 * vermelho e a decisão é de gente. Se reaparecer no CRM, `processar` limpa a
 * marca na rodada seguinte.
 */
async function marcarExcluidasNoCrm(ctx: {
  resultado: ResultadoSync;
  adesoes: AdesaoCrm[];
  propostasLidas: Set<number>;
  propostasComErro: Set<number>;
  ucsLidas: Set<string>;
}): Promise<void> {
  const { resultado, adesoes, propostasLidas, propostasComErro, ucsLidas } = ctx;
  const agora = new Date();

  // Trava contra CRM que responde 200 com lista vazia (tabela renomeada,
  // permissão revogada): sem ela, TODAS as UCs daqui virariam "excluídas".
  const totalAqui = await prisma.crmUcImportada.count();
  if (adesoes.length === 0 && totalAqui > 0) {
    resultado.erros.push(
      "O CRM devolveu zero adesões, mas há UCs importadas aqui — marcação de excluídas suspensa nesta rodada.",
    );
    return;
  }

  const adesoesExistentes = new Set(adesoes.map((a) => a.id));

  // --- UCs -----------------------------------------------------------------
  const ucsAqui = await prisma.crmUcImportada.findMany({
    where: { excluidaNoCrmEm: null },
    select: { id: true, adesaoIdCrm: true, codigoUc: true, propostaIdCrm: true },
  });
  const porMotivo = new Map<MotivoExclusaoCrm, string[]>();
  for (const u of ucsAqui) {
    if (ucsLidas.has(`${u.adesaoIdCrm}:${u.codigoUc}`)) continue;
    // Proposta que deu erro nesta rodada não foi lida por inteiro: não dá para
    // afirmar que a UC sumiu.
    if (propostasComErro.has(u.propostaIdCrm)) continue;

    const motivo: MotivoExclusaoCrm = !adesoesExistentes.has(u.adesaoIdCrm)
      ? "ADESAO_EXCLUIDA"
      : !propostasLidas.has(u.propostaIdCrm)
        ? "PROPOSTA_EXCLUIDA"
        : "UC_RETIRADA_DA_ADESAO";
    const lista = porMotivo.get(motivo) ?? [];
    lista.push(u.id);
    porMotivo.set(motivo, lista);
  }
  for (const [motivo, ids] of porMotivo) {
    const r = await prisma.crmUcImportada.updateMany({
      where: { id: { in: ids } },
      data: { excluidaNoCrmEm: agora, motivoExclusaoCrm: motivo },
    });
    resultado.ucsExcluidasNoCrm += r.count;
  }

  // --- Vendas --------------------------------------------------------------
  // Venda não lida nesta rodada pode ser só uma proposta que deixou de estar
  // "ganha" — isso NÃO é exclusão. Por isso pergunta ao CRM se ela existe.
  const vendasNaoLidas = await prisma.crmVendaImportada.findMany({
    where: { excluidaNoCrmEm: null, propostaIdCrm: { notIn: [...propostasLidas] } },
    select: { id: true, propostaIdCrm: true, situacao: true },
  });
  if (vendasNaoLidas.length > 0) {
    const statusNoCrm = new Map(
      (await listarPropostasPorIds(vendasNaoLidas.map((v) => v.propostaIdCrm))).map((p) => [
        p.id,
        p.status_negocio,
      ]),
    );
    const propostasComAdesao = new Set(
      adesoes.map((a) => a.proposta_id).filter((id): id is number => id != null),
    );
    for (const v of vendasNaoLidas) {
      let motivo: MotivoExclusaoCrm | null = null;
      if (!statusNoCrm.has(v.propostaIdCrm)) motivo = "PROPOSTA_EXCLUIDA";
      // Foi ganha e virou perdida: só "perdida" explícita conta. Voltar para
      // "em negociação" não desfaz o negócio por si só.
      else if (statusNoCrm.get(v.propostaIdCrm) === "perdida") motivo = "VENDA_PERDIDA";
      // Só estava aqui por causa da adesão assinada; a adesão sumiu e a venda
      // não fechou — sobra uma linha sem motivo de existir.
      else if (v.situacao === "ASSINADA_SEM_VENDA" && !propostasComAdesao.has(v.propostaIdCrm))
        motivo = "ADESAO_EXCLUIDA";
      if (!motivo) continue;
      await prisma.crmVendaImportada.update({
        where: { id: v.id },
        data: {
          excluidaNoCrmEm: agora,
          motivoExclusaoCrm: motivo,
          ...(motivo === "VENDA_PERDIDA" ? { statusNegocio: "perdida" } : {}),
        },
      });
      resultado.vendasExcluidasNoCrm += 1;
    }
  }

  resultado.ucsExcluidasPendentes = await prisma.crmUcImportada.count({
    where: { excluidaNoCrmEm: { not: null }, situacao: { not: "IGNORADA" } },
  });
}
