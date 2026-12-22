"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FileText, FileBarChart2, Filter, Search, Send, Receipt, X, XCircle, CheckCircle2, Plug, Hourglass, Mail, MessageCircle, UserX, RefreshCw, ShieldAlert, Download, Eye, Lock, LockOpen, Split } from "lucide-react";
import { toast } from "sonner";
import { formatMonthYear, formatBRL } from "@/lib/formatters";
import {
  DEFAULT_INTERVAL_DAYS,
  MAX_INSTALLMENTS,
  generateDueDates,
  splitValueEvenly,
  parseInstallments,
} from "@/lib/billing-installments";
import { formatCodigoUc } from "@/lib/uc-codigo";
import { useFiltroTabela, type Faceta } from "@/lib/filtro-tabela";
import { ExportarTabela } from "@/components/ui/exportar-tabela";
import { FiltroColuna } from "@/components/ui/filtro-coluna";
import { AvisoPrimeirasCompensacoes } from "@/components/consumer-units/aviso-primeiras-compensacoes";
import { DivisaoInstantaneoDialog, type AlvoDivisao } from "@/components/billing/divisao-instantaneo-dialog";
import type { EstadoDivisao } from "@/lib/divisao-instantaneo";
import {
  BloquearCobrancaDialog,
  VerBloqueioDialog,
  type AlvoBloqueio,
  type BloqueioRow,
} from "@/components/billing/bloqueio-cobranca-dialog";

/**
 * Onde preencher o contato da cobrança. Email/telefone moram no cadastro do
 * CONSUMIDOR (consumer.email / emailsRecebimento / phone), não na UC — e
 * `/admin/unidades-consumidoras/[id]` nem existe (dava 404). Sem cliente
 * vinculado, a pendência é justamente vincular um: vai para a edição da UC.
 */
function linkCadastroContato(uc: { id: string; consumer: { id: string } | null }) {
  return uc.consumer
    ? `/admin/consumidores/${uc.consumer.id}`
    : `/admin/unidades-consumidoras/${uc.id}/editar`;
}

interface Row {
  consumerUnit: {
    id: string;
    nome: string;
    codigoUc: string;
    cpfCnpj: string | null;
    distribuidora: string | null;
    consumer: { id: string; name: string } | null;
  };
  billing: {
    id: string;
    valorCobranca: number | null;
    valorFatura: number | null;
    dataVencimento: string | null;
    notificarEmail?: boolean;
    notificarWhatsapp?: boolean;
    asaasChargeId?: string | null;
    asaasInvoiceUrl?: string | null;
    /** Parcelado: JSON das parcelas (cada uma com o seu asaasChargeId). */
    installments?: string | null;
    pagoEm?: string | null;
    demonstrativoValidadoEm?: string | null;
    demonstrativoValidadoPor?: string | null;
    demonstrativoUrl?: string | null;
    emailEnviadoEm?: string | null;
    emailErro?: string | null;
    emailDestinatarios?: string | null;
    whatsappEnviadoEm?: string | null;
    whatsappErro?: string | null;
    whatsappNumero?: string | null;
  } | null;
  /** Parte do instantâneo paga por outra pessoa. null = cobrança de um pagador só. */
  divisao: EstadoDivisao | null;
  status: string;
  faturaDistribuidoraDisponivel: boolean;
  /** PDF da fatura de energia da distribuidora no mês (null = sem PDF). */
  faturaPdfUrl?: string | null;
  /**
   * 🔒 Trava de contato: emitir dispara email + WhatsApp, e sem os dois canais
   * a cobrança sairia sem ninguém ser avisado. `bloqueia` já considera a chave
   * TRAVA_CONTATO_COBRANCA — com ela desligada a pendência ainda aparece, mas
   * não impede cobrar.
   */
  contato: {
    temEmail: boolean;
    temTelefone: boolean;
    emails: string[];
    telefone: string | null;
    telefoneCadastrado: string | null;
    pendencia: string | null;
    bloqueia: boolean;
  };
  /**
   * 🔒 Trava de faturamento: a UC ainda não teve NENHUMA fatura com
   * compensação. O servidor recusa validar e emitir (lib/uc-trava-faturamento);
   * aqui a tela desabilita o botão em vez de deixar clicar e falhar.
   */
  emImplantacao: boolean;
  /**
   * 🔒 Bloqueio MANUAL da cobrança (lib/cobranca-bloqueio.ts) — operador
   * travou com motivo. null = liberada. O servidor recusa validar e emitir.
   */
  bloqueio: BloqueioRow | null;
  /**
   * 🔒 Dupla conferência da fatura da distribuidora (Infosimples × PDF) —
   * lib/fatura-conferencia.ts. `trava` = DIVERGENTE ou ERRO_PDF: o servidor
   * recusa validar e emitir até o operador escolher o valor certo.
   * null = fatura nunca conferida (upload manual / legado).
   */
  conferencia: {
    billId: string;
    pdfUrl: string | null;
    status: string;
    trava: boolean;
    divergencias: {
      campo: string;
      rotulo: string;
      tipo: "brl" | "kwh" | "data";
      infosimples: number | string | null;
      pdf: number | string | null;
    }[];
    erro: string | null;
    /**
     * Fatura DIGITADA a partir de foto (lib/fatura-lancamento-manual.ts):
     * quem lançou e os números, para conferir contra a foto. null nas demais.
     */
    lancamento: {
      por: string;
      em: string;
      somaItens: number;
      diferenca: number;
      linhas: { rotulo: string; valor: string }[];
    } | null;
    liberadaPor: string | null;
    liberadaEm: string | null;
  } | null;
}

/** Fatura lançada à mão (foto) aguardando alguém conferir — trava a cobrança. */
const MANUAL_A_CONFERIR = "MANUAL_A_CONFERIR";

/** Valor de um campo conferido, como o operador lê na fatura. */
function formatValorConferido(
  v: number | string | null,
  tipo: "brl" | "kwh" | "data",
): string {
  if (v == null) return "não veio";
  if (tipo === "data") {
    const [a, m, d] = String(v).slice(0, 10).split("-");
    return `${d}/${m}/${a}`;
  }
  const n = Number(v);
  if (tipo === "kwh") return `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh`;
  return formatBRL(n);
}

const STATUS_LABEL: Record<string, string> = {
  PENDENTE: "Pendente",
  ENVIADO_ASAAS: "Enviado ao Asaas",
  PAGO: "Pago",
  ATRASADO: "Atrasado",
  CANCELADO: "Cancelado",
};

/** YYYY-MM-DD de hoje no fuso de São Paulo. */
function hojeSpYmd(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/**
 * Cobrança EM ATRASO — regra única do filtro de status, do selo da linha e do
 * KPI "Cobranças vencidas".
 * 🔑 Não dá para confiar só em `status === "ATRASADO"`: ele depende do webhook
 * PAYMENT_OVERDUE do Asaas, que já ficou pausado (02/12) e deixou cobrança
 * vencida como "Enviado ao Asaas". Então também conta: cobrança EMITIDA
 * (asaasChargeId), não paga/cancelada, com vencimento ANTES de hoje (no dia do
 * vencimento ainda não está atrasada — mesma regra do Asaas). Cobrança nunca
 * emitida não está "em atraso": o cliente nem recebeu o boleto.
 */
/**
 * Cobrança EMITIDA no Asaas. Parcelada deixa o `asaasChargeId` principal NULL e
 * guarda o id de cada parcela em `installments` — olhar só o principal fazia a
 * linha parcelada voltar a "Realizar Cobrança" e sumia o botão de baixar
 * (DIMARZARI set/26, 21/12/2026). Mesma regra do servidor (`billing-asaas.ts`,
 * `temCobrancaAtiva`).
 */
function cobrancaEmitida(b: Row["billing"] | null | undefined): boolean {
  if (!b) return false;
  if (b.asaasChargeId) return true;
  return !!parseInstallments(b.installments ?? null)?.some((p) => p.asaasChargeId);
}

function emAtraso(r: Row, hoje = hojeSpYmd()): boolean {
  if (r.status === "PAGO" || r.status === "CANCELADO") return false;
  // Parcelada: atrasada só se ALGUMA parcela emitida venceu sem pagamento — a
  // data do pai é a da 1ª parcela, que pode já estar paga (mesma regra de
  // `parceladasEmAtraso` em lib/inadimplencia.ts).
  const parcelas = parseInstallments(r.billing?.installments ?? null);
  if (parcelas?.length) {
    return parcelas.some(
      (p) =>
        !!p.asaasChargeId &&
        !p.pagoEm &&
        p.asaasStatus !== "DELETED" &&
        (p.asaasStatus === "OVERDUE" || p.dueDate < hoje),
    );
  }
  if (r.status === "ATRASADO") return true;
  const venc = r.billing?.dataVencimento?.slice(0, 10);
  return cobrancaEmitida(r.billing) && !!venc && venc < hoje;
}

function statusExibido(r: Row): string {
  return emAtraso(r) ? "ATRASADO" : r.status;
}

/**
 * Filtro da coluna Ações: o que a linha permite fazer agora. Espelha a mesma
 * ordem de decisão da célula (travas primeiro, depois cobrança/fatura) — se a
 * célula mudar, mudar aqui também.
 */
const ACAO_AGUARDANDO = "Aguardando fatura da distribuidora";
const ACAO_FATURA_DISPONIVEL = "Fatura disponível — emitir demonstrativo";
const ACAO_REALIZAR = "Demonstrativo gerado — realizar cobrança";
const ACAO_EMITIDA = "Cobrança emitida";
const ACAO_TRAVADA = "Travada (implantação, conferência ou contato)";
const ACAO_BLOQUEADA = "Bloqueada manualmente";
const ORDEM_ACAO = [ACAO_AGUARDANDO, ACAO_FATURA_DISPONIVEL, ACAO_REALIZAR, ACAO_EMITIDA, ACAO_TRAVADA, ACAO_BLOQUEADA];

/** Bloqueio manual que vale nesta linha (cobrança emitida e viva fica de fora). */
function bloqueioAtivo(r: Row): BloqueioRow | null {
  if (!r.bloqueio) return null;
  if (cobrancaEmitida(r.billing) && r.status !== "CANCELADO") return null;
  return r.bloqueio;
}

function situacaoAcao(r: Row): string {
  const semEmissao = !cobrancaEmitida(r.billing);
  const podeTentar = r.billing != null || r.faturaDistribuidoraDisponivel;
  if (bloqueioAtivo(r)) return ACAO_BLOQUEADA;
  if (semEmissao && podeTentar && (r.emImplantacao || r.contato.bloqueia)) return ACAO_TRAVADA;
  if (semEmissao && r.conferencia?.trava) return ACAO_TRAVADA;
  if (r.billing) return cobrancaEmitida(r.billing) ? ACAO_EMITIDA : ACAO_REALIZAR;
  return r.faturaDistribuidoraDisponivel ? ACAO_FATURA_DISPONIVEL : ACAO_AGUARDANDO;
}

/**
 * Fora do componente para a identidade do array não mudar a cada render.
 * O status entrou aqui junto com distribuidora e consumidor: os três recortam a
 * mesma lista, e um seletor só oferece o que existe no mês carregado — status
 * sem nenhuma cobrança some em vez de devolver tabela vazia.
 */
const FACETAS: Faceta<Row>[] = [
  {
    chave: "status",
    label: "Status",
    valor: (r) => {
      const s = statusExibido(r);
      return s === "ATRASADO" ? "Em atraso" : (STATUS_LABEL[s] ?? s);
    },
  },
  {
    chave: "situacao",
    label: "Situação",
    valor: (r) => (r.emImplantacao ? "Em implantação" : "Faturando"),
  },
  {
    chave: "acao",
    label: "Ações",
    valor: situacaoAcao,
    ordenar: (a, b) => ORDEM_ACAO.indexOf(a) - ORDEM_ACAO.indexOf(b),
  },
  {
    chave: "consumidor",
    label: "Consumidor",
    valor: (r) => r.consumerUnit.consumer?.name,
  },
  {
    chave: "conferencia",
    label: "Conferência da fatura",
    valor: (r) =>
      !r.conferencia
        ? "Não conferida"
        : r.conferencia.status === MANUAL_A_CONFERIR
          ? "Lançada à mão — conferir"
          : r.conferencia.status === "MANUAL_CONFERIDA"
            ? "Lançada à mão — conferida"
        : r.conferencia.trava
          ? "Divergente"
          : r.conferencia.status === "CONFERIDA"
            ? "Conferida"
            : "Liberada pelo operador",
  },
  {
    chave: "contato",
    label: "Contato",
    valor: (r) =>
      r.contato.pendencia ? "Cadastro incompleto" : "Email e WhatsApp ok",
  },
];

interface CobrancaModalState {
  billingId: string;
  consumerUnitNome: string;
  codigoUc: string;
  valorCobranca: number | null;
  dataVencimento: string;
  notificarEmail: boolean;
  notificarWhatsapp: boolean;
  /** Para quem o aviso vai — mostrado antes de confirmar. */
  emails: string[];
  telefone: string | null;
  jaEnviado: boolean;
  divisao: EstadoDivisao | null;
  // Parcelamento
  parcelarAtivo: boolean;
  parcelasN: number;
  parcelasIntervaloDias: number;
}

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  PENDENTE: { label: "Pendente", className: "bg-slate-400 hover:bg-slate-500" },
  ENVIADO_ASAAS: { label: "Enviado ao Asaas", className: "bg-blue-500 hover:bg-blue-600" },
  PAGO: { label: "Pago", className: "bg-emerald-500 hover:bg-emerald-600" },
  ATRASADO: { label: "Atrasado", className: "bg-red-500 hover:bg-red-600" },
  CANCELADO: { label: "Cancelado", className: "bg-slate-600 hover:bg-slate-700" },
};

const selectClass =
  "text-sm border rounded-lg px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all";

function parseMes(mes: string): { ano: number; mesNum: number } | null {
  const m = mes.match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  return { ano: Number(m[1]), mesNum: Number(m[2]) };
}

const MESES_OPTS = [
  { v: 1, l: "Janeiro" }, { v: 2, l: "Fevereiro" }, { v: 3, l: "Março" },
  { v: 4, l: "Abril" }, { v: 5, l: "Maio" }, { v: 6, l: "Junho" },
  { v: 7, l: "Julho" }, { v: 8, l: "Agosto" }, { v: 9, l: "Setembro" },
  { v: 10, l: "Outubro" }, { v: 11, l: "Novembro" }, { v: 12, l: "Dezembro" },
];

// COBRANÇA EM LOTE (13/12/2026, pedido do Paulo). Substitui o lote antigo
// (batch/asaas), desligado desde 28/07: aquele emitia o mês INTEIRO num clique,
// sem prévia e sem PDF/email. Este:
//   • só cobra linhas MARCADAS na tela, e só as que o botão "Realizar Cobrança"
//     da própria linha deixaria cobrar (`podeCobrarEmLote`) — logo, só do mês
//     aberto na tela;
//   • pede um vencimento ÚNICO (não pode estar no passado) e mostra quantidade
//     e total antes de confirmar;
//   • emite UMA A UMA pelo mesmo endpoint da linha (emitir-cobranca): mesmas
//     travas, mesmo PDF e mesmo email ao cliente — 1 email por UC, inclusive
//     para cliente com várias UCs (decisão do Paulo);
//   • uma recusa não para o lote; o resultado sai linha a linha.
const LOTE_MAX = 50;

/**
 * Linha que pode entrar na cobrança em lote: exatamente o estado em que a
 * célula Ações mostra "Realizar Cobrança" HABILITADO (sem trava, validado,
 * nunca emitida). Cancelada fica de fora de propósito: reemitir é uma a uma.
 */
function podeCobrarEmLote(r: Row): boolean {
  const b = r.billing;
  if (!b || cobrancaEmitida(b)) return false;
  if (r.status === "PAGO" || r.status === "CANCELADO") return false;
  if (r.emImplantacao || r.contato.bloqueia || r.conferencia?.trava) return false;
  if (bloqueioAtivo(r)) return false;
  if (r.divisao?.erro) return false;
  if (!b.demonstrativoValidadoEm) return false;
  return (b.valorCobranca ?? 0) > 0;
}

interface ResultadoLote {
  billingId: string;
  codigoUc: string;
  nome: string;
  valor: number;
  situacao: "emitida" | "pulada" | "erro";
  detalhe: string | null;
}

/** `5555999768597` → `(55) 99976-8597`. Só exibição. */
function formatarTelefoneBR(e164: string): string {
  const d = e164.replace(/\D/g, "");
  if (d.length !== 13) return e164;
  return `(${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
}

/**
 * Um sinal por canal (email / WhatsApp) na coluna "Avisado".
 *
 * Quatro estados, e a distinção entre eles é o ponto:
 *   verde   — saiu
 *   âmbar   — saiu, mas com ressalva (ex.: sem o PDF anexado). Os DOIS campos
 *             preenchidos, `enviadoEm` e `erro`, é o que produz este estado.
 *   vermelho— tentou e falhou
 *   cinza   — ainda não houve envio (ou nem há para onde enviar)
 *
 * ⚠️ "Sem destino cadastrado" nunca pode parecer "ainda não enviamos": é
 * pendência de cadastro, e some da vista se ficar cinza igual ao resto.
 */
function SinalCanal({
  Icone,
  enviadoEm,
  erro,
  destino,
  rotulo,
  temDestino,
}: {
  Icone: typeof Mail;
  enviadoEm?: string | null;
  erro?: string | null;
  destino?: string | null;
  rotulo: string;
  temDestino: boolean;
}) {
  const enviado = !!enviadoEm;
  const comRessalva = enviado && !!erro;
  const falhou = !enviado && !!erro;

  const cor = comRessalva
    ? "text-amber-600 dark:text-amber-400"
    : enviado
      ? "text-emerald-600 dark:text-emerald-400"
      : falhou || !temDestino
        ? "text-red-600 dark:text-red-400"
        : "text-slate-300 dark:text-slate-600";

  const quando = enviadoEm ? new Date(enviadoEm).toLocaleString("pt-BR") : null;
  const titulo = !temDestino
    ? `${rotulo}: sem destino cadastrado — preencha no cadastro do cliente`
    : comRessalva
      ? `${rotulo} enviado em ${quando} para ${destino ?? "—"}. Ressalva: ${erro}`
      : enviado
        ? `${rotulo} enviado em ${quando} para ${destino ?? "—"}`
        : falhou
          ? `${rotulo} falhou: ${erro}`
          : `${rotulo} ainda não enviado${destino ? ` — iria para ${destino}` : ""}`;

  return (
    <span title={titulo} className={`inline-flex ${cor}`}>
      <Icone className="h-4 w-4" />
    </span>
  );
}

export default function FaturamentoUCMesPage() {
  const params = useParams();
  const router = useRouter();
  const mesParam = params.mes as string;
  const parsed = parseMes(mesParam);

  const anosOpts = useMemo(() => {
    const y = new Date().getFullYear();
    const arr: number[] = [];
    for (let i = y + 1; i >= y - 4; i--) arr.push(i);
    return arr;
  }, []);

  function navigateTo(ano: number, mesNum: number) {
    const novoMes = `${ano}-${String(mesNum).padStart(2, "0")}`;
    // O mês é parte da rota: trocá-lo remonta a tela e zera o estado. A busca e
    // os funis seguem pela query, que o `useFiltroTabela` relê ao montar. O texto
    // digitado vem do estado porque a URL pode ainda não ter a última tecla.
    const query = new URLSearchParams(window.location.search);
    if (filtro.busca) query.set("q", filtro.busca);
    else query.delete("q");
    const qs = query.toString();
    router.push(
      `/admin/faturamento/unidades-consumidoras/${novoMes}${qs ? `?${qs}` : ""}`,
    );
  }

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState<string | null>(null);
  // Cobrança em lote: ids de billing marcados + janela de confirmação/resultado.
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [loteAberto, setLoteAberto] = useState(false);
  const [loteVenc, setLoteVenc] = useState("");
  const [loteTipo, setLoteTipo] = useState<"BOLETO" | "PIX" | "UNDEFINED">("BOLETO");
  const [loteRodando, setLoteRodando] = useState(false);
  const [loteProgresso, setLoteProgresso] = useState(0);
  const [loteResultados, setLoteResultados] = useState<ResultadoLote[] | null>(null);
  const [cobrancaModal, setCobrancaModal] = useState<CobrancaModalState | null>(null);
  const [cobrancaBillingType, setCobrancaBillingType] =
    useState<"UNDEFINED" | "BOLETO" | "PIX" | "CREDIT_CARD">("BOLETO");
  const [cobrancaSaving, setCobrancaSaving] = useState<"save" | "send" | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [previewModal, setPreviewModal] = useState<{ billingId: string; codigoUc: string; nome: string; outroPagador: string | null } | null>(null);
  // 🔒 Bloqueio manual: janela de bloquear e janela de ver motivo/desbloquear.
  const [divisaoAlvo, setDivisaoAlvo] = useState<AlvoDivisao | null>(null);
  const [bloquearAlvo, setBloquearAlvo] = useState<AlvoBloqueio | null>(null);
  const [verBloqueio, setVerBloqueio] = useState<{ alvo: AlvoBloqueio; bloqueio: BloqueioRow } | null>(null);
  // Prévia da FATURA DE ENERGIA (PDF da distribuidora) — o olho da coluna Cobrança.
  const [faturaPreview, setFaturaPreview] = useState<{ pdfUrl: string; codigoUc: string; nome: string } | null>(null);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [reenviandoId, setReenviandoId] = useState<string | null>(null);

  // Antes do `return` de mês inválido lá embaixo: hook não pode ficar atrás de
  // saída condicional.
  const filtro = useFiltroTabela(rows, {
    busca: (r) => [
      r.consumerUnit.nome,
      r.consumerUnit.codigoUc,
      r.consumerUnit.consumer?.name,
    ],
    facetas: FACETAS,
    sincronizarUrl: true,
  });

  const recarregar = async () => {
    if (!parsed) return;
    const data = await fetch(
      `/api/billing/consumer-units?ano=${parsed.ano}&mes=${parsed.mesNum}`,
    ).then((r) => r.json());
    setRows(Array.isArray(data) ? data : []);
  };

  useEffect(() => {
    if (!parsed) {
      setLoading(false);
      return;
    }
    fetch(`/api/billing/consumer-units?ano=${parsed.ano}&mes=${parsed.mesNum}`)
      .then((r) => r.json())
      .then((data: Row[]) => setRows(Array.isArray(data) ? data : []))
      .finally(() => setLoading(false));
  }, [parsed?.ano, parsed?.mesNum]);

  /**
   * Reenvia o aviso ao cliente SEM tocar na cobrança do Asaas — é o que o
   * operador faz depois de consertar o email ou o telefone no cadastro.
   * Reemitir a cobrança para conseguir o mesmo efeito criaria uma segunda
   * cobrança para o mesmo mês.
   */
  const handleReenviarAviso = async (billingId: string) => {
    setReenviandoId(billingId);
    try {
      const res = await fetch(
        `/api/admin/faturamento/unidades-consumidoras/${billingId}/notificar`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Falha ao reenviar o aviso");
        return;
      }
      // O modo `simulacao` é o padrão do servidor: dizer "enviado" quando nada
      // saiu seria a pior mentira possível nesta tela.
      if (data.modo === "simulacao") {
        toast.warning(
          `SIMULAÇÃO — nada foi enviado. Iria para ${data.email?.destino ?? "—"} e ${data.whatsapp?.destino ?? "—"}.`,
        );
      } else {
        const partes = [
          `Email: ${data.email?.status ?? "—"}`,
          `WhatsApp: ${data.whatsapp?.status ?? "—"}`,
        ];
        const houveErro = data.email?.erro || data.whatsapp?.erro;
        if (houveErro) {
          toast.error(`${partes.join(" · ")} — ${data.email?.erro ?? data.whatsapp?.erro}`);
        } else {
          toast.success(partes.join(" · "));
        }
      }
      await recarregar();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Falha ao reenviar o aviso");
    } finally {
      setReenviandoId(null);
    }
  };

  /**
   * UCs que não podem ser cobradas por falta de contato.
   *
   * Conta sobre TODAS as linhas do mês, não sobre o filtro: é um aviso de
   * cadastro, e escondê-lo quando o operador filtra a tela faria a pendência
   * sumir sem ter sido resolvida.
   */
  const semContato = useMemo(
    () => rows.filter((r) => r.contato.pendencia),
    [rows],
  );

  /**
   * 🔒 Faturas travadas pela dupla conferência (Infosimples × PDF).
   * Mesma regra do aviso de contato: conta sobre TODAS as linhas do mês, não
   * sobre o filtro — filtrar a tela não resolve a divergência.
   */
  const faturasDivergentes = useMemo(
    () => rows.filter((r) => r.conferencia?.trava && r.conferencia.status !== MANUAL_A_CONFERIR),
    [rows],
  );
  /** Faturas DIGITADAS a partir de foto esperando alguém conferir contra a foto. */
  const faturasManuais = useMemo(
    () => rows.filter((r) => r.conferencia?.status === MANUAL_A_CONFERIR),
    [rows],
  );
  const [conferindoId, setConferindoId] = useState<string | null>(null);
  const resolverConferencia = async (
    billId: string,
    acao: "USAR_PDF" | "MANTER_INFOSIMPLES" | "RECONFERIR" | "CONFIRMAR_MANUAL",
  ) => {
    setConferindoId(billId);
    try {
      const res = await fetch(`/api/admin/faturamento/conferencia-fatura/${billId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(j.error ?? "Não foi possível resolver a conferência");
        return;
      }
      toast.success(
        acao === "CONFIRMAR_MANUAL"
          ? "Fatura conferida — cobrança liberada"
          : acao === "USAR_PDF"
          ? "Valores do PDF gravados e cobrança recalculada"
          : acao === "MANTER_INFOSIMPLES"
            ? "Fatura liberada mantendo a leitura da Infosimples"
            : j.status === "CONFERIDA"
              ? "Conferida: Infosimples e PDF agora batem"
              : "Conferência refeita — a divergência continua",
      );
      await recarregar();
    } finally {
      setConferindoId(null);
    }
  };

  const handleOpen = async (consumerUnitId: string) => {
    if (!parsed) return;
    setOpening(consumerUnitId);
    try {
      const res = await fetch("/api/billing/consumer-units", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consumerUnitId, ano: parsed.ano, mes: parsed.mesNum }),
      });
      const billing = await res.json();
      window.location.href = `/admin/faturamento/unidades-consumidoras/${mesParam}/${billing.id}`;
    } catch {
      setOpening(null);
    }
  };

  /** Liga/desliga uma linha na seleção do lote (só linhas elegíveis). */
  const alternarSelecao = (billingId: string) => {
    setSelecionados((prev) => {
      const n = new Set(prev);
      if (n.has(billingId)) n.delete(billingId);
      else n.add(billingId);
      return n;
    });
  };

  const abrirLote = () => {
    setLoteResultados(null);
    setLoteProgresso(0);
    setLoteVenc("");
    setLoteAberto(true);
  };

  const fecharLote = async () => {
    if (loteRodando) return;
    const houveEnvio = loteResultados != null;
    setLoteAberto(false);
    setLoteResultados(null);
    if (houveEnvio) {
      setSelecionados(new Set());
      await refreshRows();
    }
  };

  /**
   * Emite as linhas marcadas UMA A UMA pelo endpoint da própria linha
   * (emitir-cobranca): mesmas travas, mesmo PDF, mesmo email ao cliente.
   * Sequencial de propósito — o pipeline gera PDF (Chromium) e manda email por
   * cobrança; em paralelo isso sobrecarrega o servidor e o Resend.
   */
  const executarLote = async (alvo: Row[]) => {
    if (loteRodando || alvo.length === 0) return;
    if (!loteVenc || loteVenc < hojeSpYmd()) {
      toast.error("Escolha uma data de vencimento a partir de hoje.");
      return;
    }
    if (alvo.length > LOTE_MAX) {
      toast.error(`No máximo ${LOTE_MAX} cobranças por lote.`);
      return;
    }
    setLoteRodando(true);
    setLoteProgresso(0);
    const resultados: ResultadoLote[] = [];
    try {
      for (const r of alvo) {
        const b = r.billing!;
        const base = {
          billingId: b.id,
          codigoUc: r.consumerUnit.codigoUc,
          nome: r.consumerUnit.nome,
          valor: b.valorCobranca ?? 0,
        };
        try {
          const res = await fetch(
            `/api/admin/faturamento/unidades-consumidoras/${b.id}/emitir-cobranca`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ billingType: loteTipo, dataVencimento: loteVenc }),
            },
          );
          const d = await res.json().catch(() => ({}));
          if (res.ok) {
            resultados.push({
              ...base,
              situacao: "emitida",
              detalhe: d.emailErro
                ? `Cobrança emitida, mas o email falhou: ${d.emailErro}`
                : d.emailEnviado
                  ? "Email entregue ao cliente"
                  : null,
            });
          } else {
            resultados.push({
              ...base,
              situacao: d.skipped ? "pulada" : "erro",
              detalhe: d.error || d.detail || d.skipped || `HTTP ${res.status}`,
            });
          }
        } catch (err) {
          resultados.push({
            ...base,
            situacao: "erro",
            detalhe: err instanceof Error ? err.message : "Falha de rede",
          });
        }
        setLoteProgresso(resultados.length);
      }
    } finally {
      setLoteResultados(resultados);
      setLoteRodando(false);
    }
    const ok = resultados.filter((x) => x.situacao === "emitida").length;
    const falhas = resultados.length - ok;
    if (falhas === 0) toast.success(`${ok} cobrança(s) emitida(s) em lote`);
    else toast.warning(`${ok} emitida(s), ${falhas} não emitida(s) — veja o resultado`);
  };

  const openCobrancaModal = (r: Row) => {
    if (!r.billing) return;
    const vencISO = r.billing.dataVencimento
      ? r.billing.dataVencimento.slice(0, 10)
      : "";
    setCobrancaModal({
      billingId: r.billing.id,
      consumerUnitNome: r.consumerUnit.nome,
      codigoUc: r.consumerUnit.codigoUc,
      valorCobranca: r.billing.valorCobranca,
      dataVencimento: vencISO,
      notificarEmail: r.billing.notificarEmail ?? true,
      notificarWhatsapp: r.billing.notificarWhatsapp ?? false,
      emails: r.contato.emails,
      telefone: r.contato.telefone,
      jaEnviado: !!cobrancaEmitida(r.billing) && r.status !== "CANCELADO",
      divisao: r.divisao,
      parcelarAtivo: false,
      parcelasN: 2,
      parcelasIntervaloDias: DEFAULT_INTERVAL_DAYS,
    });
  };

  const handleCancelar = async (billingId: string) => {
    if (!confirm("Cancelar esta cobrança no Asaas? O cliente não poderá mais pagar este boleto.")) return;
    setCancelingId(billingId);
    try {
      const res = await fetch(`/api/billing/consumer-units/${billingId}/asaas`, {
        method: "DELETE",
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error("Erro ao cancelar", { description: d.detail || d.error });
        return;
      }
      toast.success("Cobrança cancelada no Asaas");
      await refreshRows();
    } finally {
      setCancelingId(null);
    }
  };

  const handleDesbloquear = async (billingId: string) => {
    const res = await fetch(`/api/admin/faturamento/unidades-consumidoras/${billingId}/bloqueio`, {
      method: "DELETE",
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error("Não foi possível desbloquear", { description: d.error });
      return;
    }
    toast.success("Cobrança desbloqueada");
    setVerBloqueio(null);
    await refreshRows();
  };

  const handleToggleValidacao = async (billingId: string, jaValidado: boolean) => {
    setValidatingId(billingId);
    try {
      const res = await fetch(
        `/api/admin/faturamento/unidades-consumidoras/${billingId}/validar-demonstrativo`,
        { method: jaValidado ? "DELETE" : "POST" },
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(jaValidado ? "Erro ao invalidar" : "Erro ao validar", {
          description: d.error,
        });
        return;
      }
      toast.success(jaValidado ? "Validação removida" : "Demonstrativo validado");
      await refreshRows();
    } finally {
      setValidatingId(null);
    }
  };

  const refreshRows = async () => {
    if (!parsed) return;
    const r2 = await fetch(
      `/api/billing/consumer-units?ano=${parsed.ano}&mes=${parsed.mesNum}`,
    );
    const j = await r2.json();
    setRows(Array.isArray(j) ? j : []);
  };

  const handleSalvarCobranca = async () => {
    if (!cobrancaModal) return;
    setCobrancaSaving("save");
    try {
      const res = await fetch(
        `/api/billing/consumer-units/${cobrancaModal.billingId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dataVencimento: cobrancaModal.dataVencimento || null,
            notificarEmail: cobrancaModal.notificarEmail,
            notificarWhatsapp: cobrancaModal.notificarWhatsapp,
          }),
        },
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error("Erro ao salvar", { description: d.error || `HTTP ${res.status}` });
        return;
      }
      toast.success("Preferências salvas");
      await refreshRows();
      setCobrancaModal(null);
    } finally {
      setCobrancaSaving(null);
    }
  };

  const handleSalvarEEnviar = async () => {
    if (!cobrancaModal) return;
    if (cobrancaModal.jaEnviado) {
      toast.error("Esta cobrança já foi enviada ao Asaas.");
      return;
    }
    if (!cobrancaModal.valorCobranca || cobrancaModal.valorCobranca <= 0) {
      toast.error("Valor de cobrança não preenchido para esta UC.");
      return;
    }
    setCobrancaSaving("send");
    try {
      // Monta installments se parcelamento ativo (>= 2 parcelas).
      let installments: { dueDate: string; valor: number }[] | undefined;
      if (cobrancaModal.parcelarAtivo && cobrancaModal.parcelasN >= 2) {
        if (!cobrancaModal.dataVencimento) {
          toast.error("Defina a data do primeiro vencimento.");
          setCobrancaSaving(null);
          return;
        }
        const valores = splitValueEvenly(
          cobrancaModal.valorCobranca,
          cobrancaModal.parcelasN,
        );
        const datas = generateDueDates(
          new Date(cobrancaModal.dataVencimento + "T12:00:00"),
          cobrancaModal.parcelasN,
          cobrancaModal.parcelasIntervaloDias,
        );
        installments = valores.map((valor, i) => ({
          dueDate: datas[i],
          valor,
        }));
      }
      // Single-charge (sem parcelamento): novo pipeline com PDF + Resend.
      // Parcelado: mantém o endpoint legado (suporte a installments ainda
      // não foi portado pro novo fluxo).
      const isInstallments = !!installments && installments.length > 1;
      const endpoint = isInstallments
        ? `/api/billing/consumer-units/${cobrancaModal.billingId}/asaas`
        : `/api/admin/faturamento/unidades-consumidoras/${cobrancaModal.billingId}/emitir-cobranca`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isInstallments
            ? {
                billingType: cobrancaBillingType,
                dataVencimento: cobrancaModal.dataVencimento || null,
                notificarEmail: cobrancaModal.notificarEmail,
                notificarWhatsapp: cobrancaModal.notificarWhatsapp,
                installments,
              }
            : {
                billingType: cobrancaBillingType,
                dataVencimento: cobrancaModal.dataVencimento || null,
              },
        ),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error("Erro ao enviar", { description: d.detail || d.error || d.skipped });
        return;
      }
      if (!isInstallments && d.emailErro) {
        toast.warning("Cobrança enviada, mas email falhou", { description: d.emailErro });
      } else if (!isInstallments && d.emailEnviado) {
        toast.success("Cobrança enviada e email entregue ao cliente");
      } else {
        toast.success("Cobrança enviada ao Asaas");
      }
      await refreshRows();
      setCobrancaModal(null);
    } finally {
      setCobrancaSaving(null);
    }
  };

  if (!parsed) {
    return <div className="p-8 text-center text-sm text-muted-foreground">Mês inválido</div>;
  }

  const filtered = filtro.filtrados;
  const qtdBloqueadas = rows.filter((r) => bloqueioAtivo(r)).length;

  // Lote: elegíveis na lista VISÍVEL (o "marcar todas" respeita o filtro) e
  // marcadas que AINDA são elegíveis — se uma linha travou ou foi emitida
  // depois de marcada, ela sai do lote sozinha.
  const elegiveisVisiveis = filtered.filter(podeCobrarEmLote);
  const todasVisiveisMarcadas =
    elegiveisVisiveis.length > 0 &&
    elegiveisVisiveis.every((r) => selecionados.has(r.billing!.id));
  const loteAlvo = rows.filter(
    (r) => podeCobrarEmLote(r) && selecionados.has(r.billing!.id),
  );
  const loteTotal = loteAlvo.reduce((s, r) => s + (r.billing?.valorCobranca ?? 0), 0);
  const alternarTodasVisiveis = () => {
    setSelecionados((prev) => {
      const n = new Set(prev);
      for (const r of elegiveisVisiveis) {
        if (todasVisiveisMarcadas) n.delete(r.billing!.id);
        else n.add(r.billing!.id);
      }
      return n;
    });
  };

  // Com filtro ativo os KPIs deixam de ser o retrato do mês. Dizer isso na tela
  // é o que impede a leitura errada no sentido contrário.
  const filtroAtivo = filtro.ativos > 0;

  const hojeYmd = hojeSpYmd();
  // Os KPIs somam sobre `filtered`, NÃO sobre `rows`: o número em cima da tela
  // tem que descrever a lista que está embaixo dela. Somando o mês inteiro, o
  // operador filtrava por um cliente e continuava lendo o faturamento geral
  // como se fosse daquele cliente.
  const kpis = filtered.reduce(
    (acc, r) => {
      const valor = r.billing?.valorCobranca ?? 0;
      if (r.billing && r.status !== "CANCELADO") acc.faturamento += valor;
      if (r.status === "PAGO") acc.recebido += valor;
      if (emAtraso(r, hojeYmd)) {
        acc.vencidasCount += 1;
        acc.inadimplencia += valor;
      }
      const semCobranca =
        !r.billing ||
        (!cobrancaEmitida(r.billing) && r.status !== "CANCELADO");
      if (semCobranca) acc.naoCobradas += 1;
      return acc;
    },
    { faturamento: 0, recebido: 0, inadimplencia: 0, vencidasCount: 0, naoCobradas: 0 },
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
          <Plug className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">
            Cobrança UCs — {formatMonthYear(parsed.mesNum, parsed.ano)}
          </h1>
          <p className="text-sm text-muted-foreground">
            Selecione uma unidade consumidora para gerar/abrir a cobrança do mês
          </p>
        </div>
        {qtdBloqueadas > 0 && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-800 dark:bg-red-950/50 dark:text-red-200">
            <Lock className="h-3.5 w-3.5" />
            {qtdBloqueadas} cobrança{qtdBloqueadas > 1 ? "s" : ""} bloqueada{qtdBloqueadas > 1 ? "s" : ""}
          </span>
        )}
      </div>

      {/* UCs que estrearam o desconto na fatura e ainda não foram liberadas pra
          cobrança. Aparece aqui, e não só na tela de UCs, porque é aqui que a
          cobrança acontece — quem está cobrando não deveria precisar lembrar de
          ir conferir a outra tela. Some sozinho quando não há pendência. */}
      <AvisoPrimeirasCompensacoes />

      {/* 🔒 TRAVA DE CONTATO — cadastro urgente.
          Emitir dispara email + WhatsApp; sem os dois canais a cobrança sairia
          sem ninguém ser avisado. Este bloco existe para o operador saber QUEM
          consertar, não só que "algo está errado". */}
      {semContato.length > 0 && (
        <Card className="border-red-300 dark:border-red-900">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start gap-3">
              <UserX className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-red-700 dark:text-red-300">
                  {semContato.length}{" "}
                  {semContato.length === 1 ? "UC precisa" : "UCs precisam"} de cadastro de contato
                  {semContato.some((r) => r.contato.bloqueia)
                    ? " — a cobrança está bloqueada"
                    : " (trava desligada: a cobrança sai mesmo assim)"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Toda cobrança emitida envia a fatura por email e um aviso por WhatsApp.
                  Sem email e celular no cadastro do cliente, o boleto sairia e o cliente
                  só descobriria no vencimento.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto max-h-64 overflow-y-auto rounded border">
              <table className="w-full text-xs" data-tabela="faturamento-sem-contato">
                <thead className="sticky top-0 bg-muted/80 backdrop-blur">
                  <tr className="text-left text-muted-foreground">
                    <th className="px-2 py-1.5 font-medium">UC</th>
                    <th className="px-2 py-1.5 font-medium">Cliente</th>
                    <th className="px-2 py-1.5 font-medium">O que falta</th>
                    <th className="px-2 py-1.5 font-medium text-right">Cadastro</th>
                  </tr>
                </thead>
                <tbody>
                  {semContato.map((r) => (
                    <tr key={r.consumerUnit.id} className="border-t">
                      <td className="px-2 py-1.5 font-mono">
                        {formatCodigoUc(r.consumerUnit.codigoUc)}
                      </td>
                      <td className="px-2 py-1.5">
                        {r.consumerUnit.consumer?.name ?? r.consumerUnit.nome}
                      </td>
                      <td className="px-2 py-1.5 text-red-700 dark:text-red-300">
                        {r.contato.pendencia}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <Link
                          href={linkCadastroContato(r.consumerUnit)}
                          className="text-blue-700 dark:text-blue-400 hover:underline font-medium"
                        >
                          Abrir cadastro
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ExportarTabela
              tabela="faturamento-sem-contato"
              nome={`ucs-sem-contato-${mesParam}`}
              aba="Sem contato"
              className="h-8"
            />
          </CardContent>
        </Card>
      )}

      {/* ✍️ FATURA LANÇADA À MÃO (foto) — não há segunda leitura, então a
          cobrança fica TRAVADA até alguém conferir os números contra a foto
          (lib/fatura-lancamento-manual.ts). */}
      {faturasManuais.length > 0 && (
        <Card id="faturas-manuais" className="border-amber-300 dark:border-amber-900">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                  {faturasManuais.length}{" "}
                  {faturasManuais.length === 1
                    ? "fatura lançada à mão aguardando conferência"
                    : "faturas lançadas à mão aguardando conferência"}{" "}
                  — a cobrança está bloqueada
                </p>
                <p className="text-xs text-muted-foreground">
                  Estas faturas foram digitadas a partir da foto que o cliente mandou. Abra a foto e
                  confira cada número antes de liberar. Se algo estiver errado, lance de novo na tela
                  da UC.
                </p>
              </div>
            </div>
            <div className="space-y-3 max-h-[32rem] overflow-y-auto">
              {faturasManuais.map((r) => {
                const c = r.conferencia!;
                const l = c.lancamento;
                const ocupado = conferindoId === c.billId;
                return (
                  <div key={c.billId} className="rounded border p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm">
                        <span className="font-mono text-xs mr-2">
                          {formatCodigoUc(r.consumerUnit.codigoUc)}
                        </span>
                        <span className="font-medium">{r.consumerUnit.nome}</span>
                        {l && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            lançada por {l.por} em{" "}
                            {new Date(l.em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {c.pdfUrl && (
                          <a
                            href={c.pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 text-xs font-medium"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Abrir foto da fatura
                          </a>
                        )}
                        <Link
                          href={`/admin/unidades-consumidoras/${r.consumerUnit.id}/editar`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-200 text-slate-800 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100 text-xs font-medium"
                        >
                          Corrigir (lançar de novo)
                        </Link>
                        <button
                          type="button"
                          disabled={ocupado}
                          onClick={() => resolverConferencia(c.billId, "CONFIRMAR_MANUAL")}
                          title="Conferi cada número contra a foto: está tudo certo"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-medium disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Conferido — liberar cobrança
                        </button>
                      </div>
                    </div>
                    {l && (
                      <>
                        <table className="w-full text-xs" data-tabela={`lancamento-${c.billId}`}>
                          <tbody>
                            {l.linhas.map((x) => (
                              <tr key={x.rotulo} className="border-t">
                                <td className="py-1">{x.rotulo}</td>
                                <td className="py-1 text-right tabular-nums font-medium">{x.valor}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {Math.abs(l.diferenca) > 0.05 && (
                          <p className="text-xs font-medium text-red-700 dark:text-red-300">
                            ⚠ A soma dos itens não fechou com o total: diferença de{" "}
                            {formatBRL(l.diferenca)} — quem lançou confirmou assim mesmo. Confira com
                            atenção.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 🔒 DUPLA CONFERÊNCIA — fatura com divergência entre a leitura da
          Infosimples e o PDF da distribuidora. A cobrança fica TRAVADA até o
          operador escolher o valor certo (lib/fatura-conferencia.ts). */}
      {faturasDivergentes.length > 0 && (
        <Card id="faturas-divergentes" className="border-red-300 dark:border-red-900">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-red-700 dark:text-red-300">
                  {faturasDivergentes.length}{" "}
                  {faturasDivergentes.length === 1
                    ? "fatura com divergência entre a Infosimples e o PDF"
                    : "faturas com divergência entre a Infosimples e o PDF"}{" "}
                  — a cobrança está bloqueada
                </p>
                <p className="text-xs text-muted-foreground">
                  Cada fatura é lida duas vezes: pelo texto da Infosimples e pelo PDF original da
                  distribuidora. Quando as leituras não batem, a cobrança só sai depois que alguém
                  conferir no PDF e escolher o valor certo. Em caso de dúvida, abra a fatura.
                </p>
              </div>
            </div>
            <div className="space-y-3 max-h-[28rem] overflow-y-auto">
              {faturasDivergentes.map((r) => {
                const c = r.conferencia!;
                const ocupado = conferindoId === c.billId;
                return (
                  <div key={c.billId} className="rounded border p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm">
                        <span className="font-mono text-xs mr-2">
                          {formatCodigoUc(r.consumerUnit.codigoUc)}
                        </span>
                        <span className="font-medium">{r.consumerUnit.nome}</span>
                        {cobrancaEmitida(r.billing) && (
                          <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">
                            (cobrança já emitida — confira o boleto)
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {c.pdfUrl && (
                          <a
                            href={c.pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 text-xs font-medium"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            Abrir PDF da fatura
                          </a>
                        )}
                        {c.status === "DIVERGENTE" && (
                          <button
                            type="button"
                            disabled={ocupado}
                            onClick={() => resolverConferencia(c.billId, "USAR_PDF")}
                            title="Grava os valores lidos do PDF nos campos divergentes e recalcula a cobrança"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-medium disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Usar valores do PDF
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={ocupado}
                          onClick={() => resolverConferencia(c.billId, "MANTER_INFOSIMPLES")}
                          title="Conferi no PDF: os valores gravados (Infosimples) estão certos"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-200 text-slate-800 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100 text-xs font-medium disabled:opacity-50"
                        >
                          Manter Infosimples
                        </button>
                        <button
                          type="button"
                          disabled={ocupado}
                          onClick={() => resolverConferencia(c.billId, "RECONFERIR")}
                          title="Ler o PDF de novo e comparar"
                          className="inline-flex items-center rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${ocupado ? "animate-spin" : ""}`} />
                        </button>
                      </div>
                    </div>
                    {c.status === "ERRO_PDF" ? (
                      <p className="text-xs text-red-700 dark:text-red-300">
                        Não foi possível ler o PDF: {c.erro ?? "motivo desconhecido"}. Confira a
                        fatura manualmente antes de liberar.
                      </p>
                    ) : (
                      <table className="w-full text-xs" data-tabela={`divergencias-${c.billId}`}>
                        <thead>
                          <tr className="text-left text-muted-foreground">
                            <th className="py-1 font-medium">Campo</th>
                            <th className="py-1 font-medium text-right">Infosimples (gravado)</th>
                            <th className="py-1 font-medium text-right">PDF</th>
                          </tr>
                        </thead>
                        <tbody>
                          {c.divergencias.map((d) => (
                            <tr key={d.campo} className="border-t">
                              <td className="py-1">{d.rotulo}</td>
                              <td className="py-1 text-right tabular-nums">
                                {formatValorConferido(d.infosimples, d.tipo)}
                              </td>
                              <td className="py-1 text-right tabular-nums font-medium text-red-700 dark:text-red-300">
                                {formatValorConferido(d.pdf, d.tipo)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {filtroAtivo && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 font-medium text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300">
            <Filter className="h-3 w-3" />
            Indicadores do filtro — {filtered.length} de {rows.length} UCs do mês
          </span>
          <button
            type="button"
            onClick={filtro.limpar}
            className="underline underline-offset-2 hover:text-foreground transition-colors"
          >
            limpar filtros
          </button>
        </div>
      )}

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {filtroAtivo ? "Faturamento do filtro" : "Faturamento do mês"}
            </p>
            <p className="text-xl font-bold mt-1">{formatBRL(kpis.faturamento)}</p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-0.5">
              Recebido: {formatBRL(kpis.recebido)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Inadimplência
            </p>
            <p className="text-xl font-bold mt-1 text-red-600 dark:text-red-400">
              {formatBRL(kpis.inadimplencia)}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {kpis.vencidasCount}{" "}
              {kpis.vencidasCount === 1 ? "cobrança" : "cobranças"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              UCs não cobradas
            </p>
            <p className="text-xl font-bold mt-1 text-amber-600 dark:text-amber-400">
              {kpis.naoCobradas}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              sem cobrança emitida
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              Cobranças vencidas
            </p>
            <p className="text-xl font-bold mt-1 text-red-600 dark:text-red-400">
              {kpis.vencidasCount}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {formatBRL(kpis.inadimplencia)} em aberto
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-3 space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Mês</label>
              <select
                value={parsed.mesNum}
                onChange={(e) => navigateTo(parsed.ano, Number(e.target.value))}
                className={selectClass}
              >
                {MESES_OPTS.map((m) => (
                  <option key={m.v} value={m.v}>
                    {m.l}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Ano</label>
              <select
                value={parsed.ano}
                onChange={(e) => navigateTo(Number(e.target.value), parsed.mesNum)}
                className={selectClass}
              >
                {anosOpts.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <div className="relative flex-1 min-w-[220px] space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Buscar</label>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="UC, código ou consumidor..."
                  value={filtro.busca}
                  onChange={(e) => filtro.setBusca(e.target.value)}
                  className={`${selectClass} w-full pl-8`}
                />
              </div>
            </div>
            <ExportarTabela
              tabela="faturamento-ucs-mes"
              nome={`faturamento-ucs-${mesParam}`}
              aba="Cobranças"
              className="h-9"
            />
            <button
              type="button"
              onClick={abrirLote}
              disabled={loteAlvo.length === 0}
              title={
                loteAlvo.length === 0
                  ? "Marque as faturas prontas para cobrar (caixa à esquerda da linha) para cobrar várias de uma vez"
                  : "Emitir as cobranças marcadas com o mesmo vencimento e enviar o email de cada uma"
              }
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-600"
            >
              <Send className="h-4 w-4" />
              {loteAlvo.length === 0
                ? "Cobrar em lote"
                : `Cobrar em lote (${loteAlvo.length} · ${formatBRL(loteTotal)})`}
            </button>
          </div>

          {loading ? (
            <div className="p-8 text-center text-sm text-muted-foreground">Carregando...</div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">Nenhuma UC encontrada.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-tabela="faturamento-ucs-mes">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="pl-3 pr-1 py-2 w-8" data-export="ignorar">
                      <input
                        type="checkbox"
                        checked={todasVisiveisMarcadas}
                        onChange={alternarTodasVisiveis}
                        disabled={elegiveisVisiveis.length === 0}
                        title={
                          elegiveisVisiveis.length === 0
                            ? "Nenhuma fatura desta lista está pronta para cobrar"
                            : `Marcar todas as ${elegiveisVisiveis.length} faturas prontas para cobrar desta lista`
                        }
                        aria-label="Marcar todas as faturas prontas para cobrar"
                        className="h-4 w-4 accent-blue-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                      />
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">UC</th>
                    <th className="px-3 py-2 text-left font-medium text-xs uppercase tracking-wide">
                      Nome
                      <FiltroColuna filtro={filtro} chave="consumidor" />
                    </th>
                    <th className="px-3 py-2 text-right font-medium text-xs uppercase tracking-wide">Cobrança</th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Status
                      <FiltroColuna filtro={filtro} chave="status" />
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Avisado
                      <FiltroColuna filtro={filtro} chave="contato" />
                    </th>
                    <th className="px-3 py-2 text-center font-medium text-xs uppercase tracking-wide">
                      Ações
                      <FiltroColuna filtro={filtro} chave="acao" />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => {
                    const st = STATUS_LABELS[statusExibido(r)] ?? STATUS_LABELS.PENDENTE;
                    // 🔒 Trava de faturamento. Cobrança já emitida fica de fora:
                    // travar retroativamente esconderia o "Cancelar Cobrança" de
                    // uma cobrança viva no Asaas — a trava impede COMEÇAR a
                    // cobrar, não mexe no que já saiu.
                    // Quando a fatura do mes nem chegou, "Aguardando Fatura da
                    // Distribuidora" continua sendo a mensagem acionavel — nao
                    // ha o que fazer sobre compensacao antes de ter conta. A
                    // trava so toma a frente quando ja daria pra tentar cobrar.
                    const travadoPorImplantacao =
                      r.emImplantacao &&
                      !cobrancaEmitida(r.billing) &&
                      (r.billing != null || r.faturaDistribuidoraDisponivel);
                    // 🔒 Trava de contato. Mesma regra da de implantação:
                    // cobrança já emitida fica de fora — a trava impede COMEÇAR
                    // a cobrar, não esconde o "Cancelar" de um boleto vivo.
                    const travadoPorContato =
                      r.contato.bloqueia &&
                      !cobrancaEmitida(r.billing) &&
                      (r.billing != null || r.faturaDistribuidoraDisponivel);
                    // 🔒 Dupla conferência. Mesma regra: cobrança já emitida fica
                    // de fora (o aviso no painel de cima continua aparecendo).
                    const travadoPorConferencia =
                      !!r.conferencia?.trava && !cobrancaEmitida(r.billing);
                    // 🔒 Bloqueio manual (lib/cobranca-bloqueio.ts) — vence as
                    // outras travas: é decisão de gente, com motivo escrito.
                    const bloqueio = bloqueioAtivo(r);
                    const alvoBloqueio: AlvoBloqueio | null = r.billing
                      ? {
                          billingId: r.billing.id,
                          codigoUc: r.consumerUnit.codigoUc,
                          nome: r.consumerUnit.nome,
                          competencia: `${String(parsed!.mesNum).padStart(2, "0")}/${parsed!.ano}`,
                          valor: r.billing.valorCobranca ?? null,
                        }
                      : null;
                    // "Bloquear" ao lado do "Visualizar" — só antes de emitir
                    // (emitida e viva, o caminho é cancelar).
                    const botaoBloquear =
                      alvoBloqueio && !bloqueio && (!cobrancaEmitida(r.billing) || r.status === "CANCELADO") ? (
                        <button
                          type="button"
                          onClick={() => setBloquearAlvo(alvoBloqueio)}
                          title="Bloquear esta cobrança — abre a janela para registrar o motivo"
                          aria-label={`Bloquear cobrança de ${r.consumerUnit.nome}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-white text-red-700 hover:bg-red-50 dark:border-red-900 dark:bg-transparent dark:text-red-300 dark:hover:bg-red-950/40 transition-colors text-xs font-semibold"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          Bloquear
                        </button>
                      ) : null;
                    // Visualizar vale nos dois caminhos: mesmo travada, o
                    // operador precisa poder abrir o rascunho pra entender.
                    const botaoVisualizarSo = r.billing ? (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewModal({
                            billingId: r.billing!.id,
                            codigoUc: r.consumerUnit.codigoUc,
                            nome: r.consumerUnit.nome,
                            outroPagador: r.divisao?.divisao?.valorPagador ? r.divisao.pagador.nome : null,
                          })
                        }
                        title="Pré-visualizar PDF da cobrança que será enviada ao cliente"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition-colors text-xs font-medium"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Visualizar
                      </button>
                    ) : null;
                    // Quantos kWh do instantâneo a outra pessoa paga neste mês.
                    const div = r.divisao;
                    const botaoDivisao =
                      r.billing && div && !div.emitida ? (
                        <button
                          type="button"
                          onClick={() =>
                            setDivisaoAlvo({
                              billingId: r.billing!.id,
                              codigoUc: r.consumerUnit.codigoUc,
                              nome: r.consumerUnit.nome,
                              competencia: `${String(parsed!.mesNum).padStart(2, "0")}/${parsed!.ano}`,
                              divisao: div,
                            })
                          }
                          title={div.erro ?? `Quantidade de kWh do instantâneo paga por ${div.pagador.nome}`}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors text-xs font-medium ${
                            div.erro
                              ? "bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-950/40 dark:text-amber-200"
                              : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                          }`}
                        >
                          <Split className="h-3.5 w-3.5" />
                          {div.erro ? "Informar kWh da outra pessoa" : "kWh da outra pessoa"}
                        </button>
                      ) : null;
                    const botaoVisualizar = (
                      <>
                        {botaoVisualizarSo}
                        {botaoDivisao}
                        {botaoBloquear}
                      </>
                    );
                    return (
                      <tr
                        key={r.consumerUnit.id}
                        className={`border-b last:border-0 transition-colors ${
                          bloqueio ? "bg-red-50/70 dark:bg-red-950/20" : "hover:bg-muted/30"
                        }`}
                      >
                        <td className="pl-3 pr-1 py-2.5" data-export="ignorar">
                          {podeCobrarEmLote(r) && (
                            <input
                              type="checkbox"
                              checked={selecionados.has(r.billing!.id)}
                              onChange={() => alternarSelecao(r.billing!.id)}
                              aria-label={`Incluir ${r.consumerUnit.nome} na cobrança em lote`}
                              className="h-4 w-4 accent-blue-600 cursor-pointer"
                            />
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs">{formatCodigoUc(r.consumerUnit.codigoUc)}</td>
                        <td className="px-3 py-2.5 font-medium">
                          {r.consumerUnit.nome}
                          {bloqueio && (
                            <span className="block text-xs font-normal text-red-700 dark:text-red-300">
                              Bloqueada{bloqueio.por ? ` por ${bloqueio.por}` : ""} em{" "}
                              {new Date(bloqueio.em).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} ·{" "}
                              {bloqueio.motivoTexto}
                              {bloqueio.escopo === "UC" ? " · UC inteira" : ""}
                            </span>
                          )}
                          {div?.divisao && div.divisao.valorPagador > 0 && (() => {
                            // Emitida: mostra quem pagou e quem deve.
                            const itens = div.emitida ? parseInstallments(r.billing?.installments ?? null) : null;
                            const situacao = (outro: boolean) => {
                              const it = itens?.find((i) => !!i.pagador === outro);
                              return !it ? "" : it.pagoEm ? " (pago)" : " (em aberto)";
                            };
                            return (
                              <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                                Titular {formatBRL(div.divisao.valorTitular)}
                                {situacao(false)} · {div.pagador.nome} {formatBRL(div.divisao.valorPagador)}
                                {situacao(true)} ·{" "}
                                {div.divisao.kwh.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh
                              </span>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {r.billing?.valorCobranca != null ? formatBRL(r.billing.valorCobranca) : "-"}
                            {r.faturaPdfUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  setFaturaPreview({
                                    pdfUrl: r.faturaPdfUrl!,
                                    codigoUc: r.consumerUnit.codigoUc,
                                    nome: r.consumerUnit.nome,
                                  })
                                }
                                title="Ver a fatura de energia da distribuidora"
                                aria-label="Ver a fatura de energia da distribuidora"
                                className="p-0.5 rounded text-muted-foreground hover:text-blue-700 hover:bg-muted dark:hover:text-blue-400 transition-colors"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <div className="inline-flex items-center gap-2 whitespace-nowrap">
                            {bloqueio ? (
                              <Badge className="bg-red-700 text-white">Bloqueada</Badge>
                            ) : (
                              <Badge className={`${st.className} text-white`}>{st.label}</Badge>
                            )}
                            {/* Vencimento do boleto ao lado do "Enviado ao Asaas" e do "Atrasado". */}
                            {["ENVIADO_ASAAS", "ATRASADO"].includes(statusExibido(r)) &&
                              /^\d{4}-\d{2}-\d{2}/.test(r.billing?.dataVencimento ?? "") && (
                                <span className="text-xs text-muted-foreground tabular-nums">
                                  venc.{" "}
                                  {r.billing!.dataVencimento!.slice(0, 10).split("-").reverse().join("/")}
                                </span>
                              )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center justify-center gap-2">
                            <SinalCanal
                              Icone={Mail}
                              enviadoEm={r.billing?.emailEnviadoEm}
                              erro={r.billing?.emailErro}
                              destino={
                                r.billing?.emailDestinatarios ??
                                (r.contato.emails.join("; ") || null)
                              }
                              rotulo="Email"
                              temDestino={r.contato.temEmail}
                            />
                            <SinalCanal
                              Icone={MessageCircle}
                              enviadoEm={r.billing?.whatsappEnviadoEm}
                              erro={r.billing?.whatsappErro}
                              destino={r.billing?.whatsappNumero ?? r.contato.telefone}
                              rotulo="WhatsApp"
                              temDestino={r.contato.temTelefone}
                            />
                            {/* Reenviar só faz sentido depois de a cobrança existir:
                                sem boleto não há link de pagamento para avisar.
                                Parcelada fica de fora (como antes): o reenvio
                                monta o aviso a partir da cobrança única. */}
                            {r.billing && (r.billing.asaasChargeId || r.divisao?.emitida) && (
                              <button
                                type="button"
                                onClick={() => handleReenviarAviso(r.billing!.id)}
                                disabled={reenviandoId === r.billing.id}
                                title="Reenviar email e WhatsApp desta cobrança (não mexe no boleto do Asaas)"
                                className="inline-flex items-center rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40"
                              >
                                <RefreshCw
                                  className={`h-3.5 w-3.5 ${reenviandoId === r.billing.id ? "animate-spin" : ""}`}
                                />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            {bloqueio && alvoBloqueio ? (
                              /* 🔒 BLOQUEIO MANUAL — decisão do operador, com motivo.
                                 Vence as outras travas. Desbloquear volta ao fluxo normal. */
                              <>
                                {botaoVisualizarSo}
                                <button
                                  type="button"
                                  onClick={() => setVerBloqueio({ alvo: alvoBloqueio, bloqueio })}
                                  title={`Motivo: ${bloqueio.motivoTexto}`}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-900/40 transition-colors text-xs font-semibold"
                                >
                                  <Lock className="h-3.5 w-3.5" />
                                  Ver motivo
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDesbloquear(alvoBloqueio.billingId)}
                                  title="Tirar o bloqueio — a cobrança volta ao fluxo normal"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-green-200 bg-white text-green-800 hover:bg-green-50 dark:border-green-900 dark:bg-transparent dark:text-green-300 dark:hover:bg-green-950/40 transition-colors text-xs font-semibold"
                                >
                                  <LockOpen className="h-3.5 w-3.5" />
                                  Desbloquear
                                </button>
                              </>
                            ) : travadoPorImplantacao ? (
                              /* 0. TRAVA — UC nunca compensou, não pode ser faturada.
                                 Não é "aguardando fatura": a fatura pode até ter
                                 chegado, o que não chegou foi o abatimento. */
                              <>
                                {botaoVisualizar}
                                <span
                                  title="A UC entrou no contrato mas nenhuma fatura da distribuidora apresentou compensação ainda. Cobrar aqui seria cobrar por um desconto que o cliente não recebeu. O bloqueio cai sozinho na primeira fatura com compensação."
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200 text-xs font-medium cursor-not-allowed"
                                >
                                  <Hourglass className="h-3.5 w-3.5" />
                                  Em implantação — sem compensação
                                </span>
                              </>
                            ) : travadoPorConferencia ? (
                              /* 0a. TRAVA DE CONFERÊNCIA — Infosimples × PDF não
                                 batem. O botão leva ao painel com os valores
                                 lado a lado, onde o operador escolhe o certo. */
                              <>
                                {botaoVisualizar}
                                {r.conferencia?.status === MANUAL_A_CONFERIR ? (
                                  <a
                                    href="#faturas-manuais"
                                    title="Fatura digitada a partir da foto do cliente. Confira os números contra a foto no painel acima para liberar a cobrança."
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/40 transition-colors text-xs font-medium"
                                  >
                                    <ShieldAlert className="h-3.5 w-3.5" />
                                    Fatura manual — conferir
                                  </a>
                                ) : (
                                  <a
                                    href="#faturas-divergentes"
                                    title="A leitura da Infosimples e o PDF da fatura não batem. Confira no painel acima e escolha o valor certo para liberar a cobrança."
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-900/40 transition-colors text-xs font-medium"
                                  >
                                    <ShieldAlert className="h-3.5 w-3.5" />
                                    Fatura divergente — conferir
                                  </a>
                                )}
                              </>
                            ) : travadoPorContato ? (
                              /* 0b. TRAVA DE CONTATO — falta email e/ou celular.
                                 Emitir mandaria o boleto para o Asaas e nenhum
                                 aviso para o cliente. O link vai direto para o
                                 cadastro: a ação existe, é preencher. */
                              <>
                                {botaoVisualizar}
                                <Link
                                  href={linkCadastroContato(r.consumerUnit)}
                                  title={`Não é possível cobrar: ${r.contato.pendencia}. A cobrança envia email e WhatsApp ao cliente — clique para abrir o cadastro e preencher.`}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-900/40 transition-colors text-xs font-medium"
                                >
                                  <UserX className="h-3.5 w-3.5" />
                                  Cadastrar contato do cliente
                                </Link>
                              </>
                            ) : r.billing ? (
                              <>
                                {/* 0. BAIXAR COBRANÇA — só depois de emitida. Mesmo
                                    PDF da pré-visualização, mas salvo direto
                                    (`?download=1` vira `attachment` na rota). */}
                                {r.billing.asaasChargeId && (
                                  <a
                                    href={`/api/admin/faturamento/unidades-consumidoras/${r.billing.id}/demonstrativo?download=1`}
                                    download
                                    title="Baixar o PDF da cobrança"
                                    className="inline-flex items-center rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </a>
                                )}
                                {/* 0b. PARCELADA — um botão por parcela, abre o
                                    boleto do Asaas daquela parcela (a rota
                                    pergunta o bankSlipUrl ao Asaas na hora). */}
                                {!r.billing.asaasChargeId &&
                                  parseInstallments(r.billing.installments ?? null)?.map((p, i, arr) =>
                                    p.asaasChargeId ? (
                                      <a
                                        key={p.asaasChargeId}
                                        href={`/api/admin/faturamento/unidades-consumidoras/${r.billing!.id}/boleto?parcela=${i}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title={`Baixar o boleto ${r.divisao?.emitida ? `de ${p.pagador?.nome ?? "titular"}` : `da parcela ${i + 1}/${arr.length}`} — ${formatBRL(p.valor)}, vence ${p.dueDate.split("-").reverse().join("/")}${p.pagoEm ? " (paga)" : ""}`}
                                        className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        {r.divisao?.emitida
                                          ? p.pagador
                                            ? p.pagador.nome.split(" ")[0]
                                            : "Titular"
                                          : `${i + 1}/${arr.length}`}
                                      </a>
                                    ) : null,
                                  )}
                                {/* 1. VISUALIZAR COBRANÇA — abre modal com rascunho do PDF */}
                                {botaoVisualizar}
                                {/* 2. EDITAR — vai pra página de edição. Depois de
                                    emitida a cobrança fica DESABILITADO: o boleto já
                                    saiu com esses valores. Só volta se a cobrança
                                    for cancelada (pedido do Paulo, 06/12/2026). */}
                                {cobrancaEmitida(r.billing) && r.status !== "CANCELADO" ? (
                                  <span
                                    aria-disabled="true"
                                    title="Cobrança já emitida — para editar, cancele a cobrança primeiro"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500 text-xs font-medium cursor-not-allowed"
                                  >
                                    <FileBarChart2 className="h-3.5 w-3.5" />
                                    Editar
                                  </span>
                                ) : (
                                  <Link
                                    href={`/admin/faturamento/unidades-consumidoras/${mesParam}/${r.billing.id}`}
                                    title="Editar valores e datas do demonstrativo"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 text-amber-800 hover:bg-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/40 transition-colors text-xs font-medium"
                                  >
                                    <FileBarChart2 className="h-3.5 w-3.5" />
                                    Editar
                                  </Link>
                                )}
                                {/* 3. VALIDAR DEMONSTRATIVO — toggle (só antes de emitir) */}
                                {!cobrancaEmitida(r.billing) && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleValidacao(
                                        r.billing!.id,
                                        !!r.billing!.demonstrativoValidadoEm,
                                      )
                                    }
                                    disabled={validatingId === r.billing.id}
                                    title={
                                      r.billing.demonstrativoValidadoEm
                                        ? "Clique pra remover a validação (edição libera novamente)"
                                        : "Confirme que o demonstrativo está pronto antes de emitir a cobrança"
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-900/40 transition-colors text-xs font-medium disabled:opacity-50"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    {r.billing.demonstrativoValidadoEm
                                      ? "Validado"
                                      : "Validar"}
                                  </button>
                                )}
                                {(() => {
                                  // Estado 4: Cobrança paga via Asaas → "Cobrança Finalizada" (verde sólido + tooltip)
                                  if (r.status === "PAGO") {
                                    const dataPagamento = r.billing.pagoEm
                                      ? new Date(r.billing.pagoEm).toLocaleDateString("pt-BR")
                                      : null;
                                    const tooltip = dataPagamento
                                      ? `Pago em ${dataPagamento} — clique para abrir no Asaas`
                                      : "Cobrança finalizada";
                                    const baseClass =
                                      "inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 transition-colors text-xs font-medium";
                                    if (r.billing.asaasInvoiceUrl) {
                                      return (
                                        <a
                                          href={r.billing.asaasInvoiceUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          title={tooltip}
                                          className={baseClass}
                                        >
                                          <CheckCircle2 className="h-3.5 w-3.5" />
                                          Cobrança Finalizada
                                        </a>
                                      );
                                    }
                                    return (
                                      <span title={tooltip} className={baseClass}>
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Cobrança Finalizada
                                      </span>
                                    );
                                  }
                                  // Estado 2: Enviada ao Asaas (e não paga/cancelada) → "Cancelar Cobrança" (vermelho)
                                  if (
                                    cobrancaEmitida(r.billing) &&
                                    r.status !== "CANCELADO"
                                  ) {
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => handleCancelar(r.billing!.id)}
                                        disabled={cancelingId === r.billing.id}
                                        title="Cancelar cobrança no Asaas (ex.: cliente pagou via PIX/dinheiro por fora)"
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors text-xs font-medium disabled:opacity-50"
                                      >
                                        <XCircle className="h-3.5 w-3.5" />
                                        {cancelingId === r.billing.id
                                          ? "Cancelando..."
                                          : "Cancelar Cobrança"}
                                      </button>
                                    );
                                  }
                                  // Estado 3: Cancelada → "Nova Cobrança" (azul)
                                  if (r.status === "CANCELADO") {
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => openCobrancaModal(r)}
                                        title="Emitir nova cobrança (anterior cancelada)"
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors text-xs font-medium"
                                      >
                                        <Receipt className="h-3.5 w-3.5" />
                                        Nova Cobrança
                                      </button>
                                    );
                                  }
                                  // Estado 1 (default): Pendente → "Realizar Cobrança" (verde, relatório pronto)
                                  // Bloqueado quando o demonstrativo ainda não foi validado.
                                  const validado = !!r.billing!.demonstrativoValidadoEm;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => validado && openCobrancaModal(r)}
                                      disabled={!validado}
                                      title={
                                        validado
                                          ? "Realizar cobrança no Asaas e enviar PDF por email"
                                          : "Valide o demonstrativo primeiro pra habilitar"
                                      }
                                      className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors text-xs font-medium ${
                                        validado
                                          ? "bg-emerald-600 text-white hover:bg-emerald-700"
                                          : "bg-slate-100 text-slate-400 cursor-not-allowed dark:bg-slate-800 dark:text-slate-500"
                                      }`}
                                    >
                                      <Receipt className="h-3.5 w-3.5" />
                                      Realizar Cobrança
                                    </button>
                                  );
                                })()}
                              </>
                            ) : r.faturaDistribuidoraDisponivel ? (
                              <button
                                type="button"
                                disabled={opening === r.consumerUnit.id}
                                onClick={() => handleOpen(r.consumerUnit.id)}
                                title="A fatura da distribuidora está disponível — clique para gerar o demonstrativo de cobrança"
                                className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50"
                              >
                                <FileText className="h-3.5 w-3.5" />
                                {opening === r.consumerUnit.id
                                  ? "Gerando..."
                                  : "Fatura Disponível — Emitir Demonstrativo"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled
                                title="Aguardando a fatura da distribuidora chegar — sincronize com a Infosimples ou suba o PDF manualmente"
                                className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium bg-red-600 text-white rounded-lg cursor-not-allowed opacity-90"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Aguardando Fatura da Distribuidora
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {loteAberto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => void fecharLote()}
        >
          <div
            className="bg-background rounded-lg shadow-xl w-full max-w-2xl border max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b">
              <div>
                <h2 className="text-base font-semibold">Cobrar em lote</h2>
                <p className="text-xs text-muted-foreground">
                  {formatMonthYear(parsed.mesNum, parsed.ano)} ·{" "}
                  {loteResultados ? loteResultados.length : loteAlvo.length} cobrança(s)
                </p>
              </div>
              <button
                type="button"
                disabled={loteRodando}
                onClick={() => void fecharLote()}
                className="p-1 rounded hover:bg-muted disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {loteResultados ? (
              /* RESULTADO — linha a linha, para o operador saber o que ficou de fora. */
              <>
                <div className="px-5 py-3 text-sm flex flex-wrap gap-x-4 gap-y-1 border-b">
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    {loteResultados.filter((x) => x.situacao === "emitida").length} emitida(s)
                  </span>
                  <span className="text-amber-700 dark:text-amber-400 font-medium">
                    {loteResultados.filter((x) => x.situacao === "pulada").length} pulada(s)
                  </span>
                  <span className="text-red-700 dark:text-red-400 font-medium">
                    {loteResultados.filter((x) => x.situacao === "erro").length} com erro
                  </span>
                </div>
                <div className="overflow-y-auto px-5 py-2">
                  <table className="w-full text-sm">
                    <tbody>
                      {loteResultados.map((x) => (
                        <tr key={x.billingId} className="border-b last:border-0 align-top">
                          <td className="py-1.5 pr-2">
                            {x.situacao === "emitida" ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            ) : x.situacao === "pulada" ? (
                              <ShieldAlert className="h-4 w-4 text-amber-600" />
                            ) : (
                              <XCircle className="h-4 w-4 text-red-600" />
                            )}
                          </td>
                          <td className="py-1.5 pr-2">
                            <div className="font-medium">{x.nome}</div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {formatCodigoUc(x.codigoUc)}
                            </div>
                            {x.detalhe && (
                              <div
                                className={`text-xs ${
                                  x.situacao === "emitida" && !x.detalhe.includes("falhou")
                                    ? "text-muted-foreground"
                                    : "text-red-700 dark:text-red-400"
                                }`}
                              >
                                {x.detalhe}
                              </div>
                            )}
                          </td>
                          <td className="py-1.5 text-right tabular-nums whitespace-nowrap">
                            {formatBRL(x.valor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-end px-5 py-3 border-t">
                  <button
                    type="button"
                    onClick={() => void fecharLote()}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    Fechar
                  </button>
                </div>
              </>
            ) : (
              /* CONFIRMAÇÃO — vencimento único, forma de pagamento, lista e total. */
              <>
                <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-2 gap-3 border-b">
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      Vencimento (todas)
                    </span>
                    <input
                      type="date"
                      value={loteVenc}
                      min={hojeSpYmd()}
                      onChange={(e) => setLoteVenc(e.target.value)}
                      disabled={loteRodando}
                      className={`${selectClass} w-full`}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      Forma de pagamento
                    </span>
                    <select
                      value={loteTipo}
                      onChange={(e) => setLoteTipo(e.target.value as typeof loteTipo)}
                      disabled={loteRodando}
                      className={`${selectClass} w-full`}
                    >
                      <option value="BOLETO">Boleto</option>
                      <option value="PIX">PIX</option>
                      <option value="UNDEFINED">Cliente escolhe</option>
                    </select>
                  </label>
                  <p className="sm:col-span-2 text-xs text-muted-foreground">
                    Cada cobrança é emitida no Asaas com este vencimento (substitui a
                    data do cadastro) e o cliente recebe o email com o PDF — um email
                    por UC, também para quem tem mais de uma. Faturas que travarem
                    (valor desatualizado, conferência, contato) ficam de fora e as
                    outras seguem.
                  </p>
                  {loteAlvo.length > LOTE_MAX && (
                    <p className="sm:col-span-2 text-xs font-medium text-red-700 dark:text-red-400">
                      No máximo {LOTE_MAX} cobranças por lote — desmarque{" "}
                      {loteAlvo.length - LOTE_MAX}.
                    </p>
                  )}
                </div>
                <div className="overflow-y-auto px-5 py-2">
                  <table className="w-full text-sm">
                    <tbody>
                      {loteAlvo.map((r) => (
                        <tr key={r.billing!.id} className="border-b last:border-0">
                          <td className="py-1.5 pr-2">
                            <div className="font-medium">{r.consumerUnit.nome}</div>
                            <div className="text-xs text-muted-foreground">
                              <span className="font-mono">{formatCodigoUc(r.consumerUnit.codigoUc)}</span>
                              {r.consumerUnit.consumer?.name ? ` · ${r.consumerUnit.consumer.name}` : ""}
                            </div>
                          </td>
                          <td className="py-1.5 text-right tabular-nums whitespace-nowrap">
                            {formatBRL(r.billing!.valorCobranca ?? 0)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between gap-3 px-5 py-3 border-t">
                  <div className="text-sm">
                    Total: <span className="font-semibold tabular-nums">{formatBRL(loteTotal)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {loteRodando && (
                      <span className="text-xs text-muted-foreground">
                        Emitindo {Math.min(loteProgresso + 1, loteAlvo.length)} de {loteAlvo.length}…
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={loteRodando}
                      onClick={() => void fecharLote()}
                      className="px-4 py-2 text-sm font-medium rounded-lg hover:bg-muted disabled:opacity-50"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => void executarLote(loteAlvo)}
                      disabled={
                        loteRodando ||
                        !loteVenc ||
                        loteVenc < hojeSpYmd() ||
                        loteAlvo.length === 0 ||
                        loteAlvo.length > LOTE_MAX
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Send className="h-4 w-4" />
                      {loteRodando ? "Emitindo…" : `Emitir ${loteAlvo.length} cobrança(s)`}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {cobrancaModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => {
            if (!cobrancaSaving) setCobrancaModal(null);
          }}
        >
          <div
            className="bg-background rounded-lg shadow-xl w-full max-w-md border"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b">
              <div>
                <h2 className="text-base font-semibold">Realizar Cobrança</h2>
                <p className="text-xs text-muted-foreground">
                  UC {formatCodigoUc(cobrancaModal.codigoUc)} — {cobrancaModal.consumerUnitNome}
                </p>
              </div>
              <button
                type="button"
                disabled={!!cobrancaSaving}
                onClick={() => setCobrancaModal(null)}
                className="p-1 rounded hover:bg-muted disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div>
                <div className="text-xs text-muted-foreground">Valor da cobrança</div>
                <div className="text-lg font-semibold">
                  {cobrancaModal.valorCobranca != null
                    ? formatBRL(cobrancaModal.valorCobranca)
                    : "—"}
                </div>
                {cobrancaModal.divisao?.divisao && cobrancaModal.divisao.divisao.valorPagador > 0 && (
                  <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                    Dois boletos: titular {formatBRL(cobrancaModal.divisao.divisao.valorTitular)} ·{" "}
                    {cobrancaModal.divisao.pagador.nome} {formatBRL(cobrancaModal.divisao.divisao.valorPagador)} (
                    {cobrancaModal.divisao.pagador.email})
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">
                  Data de pagamento (vencimento)
                </label>
                <input
                  type="date"
                  value={cobrancaModal.dataVencimento}
                  onChange={(e) =>
                    setCobrancaModal((s) =>
                      s ? { ...s, dataVencimento: e.target.value } : s,
                    )
                  }
                  className={`${selectClass} w-full`}
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">Forma de pagamento</label>
                <select
                  value={cobrancaBillingType}
                  onChange={(e) =>
                    setCobrancaBillingType(e.target.value as typeof cobrancaBillingType)
                  }
                  disabled={cobrancaModal.jaEnviado}
                  className={`${selectClass} w-full`}
                >
                  <option value="BOLETO">Boleto</option>
                  <option value="PIX">PIX</option>
                  <option value="CREDIT_CARD">Cartão</option>
                  <option value="UNDEFINED">Cliente escolhe</option>
                </select>
              </div>

              {/* Dividida com outra pessoa não parcela (o servidor também recusa). */}
              {!cobrancaModal.divisao?.divisao?.valorPagador && (
              <div className="rounded-lg border p-3 space-y-3 bg-muted/20">
                <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cobrancaModal.parcelarAtivo}
                    disabled={cobrancaModal.jaEnviado}
                    onChange={(e) =>
                      setCobrancaModal((s) =>
                        s ? { ...s, parcelarAtivo: e.target.checked } : s,
                      )
                    }
                    className="h-4 w-4"
                  />
                  Parcelar pagamento (uso esporádico)
                </label>
                {cobrancaModal.parcelarAtivo && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-muted-foreground mb-1">
                          Quantidade de parcelas
                        </label>
                        <select
                          value={cobrancaModal.parcelasN}
                          disabled={cobrancaModal.jaEnviado}
                          onChange={(e) =>
                            setCobrancaModal((s) =>
                              s ? { ...s, parcelasN: Number(e.target.value) } : s,
                            )
                          }
                          className={`${selectClass} w-full`}
                        >
                          {Array.from({ length: MAX_INSTALLMENTS - 1 }, (_, i) => i + 2).map(
                            (n) => (
                              <option key={n} value={n}>
                                {n} parcelas
                              </option>
                            ),
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-muted-foreground mb-1">
                          Intervalo entre parcelas (dias)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={cobrancaModal.parcelasIntervaloDias}
                          disabled={cobrancaModal.jaEnviado}
                          onChange={(e) =>
                            setCobrancaModal((s) =>
                              s
                                ? {
                                    ...s,
                                    parcelasIntervaloDias: Math.max(
                                      1,
                                      Number(e.target.value) || 1,
                                    ),
                                  }
                                : s,
                            )
                          }
                          className={`${selectClass} w-full`}
                        />
                      </div>
                    </div>
                    {cobrancaModal.valorCobranca && cobrancaModal.dataVencimento ? (
                      <div className="text-xs space-y-1">
                        <div className="font-medium text-muted-foreground">
                          Pré-visualização:
                        </div>
                        {(() => {
                          const valores = splitValueEvenly(
                            cobrancaModal.valorCobranca,
                            cobrancaModal.parcelasN,
                          );
                          const datas = generateDueDates(
                            new Date(cobrancaModal.dataVencimento + "T12:00:00"),
                            cobrancaModal.parcelasN,
                            cobrancaModal.parcelasIntervaloDias,
                          );
                          return valores.map((v, i) => (
                            <div
                              key={i}
                              className="flex justify-between border-b border-dashed last:border-0 py-0.5"
                            >
                              <span>Parcela {i + 1}/{cobrancaModal.parcelasN}</span>
                              <span className="font-mono">
                                {formatBRL(v)} — {datas[i].split("-").reverse().join("/")}
                              </span>
                            </div>
                          ));
                        })()}
                        <div className="text-muted-foreground italic mt-1">
                          O cliente recebe os {cobrancaModal.parcelasN} boletos por email de uma vez.
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-amber-700">
                        Defina valor de cobrança e data do primeiro vencimento para pré-visualizar.
                      </div>
                    )}
                  </>
                )}
              </div>
              )}

              {/* Quem será avisado, ANTES de confirmar.
                  Os dois canais saem sempre — a trava de contato já garantiu
                  que existem os dois destinos, então não há o que desmarcar.
                  O que faltava aqui era o operador VER para onde vai. */}
              <div>
                <div className="text-sm font-medium mb-2">Ao confirmar, o cliente recebe</div>
                <div className="space-y-1.5 rounded border bg-muted/30 p-3">
                  <div className="flex items-start gap-2 text-sm">
                    <Mail className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <span className="break-all">
                      {cobrancaModal.emails.length > 0 ? (
                        <>
                          {cobrancaModal.emails.join("; ")}
                          <span className="block text-xs text-muted-foreground">
                            com o demonstrativo em PDF anexado
                          </span>
                        </>
                      ) : (
                        <span className="text-red-600 dark:text-red-400">
                          sem email cadastrado
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-start gap-2 text-sm">
                    <MessageCircle className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <span>
                      {cobrancaModal.telefone ? (
                        <>
                          {formatarTelefoneBR(cobrancaModal.telefone)}
                          <span className="block text-xs text-muted-foreground">
                            aviso com valor, vencimento e link do boleto/PIX
                          </span>
                        </>
                      ) : (
                        <span className="text-red-600 dark:text-red-400">
                          sem telefone válido cadastrado
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {cobrancaModal.jaEnviado && (
                <div className="text-xs text-amber-700 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded px-3 py-2">
                  Esta cobrança já foi enviada ao Asaas. Você pode atualizar as preferências,
                  mas não é possível reenviá-la.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t bg-muted/30">
              <button
                type="button"
                onClick={() => setCobrancaModal(null)}
                disabled={!!cobrancaSaving}
                className="px-3 py-1.5 text-sm rounded-lg border hover:bg-muted transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSalvarCobranca}
                disabled={!!cobrancaSaving}
                className="px-3 py-1.5 text-sm rounded-lg border hover:bg-muted transition-colors disabled:opacity-50"
              >
                {cobrancaSaving === "save" ? "Salvando..." : "Salvar"}
              </button>
              <button
                type="button"
                onClick={handleSalvarEEnviar}
                disabled={!!cobrancaSaving || cobrancaModal.jaEnviado}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {cobrancaSaving === "send" ? "Enviando..." : "Salvar e Enviar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {divisaoAlvo && (
        <DivisaoInstantaneoDialog
          alvo={divisaoAlvo}
          onClose={() => setDivisaoAlvo(null)}
          onDone={async () => {
            setDivisaoAlvo(null);
            await refreshRows();
          }}
        />
      )}

      {/* 🔒 BLOQUEIO MANUAL — janelas (components/billing/bloqueio-cobranca-dialog.tsx) */}
      {bloquearAlvo && (
        <BloquearCobrancaDialog
          alvo={bloquearAlvo}
          onClose={() => setBloquearAlvo(null)}
          onDone={async () => {
            setBloquearAlvo(null);
            await refreshRows();
          }}
        />
      )}
      {verBloqueio && (
        <VerBloqueioDialog
          alvo={verBloqueio.alvo}
          bloqueio={verBloqueio.bloqueio}
          onClose={() => setVerBloqueio(null)}
          onDesbloquear={() => handleDesbloquear(verBloqueio.alvo.billingId)}
        />
      )}

      {/* PREVIEW MODAL — rascunho do PDF do demonstrativo */}
      {previewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
          onClick={() => setPreviewModal(null)}
        >
          <div
            className="bg-background rounded-lg shadow-xl w-full max-w-3xl h-[88vh] border flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b">
              <div>
                <h2 className="text-sm font-semibold">Rascunho da Cobrança</h2>
                <p className="text-xs text-muted-foreground">
                  UC {formatCodigoUc(previewModal.codigoUc)} — {previewModal.nome}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {previewModal.outroPagador && (
                  <a
                    href={`/api/admin/faturamento/unidades-consumidoras/${previewModal.billingId}/demonstrativo?pagador=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs px-2.5 py-1 rounded border hover:bg-muted transition-colors"
                  >
                    PDF de {previewModal.outroPagador}
                  </a>
                )}
                <a
                  href={`/api/admin/faturamento/unidades-consumidoras/${previewModal.billingId}/demonstrativo`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs px-2.5 py-1 rounded border hover:bg-muted transition-colors"
                  title="Abrir em nova aba"
                >
                  Abrir em nova aba
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewModal(null)}
                  className="p-1 rounded hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <iframe
              src={`/api/admin/faturamento/unidades-consumidoras/${previewModal.billingId}/demonstrativo`}
              className="flex-1 w-full border-0 rounded-b-lg"
              title="Demonstrativo da cobrança"
            />
          </div>
        </div>
      )}

      {/* PRÉVIA DA FATURA DE ENERGIA — PDF da distribuidora */}
      {faturaPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
          onClick={() => setFaturaPreview(null)}
        >
          <div
            className="bg-background rounded-lg shadow-xl w-full max-w-3xl h-[88vh] border flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b">
              <div>
                <h2 className="text-sm font-semibold">Fatura de energia</h2>
                <p className="text-xs text-muted-foreground">
                  UC {formatCodigoUc(faturaPreview.codigoUc)} — {faturaPreview.nome}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={faturaPreview.pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs px-2.5 py-1 rounded border hover:bg-muted transition-colors"
                >
                  Abrir em nova aba
                </a>
                <button
                  type="button"
                  onClick={() => setFaturaPreview(null)}
                  className="p-1 rounded hover:bg-muted"
                  aria-label="Fechar"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <iframe
              src={faturaPreview.pdfUrl}
              className="flex-1 w-full border-0 rounded-b-lg"
              title="Fatura de energia da distribuidora"
            />
          </div>
        </div>
      )}
    </div>
  );
}
