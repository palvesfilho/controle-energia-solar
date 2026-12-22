/**
 * Aviso ao cliente de que a cobrança foi emitida: EMAIL + WHATSAPP.
 *
 * 🔑 **Um ponto só, de propósito.** Antes de 05/09/2026 existiam três caminhos
 * de emissão e só um tentava avisar o cliente — o lote e a emissão avulsa
 * criavam boleto no Asaas e o cliente descobria quando vencia. Esta função é
 * chamada do fim do `emitBillingToAsaas`, por onde os três passam.
 *
 * ⚠️ **Nada aqui derruba a cobrança.** Boleto emitido com email falhado
 * continua boleto emitido: o erro de cada canal é gravado no billing para o
 * operador reenviar pela tela. O contrário — desfazer a cobrança porque o email
 * caiu — deixaria o Asaas e o banco em estados diferentes.
 *
 * **Modo de operação — `NOTIFICACAO_COBRANCA_MODO`:**
 *   simulacao (padrão) — monta tudo, registra no log para quem iria, NÃO envia.
 *   real                — envia de verdade.
 *   off                 — não faz nada.
 *
 * O padrão é `simulacao` porque isto toca caixa de entrada e celular de gente
 * de verdade e não tem desfazer. Sai de simulação com decisão explícita, não
 * por deploy.
 */
import { prisma } from "@/lib/prisma";
import { parseInstallments, serializeInstallments, type PagadorDaParcela } from "@/lib/billing-installments";
import { parcelaDoPagador, parcelaDoTitular } from "@/lib/divisao-instantaneo";
import { linkPublicoDaFatura } from "@/lib/fatura-publica";
import {
  textosDeCobranca,
  getEncargosCobranca,
  type TextoEstagio,
  type EncargosCobranca,
} from "@/lib/cobranca-textos";
import { enviarEmail, emailConfigurado } from "@/lib/email-transport";
import { getBotaoEmail, resolverBotaoEmail, type BotaoEmail } from "@/lib/cobranca-botao";
import { resumoEconomiaDaCobranca } from "@/lib/resumo-economia";
import { enviarTextoWhatsapp, uazapiConfigurado } from "@/lib/whatsapp-uazapi";
import { gerarESalvarDemonstrativo, gerarESalvarDemonstrativoPagador } from "@/lib/demonstrativo-pdf";
import { montarContato, formatarTelefone, type ContatoUc } from "@/lib/uc-trava-contato";
import {
  assuntoEmailCobranca,
  htmlEmailCobranca,
  textoEmailCobranca,
  textoWhatsappCobranca,
  type DadosCobranca,
} from "@/lib/cobranca-mensagens";

export type ModoNotificacao = "off" | "simulacao" | "real";

export function modoNotificacao(): ModoNotificacao {
  const v = (process.env.NOTIFICACAO_COBRANCA_MODO ?? "simulacao").toLowerCase();
  if (v === "real") return "real";
  if (v === "off") return "off";
  return "simulacao";
}

export type CanalNotificacao = "email" | "whatsapp";

function lerModo(v: string | undefined): ModoNotificacao | null {
  const s = (v ?? "").trim().toLowerCase();
  if (s === "real" || s === "simulacao" || s === "off") return s;
  return null;
}

/**
 * Modo de UM canal. `NOTIFICACAO_EMAIL_MODO` / `NOTIFICACAO_WHATSAPP_MODO`
 * sobrepõem o geral `NOTIFICACAO_COBRANCA_MODO`; vazios, vale o geral.
 *
 * 🔑 Existe porque em 06/12/2026 o Paulo decidiu começar SÓ pelo email: o chip
 * da Uazapi não está pareado, e ligar o geral em `real` ligaria o WhatsApp
 * junto. Produção fica: EMAIL=real, WHATSAPP=off.
 */
export function modoDoCanal(canal: CanalNotificacao): ModoNotificacao {
  const especifico =
    canal === "email"
      ? lerModo(process.env.NOTIFICACAO_EMAIL_MODO)
      : lerModo(process.env.NOTIFICACAO_WHATSAPP_MODO);
  return especifico ?? modoNotificacao();
}

/** A notificação própria está ligada? Se sim, o Asaas NÃO deve notificar também. */
export function notificacaoPropriaAtiva(): boolean {
  return (
    modoNotificacao() !== "off" ||
    modoDoCanal("email") !== "off" ||
    modoDoCanal("whatsapp") !== "off"
  );
}

/**
 * 🧪 Exceção de TESTE: pagadores cujo email da cobrança sai PELO ASAAS.
 *
 * `ASAAS_NOTIFICAR_TESTE` = CPF/CNPJ separados por vírgula (com ou sem
 * pontuação). Para esses documentos o pagador e a cobrança vão ao Asaas com a
 * notificação LIGADA e o NOSSO email é desligado — os dois juntos repetiriam o
 * envio duplo do teste de 06/09/2026. O WhatsApp continua sendo nosso.
 * Vazio (padrão) = ninguém; todo o resto segue a regra global acima.
 */
export function asaasNotificaDocumento(doc: string | null | undefined): boolean {
  const d = (doc ?? "").replace(/\D/g, "");
  if (!d) return false;
  return (process.env.ASAAS_NOTIFICAR_TESTE ?? "")
    .split(",")
    .map((s) => s.replace(/\D/g, ""))
    .filter(Boolean)
    .includes(d);
}

export type StatusCanal =
  | "enviado"
  | "simulado"
  | "erro"
  | "sem_destino"
  | "desligado";

export interface ResultadoCanal {
  status: StatusCanal;
  /** Para quem foi (ou iria): endereços de email, ou o E.164 do WhatsApp. */
  destino: string | null;
  erro: string | null;
  /** Enviado, mas com uma ressalva (ex.: email sem o PDF anexado). */
  aviso?: string;
  /** Só em simulação: o conteúdo que teria saído. */
  previa?: string;
}

export interface ResultadoNotificacao {
  billingId: string;
  modo: ModoNotificacao;
  email: ResultadoCanal;
  whatsapp: ResultadoCanal;
  /** Cobrança dividida: o email da outra pessoa, com o boleto dela. */
  emailOutroPagador?: ResultadoCanal;
}

export interface NotificarOpcoes {
  /** PDF já gerado pelo caller — evita gerar duas vezes no pipeline completo. */
  pdf?: { buffer: Buffer; nomeArquivo: string };
  /** Força o envio real mesmo em `simulacao` (usado pelo botão de teste). */
  forcarReal?: boolean;
  /**
   * Canais a usar. Padrão: os dois. O comando de envio em lote
   * (`scripts/enviar-emails-cobranca.ts`) passa `["email"]` — o `forcarReal`
   * dele nunca pode acordar o WhatsApp.
   */
  canais?: CanalNotificacao[];
  /** Pula quem já recebeu — o lote repete a cobrança dividida só para quem faltou. */
  soPendentes?: boolean;
}

const desligado = (): ResultadoCanal => ({
  status: "desligado",
  destino: null,
  erro: null,
});

/**
 * Link de pagamento que vai na mensagem.
 *
 * 🔑 **Preferimos SEMPRE o nosso** (`/fatura/<token>`): o cliente paga por PIX
 * ou boleto e abre o demonstrativo no domínio da empresa, em vez de ser jogado
 * no checkout hospedado do Asaas. Ver `lib/fatura-publica.ts`.
 *
 * O link do Asaas fica como reserva, e não é decoração: as cobranças emitidas
 * antes de 06/09/2026 não têm `tokenPublico`, e sem esta linha o reenvio de uma
 * delas sairia sem link nenhum.
 *
 * 🪤 **Cobrança parcelada não tem `asaasInvoiceUrl`.** Nesse caminho o campo
 * fica null de propósito (o "principal" é virtual — cada parcela tem o seu id
 * dentro do JSON `installments`). Sem tratar isso, o cliente parcelado receberia
 * "cobrança sem link" para sempre, calado.
 */
function linkDePagamento(billing: {
  tokenPublico: string | null;
  asaasInvoiceUrl: string | null;
  installments: string | null;
}): string | null {
  // `APP_BASE_URL` vazio produziria "/fatura/xxx" sem domínio — inútil dentro de
  // um email. Nesse caso vale mais o link do Asaas do que um link quebrado.
  if (billing.tokenPublico && process.env.APP_BASE_URL) {
    return linkPublicoDaFatura(billing.tokenPublico);
  }
  if (billing.asaasInvoiceUrl) return billing.asaasInvoiceUrl;
  const parcelas = parseInstallments(billing.installments);
  return parcelas?.find((p) => !p.pagador && p.asaasInvoiceUrl)?.asaasInvoiceUrl ?? null;
}

export async function notificarCobranca(
  billingId: string,
  opcoes: NotificarOpcoes = {},
): Promise<ResultadoNotificacao> {
  const canais = opcoes.canais ?? ["email", "whatsapp"];
  const modoDe = (c: CanalNotificacao): ModoNotificacao =>
    !canais.includes(c) ? "off" : opcoes.forcarReal ? "real" : modoDoCanal(c);
  const modoEmail = modoDe("email");
  const modoWhatsapp = modoDe("whatsapp");
  // Resumo para quem lê o resultado: "real" se algum canal envia de verdade.
  const modo: ModoNotificacao =
    modoEmail === "real" || modoWhatsapp === "real"
      ? "real"
      : modoEmail === "simulacao" || modoWhatsapp === "simulacao"
        ? "simulacao"
        : "off";
  if (modo === "off") {
    return { billingId, modo, email: desligado(), whatsapp: desligado() };
  }

  const billing = await prisma.consumerUnitBilling.findUnique({
    where: { id: billingId },
    include: { consumerUnit: { include: { consumer: true } } },
  });
  if (!billing) {
    const erro: ResultadoCanal = {
      status: "erro",
      destino: null,
      erro: "Cobrança não encontrada",
    };
    return { billingId, modo, email: erro, whatsapp: { ...erro } };
  }

  const uc = billing.consumerUnit;
  const contato = montarContato(uc.id, uc.consumer);
  const viva = billing.status !== "CANCELADO";
  const parteTitular = viva ? parcelaDoTitular(billing.installments) : null;
  const partePagador = viva ? parcelaDoPagador(billing.installments) : null;
  // Quem já pagou a sua parte não recebe "sua fatura chegou" num reenvio.
  const titularFora = !!parteTitular && (!!parteTitular.pagoEm || (!!opcoes.soPendentes && !!billing.emailEnviadoEm));
  const dados: DadosCobranca = {
    clienteNome: uc.consumer?.name ?? uc.nome,
    mes: billing.mes,
    ano: billing.ano,
    // Dividida: o titular é avisado só da parte dele.
    valor: parteTitular?.valor ?? billing.valorCobranca ?? 0,
    vencimento: billing.dataVencimento,
    linkPagamento: linkDePagamento(billing),
    // Custo sem/com desconto e economia — os números do PDF anexado.
    resumo: await resumoEconomiaDaCobranca(billingId),
    codigoUc: uc.codigoUc,
  };

  // A redação e os encargos vêm do banco (Personalizações → Textos de
  // cobrança). Lidos UMA vez por cobrança: os dois canais têm que dizer a
  // mesma coisa, e reler no meio abriria a janela para o operador salvar entre
  // o email e o WhatsApp.
  const textos = await textosDeCobranca();
  const encargos = await getEncargosCobranca();

  // 🧪 Pagador na exceção de teste: quem manda o email é o Asaas.
  const docPagador =
    uc.consumer?.cpfCnpj || uc.consumer?.document || uc.cpfCnpj || null;
  const email = modoEmail === "off" || titularFora
    ? desligado()
    : asaasNotificaDocumento(docPagador)
    ? {
        status: "desligado" as const,
        destino: null,
        erro: null,
        aviso: "email enviado pelo Asaas (ASAAS_NOTIFICAR_TESTE)",
      }
    : await notificarPorEmail(
        dados,
        contato,
        modoEmail,
        opcoes,
        textos.FATURA,
        encargos,
        // O botão (mostrar, texto, o que abre) vem de Personalizações → Textos
        // de cobrança. Ver lib/cobranca-botao.ts.
        await resolverBotaoEmail(await getBotaoEmail(), billing, dados.linkPagamento),
        {
          gravar: (d) => gravarEmail(billingId, d),
          gerarPdf: () => gerarESalvarDemonstrativo(billingId),
        },
      );
  const whatsapp =
    modoWhatsapp === "off" || titularFora
      ? desligado()
      : await notificarPorWhatsapp(billingId, dados, contato, modoWhatsapp, textos.FATURA, encargos);

  // A OUTRA PESSOA da cobrança dividida — só email, com o boleto e o PDF dela.
  let emailOutroPagador: ResultadoCanal | undefined;
  const outro = partePagador?.pagador;
  if (partePagador && outro) {
    const fora = !!partePagador.pagoEm || (!!opcoes.soPendentes && !!outro.emailEnviadoEm);
    if (modoEmail === "off" || fora || asaasNotificaDocumento(outro.cpfCnpj)) {
      emailOutroPagador = desligado();
    } else {
      const link = process.env.APP_BASE_URL ? linkPublicoDaFatura(outro.token) : partePagador.asaasInvoiceUrl;
      emailOutroPagador = await notificarPorEmail(
        {
          clienteNome: outro.nome,
          mes: billing.mes,
          ano: billing.ano,
          valor: partePagador.valor,
          vencimento: new Date(`${partePagador.dueDate}T12:00:00.000Z`),
          linkPagamento: link,
          resumo: null,
          codigoUc: uc.codigoUc,
        },
        { emails: [outro.email] },
        modoEmail,
        // O PDF que veio do caller é o do titular.
        {},
        textos.FATURA,
        encargos,
        await resolverBotaoEmail(
          await getBotaoEmail(),
          {
            tokenPublico: outro.token,
            asaasChargeId: partePagador.asaasChargeId,
            asaasInvoiceUrl: partePagador.asaasInvoiceUrl,
            installments: null,
          },
          link,
        ),
        {
          gravar: (d) => gravarEmailPagador(billingId, outro.token, d),
          gerarPdf: () => gerarESalvarDemonstrativoPagador(billingId),
        },
      );
    }
  }

  if (modoEmail === "simulacao" || modoWhatsapp === "simulacao") {
    console.log(
      `[notificar-cobranca][SIMULAÇÃO] billing=${billingId} uc=${uc.codigoUc} ` +
        `email→${email.destino ?? "—"} (${email.status}) ` +
        `whatsapp→${whatsapp.destino ?? "—"} (${whatsapp.status})` +
        (emailOutroPagador ? ` outro pagador→${emailOutroPagador.destino ?? "—"} (${emailOutroPagador.status})` : ""),
    );
  }

  return { billingId, modo, email, whatsapp, ...(emailOutroPagador ? { emailOutroPagador } : {}) };
}

// ------------------------------------------------------------------- Email

async function notificarPorEmail(
  dados: DadosCobranca,
  contato: Pick<ContatoUc, "emails">,
  modo: ModoNotificacao,
  opcoes: NotificarOpcoes,
  texto: TextoEstagio,
  encargos: EncargosCobranca,
  botao: BotaoEmail | null,
  /** Onde gravar o resultado e qual PDF anexar — mudam entre o titular e a outra pessoa. */
  alvo: {
    gravar: (d: GravacaoEmail) => Promise<void>;
    gerarPdf: () => Promise<{ buffer: Buffer; nomeArquivo: string }>;
  },
): Promise<ResultadoCanal> {
  if (contato.emails.length === 0) {
    const erro = "Cliente sem email cadastrado";
    if (modo === "real") await alvo.gravar({ erro });
    return { status: "sem_destino", destino: null, erro };
  }

  const destino = contato.emails.join("; ");
  const cfg = emailConfigurado();
  if (!cfg.ok) {
    const erro = `Email não configurado: ${cfg.motivo}`;
    if (modo === "real") await alvo.gravar({ erro });
    return { status: "erro", destino, erro };
  }

  const assunto = assuntoEmailCobranca(dados, texto, encargos);

  // ⚠️ A simulação sai ANTES de gerar o PDF de propósito.
  // `gerarESalvarDemonstrativo` escreve no storage e atualiza
  // `demonstrativoUrl`/`demonstrativoGeradoEm` no billing — uma "simulação" que
  // mexe no banco não é simulação. O preço é não provar aqui que o PDF monta;
  // quem prova isso é o botão "Visualizar Cobrança" da tela.
  if (modo === "simulacao") {
    return {
      status: "simulado",
      destino,
      erro: null,
      previa: `[${assunto}] ${textoEmailCobranca(dados, texto, encargos)}`,
    };
  }

  // O PDF é buscado aqui e não no caller para que o LOTE também mande o anexo.
  // Falhar em gerar o PDF não cancela o email: o cliente precisa saber do valor
  // e do vencimento de qualquer forma — mas a ressalva fica registrada.
  let pdf = opcoes.pdf ?? null;
  let avisoPdf: string | undefined;
  if (!pdf) {
    try {
      const g = await alvo.gerarPdf();
      pdf = { buffer: g.buffer, nomeArquivo: g.nomeArquivo };
    } catch (err) {
      avisoPdf = `enviado SEM o demonstrativo anexado: ${
        err instanceof Error ? err.message : String(err)
      }`;
    }
  }

  try {
    const r = await enviarEmail({
      to: contato.emails[0],
      cc: contato.emails.slice(1),
      subject: assunto,
      html: htmlEmailCobranca(dados, texto, encargos, botao),
      text: textoEmailCobranca(dados, texto, encargos, botao),
      attachments: pdf
        ? [
            {
              filename: pdf.nomeArquivo,
              content: pdf.buffer,
              contentType: "application/pdf",
            },
          ]
        : undefined,
    });
    await alvo.gravar({
      enviadoEm: new Date(),
      destinatarios: r.destinatarios.join("; "),
      // Ressalva do anexo fica gravada JUNTO com o "enviado": os dois campos
      // preenchidos é o que a tela pinta como âmbar, não como falha.
      erro: avisoPdf ? `ENVIADO ${avisoPdf}` : null,
    });
    return { status: "enviado", destino, erro: null, aviso: avisoPdf };
  } catch (err) {
    const erro = err instanceof Error ? err.message : String(err);
    await alvo.gravar({ erro });
    return { status: "erro", destino, erro };
  }
}

interface GravacaoEmail {
  enviadoEm?: Date;
  destinatarios?: string;
  erro: string | null;
}

/**
 * Resultado do email da outra pessoa, dentro da parcela dela. Relê e só grava se
 * ninguém mexeu no JSON no meio: o webhook grava o pagamento no mesmo campo, e
 * sobrescrever apagaria um "pago".
 */
async function gravarEmailPagador(billingId: string, token: string, d: GravacaoEmail) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const b = await prisma.consumerUnitBilling.findUnique({
      where: { id: billingId },
      select: { installments: true },
    });
    const itens = parseInstallments(b?.installments ?? null);
    if (!b || !itens) return;
    const novos = itens.map((i) => {
      if (i.pagador?.token !== token) return i;
      const pagador: PagadorDaParcela = {
        ...i.pagador,
        emailEnviadoEm: d.enviadoEm?.toISOString() ?? i.pagador.emailEnviadoEm,
        emailErro: d.erro,
      };
      return { ...i, pagador };
    });
    const r = await prisma.consumerUnitBilling.updateMany({
      where: { id: billingId, installments: b.installments },
      data: { installments: serializeInstallments(novos) },
    });
    if (r.count > 0) return;
  }
  console.error(`[notificar-cobranca] não gravou o email da outra pessoa do billing ${billingId}`);
}

async function gravarEmail(billingId: string, d: GravacaoEmail) {
  await prisma.consumerUnitBilling.update({
    where: { id: billingId },
    data: {
      ...(d.enviadoEm ? { emailEnviadoEm: d.enviadoEm } : {}),
      ...(d.destinatarios ? { emailDestinatarios: d.destinatarios } : {}),
      emailErro: d.erro,
    },
  });
}

// ---------------------------------------------------------------- WhatsApp

async function notificarPorWhatsapp(
  billingId: string,
  dados: DadosCobranca,
  contato: ContatoUc,
  modo: ModoNotificacao,
  texto: TextoEstagio,
  encargos: EncargosCobranca,
): Promise<ResultadoCanal> {
  if (!contato.telefone) {
    const erro = contato.telefoneCadastrado
      ? `Telefone cadastrado ("${contato.telefoneCadastrado}") não serve para WhatsApp`
      : "Cliente sem telefone cadastrado";
    if (modo === "real") await gravarWhatsapp(billingId, { erro });
    return { status: "sem_destino", destino: null, erro };
  }

  const destino = formatarTelefone(contato.telefone);

  // 🚫 Sem link não vai mensagem. Um WhatsApp dizendo "sua fatura chegou" sem
  // dizer onde pagar gera ligação para o SAC, não pagamento.
  if (!dados.linkPagamento) {
    const erro =
      "Cobrança sem link de pagamento do Asaas (invoiceUrl) — nada a enviar por WhatsApp";
    if (modo === "real") await gravarWhatsapp(billingId, { erro, numero: contato.telefone });
    return { status: "erro", destino, erro };
  }

  const cfg = uazapiConfigurado();
  if (!cfg.ok) {
    const erro = `WhatsApp não configurado: ${cfg.motivo}`;
    if (modo === "real") await gravarWhatsapp(billingId, { erro, numero: contato.telefone });
    return { status: "erro", destino, erro };
  }

  const mensagem = textoWhatsappCobranca(dados, texto, encargos);
  if (modo === "simulacao") {
    return { status: "simulado", destino, erro: null, previa: mensagem };
  }

  try {
    await enviarTextoWhatsapp(contato.telefone, mensagem);
    await gravarWhatsapp(billingId, {
      enviadoEm: new Date(),
      numero: contato.telefone,
      erro: null,
    });
    return { status: "enviado", destino, erro: null };
  } catch (err) {
    const erro = err instanceof Error ? err.message : String(err);
    await gravarWhatsapp(billingId, { erro, numero: contato.telefone });
    return { status: "erro", destino, erro };
  }
}

async function gravarWhatsapp(
  billingId: string,
  d: { enviadoEm?: Date; numero?: string; erro: string | null },
) {
  await prisma.consumerUnitBilling.update({
    where: { id: billingId },
    data: {
      ...(d.enviadoEm ? { whatsappEnviadoEm: d.enviadoEm } : {}),
      ...(d.numero ? { whatsappNumero: d.numero } : {}),
      whatsappErro: d.erro,
    },
  });
}
