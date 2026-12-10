"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { ExportarTabela } from "@/components/ui/exportar-tabela";
import { Badge } from "@/components/ui/badge";
import {
  avisoDivergenciaDommo,
  isInvestidorDommo,
  CNPJ_DOMMO_SOLUCOES_FORMATADO,
  NOME_REGIME_DOMMO,
} from "@/lib/usina-dommo";
import {
  ArrowLeft,
  ChevronRight,
  Zap,
  Users,
  MapPin,
  DollarSign,
  BarChart3,
  Eye,
  EyeOff,
  Plus,
  Power,
  PowerOff,
  Trash2,
  X,
} from "lucide-react";
import { formatKWh } from "@/lib/formatters";
import {
  CONCESSIONARIAS,
  concessionariaDaUsina,
  isConcessionariaValida,
} from "@/lib/concessionarias";
import { PlantCredentialsForm } from "@/components/plants/plant-credentials-form";
import { PlantDocumentsCard } from "@/components/plants/plant-documents-card";
import { MonitoringClientsPanel } from "@/components/plants/monitoring-clients-panel";
import { formatCodigoUc } from "@/lib/uc-codigo";
import { ExcluirUsinaDialog } from "@/components/plants/excluir-usina-dialog";
import { DesativarUsinaDialog } from "@/components/plants/desativar-usina-dialog";
import { CidadeInput } from "@/components/ui/cidade-input";

const PlantMonitoringCharts = dynamic(
  () =>
    import("@/components/dashboard/plant-monitoring-charts").then(
      (m) => m.PlantMonitoringCharts
    ),
  {
    ssr: false,
    loading: () => (
      <div className="p-8 text-center text-sm text-muted-foreground">
        Carregando gráficos...
      </div>
    ),
  }
);

const INVERSOR_MARCAS: Record<string, string[]> = {
  Growatt: [
    "MIC 600TL-X", "MIC 750TL-X", "MIC 1000TL-X", "MIC 1500TL-X", "MIC 2000TL-X", "MIC 2500TL-X", "MIC 3000TL-X",
    "MIN 2500TL-X", "MIN 3000TL-X", "MIN 3600TL-X", "MIN 4200TL-X", "MIN 4600TL-X", "MIN 5000TL-X", "MIN 6000TL-X",
    "MOD 3000TL3-X", "MOD 4000TL3-X", "MOD 5000TL3-X", "MOD 6000TL3-X", "MOD 7000TL3-X", "MOD 8000TL3-X", "MOD 10KTL3-X",
    "MAC 25KTL3-X", "MAC 30KTL3-X", "MAC 36KTL3-X", "MAC 40KTL3-X", "MAC 50KTL3-X", "MAC 60KTL3-XH",
    "MAX 50KTL3 LV", "MAX 60KTL3 LV", "MAX 70KTL3 LV", "MAX 75KTL3 LV", "MAX 80KTL3 LV", "MAX 100KTL3 LV",
  ],
  Huawei: [
    "SUN2000-2KTL-L1", "SUN2000-3KTL-L1", "SUN2000-3.68KTL-L1", "SUN2000-4KTL-L1", "SUN2000-4.6KTL-L1", "SUN2000-5KTL-L1", "SUN2000-6KTL-L1",
    "SUN2000-8KTL-M1", "SUN2000-10KTL-M1", "SUN2000-12KTL-M2", "SUN2000-15KTL-M2", "SUN2000-17KTL-M2", "SUN2000-20KTL-M2",
    "SUN2000-25KTL-M5", "SUN2000-30KTL-M3", "SUN2000-33KTL-A", "SUN2000-36KTL-A", "SUN2000-40KTL-M3",
    "SUN2000-50KTL-M3", "SUN2000-60KTL-M0", "SUN2000-100KTL-M1",
  ],
  "Canadian Solar": [
    "CSI-3K-S", "CSI-4K-S", "CSI-5K-S", "CSI-6K-S",
    "CSI-5K-T", "CSI-6K-T", "CSI-8K-T", "CSI-10K-T", "CSI-12K-T", "CSI-15K-T", "CSI-20K-T",
    "CSI-25K-T", "CSI-30K-T", "CSI-36K-T", "CSI-40K-T", "CSI-50K-T",
  ],
  Sungrow: [
    "SG2K-S", "SG3K-S", "SG4K-D", "SG5K-D", "SG6K-D", "SG7K-D", "SG8K-D", "SG10K-D",
    "SG12KTL-M", "SG15KTL-M", "SG20KTL-M", "SG25KTL-M",
    "SG30KTL-M", "SG33KTL-M", "SG36KTL-M", "SG40KTL-M", "SG50KTL-M-20",
    "SG60KTL-M", "SG75KTL", "SG100KTL", "SG110KTL-M", "SG125KTL-M",
  ],
  Fronius: [
    "Primo 3.0-1", "Primo 3.5-1", "Primo 3.6-1", "Primo 4.0-1", "Primo 4.6-1", "Primo 5.0-1", "Primo 6.0-1", "Primo 8.2-1",
    "Symo 10.0-3-M", "Symo 12.5-3-M", "Symo 15.0-3-M", "Symo 17.5-3-M", "Symo 20.0-3-M",
    "Tauro ECO 50-3-D", "Tauro ECO 100-3-D",
  ],
  Deye: [
    "SUN-3K-G", "SUN-4K-G", "SUN-5K-G", "SUN-6K-G", "SUN-7K-G", "SUN-8K-G", "SUN-10K-G", "SUN-12K-G",
    "SUN-15K-G", "SUN-20K-G", "SUN-25K-G", "SUN-30K-G", "SUN-33K-G", "SUN-36K-G", "SUN-40K-G", "SUN-50K-G",
  ],
  "ABB/FIMER": [
    "UNO-DM-1.2-TL-PLUS", "UNO-DM-2.0-TL-PLUS", "UNO-DM-3.0-TL-PLUS", "UNO-DM-3.3-TL-PLUS", "UNO-DM-4.0-TL-PLUS", "UNO-DM-5.0-TL-PLUS", "UNO-DM-6.0-TL-PLUS",
    "PVS-10-TL", "PVS-12.5-TL", "PVS-20-TL", "PVS-33-TL",
    "PVS-50-TL", "PVS-100-TL",
  ],
  GoodWe: [
    "GW2000-NS", "GW2500-NS", "GW3000-NS", "GW3600-NS",
    "GW5000-DT", "GW6000-DT", "GW8000-DT", "GW10000-DT",
    "GW25K-MT", "GW30K-MT", "GW36K-MT", "GW40K-MT", "GW50K-MT",
  ],
  SolaX: [
    "X1-Mini 0.7", "X1-Mini 1.1", "X1-Mini 1.5", "X1-Mini 2.0", "X1-Mini 2.5", "X1-Mini 3.0",
    "X1-Boost 3.0", "X1-Boost 3.3", "X1-Boost 3.6", "X1-Boost 4.2", "X1-Boost 5.0",
    "X3-MIC 4.0T", "X3-MIC 5.0T", "X3-MIC 6.0T", "X3-MIC 8.0T", "X3-MIC 10.0T", "X3-MIC 15.0T",
    "X3-Mega G2 30K", "X3-Mega G2 40K", "X3-Mega G2 50K",
  ],
  BYD: [
    "BHM 3.0", "BHM 4.0", "BHM 5.0", "BHM 6.0",
    "BHT 8.0", "BHT 10.0", "BHT 12.0", "BHT 15.0", "BHT 20.0",
  ],
  Outro: [],
};

const REGRAS_INSTALACAO: Array<{ value: string; label: string; hint: string }> = [
  { value: "USINA_DEDICADA", label: "Usina dedicada", hint: "Só gera; toda a geração do inversor é injetada na rede." },
  { value: "USINA_CONSUMO_PROPRIO", label: "Usina com consumo próprio junto à carga", hint: "Parte da geração é consumida localmente antes de ir para a rede." },
  { value: "USINA_CONSUMO_DESCONTADO", label: "Usina com consumo descontado junto à carga", hint: "Consumo local é descontado/compensado na mesma fatura." },
];

const PLATAFORMAS_MONITORAMENTO = [
  "Growatt - ShineServer",
  "Huawei - FusionSolar",
  "Canadian Solar - CSI Cloud",
  "Sungrow - iSolarCloud",
  "Fronius - Solar.web",
  "Deye - SolarMan",
  "ABB/FIMER - Aurora Vision",
  "GoodWe - SEMS Portal",
  "SolaX - SolaX Cloud",
  "BYD - Be Connect",
  "Outro",
];

/**
 * Uma UC do rateio VIGENTE da usina — ou seja, um consumidor que de fato
 * recebe os créditos hoje. Vem de GET /api/plants/[id], que só devolve itens
 * da versão VIGENTE (o `plantId` da UC é cadastro, não prova compensação).
 */
interface ConsumidorRateio {
  id: string;
  percentual: number;
  vigenteAPartirDe: string;
  consumerUnit: {
    id: string;
    nome: string;
    codigoUc: string;
    cidade: string | null;
    consumoMedio: number | null;
    active: boolean;
    consumer: { id: string; name: string } | null;
  };
}

interface InvestorLink {
  id: string;
  sharePercent: number | null;
  valorKwhContrato: number | null;
  gestaoFixaContrato: number | null;
  isUsinaDommo: boolean;
  investor: {
    id: string;
    cnpj: string | null;
    document: string | null;
    user: { id: string; name: string };
  };
}

interface InvestorOption {
  id: string;
  cnpj: string | null;
  document: string | null;
  user: { id: string; name: string; email: string };
}

interface PlantData {
  id: string;
  name: string;
  location: string | null;
  potenciaInstalada: number | null;
  potenciaModulos: number | null;
  potenciaInversor: number | null;
  geracaoMediaMensal: number | null;
  enquadramento: string | null;
  unidadeConsumidora: string | null;
  unidadeConsumidoraAntiga: string | null;
  concessionaria: string | null;
  // Campo legado do mesmo conceito, só preenchido nas usinas importadas.
  // Ver concessionariaDaUsina().
  distribuidora: string | null;
  formatoLeitura: string | null;
  regraInstalacao: string | null;
  dataAssinaturaContrato: string | null;
  diaPagamentoInvestidor: number;
  pagadorFaturaEnergia: string;
  usinaDeInvestidor: boolean;
  active: boolean;
  inversorMarca: string | null;
  inversorModelo: string | null;
  monitoramentoPlataforma: string | null;
  monitoramentoLogin: string | null;
  monitoramentoSenha: string | null;
  monitoramentoUrl: string | null;
  investors: InvestorLink[];
  consumidoresRateio: ConsumidorRateio[];
  // UCs que estão no rateio vigente com 0% — normalmente a própria geradora.
  // Não recebem crédito, então não entram na contagem; a tela só as avisa.
  ucsRateioSemCredito: { id: string; nome: string; codigoUc: string }[];
  ucsRateioCount: number;
  rateioVigenteEm: string | null;
  statusChanges: PlantStatusChange[];
}

interface PlantStatusChange {
  id: string;
  ativa: boolean;
  motivo: string;
  usuarioNome: string;
  usuarioEmail: string | null;
  createdAt: string;
}

function formatPercentual(valor: number) {
  return valor.toLocaleString("pt-BR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function formatData(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
  });
}

function formatDataHora(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  });
}

const ACCENT_CLASSES = {
  blue: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  emerald: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  amber: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  teal: "bg-teal-50 text-teal-700 dark:bg-teal-950 dark:text-teal-300",
} as const;

function StatCard({
  icon,
  label,
  value,
  accent,
  hint,
  title,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  accent: keyof typeof ACCENT_CLASSES;
  hint?: string;
  title?: string;
}) {
  return (
    <Card title={title}>
      <CardContent className="p-3 flex items-center gap-3">
        <div className={`p-2 rounded-lg ${ACCENT_CLASSES[accent]}`}>{icon}</div>
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">{label}</div>
          <div className="text-lg font-semibold">{value}</div>
          {hint && (
            <div className="text-[11px] text-muted-foreground truncate">{hint}</div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Section({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <details className="bg-card rounded-lg border group">
      <summary className="flex items-center justify-between px-4 py-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
        <div className="flex items-center gap-2 min-w-0">
          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90 shrink-0" />
          <span className="font-semibold truncate">{title}</span>
          {hint && (
            <span className="text-xs text-muted-foreground hidden sm:inline truncate">
              — {hint}
            </span>
          )}
        </div>
        {action && (
          <div
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            className="shrink-0"
          >
            {action}
          </div>
        )}
      </summary>
      <div className="p-4 border-t">{children}</div>
    </details>
  );
}

function Field({
  label,
  name,
  type = "text",
  step,
  defaultValue,
  required,
  className,
  placeholder,
  disabled,
  hint,
}: {
  label: string;
  name: string;
  type?: string;
  step?: string;
  defaultValue?: string | number | null;
  required?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <div className={className}>
      <label className="text-xs font-medium text-muted-foreground">
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      <input
        type={type}
        name={name}
        step={step}
        defaultValue={defaultValue ?? ""}
        required={required}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-muted"
      />
      {hint && <p className="text-[11px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

/**
 * Marcação do regime "Usina Dommo Soluções" num vínculo usina↔investidor.
 *
 * 🎛 O checkbox é a verdade; o CNPJ só confere — `aviso` é o que a regra única
 * (lib/usina-dommo.ts) devolve quando os dois discordam. Aviso, nunca bloqueio:
 * é legítimo marcar o regime antes de o CNPJ estar cadastrado.
 */
function RegimeDommoToggle({
  id,
  checked,
  onChange,
  aviso,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  aviso: string | null;
}) {
  return (
    <div
      className={`mb-3 rounded-lg border p-3 transition-colors ${
        checked ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30" : "bg-muted/30"
      }`}
    >
      <label htmlFor={id} className="flex items-start gap-2.5 cursor-pointer">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-input accent-amber-500"
        />
        <span className="text-sm">
          <span className="font-medium">{NOME_REGIME_DOMMO}</span>
          <span className="block text-xs text-muted-foreground mt-0.5">
            A Dommo Soluções ({CNPJ_DOMMO_SOLUCOES_FORMATADO}) fica com 100% do
            lucro da operação: sem gestão fixa e sem R$/kWh de contrato.
          </span>
        </span>
      </label>

      {checked && (
        <p className="mt-2 text-xs text-amber-800 dark:text-amber-300 border-t border-amber-300/60 pt-2">
          A remuneração é apurada como <b>valor cheio menos o desconto do cliente</b>,
          somando consumo instantâneo, energia compensada e bandeiras. O cap de
          injeção não se aplica. Quando faltar dado para apurar — tarifa da fatura
          corrompida ou UC sem desconto cadastrado — a parcela <b>não</b> é gerada, e
          o motivo aparece na tela de faturamento da usina.
        </p>
      )}

      {aviso && (
        <p className="mt-2 text-xs text-orange-700 dark:text-orange-400">⚠️ {aviso}</p>
      )}
    </div>
  );
}

export default function UsinaPage() {
  const params = useParams();
  const router = useRouter();
  const plantId = params.id as string;

  const [plant, setPlant] = useState<PlantData | null>(null);
  const [loading, setLoading] = useState(true);
  const [excluirOpen, setExcluirOpen] = useState(false);
  const [desativarOpen, setDesativarOpen] = useState(false);
  const [historicoAberto, setHistoricoAberto] = useState(false);

  const [selectedRegra, setSelectedRegra] = useState("");
  const [selectedFormatoLeitura, setSelectedFormatoLeitura] = useState("");
  const [selectedEnquadramento, setSelectedEnquadramento] = useState("");
  const [selectedConcessionaria, setSelectedConcessionaria] = useState("");
  const [dadosSaving, setDadosSaving] = useState(false);

  const [selectedMarca, setSelectedMarca] = useState("");
  const [selectedModelo, setSelectedModelo] = useState("");
  const [selectedPlataforma, setSelectedPlataforma] = useState("");
  const [showSenha, setShowSenha] = useState(false);
  const [monitoramentoSaving, setMonitoramentoSaving] = useState(false);

  const [linkerOpen, setLinkerOpen] = useState(false);
  const [availableInvestors, setAvailableInvestors] = useState<InvestorOption[]>([]);
  const [linkInvestorId, setLinkInvestorId] = useState("");
  const [linkSharePercent, setLinkSharePercent] = useState("");
  const [linkValorKwh, setLinkValorKwh] = useState("");
  const [linkGestaoFixa, setLinkGestaoFixa] = useState("");
  const [linkIsDommo, setLinkIsDommo] = useState(false);
  const [linkSaving, setLinkSaving] = useState(false);
  const [investoresSaving, setInvestoresSaving] = useState(false);
  // Marcação "Usina Dommo Soluções" por vínculo. Controlada (e não via
  // FormData) porque ela DESLIGA os campos de contrato na tela — os dois
  // precisam reagir no mesmo render.
  const [dommoMarks, setDommoMarks] = useState<Record<string, boolean>>({});

  const loadPlant = useCallback(async () => {
    const plantData = await fetch(`/api/plants/${plantId}`).then((r) => r.json());
    setPlant(plantData);
    setDommoMarks(
      Object.fromEntries(
        ((plantData?.investors ?? []) as InvestorLink[]).map((l) => [
          l.id,
          l.isUsinaDommo,
        ]),
      ),
    );
    setSelectedRegra(plantData?.regraInstalacao ?? "");
    setSelectedFormatoLeitura(plantData?.formatoLeitura ?? "");
    setSelectedEnquadramento(plantData?.enquadramento ?? "");
    // Carrega o campo legado quando `concessionaria` está vazia (usinas da
    // importação) e normaliza a grafia — sem isso o valor não casa com nenhuma
    // <option>, o select abre vazio e o salvar apaga o campo em silêncio.
    setSelectedConcessionaria(plantData ? (concessionariaDaUsina(plantData) ?? "") : "");
    setSelectedMarca(plantData?.inversorMarca ?? "");
    setSelectedModelo(plantData?.inversorModelo ?? "");
    setSelectedPlataforma(plantData?.monitoramentoPlataforma ?? "");
    setLoading(false);
  }, [plantId]);

  useEffect(() => {
    loadPlant();
  }, [loadPlant]);

  async function handleSaveDados(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDadosSaving(true);
    const fd = new FormData(e.currentTarget);
    const data: Record<string, unknown> = Object.fromEntries(fd.entries());
    data.regraInstalacao = selectedRegra;
    data.formatoLeitura = selectedFormatoLeitura;
    data.enquadramento = selectedEnquadramento;
    data.concessionaria = selectedConcessionaria;

    const res = await fetch(`/api/plants/${plantId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast.error("Erro ao salvar", { description: err.error });
      setDadosSaving(false);
      return;
    }

    // A troca da regra de instalação recalcula a cobrança pendente da UC
    // geradora (lib/cobranca-recalculo.ts) — o que mudou tem que aparecer aqui.
    const { avisos } = (await res.json().catch(() => ({}))) as { avisos?: string[] };
    toast.success("Dados da usina salvos", avisos?.length
      ? { description: avisos.join(" "), duration: 10000 }
      : undefined);
    await loadPlant();
    setDadosSaving(false);
  }

  async function handleSaveMonitoramento(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMonitoramentoSaving(true);
    const fd = new FormData(e.currentTarget);
    const data: Record<string, unknown> = Object.fromEntries(fd.entries());
    data.inversorMarca = selectedMarca;
    data.inversorModelo = selectedModelo;
    data.monitoramentoPlataforma = selectedPlataforma;

    const res = await fetch(`/api/plants/${plantId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast.error("Erro ao salvar", { description: err.error });
      setMonitoramentoSaving(false);
      return;
    }

    toast.success("Acesso ao monitoramento salvo");
    await loadPlant();
    setMonitoramentoSaving(false);
  }

  async function handleSaveInvestores(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!plant) return;
    setInvestoresSaving(true);
    const fd = new FormData(e.currentTarget);

    const results = await Promise.all(
      plant.investors.map((link) =>
        fetch(`/api/plants/${plantId}/investors/${link.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            valorKwhContrato: fd.get(`valorKwhContrato_${link.id}`) || null,
            gestaoFixaContrato: fd.get(`gestaoFixaContrato_${link.id}`) || null,
            sharePercent: fd.get(`sharePercent_${link.id}`) || null,
            isUsinaDommo: dommoMarks[link.id] ?? false,
          }),
        }).then(async (r) => ({
          ok: r.ok,
          aviso: r.ok ? ((await r.json()).aviso as string | null) : null,
        }))
      )
    );

    const allOk = results.every((r) => r.ok);
    if (!allOk) {
      toast.error("Alguns vínculos não foram atualizados");
    } else {
      toast.success("Investidores atualizados");
    }
    // Divergência marcação × CNPJ não bloqueia o salvamento — só avisa.
    for (const aviso of results.map((r) => r.aviso).filter(Boolean)) {
      toast.warning(aviso as string);
    }
    await loadPlant();
    setInvestoresSaving(false);
  }

  async function openLinker() {
    setLinkerOpen(true);
    setLinkInvestorId("");
    setLinkSharePercent("");
    setLinkValorKwh("");
    setLinkGestaoFixa("");
    setLinkIsDommo(false);
    try {
      const res = await fetch("/api/investors");
      const data: InvestorOption[] = await res.json();
      const linkedIds = new Set((plant?.investors ?? []).map((l) => l.investor.id));
      setAvailableInvestors(data.filter((i) => !linkedIds.has(i.id)));
    } catch {
      setAvailableInvestors([]);
    }
  }

  async function handleLinkInvestor() {
    if (!linkInvestorId) {
      toast.error("Selecione um investidor");
      return;
    }
    setLinkSaving(true);
    try {
      const res = await fetch(`/api/plants/${plantId}/investors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          investorId: linkInvestorId,
          sharePercent: linkSharePercent || null,
          valorKwhContrato: linkValorKwh || null,
          gestaoFixaContrato: linkGestaoFixa || null,
          isUsinaDommo: linkIsDommo,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Erro ao vincular");
        return;
      }
      setLinkerOpen(false);
      toast.success("Investidor vinculado");
      if (data.aviso) toast.warning(data.aviso, { duration: 12000 });
      await loadPlant();
    } finally {
      setLinkSaving(false);
    }
  }

  async function handleRemoveInvestorLink(linkId: string) {
    if (!confirm("Tem certeza que deseja desvincular este investidor?")) return;
    const res = await fetch(`/api/plants/${plantId}/investors/${linkId}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("Erro ao remover vínculo");
      return;
    }
    toast.success("Investidor desvinculado");
    await loadPlant();
  }

  if (loading) {
    return <div className="p-8 text-center text-sm text-muted-foreground">Carregando...</div>;
  }

  if (!plant) {
    return <div className="p-8 text-center text-sm text-muted-foreground">Usina não encontrada.</div>;
  }

  // Última mudança de status (a API já devolve em ordem decrescente). Usinas
  // que nunca foram desativadas não têm registro — a faixa nem aparece.
  const ultimoStatus = plant.statusChanges?.[0] ?? null;
  // Consumidores = UCs do rateio VIGENTE (mesma regra do contador da lista de
  // usinas). Sem rateio vigente, ninguém recebe crédito desta usina: zero.
  const consumidores = plant.consumidoresRateio ?? [];
  const semCredito = plant.ucsRateioSemCredito ?? [];
  const totalConsumers = plant.ucsRateioCount ?? consumidores.length;
  const totalInvestors = plant.investors?.length ?? 0;
  const marcaHasModelos =
    selectedMarca && selectedMarca !== "Outro" && INVERSOR_MARCAS[selectedMarca]?.length > 0;

  return (
    <div className="space-y-4 max-w-6xl">
      <Link
        href="/admin/usinas"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        <ArrowLeft className="h-4 w-4" />
        Voltar para usinas
      </Link>

      <div>
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold">{plant.name}</h1>
          <Badge
            variant={plant.active ? "default" : "secondary"}
            className={plant.active ? "bg-emerald-500 hover:bg-emerald-600" : ""}
          >
            {plant.active ? "Ativa" : "Inativa"}
          </Badge>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDesativarOpen(true)}
              title={
                plant.active
                  ? "Tira a usina do faturamento, da agenda e dos painéis, sem apagar nada"
                  : "Devolve a usina ao faturamento, à agenda e aos painéis"
              }
              className={
                plant.active
                  ? "inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors"
                  : "inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
              }
            >
              {plant.active ? (
                <PowerOff className="h-4 w-4" />
              ) : (
                <Power className="h-4 w-4" />
              )}
              {plant.active ? "Desativar usina" : "Reativar usina"}
            </button>
            <button
              type="button"
              onClick={() => setExcluirOpen(true)}
              title="Excluir usina"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-red-600 border border-red-200 dark:border-red-900 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
              Excluir usina
            </button>
          </div>
        </div>
        {plant.location && (
          <p className="text-sm text-muted-foreground mt-1 flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" />
            {plant.location}
          </p>
        )}

        {ultimoStatus && (
          <div className="mt-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="font-medium">
                {ultimoStatus.ativa ? "Reativada" : "Desativada"} em{" "}
                {formatDataHora(ultimoStatus.createdAt)}
              </span>
              <span className="text-muted-foreground">
                por {ultimoStatus.usuarioNome}
                {ultimoStatus.usuarioEmail ? ` (${ultimoStatus.usuarioEmail})` : ""}
              </span>
              {plant.statusChanges.length > 1 && (
                <button
                  type="button"
                  onClick={() => setHistoricoAberto((v) => !v)}
                  className="ml-auto text-xs text-primary hover:underline"
                >
                  {historicoAberto
                    ? "Ocultar histórico"
                    : `Ver histórico (${plant.statusChanges.length})`}
                </button>
              )}
            </div>
            <p className="text-muted-foreground mt-0.5">
              Motivo: {ultimoStatus.motivo}
            </p>

            {historicoAberto && (
              <ul className="mt-2 space-y-1.5 border-t pt-2">
                {plant.statusChanges.slice(1).map((mudanca) => (
                  <li key={mudanca.id} className="text-xs">
                    <span className="font-medium">
                      {mudanca.ativa ? "Reativada" : "Desativada"} em{" "}
                      {formatDataHora(mudanca.createdAt)}
                    </span>
                    <span className="text-muted-foreground">
                      {" "}
                      por {mudanca.usuarioNome} — {mudanca.motivo}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard
          icon={<Zap className="h-4 w-4" />}
          label="Potência"
          // Lia `potenciaModulos`, que está null nas 29 usinas da frota — o card
          // mostrava "- kWp" para todas. O tamanho da usina de verdade mora em
          // `potenciaInstalada`, o mesmo campo da lista e do KPI de /admin/usinas.
          value={plant.potenciaInstalada != null ? `${plant.potenciaInstalada} kWp` : "-"}
          accent="amber"
        />
        <StatCard
          icon={<BarChart3 className="h-4 w-4" />}
          label="Geração média"
          value={plant.geracaoMediaMensal ? formatKWh(plant.geracaoMediaMensal) : "-"}
          accent="teal"
        />
        <StatCard
          icon={<DollarSign className="h-4 w-4" />}
          label="Investidores"
          value={totalInvestors}
          accent="blue"
        />
        <StatCard
          icon={<Users className="h-4 w-4" />}
          label="Consumidores"
          value={totalConsumers}
          accent="emerald"
          hint={
            totalConsumers === 0
              ? "sem rateio vigente"
              : `no rateio vigente${
                  plant.rateioVigenteEm
                    ? ` desde ${formatData(plant.rateioVigenteEm)}`
                    : ""
                }`
          }
          title="Quantidade de unidades consumidoras que recebem os créditos desta usina pelo rateio vigente"
        />
      </div>

      {/* 1 — Visão geral */}
      <Section
        title="Visão geral"
        hint="dados técnicos · histórico · gráficos · consumidores"
      >
        <div className="space-y-4">
          <div>
            <div className="text-sm font-medium mb-2">Dados técnicos</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
              {[
                ["Potência Instalada", plant.potenciaInstalada != null ? `${plant.potenciaInstalada} kWp` : "-"],
                ["Potência Módulos", `${plant.potenciaModulos ?? "-"} kWp`],
                ["Potência Inversor", `${plant.potenciaInversor ?? "-"} kW`],
                ["Geração Média Mensal", plant.geracaoMediaMensal ? formatKWh(plant.geracaoMediaMensal) : "-"],
                ["Enquadramento", plant.enquadramento ?? "-"],
                ["Unidade Consumidora", formatCodigoUc(plant.unidadeConsumidora) ?? "-"],
                ["Concessionária", concessionariaDaUsina(plant) ?? "-"],
                ["Formato Leitura", plant.formatoLeitura ?? "-"],
                ["Marca Inversor", plant.inversorMarca ?? "-"],
                ["Modelo Inversor", plant.inversorModelo ?? "-"],
              ].map(([label, value]) => (
                <div key={label} className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">{label}</span>
                  <span className="font-medium">{value}</span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-sm font-medium mb-2">Gráficos de monitoramento</div>
            <PlantMonitoringCharts
              plantId={plant.id}
              plantName={plant.name}
              potencia={plant.potenciaModulos}
            />
          </div>

          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 mb-2">
              <span className="text-sm font-medium">
                Consumidores vigentes ({totalConsumers})
              </span>
              <span className="text-xs text-muted-foreground">
                — quem recebe os créditos desta usina pelo rateio vigente
                {plant.rateioVigenteEm
                  ? `, em vigor desde ${formatData(plant.rateioVigenteEm)}`
                  : ""}
              </span>
              <Link
                href="/admin/gestao-creditos/rateios"
                className="ml-auto text-xs text-primary hover:underline"
              >
                Ver rateios
              </Link>
              <ExportarTabela
                tabela="usina-consumidores"
                nome={`usina-${plant.name}-consumidores`}
                aba="Consumidores"
                size="xs"
              />
            </div>
            {totalConsumers === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground border rounded-lg">
                {plant.rateioVigenteEm
                  ? "O rateio vigente não destina crédito a nenhuma unidade consumidora."
                  : "Nenhum consumidor recebendo créditos: esta usina não tem rateio vigente. Marcar a usina no cadastro da UC não basta — o rateio precisa estar aceito na tela de Rateios."}
              </div>
            ) : (
              <div className="overflow-x-auto border rounded-lg">
                <table className="w-full text-sm" data-tabela="usina-consumidores">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="text-left py-2 px-3 font-medium text-xs uppercase tracking-wide">Cliente</th>
                      <th className="text-left py-2 px-3 font-medium text-xs uppercase tracking-wide">Unidade consumidora</th>
                      <th className="text-left py-2 px-3 font-medium text-xs uppercase tracking-wide">Código UC</th>
                      <th className="text-left py-2 px-3 font-medium text-xs uppercase tracking-wide">Cidade</th>
                      <th className="text-right py-2 px-3 font-medium text-xs uppercase tracking-wide">Rateio (%)</th>
                      <th className="text-center py-2 px-3 font-medium text-xs uppercase tracking-wide">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {consumidores.map((item) => (
                      <tr key={item.id} className="border-b last:border-0 hover:bg-muted/30 transition-colors">
                        <td className="py-2.5 px-3 font-medium">
                          {item.consumerUnit.consumer?.name ?? item.consumerUnit.nome}
                        </td>
                        <td className="py-2.5 px-3">
                          <Link
                            href={`/admin/unidades-consumidoras/${item.consumerUnit.id}`}
                            className="hover:underline"
                          >
                            {item.consumerUnit.nome}
                          </Link>
                        </td>
                        <td className="py-2.5 px-3 text-muted-foreground">
                          {formatCodigoUc(item.consumerUnit.codigoUc) ?? "-"}
                        </td>
                        <td className="py-2.5 px-3 text-muted-foreground">
                          {item.consumerUnit.cidade ?? "-"}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {formatPercentual(item.percentual)}%
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <Badge
                            variant={item.consumerUnit.active ? "default" : "secondary"}
                            className={item.consumerUnit.active ? "bg-emerald-500 hover:bg-emerald-600" : ""}
                          >
                            {item.consumerUnit.active ? "Ativa" : "Inativa"}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t bg-muted/30 font-medium">
                      <td className="py-2 px-3" colSpan={4}>
                        Total rateado
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {formatPercentual(
                          consumidores.reduce((acc, i) => acc + i.percentual, 0),
                        )}
                        %
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}

            {semCredito.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Fora da contagem:{" "}
                {semCredito
                  .map(
                    (uc) =>
                      `${uc.nome} (${formatCodigoUc(uc.codigoUc) ?? uc.codigoUc})`,
                  )
                  .join(", ")}{" "}
                — {semCredito.length === 1 ? "está" : "estão"} no rateio vigente
                com 0%, então não {semCredito.length === 1 ? "recebe" : "recebem"}{" "}
                créditos.
              </p>
            )}
          </div>
        </div>
      </Section>

      {/* 2 — Dados da usina */}
      <Section title="Dados da usina" hint="editar informações cadastrais">
        <form key={`dados-${plant.id}`} onSubmit={handleSaveDados} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Nome da usina" name="name" defaultValue={plant.name} required />
            <CidadeInput label="Cidade" name="location" defaultValue={plant.location} />
            {/*
              "Potência Instalada" é o tamanho da usina que TODAS as listagens
              usam — a coluna e o KPI de /admin/usinas leem `potenciaInstalada`,
              não os dois campos abaixo. Ficou de fora deste formulário até
              15/08/2026: dava pra editar módulos e inversor, mas o número que
              as telas mostram vinha da carga inicial e não tinha por onde ser
              corrigido (o VITOR PAULO BOLZAN travou em 35 por isso).
            */}
            <Field label="Potência Instalada (kWp)" name="potenciaInstalada" type="number" step="0.01" defaultValue={plant.potenciaInstalada} />
            <Field label="Potência Módulos (kWp)" name="potenciaModulos" type="number" step="0.01" defaultValue={plant.potenciaModulos} />
            <Field label="Potência Inversor (kW)" name="potenciaInversor" type="number" step="0.01" defaultValue={plant.potenciaInversor} />
            <Field label="Geração Média Mensal (kWh)" name="geracaoMediaMensal" type="number" step="0.01" defaultValue={plant.geracaoMediaMensal} />
            <div>
              <label className="text-xs font-medium text-muted-foreground">Enquadramento</label>
              <select
                value={selectedEnquadramento}
                onChange={(e) => setSelectedEnquadramento(e.target.value)}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione</option>
                <option value="GD1">GD1</option>
                <option value="GD2">GD2</option>
              </select>
            </div>
            <Field label="Unidade Consumidora (novo)" name="unidadeConsumidora" defaultValue={formatCodigoUc(plant.unidadeConsumidora)} />
            <Field label="UC instalação (antigo)" name="unidadeConsumidoraAntiga" defaultValue={plant.unidadeConsumidoraAntiga} />
            <div>
              <label className="text-xs font-medium text-muted-foreground">Concessionária</label>
              <select
                value={selectedConcessionaria}
                onChange={(e) => setSelectedConcessionaria(e.target.value)}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione</option>
                {CONCESSIONARIAS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
                {selectedConcessionaria && !isConcessionariaValida(selectedConcessionaria) && (
                  <option value={selectedConcessionaria}>
                    {selectedConcessionaria} (fora da lista)
                  </option>
                )}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Formato de Leitura</label>
              <select
                value={selectedFormatoLeitura}
                onChange={(e) => setSelectedFormatoLeitura(e.target.value)}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione</option>
                <option value="MENSAL">Mensal</option>
                <option value="PLURIMENSAL">Plurimensal</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">Regra de instalação</label>
              <select
                value={selectedRegra}
                onChange={(e) => setSelectedRegra(e.target.value)}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione a regra</option>
                {REGRAS_INSTALACAO.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
              {selectedRegra && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {REGRAS_INSTALACAO.find((r) => r.value === selectedRegra)?.hint}
                </p>
              )}
            </div>
            <div className="sm:col-span-2">
              <Field
                label="Data de assinatura do contrato com o investidor"
                name="dataAssinaturaContrato"
                type="date"
                defaultValue={plant.dataAssinaturaContrato?.slice(0, 10) ?? ""}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Define o início da janela de faturas a descontar no primeiro relatório do investidor.
              </p>
            </div>
            <div>
              <Field
                label="Dia de pagamento do investidor"
                name="diaPagamentoInvestidor"
                type="number"
                defaultValue={String(plant.diaPagamentoInvestidor ?? 20)}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Dia do mês (1 a 28) em que esta usina paga o investidor. Usado na Agenda da Semana
                — o relatório aparece 3 dias antes.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">
                Quem paga a fatura de energia?
              </label>
              <select
                name="pagadorFaturaEnergia"
                defaultValue={plant.pagadorFaturaEnergia ?? "GESTORA"}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="GESTORA">Gestora de Energia</option>
                <option value="INVESTIDORES">Investidores (pagam direto)</option>
              </select>
              <p className="mt-1 text-xs text-muted-foreground">
                Quando o investidor paga, a fatura aparece só pra controle — não entra na rotina de pagamento da gestora.
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={dadosSaving}
              className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {dadosSaving ? "Salvando..." : "Salvar dados da usina"}
            </button>
          </div>
        </form>
      </Section>

      {/* 3 — Investidores vinculados */}
      <Section
        title="Investidores vinculados"
        hint={`${totalInvestors} vinculado${totalInvestors === 1 ? "" : "s"}`}
        action={
          <button
            type="button"
            onClick={openLinker}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg hover:bg-muted transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            Vincular investidor
          </button>
        }
      >
        {totalInvestors === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            Nenhum investidor vinculado a esta usina. Clique em <b>Vincular investidor</b> para adicionar.
          </div>
        ) : (
          <form key={`inv-${plant.id}`} onSubmit={handleSaveInvestores} className="space-y-3">
            {plant.investors.map((link) => {
              const marcado = dommoMarks[link.id] ?? false;
              const aviso = avisoDivergenciaDommo(marcado, link.investor);
              return (
              <div key={link.id} className="border rounded-lg p-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="font-medium">{link.investor.user.name}</div>
                  <button
                    type="button"
                    onClick={() => handleRemoveInvestorLink(link.id)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950 rounded transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Desvincular
                  </button>
                </div>

                <RegimeDommoToggle
                  id={`dommo-${link.id}`}
                  checked={marcado}
                  onChange={(v) =>
                    setDommoMarks((prev) => ({ ...prev, [link.id]: v }))
                  }
                  aviso={aviso}
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Field
                    label="Valor kWh Contrato (R$)"
                    name={`valorKwhContrato_${link.id}`}
                    type="number"
                    step="0.01"
                    defaultValue={link.valorKwhContrato}
                    disabled={marcado}
                  />
                  <Field
                    label="Gestão Fixa Mensal (R$)"
                    name={`gestaoFixaContrato_${link.id}`}
                    type="number"
                    step="0.01"
                    defaultValue={link.gestaoFixaContrato}
                    disabled={marcado}
                  />
                  <Field
                    label="Participação (%)"
                    name={`sharePercent_${link.id}`}
                    type="number"
                    step="0.01"
                    defaultValue={link.sharePercent}
                  />
                </div>
              </div>
              );
            })}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={investoresSaving}
                className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50 transition-colors"
              >
                {investoresSaving ? "Salvando..." : "Salvar investidores"}
              </button>
            </div>
          </form>
        )}
      </Section>

      {/* 4 — Acesso ao monitoramento */}
      <Section title="Acesso ao monitoramento" hint="inversor e portal da fabricante">
        <form key={`mon-${plant.id}`} onSubmit={handleSaveMonitoramento} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground">Marca do Inversor</label>
              <select
                value={selectedMarca}
                onChange={(e) => {
                  setSelectedMarca(e.target.value);
                  setSelectedModelo("");
                }}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione a marca</option>
                {Object.keys(INVERSOR_MARCAS).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Modelo do Inversor</label>
              {marcaHasModelos ? (
                <select
                  value={selectedModelo}
                  onChange={(e) => setSelectedModelo(e.target.value)}
                  className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                >
                  <option value="">Selecione o modelo</option>
                  {INVERSOR_MARCAS[selectedMarca].map((modelo) => (
                    <option key={modelo} value={modelo}>{modelo}</option>
                  ))}
                </select>
              ) : (
                <input
                  value={selectedModelo}
                  onChange={(e) => setSelectedModelo(e.target.value)}
                  placeholder={selectedMarca === "Outro" ? "Digite o modelo" : "Selecione a marca primeiro"}
                  disabled={!selectedMarca}
                  className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all disabled:opacity-50"
                />
              )}
            </div>
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">Plataforma</label>
              <select
                value={selectedPlataforma}
                onChange={(e) => setSelectedPlataforma(e.target.value)}
                className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                <option value="">Selecione a plataforma</option>
                {PLATAFORMAS_MONITORAMENTO.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <Field
              label="URL do Portal"
              name="monitoramentoUrl"
              defaultValue={plant.monitoramentoUrl}
              placeholder="https://..."
              className="sm:col-span-2"
            />
            <Field
              label="Login / Email"
              name="monitoramentoLogin"
              defaultValue={plant.monitoramentoLogin}
              placeholder="usuario@email.com"
            />
            <div>
              <label className="text-xs font-medium text-muted-foreground">Senha</label>
              <div className="relative mt-1">
                <input
                  name="monitoramentoSenha"
                  type={showSenha ? "text" : "password"}
                  defaultValue={plant.monitoramentoSenha ?? ""}
                  placeholder="••••••••"
                  className="w-full text-sm border rounded-md px-3 py-1.5 pr-9 bg-background focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                />
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowSenha(!showSenha)}
                >
                  {showSenha ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={monitoramentoSaving}
              className="px-4 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {monitoramentoSaving ? "Salvando..." : "Salvar monitoramento"}
            </button>
          </div>
        </form>
      </Section>

      {/* 5 — Usinas monitoradas */}
      <Section title="Usinas monitoradas" hint="clientes Brasil Solar vinculados a esta usina">
        <MonitoringClientsPanel plantId={plant.id} embedded />
      </Section>

      {/* 6 — Documentos */}
      <Section title="Documentos" hint="CNH/RG · Procuração · Contrato Social · Cartão CNPJ">
        <PlantDocumentsCard plantId={plant.id} embedded />
      </Section>

      {/* 7 — Acesso à distribuidora */}
      <Section title="Acesso à distribuidora" hint="credenciais para consulta Infosimples">
        <PlantCredentialsForm
          plantId={plant.id}
          defaultInstalacao={plant.unidadeConsumidora ?? ""}
          embedded
        />
      </Section>

      {linkerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => !linkSaving && setLinkerOpen(false)}
        >
          <div
            className="bg-background rounded-lg shadow-lg border w-full max-w-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b">
              <h3 className="font-semibold text-base">Vincular investidor</h3>
              <button
                type="button"
                onClick={() => !linkSaving && setLinkerOpen(false)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground">Investidor</label>
                <select
                  value={linkInvestorId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setLinkInvestorId(id);
                    // Detecção PRÉ-MARCA, não decide: o operador ainda pode
                    // desmarcar. Ver lib/usina-dommo.ts.
                    const inv = availableInvestors.find((i) => i.id === id);
                    setLinkIsDommo(isInvestidorDommo(inv));
                  }}
                  className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background"
                >
                  <option value="">— selecione —</option>
                  {availableInvestors.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.user.name} · {inv.user.email}
                    </option>
                  ))}
                </select>
                {availableInvestors.length === 0 && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Todos os investidores já estão vinculados ou nenhum foi cadastrado.
                  </p>
                )}
              </div>
              <RegimeDommoToggle
                id="dommo-novo-vinculo"
                checked={linkIsDommo}
                onChange={setLinkIsDommo}
                aviso={avisoDivergenciaDommo(
                  linkIsDommo,
                  availableInvestors.find((i) => i.id === linkInvestorId),
                )}
              />

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Participação (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={linkSharePercent}
                    onChange={(e) => setLinkSharePercent(e.target.value)}
                    className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Valor kWh (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={linkValorKwh}
                    onChange={(e) => setLinkValorKwh(e.target.value)}
                    disabled={linkIsDommo}
                    className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-muted"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Gestão fixa (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={linkGestaoFixa}
                    onChange={(e) => setLinkGestaoFixa(e.target.value)}
                    disabled={linkIsDommo}
                    className="w-full mt-1 text-sm border rounded-md px-3 py-1.5 bg-background disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-muted"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t bg-muted/30">
              <button
                type="button"
                onClick={() => setLinkerOpen(false)}
                disabled={linkSaving}
                className="px-3 py-1.5 text-sm font-medium border rounded-lg hover:bg-muted disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleLinkInvestor}
                disabled={linkSaving || !linkInvestorId}
                className="px-3 py-1.5 text-sm font-medium bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50"
              >
                {linkSaving ? "Vinculando..." : "Vincular"}
              </button>
            </div>
          </div>
        </div>
      )}

      <DesativarUsinaDialog
        plantId={plant.id}
        plantName={plant.name}
        ativa={plant.active}
        open={desativarOpen}
        onOpenChange={setDesativarOpen}
        onConcluido={loadPlant}
      />

      <ExcluirUsinaDialog
        plantId={plant.id}
        plantName={plant.name}
        open={excluirOpen}
        onOpenChange={setExcluirOpen}
        onExcluida={() => router.push("/admin/usinas")}
      />
    </div>
  );
}
