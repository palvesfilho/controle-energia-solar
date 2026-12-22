/**
 * REGRA DE COBRANÇA POR PERÍODO (pedido do Paulo, 22/12/2026 — caso TONETTO).
 *
 * A regra de remuneração, os percentuais e quem paga a RGE moravam só no
 * cadastro da UC e valiam para TODOS os meses: trocar a regra em dezembro mudava
 * o demonstrativo de novembro, já emitido. Agora a UC pode ter períodos
 * (`RegraCobrancaPeriodo`), cada um com início e fim.
 *
 * 🔑 Quem precisa da regra de uma competência chama `termosDoMes(uc, ano, mes)`.
 * NUNCA ler `uc.regraRemuneracao` / `percent*` / `pagadorFaturaEnergia` direto
 * em código que calcula, mostra ou paga um mês específico.
 *
 * UC SEM períodos continua como sempre: vale o cadastro. UC COM períodos tem no
 * cadastro uma cópia do ÚLTIMO período (quem só quer "a regra de hoje" lê lá).
 *
 * Regras (conferidas em `conferirPeriodos`, na tela e de novo no servidor):
 *  - vale por mês de referência inteiro, início e fim inclusive;
 *  - um mês nunca está em duas regras, nem fica sem regra entre duas;
 *  - só a última pode ficar sem fim;
 *  - mês com cobrança emitida não troca de regra.
 *
 * Módulo puro (sem prisma) — a tela usa o mesmo código.
 */

/** Competência como AAAAMM (202612). Compara certo com < e >. */
export type Ref = number;

export interface Termos {
  regraRemuneracao: string | null;
  percentCompensado: number | null;
  percentBandeira: number | null;
  percentInstantaneo: number | null;
  pagadorFaturaEnergia: string;
}

export interface PeriodoRegra extends Termos {
  inicioRef: Ref;
  /** null = sem data final. */
  fimRef: Ref | null;
}

export interface UcComRegras extends Termos {
  regrasPeriodo: PeriodoRegra[];
}

/** `select` do Prisma com tudo que `termosDoMes` precisa. */
export const SELECT_TERMOS = {
  regraRemuneracao: true,
  percentCompensado: true,
  percentBandeira: true,
  percentInstantaneo: true,
  pagadorFaturaEnergia: true,
  regrasPeriodo: true,
} as const;

export const refDe = (ano: number, mes: number): Ref => ano * 100 + mes;

export function somaMeses(ref: Ref, n: number): Ref {
  const i = Math.floor(ref / 100) * 12 + (ref % 100) - 1 + n;
  return Math.floor(i / 12) * 100 + (i % 12) + 1;
}

export const refValida = (r: unknown): r is Ref =>
  Number.isInteger(r) && (r as number) >= 202001 && (r as number) <= 209912 &&
  (r as number) % 100 >= 1 && (r as number) % 100 <= 12;

export const fmtRef = (r: Ref) => `${String(r % 100).padStart(2, "0")}/${Math.floor(r / 100)}`;

const soTermos = (t: Termos): Termos => ({
  regraRemuneracao: t.regraRemuneracao,
  percentCompensado: t.percentCompensado,
  percentBandeira: t.percentBandeira,
  percentInstantaneo: t.percentInstantaneo,
  pagadorFaturaEnergia: t.pagadorFaturaEnergia,
});

/** Regra, percentuais e pagador que valem numa competência. */
export function termosDoMes(uc: UcComRegras, ano: number, mes: number): Termos {
  if (!uc.regrasPeriodo.length) return soTermos(uc);
  const ref = refDe(ano, mes);
  const vale = uc.regrasPeriodo.find((p) => p.inicioRef <= ref && (p.fimRef ?? 999999) >= ref);
  if (vale) return soTermos(vale);
  // Mês fora de todos os períodos: sem regra, a cobrança não é calculada. O
  // pagador vem do período mais próximo — "sem regra" não pode esconder da
  // agenda uma conta que a gestora tem de pagar.
  const ordem = [...uc.regrasPeriodo].sort((a, b) => a.inicioRef - b.inicioRef);
  const perto = ref < ordem[0].inicioRef ? ordem[0] : ordem[ordem.length - 1];
  return {
    regraRemuneracao: null,
    percentCompensado: null,
    percentBandeira: null,
    percentInstantaneo: null,
    pagadorFaturaEnergia: perto.pagadorFaturaEnergia,
  };
}

export const mesmosTermos = (a: Termos, b: Termos) =>
  a.regraRemuneracao === b.regraRemuneracao &&
  a.percentCompensado === b.percentCompensado &&
  a.percentBandeira === b.percentBandeira &&
  a.percentInstantaneo === b.percentInstantaneo &&
  a.pagadorFaturaEnergia === b.pagadorFaturaEnergia;

export interface Correcao {
  texto: string;
  indice: number;
  campo: "inicioRef" | "fimRef";
  valor: Ref | null;
}
export interface ProblemaPeriodo {
  tipo: "erro" | "aviso";
  mensagem: string;
  correcoes: Correcao[];
}

/**
 * Confere os períodos. "Regra N" = posição na lista recebida.
 * `atual` + `emitidas` protegem os meses com cobrança já emitida.
 */
export function conferirPeriodos(
  periodos: PeriodoRegra[],
  ctx: { atual?: UcComRegras; emitidas?: Ref[]; primeiroMes?: Ref | null } = {},
): ProblemaPeriodo[] {
  const out: ProblemaPeriodo[] = [];
  if (!periodos.length) return [{ tipo: "erro", mensagem: "Informe pelo menos uma regra.", correcoes: [] }];
  const o = periodos.map((p, i) => ({ ...p, i })).sort((a, b) => a.inicioRef - b.inicioRef || a.i - b.i);
  const nome = (p: { i: number }) => `Regra ${p.i + 1}`;
  const intervalo = (de: Ref, ate: Ref | null) =>
    ate === null ? `De ${fmtRef(de)} em diante, os meses estão`
    : ate === de ? `${fmtRef(de)} está`
    : `De ${fmtRef(de)} até ${fmtRef(ate)}, os meses estão`;

  for (const p of o) {
    if (!p.regraRemuneracao) out.push({ tipo: "erro", mensagem: `${nome(p)}: escolha a regra de remuneração.`, correcoes: [] });
    if (p.percentCompensado == null) out.push({ tipo: "erro", mensagem: `${nome(p)}: informe o % cobrado sobre o compensado.`, correcoes: [] });
    for (const v of [p.percentCompensado, p.percentBandeira, p.percentInstantaneo]) {
      if (v != null && !(v >= 0 && v <= 1)) {
        out.push({ tipo: "erro", mensagem: `${nome(p)}: percentual precisa ficar entre 0 e 100.`, correcoes: [] });
        break;
      }
    }
  }
  const invertidos = o.filter((p) => p.fimRef !== null && p.fimRef < p.inicioRef);
  for (const p of invertidos) {
    out.push({
      tipo: "erro",
      mensagem: `${nome(p)}: o fim (${fmtRef(p.fimRef!)}) vem antes do início (${fmtRef(p.inicioRef)}).`,
      correcoes: [{ texto: `Terminar em ${fmtRef(p.inicioRef)}`, indice: p.i, campo: "fimRef", valor: p.inicioRef }],
    });
  }
  if (!invertidos.length) {
    // Compara com quem vai MAIS LONGE até aqui, não só com o vizinho: um
    // período longo pode engolir dois seguintes.
    let a = o[0];
    for (const b of o.slice(1)) {
      if (a.fimRef === null || a.fimRef >= b.inicioRef) {
        const fim = a.fimRef === null ? b.fimRef : b.fimRef === null ? a.fimRef : Math.min(a.fimRef, b.fimRef);
        const correcoes: Correcao[] = [];
        if (b.inicioRef > a.inicioRef) {
          const v = somaMeses(b.inicioRef, -1);
          correcoes.push({ texto: `${nome(a)} termina em ${fmtRef(v)}`, indice: a.i, campo: "fimRef", valor: v });
        }
        if (a.fimRef !== null && (b.fimRef === null || b.fimRef > a.fimRef)) {
          const v = somaMeses(a.fimRef, 1);
          correcoes.push({ texto: `${nome(b)} começa em ${fmtRef(v)}`, indice: b.i, campo: "inicioRef", valor: v });
        }
        out.push({ tipo: "erro", mensagem: `${intervalo(b.inicioRef, fim)} em duas regras: ${nome(a)} e ${nome(b)}.`, correcoes });
      } else if (somaMeses(a.fimRef, 1) < b.inicioRef) {
        const de = somaMeses(a.fimRef, 1), ate = somaMeses(b.inicioRef, -1);
        out.push({
          tipo: "erro",
          mensagem: `${intervalo(de, ate)} sem regra nenhuma.`,
          correcoes: [
            { texto: `${nome(a)} vai até ${fmtRef(ate)}`, indice: a.i, campo: "fimRef", valor: ate },
            { texto: `${nome(b)} começa em ${fmtRef(de)}`, indice: b.i, campo: "inicioRef", valor: de },
          ],
        });
      }
      if (a.fimRef !== null && (b.fimRef === null || b.fimRef > a.fimRef)) a = b;
    }
  }

  // 🔒 Cobrança emitida: o demonstrativo e o link público são montados na hora
  // com a regra do mês — trocar aqui mudaria um documento que já saiu.
  if (ctx.atual && !out.length) {
    const nova: UcComRegras = { ...ctx.atual, regrasPeriodo: periodos };
    const presas = (ctx.emitidas ?? []).filter((r) => {
      const ano = Math.floor(r / 100), mes = r % 100;
      return !mesmosTermos(termosDoMes(ctx.atual!, ano, mes), termosDoMes(nova, ano, mes));
    });
    if (presas.length) {
      const lista = [...new Set(presas)].sort((a, b) => a - b).map(fmtRef).join(", ");
      out.push({
        tipo: "erro",
        mensagem: `Cobrança já emitida não pode trocar de regra, percentual ou pagador: ${lista}.`,
        correcoes: [],
      });
    }
  }

  if (!out.length) {
    const primeiro = o[0], ultimo = o[o.length - 1];
    if (ctx.primeiroMes && ctx.primeiroMes < primeiro.inicioRef) {
      out.push({
        tipo: "aviso",
        mensagem: `A UC tem faturas desde ${fmtRef(ctx.primeiroMes)}. Os meses antes de ${fmtRef(primeiro.inicioRef)} ficam sem cobrança calculada.`,
        correcoes: [{ texto: `${nome(primeiro)} começa em ${fmtRef(ctx.primeiroMes)}`, indice: primeiro.i, campo: "inicioRef", valor: ctx.primeiroMes }],
      });
    }
    if (ultimo.fimRef !== null) {
      out.push({
        tipo: "aviso",
        mensagem: `A última regra termina em ${fmtRef(ultimo.fimRef)}. De ${fmtRef(somaMeses(ultimo.fimRef, 1))} em diante a cobrança fica sem cálculo.`,
        correcoes: [{ texto: "Deixar sem data final", indice: ultimo.i, campo: "fimRef", valor: null }],
      });
    }
  }
  return out;
}
