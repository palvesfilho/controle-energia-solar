"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Save, UserPlus } from "lucide-react";
import {
  BotaoBuscarCodigoAntigo,
  MensagemBuscaCodigoAntigo,
  useBuscaCodigoAntigo,
} from "@/components/consumer-units/buscar-codigo-antigo";
import { NovoConsumidorDialog } from "@/components/consumers/novo-consumidor-dialog";
import {
  CONCESSIONARIAS,
  isConcessionariaValida,
  normalizeConcessionaria,
} from "@/lib/concessionarias";
import { regraCobraInstantaneo } from "@/lib/billing-calculator";
import { exigeCodigoUcAntigo, normalizeCodigoUc } from "@/lib/uc-codigo";
import { comparaDocumentos, formatCpfCnpjComRotulo } from "@/lib/documento";

export interface UCFormData {
  nome: string;
  codigoUc: string;
  codigoUcAntigo: string;
  consumerId: string;
  plantId: string;
  cpfCnpj: string;
  distribuidora: string;
  grupo: string;
  subGrupo: string;
  modalidade: string;
  consumoMedio: string;
  cep: string;
  logradouro: string;
  complemento: string;
  numero: string;
  cidade: string;
  consultor: string;
  comissao: string;
  metodoPagamento: string;
  regraRemuneracao: string;
  pagadorFaturaEnergia: string;
  percentCompensado: string;
  percentBandeira: string;
  percentInstantaneo: string;
  instantaneoPagadorNome: string;
  instantaneoPagadorCpfCnpj: string;
  instantaneoPagadorEmail: string;
  instantaneoPagadorTelefone: string;
  regraVencimento: string;
  valorVencimento: string;
  statusContrato: string;
  vigenciaCompensacao: string;
  dataInicioContrato: string; // YYYY-MM-DD
  loginDistribuidora: string;
  senhaDistribuidora: string;
  temGeracaoPropria: boolean;
}

export const EMPTY_UC_FORM: UCFormData = {
  nome: "",
  codigoUc: "",
  codigoUcAntigo: "",
  consumerId: "",
  plantId: "",
  cpfCnpj: "",
  distribuidora: "",
  grupo: "",
  subGrupo: "",
  modalidade: "",
  consumoMedio: "",
  cep: "",
  logradouro: "",
  complemento: "",
  numero: "",
  cidade: "",
  consultor: "",
  comissao: "",
  metodoPagamento: "",
  regraRemuneracao: "",
  // Mesmo default do banco. UC vinda do gerador de propostas abre como CLIENTE
  // — quem troca é a tela nova/page.tsx, não este valor de partida.
  pagadorFaturaEnergia: "GESTORA",
  percentCompensado: "",
  percentBandeira: "",
  percentInstantaneo: "",
  instantaneoPagadorNome: "",
  instantaneoPagadorCpfCnpj: "",
  instantaneoPagadorEmail: "",
  instantaneoPagadorTelefone: "",
  regraVencimento: "",
  valorVencimento: "",
  statusContrato: "Ativo",
  vigenciaCompensacao: "",
  dataInicioContrato: "",
  loginDistribuidora: "",
  senhaDistribuidora: "",
  temGeracaoPropria: false,
};

interface Option {
  id: string;
  label: string;
  /**
   * CPF/CNPJ do cliente, quando o cadastro tem. Vai junto no rótulo da lista:
   * escolher titular por NOME numa lista de 86 é o que pôs a UC da MAINARDI no
   * cadastro do RODRIGO. Ver `comparaDocumentos` em lib/documento.ts.
   */
  documento?: string | null;
}

export const METODOS_PAGAMENTO: { value: string; label: string }[] = [
  { value: "ASAAS", label: "Asaas" },
  { value: "BANCO_DO_BRASIL", label: "Banco do Brasil" },
];

/**
 * Quem paga a fatura da distribuidora. É pergunta de CONTRATO, separada da
 * regra de remuneração — que diz quanto se cobra, não quem pagou a conta.
 * A agenda usa isto para decidir se gera a tarefa PAGAR_FATURA e se o valor
 * entra no caixa do dia (`lib/agenda.ts`).
 */
export const PAGADORES_FATURA: { value: string; label: string; ajuda: string }[] = [
  {
    value: "GESTORA",
    label: "Nós pagamos a distribuidora",
    ajuda: "O valor da fatura é repassado na cobrança do cliente (fatura única).",
  },
  {
    value: "CLIENTE",
    label: "O cliente paga a distribuidora",
    ajuda: "Cobramos só a nossa parte. A fatura NÃO entra no caixa a pagar da agenda.",
  },
];

/**
 * `calcula: false` = o billing-calculator NÃO implementa a regra: escolher uma
 * dessas deixa a UC gerando competência atrás de competência com valorCobranca
 * nulo, calada. Continuam na lista porque há contrato legado apontando para
 * elas, mas o rótulo avisa antes de alguém escolher por engano.
 */
export const REGRAS_REMUNERACAO: { value: string; label: string; calcula: boolean }[] = [
  { value: "FAT_UNICA_COMPENSADA_BANDEIRAS", label: "Fatura Única Compensada Bandeiras", calcula: true },
  {
    value: "FAT_UNICA_COMPENSADA_BANDEIRAS_DIMARZARI",
    label: "Fatura Única Compensada Bandeiras — DIMARZARI",
    calcula: true,
  },
  { value: "PERCENTUAL_SOBRE_COMPENSADO", label: "Percentual Sobre Compensado", calcula: true },
  {
    value: "DESC_COMPENSADA_INSTANTEO",
    label: "Desconto sobre Compensada + Instantâneo",
    calcula: true,
  },
  {
    value: "FAT_UNICA_COMPENSADA_INSTANTEO",
    label: "Fatura Única Compensada + Instantâneo (com a conta da RGE)",
    calcula: true,
  },
  {
    value: "DESC_FATURA_COMPENSADA_DOMMO",
    label: "Desconto sobre Fatura Compensada DOMMO",
    calcula: false,
  },
];

export const REGRAS_VENCIMENTO: { value: string; label: string }[] = [
  { value: "DIA_FIXO_MES", label: "Dia fixo do mês" },
  { value: "BASE_VENCIMENTO", label: "Dias antes/depois do vencimento da fatura" },
  { value: "TRES_DIAS_ANTES_VENC", label: "3 dias antes do vencimento da fatura" },
  { value: "MESMA_DATA_CONCESSIONARIA", label: "Mesma data da concessionária" },
];

// Percentuais são exibidos como inteiro (80 = 80%) e armazenados como decimal (0.80).
// A conversão acontece nas bordas: ao carregar do banco (percentDbToInput) e ao
// enviar pra API (percentInputToDb).
export const percentDbToInput = (v: number | null | undefined): string => {
  if (v == null) return "";
  // Arredonda em 2 casas para evitar lixo de float (ex.: 0.8 * 100 = 80.00000001).
  return String(Number((v * 100).toFixed(2)));
};

export const percentInputToDb = (v: string): string => {
  if (v === "") return "";
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return String(Number((n / 100).toFixed(4)));
};

/**
 * Os campos de percentual guardam a fatia COBRADA do cliente (80 = paga 80%),
 * não o desconto. O rótulo antigo "Desconto de Contrato" induzia a digitar o
 * desconto (20) — caso EDGAR, 10/12/2026. Mostra o desconto equivalente ao vivo.
 */
function DescontoEquivalente({ valor }: { valor: string }) {
  const n = Number(valor);
  if (valor.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) {
    return (
      <p className="text-xs text-muted-foreground">
        Digite quanto o cliente PAGA (ex.: 80 = paga 80%, desconto de 20%).
      </p>
    );
  }
  const desconto = Number((100 - n).toFixed(2));
  return (
    <p className="text-xs text-muted-foreground">
      Cliente paga {n}% → <strong>desconto de {desconto}%</strong>
    </p>
  );
}

interface Props {
  /**
   * O `cpfCnpj` desta UC veio da ADESÃO assinada no CRM (não de importação da
   * distribuidora). Só nesse caso vale confrontá-lo com o do cliente — ver o
   * comentário de `confrontoDocumento`.
   */
  documentoVeioDaAdesao?: boolean;
  initialData?: Partial<UCFormData>;
  onSubmit: (data: UCFormData) => Promise<void>;
  saving: boolean;
  error?: string;
  cancelHref: string;
  submitLabel?: string;
  /**
   * Painel exibido À DIREITA do card Identificação, em telas grandes.
   *
   * Existe para os documentos da adesão: os campos de identificação são
   * justamente os que se conferem olhando o papel — o CNPJ contra o cartão
   * CNPJ, o nome contra o contrato social. Ter o arquivo ao lado enquanto se
   * digita vale mais que um card no fim da página.
   *
   * Sem o painel, o card volta a ocupar a largura inteira: nenhuma tela que já
   * usa o formulário muda de aparência.
   */
  painelLateral?: React.ReactNode;
  /**
   * Quando a UC foi cadastrada. Só é usada para saber se o código antigo é
   * obrigatório (ver `exigeCodigoUcAntigo`). Ausente = cadastro novo, e aí a
   * data é agora.
   */
  createdAt?: string | Date | null;
  /**
   * Torna a Regra de Remuneração de preenchimento obrigatório. Ligado no
   * cadastro vindo do gerador de propostas: sem regra, o cálculo da cobrança
   * não roda e a UC fica parada sem ninguém perceber — foi assim que 24 UCs
   * ficaram com o campo em branco na base.
   */
  regraRemuneracaoObrigatoria?: boolean;
  /**
   * Email e telefone do cliente, quando a tela de origem os conhece (a adesão
   * do CRM traz). A UC não tem esses campos; servem só para a janela
   * "Cadastrar novo consumidor" já abrir preenchida.
   */
  contatoSugerido?: { email?: string | null; phone?: string | null };
  /**
   * A tela já mostra o card "Status e acesso à concessionária"
   * (`UcCredentialsForm`) — é o caso da edição. O formulário então NÃO pergunta
   * login e senha de novo: eram dois lugares para o mesmo acesso, e só o do
   * card é lido pelo robô de faturas.
   */
  acessoNoCard?: boolean;
  /**
   * A UC tem regras por período (card "Regras de cobrança por período"): regra,
   * percentuais e pagador são editados lá e somem daqui.
   */
  regrasPorPeriodo?: boolean;
}

export function UCForm({
  initialData,
  onSubmit,
  saving,
  error,
  cancelHref,
  submitLabel = "Salvar",
  painelLateral,
  createdAt,
  regraRemuneracaoObrigatoria = false,
  documentoVeioDaAdesao = false,
  contatoSugerido,
  acessoNoCard = false,
  regrasPorPeriodo = false,
}: Props) {
  const [novoConsumidorAberto, setNovoConsumidorAberto] = useState(false);
  const [form, setForm] = useState<UCFormData>(() => {
    const base = { ...EMPTY_UC_FORM, ...initialData };
    // O campo era texto livre e virou lista fechada. Sem normalizar, cadastro
    // legado ("RGE", "NOVA PALMA") não casaria com nenhuma opção, o select
    // apareceria vazio e o salvar apagaria o valor em silêncio.
    return {
      ...base,
      distribuidora: normalizeConcessionaria(base.distribuidora) ?? base.distribuidora,
    };
  });
  const [consumers, setConsumers] = useState<Option[]>([]);
  const [plants, setPlants] = useState<Option[]>([]);

  useEffect(() => {
    fetch("/api/consumers")
      .then((r) => r.json())
      .then((data: { id: string; name: string; cpfCnpj?: string | null; document?: string | null }[]) =>
        setConsumers(
          data.map((c) => ({
            id: c.id,
            label: c.name,
            documento: c.cpfCnpj || c.document || null,
          })),
        ),
      );
    fetch("/api/plants")
      .then((r) => r.json())
      .then((data: { id: string; name: string }[]) =>
        setPlants(data.map((p) => ({ id: p.id, label: p.name })))
      );
  }, []);

  const update = <K extends keyof UCFormData>(key: K, value: UCFormData[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const buscaCodigo = useBuscaCodigoAntigo(form.codigoUc, (antigo) =>
    setForm((f) => ({ ...f, codigoUcAntigo: antigo })),
  );

  // Avisa só quando o campo é OBRIGATÓRIO e está vazio. A regra dispensa o
  // código antigo de quem entrou a partir de 01/08/2026 no modelo de desconto:
  // essa UC não tem histórico anterior a importar, e cobrar o campo dela seria
  // alarme falso. Ver `exigeCodigoUcAntigo`.
  //
  // O form guarda o percentual como o operador digita (15), o banco guarda a
  // fração (0,85) — a conversão é a mesma do submit.
  const avisoCodigoAntigo =
    !form.codigoUcAntigo.trim() &&
    exigeCodigoUcAntigo({
      codigoUc: normalizeCodigoUc(form.codigoUc) ?? form.codigoUc,
      createdAt: createdAt ?? new Date(),
      percentCompensado: Number(percentInputToDb(form.percentCompensado)) || null,
    });

  // 📏 REGRA DO PAULO (06/09/2026): a titularidade da FATURA não tem nada a ver
  // com a unidade consumidora. Se na RGE/CPFL a conta está no nome dele ou da
  // Dommo, isso serve só para encaixar na solicitação regulatória de envio dos
  // créditos — quem se cobra é definido pelo NÚMERO e pelo NOME da UC.
  //
  // Por isso o confronto de documento só vale quando o `cpfCnpj` da UC veio da
  // ADESÃO assinada (o documento de quem fechou o contrato conosco). Nas UCs
  // legadas ele guarda o titular da distribuidora, e comparar os dois acusava
  // 4 divergências que são todas LEGÍTIMAS (ESTAÇÃO CAMOBI e CAUZZO TOROPI no
  // CPF do Paulo, COLIBRI no CNPJ da Dommo, DIMARZARI-CAMOBI no CPF do Victor).
  //
  // Medido em 06/09/2026: entre as 30 UCs vindas do CRM, ZERO divergem; as 4
  // divergências estão todas entre as 86 legadas. Aviso que grita à toa é aviso
  // que alguém aprende a ignorar — e aí não serve quando importar.
  const clienteEscolhido = consumers.find((c) => c.id === form.consumerId);
  const confrontoDocumento =
    form.consumerId && documentoVeioDaAdesao
      ? comparaDocumentos(form.cpfCnpj, clienteEscolhido?.documento)
      : "igual";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmit({
      ...form,
      percentCompensado: percentInputToDb(form.percentCompensado),
      percentBandeira: percentInputToDb(form.percentBandeira),
      // Só faz sentido nas regras que cobram o instantâneo; nas outras regras zera.
      percentInstantaneo:
        regraCobraInstantaneo(form.regraRemuneracao)
          ? percentInputToDb(form.percentInstantaneo)
          : "",
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="rounded-md bg-red-50 border border-red-200 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Identificação — com os documentos ao lado, quando houver. */}
      <div
        className={
          painelLateral
            ? "grid gap-6 lg:grid-cols-[minmax(0,1.9fr)_minmax(300px,1fr)] lg:items-start"
            : undefined
        }
      >
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Identificação</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="nome">Nome da UC *</Label>
            <Input
              id="nome"
              value={form.nome}
              onChange={(e) => update("nome", e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="codigoUc">Código da UC *</Label>
            <Input
              id="codigoUc"
              value={form.codigoUc}
              onChange={(e) => update("codigoUc", e.target.value)}
              placeholder="3.562.981.001-26"
              required
            />
            <p className="text-xs text-muted-foreground">
              Número atual (novo, a partir de jul/2026)
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="codigoUcAntigo">Código da instalação (antigo)</Label>
              <BotaoBuscarCodigoAntigo busca={buscaCodigo} />
            </div>
            <Input
              id="codigoUcAntigo"
              value={form.codigoUcAntigo}
              onChange={(e) => update("codigoUcAntigo", e.target.value)}
            />
            {buscaCodigo.estado !== "parado" ? (
              <MensagemBuscaCodigoAntigo busca={buscaCodigo} />
            ) : avisoCodigoAntigo ? (
              <p className="text-xs text-amber-700 dark:text-amber-500">
                Sem ele, as faturas anteriores a jun/2026 não encontram esta UC e
                entram como pendentes, sem erro na tela.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Código anterior à migração da RGE. Faturas antigas casam por ele.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="cpfCnpj">CPF/CNPJ do titular</Label>
            <Input
              id="cpfCnpj"
              value={form.cpfCnpj}
              onChange={(e) => update("cpfCnpj", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Vai no boleto se o consumidor vinculado estiver sem documento. Para
              baixar a fatura com outro CPF/CNPJ, use o campo de acesso à RGE.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="consumerId">Consumidor</Label>
            <select
              id="consumerId"
              value={form.consumerId}
              onChange={(e) => update("consumerId", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">— Sem consumidor vinculado —</option>
              {consumers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.documento
                    ? `${c.label} — ${formatCpfCnpjComRotulo(c.documento)}`
                    : `${c.label} — sem CPF/CNPJ`}
                </option>
              ))}
            </select>
            {/* O cliente da adesão quase nunca existe aqui ainda: cadastra na
                janela e ele já volta escolhido, sem largar a UC pela metade. */}
            <button
              type="button"
              onClick={() => setNovoConsumidorAberto(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Não está na lista? Cadastrar novo consumidor
            </button>
            <NovoConsumidorDialog
              open={novoConsumidorAberto}
              onOpenChange={setNovoConsumidorAberto}
              sugestao={{
                name: form.nome,
                document: form.cpfCnpj,
                email: contatoSugerido?.email ?? "",
                phone: contatoSugerido?.phone ?? "",
                endereco: [
                  [form.logradouro, form.numero, form.complemento].filter(Boolean).join(", "),
                  form.cidade,
                ]
                  .filter(Boolean)
                  .join(" - "),
              }}
              existentes={consumers}
              onCriado={(c) => {
                setConsumers((lista) =>
                  [
                    ...lista,
                    { id: c.id, label: c.name, documento: c.cpfCnpj || c.document || null },
                  ].sort((a, b) => a.label.localeCompare(b.label)),
                );
                update("consumerId", c.id);
              }}
              onUsarExistente={(id) => update("consumerId", id)}
            />
            {confrontoDocumento === "diverge" ? (
              <p className="text-xs text-amber-700 dark:text-amber-500">
                O CPF/CNPJ deste cliente não é o desta UC (
                {formatCpfCnpjComRotulo(form.cpfCnpj)}). A cobrança sai no
                documento do CLIENTE, não no da UC — confira se é mesmo ele.
              </p>
            ) : confrontoDocumento === "mesma_raiz" ? (
              <p className="text-xs text-muted-foreground">
                Filial da mesma empresa (raiz de CNPJ igual à da UC).
              </p>
            ) : confrontoDocumento === "sem_dado" ? (
              <p className="text-xs text-muted-foreground">
                Sem CPF/CNPJ dos dois lados para conferir — quem recebe a
                cobrança é este cliente.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                É quem recebe a cobrança: o boleto sai no CPF/CNPJ dele. O
                titular da conta na distribuidora pode ser outro — isso é da
                solicitação de créditos, não da cobrança.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="plantId">Usina Geradora</Label>
            <select
              id="plantId"
              value={form.plantId}
              onChange={(e) => update("plantId", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">— Sem usina vinculada —</option>
              {plants.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="modalidade">Modalidade</Label>
            <select
              id="modalidade"
              value={form.modalidade}
              onChange={(e) => update("modalidade", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">—</option>
              <option value="AUTOCONSUMO_REMOTO">Autoconsumo Remoto</option>
              <option value="GERACAO_COMPARTILHADA">Geração Compartilhada</option>
              <option value="AUTOCONSUMO_LOCAL">Autoconsumo Local</option>
            </select>
          </div>
        </CardContent>
      </Card>
        {painelLateral}
      </div>

      {/* Distribuidora */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Distribuidora e Classificação</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="distribuidora">Concessionária</Label>
            {/* Lista fechada: este valor é a fonte da concessionária da
                credencial de acesso ao portal, que não pergunta de novo. */}
            <select
              id="distribuidora"
              value={form.distribuidora}
              onChange={(e) => update("distribuidora", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">—</option>
              {CONCESSIONARIAS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              {/* Valor de cadastro antigo que a lista não reconhece: fica
                  visível e selecionado em vez de sumir calado (o operador troca
                  quando quiser). Ver feedback_anomalias_sinalizar. */}
              {form.distribuidora && !isConcessionariaValida(form.distribuidora) && (
                <option value={form.distribuidora}>
                  {form.distribuidora} (fora da lista)
                </option>
              )}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="grupo">Grupo</Label>
            <Input
              id="grupo"
              value={form.grupo}
              onChange={(e) => update("grupo", e.target.value)}
              placeholder="A ou B"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="subGrupo">Sub Grupo</Label>
            <Input
              id="subGrupo"
              value={form.subGrupo}
              onChange={(e) => update("subGrupo", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="consumoMedio">Consumo Médio (kWh)</Label>
            <Input
              id="consumoMedio"
              type="number"
              step="0.01"
              value={form.consumoMedio}
              onChange={(e) => update("consumoMedio", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vigenciaCompensacao">Vigência de Compensação</Label>
            <Input
              id="vigenciaCompensacao"
              value={form.vigenciaCompensacao}
              onChange={(e) => update("vigenciaCompensacao", e.target.value)}
              placeholder="MM/AAAA"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="dataInicioContrato">Início do Contrato</Label>
            <Input
              id="dataInicioContrato"
              type="date"
              value={form.dataInicioContrato}
              onChange={(e) => update("dataInicioContrato", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Marco zero pra cálculo de economia/crédito acumulado.
            </p>
          </div>
          <div className="md:col-span-3">
            <label className="flex items-start gap-2 rounded-lg border bg-muted/20 p-3 cursor-pointer hover:bg-muted/30 transition-colors">
              <input
                type="checkbox"
                checked={form.temGeracaoPropria}
                onChange={(e) => update("temGeracaoPropria", e.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <div className="space-y-0.5">
                <p className="text-sm font-medium">Esta UC tem geração própria</p>
                <p className="text-xs text-muted-foreground">
                  Marque se houver placas solares no medidor desta UC. A Lei 14.300
                  determina que a distribuidora compensa primeiro a injeção própria
                  antes dos créditos da usina do rateio. Marca-se automaticamente
                  quando uma fatura chega com injeção &gt; 0.
                </p>
              </div>
            </label>
          </div>
        </CardContent>
      </Card>

      {/* Endereço */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Endereço</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="cep">CEP</Label>
            <Input
              id="cep"
              value={form.cep}
              onChange={(e) => update("cep", e.target.value)}
            />
          </div>
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="logradouro">Logradouro</Label>
            <Input
              id="logradouro"
              value={form.logradouro}
              onChange={(e) => update("logradouro", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="numero">Número</Label>
            <Input
              id="numero"
              value={form.numero}
              onChange={(e) => update("numero", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="complemento">Complemento</Label>
            <Input
              id="complemento"
              value={form.complemento}
              onChange={(e) => update("complemento", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cidade">Cidade</Label>
            <Input
              id="cidade"
              value={form.cidade}
              onChange={(e) => update("cidade", e.target.value)}
            />
          </div>
        </CardContent>
      </Card>

      {/* Comercial */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dados Comerciais</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="consultor">Consultor</Label>
            <Input
              id="consultor"
              value={form.consultor}
              onChange={(e) => update("consultor", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="comissao">Comissão</Label>
            <Input
              id="comissao"
              value={form.comissao}
              onChange={(e) => update("comissao", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="metodoPagamento">Método de Pagamento</Label>
            <select
              id="metodoPagamento"
              value={form.metodoPagamento}
              onChange={(e) => update("metodoPagamento", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">— Selecione —</option>
              {METODOS_PAGAMENTO.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          {regrasPorPeriodo ? (
            <p className="md:col-span-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
              Regra, percentuais e quem paga a fatura de energia mudam por período nesta UC. Edite em{" "}
              <a href="#regras-por-periodo" className="text-primary underline">Regras de cobrança por período</a>.
            </p>
          ) : (
          <>
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="regraRemuneracao">
              Regra de Remuneração
              {regraRemuneracaoObrigatoria && <span className="text-destructive"> *</span>}
            </Label>
            <select
              id="regraRemuneracao"
              value={form.regraRemuneracao}
              onChange={(e) => update("regraRemuneracao", e.target.value)}
              required={regraRemuneracaoObrigatoria}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">— Selecione —</option>
              {/* Valor gravado que não está na lista renderizava o select em
                  BRANCO: a UC parecia estar sem regra quando na verdade tinha
                  uma grafia antiga. Mostrar o valor cru é feio de propósito —
                  é para alguém corrigir, não para conviver. */}
              {form.regraRemuneracao !== "" &&
                !REGRAS_REMUNERACAO.some((r) => r.value === form.regraRemuneracao) && (
                  <option value={form.regraRemuneracao}>
                    ⚠ Regra desconhecida: {form.regraRemuneracao}
                  </option>
                )}
              {REGRAS_REMUNERACAO.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                  {r.calcula ? "" : " (não calcula cobrança)"}
                </option>
              ))}
            </select>
            {form.regraRemuneracao !== "" &&
              !REGRAS_REMUNERACAO.some((r) => r.value === form.regraRemuneracao) && (
                <p className="text-xs text-destructive">
                  O sistema não reconhece esta regra — nenhuma cobrança é calculada para esta UC.
                  Escolha uma da lista.
                </p>
              )}
            {REGRAS_REMUNERACAO.some(
              (r) => r.value === form.regraRemuneracao && !r.calcula,
            ) && (
              <p className="text-xs text-destructive">
                Esta regra ainda não é calculada pelo sistema: a cobrança fica em branco todo mês.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="pagadorFaturaEnergia">Quem paga a fatura de energia?</Label>
            <select
              id="pagadorFaturaEnergia"
              value={form.pagadorFaturaEnergia}
              onChange={(e) => update("pagadorFaturaEnergia", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              {PAGADORES_FATURA.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              {PAGADORES_FATURA.find((o) => o.value === form.pagadorFaturaEnergia)?.ajuda ?? ""}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="percentCompensado">
              {regraCobraInstantaneo(form.regraRemuneracao)
                ? "% cobrado do cliente sobre o Compensado"
                : "% cobrado do cliente (compensado)"}
            </Label>
            <div className="relative">
              <Input
                id="percentCompensado"
                type="number"
                step="0.01"
                min={0}
                max={100}
                value={form.percentCompensado}
                onChange={(e) => update("percentCompensado", e.target.value)}
                placeholder="80"
                className="pr-7"
              />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
                %
              </span>
            </div>
            <DescontoEquivalente valor={form.percentCompensado} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="percentBandeira">% cobrado do cliente sobre Bandeira</Label>
            <div className="relative">
              <Input
                id="percentBandeira"
                type="number"
                step="0.01"
                min={0}
                max={100}
                value={form.percentBandeira}
                onChange={(e) => update("percentBandeira", e.target.value)}
                placeholder="80"
                className="pr-7"
              />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
                %
              </span>
            </div>
            <DescontoEquivalente valor={form.percentBandeira} />
          </div>
          {regraCobraInstantaneo(form.regraRemuneracao) && (
            <div className="space-y-2">
              <Label htmlFor="percentInstantaneo">% cobrado do cliente sobre o Instantâneo</Label>
              <div className="relative">
                <Input
                  id="percentInstantaneo"
                  type="number"
                  step="0.01"
                  min={0}
                  max={100}
                  value={form.percentInstantaneo}
                  onChange={(e) => update("percentInstantaneo", e.target.value)}
                  placeholder="80"
                  className="pr-7"
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">
                  %
                </span>
              </div>
              <DescontoEquivalente valor={form.percentInstantaneo} />
              <p className="text-xs text-muted-foreground">
                Energia gerada e consumida na hora. Vazio = usa o percentual do compensado.
              </p>
            </div>
          )}
          </>
          )}
          {regraCobraInstantaneo(form.regraRemuneracao) && (
            <fieldset className="md:col-span-2 rounded-md border p-4">
              <legend className="px-1 text-sm font-medium">Outra pessoa paga parte do instantâneo?</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Preencha para emitir um segundo boleto no CPF/CNPJ dela. A quantidade de kWh é informada todo mês, na lista
                de cobranças. Deixe tudo vazio se só o titular paga.
              </p>
              <div className="grid gap-4 md:grid-cols-2">
                {(
                  [
                    ["instantaneoPagadorNome", "Nome", "text"],
                    ["instantaneoPagadorCpfCnpj", "CPF/CNPJ", "text"],
                    ["instantaneoPagadorEmail", "Email", "email"],
                    ["instantaneoPagadorTelefone", "Telefone (opcional)", "tel"],
                  ] as const
                ).map(([campo, rotulo, tipo]) => (
                  <div key={campo} className="space-y-2">
                    <Label htmlFor={campo}>{rotulo}</Label>
                    <Input id={campo} type={tipo} value={form[campo]} onChange={(e) => update(campo, e.target.value)} />
                  </div>
                ))}
              </div>
            </fieldset>
          )}
          <div className="space-y-2">
            <Label htmlFor="regraVencimento">Regra de Vencimento</Label>
            <select
              id="regraVencimento"
              value={form.regraVencimento}
              onChange={(e) => {
                const v = e.target.value;
                update("regraVencimento", v);
                if (v !== "DIA_FIXO_MES" && v !== "BASE_VENCIMENTO") update("valorVencimento", "");
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="">— Selecione —</option>
              {REGRAS_VENCIMENTO.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
              {/* Regra antiga que não está na lista: mostra em vez de sumir —
                  um select sem a opção exibia "Selecione" e o salvar apagava. */}
              {form.regraVencimento &&
                !REGRAS_VENCIMENTO.some((r) => r.value === form.regraVencimento) && (
                  <option value={form.regraVencimento}>
                    {form.regraVencimento} (cadastro antigo — sem cálculo automático)
                  </option>
                )}
            </select>
          </div>
          {form.regraVencimento === "BASE_VENCIMENTO" && (
            <div className="space-y-2">
              <Label htmlFor="valorVencimento">Dias em relação ao vencimento da fatura *</Label>
              <Input
                id="valorVencimento"
                type="number"
                min={-30}
                max={30}
                step={1}
                value={form.valorVencimento}
                onChange={(e) => update("valorVencimento", e.target.value)}
                placeholder="Ex.: -2 (dois dias antes)"
                required
              />
            </div>
          )}
          {form.regraVencimento === "DIA_FIXO_MES" && (
            <div className="space-y-2">
              <Label htmlFor="valorVencimento">Dia do mês *</Label>
              <Input
                id="valorVencimento"
                type="number"
                min={1}
                max={31}
                step={1}
                value={form.valorVencimento}
                onChange={(e) => update("valorVencimento", e.target.value)}
                placeholder="Ex.: 10"
                required
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Acesso e Status */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{acessoNoCard ? "Status do Contrato" : "Status e Acesso à Concessionária"}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="statusContrato">Status do Contrato</Label>
            <select
              id="statusContrato"
              value={form.statusContrato}
              onChange={(e) => update("statusContrato", e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm h-9"
            >
              <option value="Ativo">Ativo</option>
              <option value="Inativo">Inativo</option>
              <option value="Pendente">Pendente</option>
              <option value="Cancelado">Cancelado</option>
            </select>
          </div>
          {!acessoNoCard && (
            <>
              <div />
              <div className="space-y-2">
                <Label htmlFor="loginDistribuidora">Email do portal da concessionária</Label>
                <Input
                  id="loginDistribuidora"
                  // autoComplete: sem isto o navegador preenche sozinho com o login que o
                  // operador usa NESTE sistema, e ele vai salvo como acesso da concessionária
                  // (22 UCs ficaram com o login de um gestor assim).
                  autoComplete="off"
                  value={form.loginDistribuidora}
                  onChange={(e) => update("loginDistribuidora", e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="senhaDistribuidora">Senha do portal</Label>
                <PasswordInput
                  id="senhaDistribuidora"
                  autoComplete="new-password"
                  value={form.senhaDistribuidora}
                  onChange={(e) => update("senhaDistribuidora", e.target.value)}
                />
              </div>
              <p className="text-xs text-muted-foreground md:col-span-2">
                É o acesso que o robô usa para baixar as faturas. Opcional agora: dá para cadastrar ou trocar depois, na
                tela da UC.
              </p>
            </>
          )}
        </CardContent>
      </Card>

      <div className="flex gap-3">
        <Button
          type="submit"
          className="bg-green-700 hover:bg-green-800"
          disabled={saving}
        >
          <Save className="h-4 w-4 mr-2" />
          {saving ? "Salvando..." : submitLabel}
        </Button>
        <a href={cancelHref}>
          <Button type="button" variant="outline">
            Cancelar
          </Button>
        </a>
      </div>
    </form>
  );
}
