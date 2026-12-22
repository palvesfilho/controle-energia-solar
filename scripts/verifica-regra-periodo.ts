/**
 * Guarda da REGRA POR PERÍODO (lib/regra-periodo.ts): um mês nunca pode ter duas
 * regras nem ficar sem regra no meio, e quem calcula um mês tem de perguntar a
 * regra DAQUELE mês. Roda no build, sem banco.
 * Rodar:  npx tsx scripts/verifica-regra-periodo.ts
 */
import { readFileSync } from "node:fs";
import { conferirPeriodos, somaMeses, termosDoMes, type PeriodoRegra, type UcComRegras } from "../src/lib/regra-periodo";

let falhas = 0;
const ok = (nome: string, cond: boolean) => { if (!cond) { falhas++; console.error("FALHOU:", nome); } };
const p = (inicioRef: number, fimRef: number | null, regraRemuneracao = "FAT_UNICA_COMPENSADA_BANDEIRAS", pagadorFaturaEnergia = "GESTORA"): PeriodoRegra =>
  ({ inicioRef, fimRef, regraRemuneracao, pagadorFaturaEnergia, percentCompensado: 0.8, percentBandeira: 0.8, percentInstantaneo: null });
const PC = "PERCENTUAL_SOBRE_COMPENSADO";
const erros = (l: PeriodoRegra[], c = {}) => conferirPeriodos(l, c).filter((x) => x.tipo === "erro");

ok("vira o ano", somaMeses(202612, 1) === 202701 && somaMeses(202601, -1) === 202512);
const conflito = erros([p(202404, 202505), p(202505, 202610, PC)]);
ok("maio/2025 nas duas = erro", conflito.length === 1 && conflito[0].mensagem.startsWith("05/2025 está em duas"));
ok("oferece as duas correções", conflito[0]?.correcoes.map((c) => c.valor).join() === "202504,202506");
ok("exemplo corrigido passa", !erros([p(202404, 202504), p(202505, 202610, PC)]).length);
ok("última com fim só avisa", conferirPeriodos([p(202404, 202504), p(202505, 202610, PC)]).length === 1);
ok("buraco = erro", erros([p(202404, 202503), p(202506, null, PC)]).length === 1);
ok("sem fim antes de outra = erro", erros([p(202601, null), p(202612, null, PC)]).length === 1);
ok("fim antes do início = erro", erros([p(202605, 202601)]).length === 1);
ok("período longo engole dois", erros([p(202401, 202412), p(202402, 202403), p(202406, null)]).length === 2);
ok("ordem da lista não importa", !erros([p(202612, null, PC), p(202601, 202611)]).length);
ok("mesmo início = erro", erros([p(202601, 202601), p(202601, null)]).length === 1);

const cadastro: UcComRegras = { ...p(0, null), regrasPeriodo: [] };
const tonetto = [p(202601, 202611), p(202612, null, PC, "CLIENTE")];
ok("Tonetto passa com 11/26 emitida", !erros(tonetto, { atual: cadastro, emitidas: [202611] }).length);
ok("trocar mês emitido = erro", erros([p(202601, 202610), p(202611, null, PC)], { atual: cadastro, emitidas: [202611] }).length === 1);
const uc: UcComRegras = { ...cadastro, regraRemuneracao: PC, pagadorFaturaEnergia: "CLIENTE", regrasPeriodo: tonetto };
ok("11/26 segue Fatura Única", termosDoMes(uc, 2026, 11).regraRemuneracao === "FAT_UNICA_COMPENSADA_BANDEIRAS" && termosDoMes(uc, 2026, 11).pagadorFaturaEnergia === "GESTORA");
ok("12/26 e depois só compensado", termosDoMes(uc, 2026, 12).regraRemuneracao === PC && termosDoMes(uc, 2030, 1).pagadorFaturaEnergia === "CLIENTE");
ok("antes do início: sem regra", termosDoMes(uc, 2025, 12).regraRemuneracao === null && termosDoMes(uc, 2025, 12).pagadorFaturaEnergia === "GESTORA");
ok("UC sem períodos usa o cadastro", termosDoMes(cadastro, 2020, 1).percentCompensado === 0.8);

for (const f of [
  "src/lib/billing-populate.ts", "src/lib/demonstrativo-fatura.ts", "src/lib/geracao-inversor.ts",
  "src/lib/usina-dommo.ts", "src/lib/uc-trava-faturamento.ts", "src/lib/agenda.ts", "src/lib/fluxo-caixa.ts",
  "src/app/api/admin/faturas-energia/fechamento-mensal/route.ts",
  "src/app/api/consumer-units/[id]/bills/lancamento-manual/route.ts",
]) ok(`${f} usa termosDoMes()`, readFileSync(f, "utf8").includes("termosDoMes("));

if (falhas) process.exit(1);
console.log("OK: regra por periodo (sem mes repetido, sem buraco, mes emitido travado).");
