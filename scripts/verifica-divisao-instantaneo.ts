/**
 * Guarda da DIVISÃO DO INSTANTÂNEO (lib/divisao-instantaneo.ts): as duas partes
 * fecham o total no centavo, sem kWh do mês nada é emitido, e o boleto de um
 * nunca aparece para o outro. Roda no build, sem banco.
 * Rodar:  npx tsx scripts/verifica-divisao-instantaneo.ts
 */
import { readFileSync } from "node:fs";
import { calcularDivisao, lerPagadorInstantaneo, montarDivisao, parcelaDoPagador, parcelaDoTitular, type EntradaDivisao } from "../src/lib/divisao-instantaneo";

let falhas = 0;
const ok = (nome: string, cond: boolean) => { if (!cond) { falhas++; console.error("FALHOU:", nome); } };

// PRODUZA 11/2026.
const base = { total: 1153.126268320085, kwhInstantaneo: 435.6128287, precoKwh: 0.45828102 + 0.75736921, percent: 0.8 };
const d200 = calcularDivisao(base, 200).divisao;
ok("200 kWh = 194,50 + 958,63", d200?.valorPagador === 194.5 && d200?.valorTitular === 958.63);
const tudo = calcularDivisao(base, 435.61).divisao;
ok("instantâneo inteiro = 423,64 + 729,49", tudo?.valorPagador === 423.64 && tudo?.valorTitular === 729.49);
ok("0 kWh = titular paga tudo", calcularDivisao(base, 0).divisao?.valorTitular === 1153.13);
for (let k = 0; k <= 435; k += 0.37) {
  const d = calcularDivisao(base, k).divisao!;
  if (Math.round((d.valorPagador + d.valorTitular) * 100) !== 115313) ok(`soma fecha com ${k} kWh`, false);
}
ok("mais kWh que o instantâneo = erro", !!calcularDivisao(base, 436).erro);
ok("negativo e NaN = erro", !!calcularDivisao(base, -1).erro && !!calcularDivisao(base, NaN).erro);
ok("titular nunca fica com zero", !!calcularDivisao({ ...base, total: 100 }, 400).erro);

const vazio = { consumoTeForaPontaKwh: null, consumoTeForaPontaValor: null, consumoTusdForaPontaKwh: null, consumoTusdForaPontaValor: null, tarifaTeForaPonta: null, tarifaTusdForaPonta: null };
const entrada = (b: Partial<EntradaDivisao["billing"]> = {}, u: Partial<EntradaDivisao["uc"]> = {}, f: Partial<NonNullable<EntradaDivisao["fatura"]>> = {}): EntradaDivisao => ({
  billing: { ano: 2026, mes: 11, status: "PENDENTE", valorCobranca: base.total, asaasChargeId: null, installments: null, instantaneoPagadorKwh: 200, ...b },
  uc: { regraRemuneracao: "FAT_UNICA_COMPENSADA_INSTANTEO", percentCompensado: 0.8, percentBandeira: 0.8, percentInstantaneo: 0.8, pagadorFaturaEnergia: "GESTORA", regrasPeriodo: [], instantaneoPagadorNome: "Fulano", instantaneoPagadorCpfCnpj: "52998224725", instantaneoPagadorEmail: "a@b.co", instantaneoPagadorTelefone: null, ...u },
  fatura: { ...vazio, consumoInstantaneoKwh: base.kwhInstantaneo, tarifaTE: 0.35611, tarifaTUSD: 0.5885, tarifaTeComTributos: 0.45828102, tarifaTusdComTributos: 0.75736921, ...f } as NonNullable<EntradaDivisao["fatura"]>,
});
ok("cadastro + kWh = dividida", montarDivisao(entrada())?.divisao?.valorPagador === 194.5);
ok("sem kWh do mês trava", !!montarDivisao(entrada({ instantaneoPagadorKwh: null }))?.erro);
ok("0 kWh não trava", montarDivisao(entrada({ instantaneoPagadorKwh: 0 }))?.erro === null);
ok("sem geração do inversor trava", !!montarDivisao(entrada({}, {}, { consumoInstantaneoKwh: null }))?.erro);
ok("sem outra pessoa no cadastro = normal", montarDivisao(entrada({}, { instantaneoPagadorCpfCnpj: null })) === null);
ok("regra sem instantâneo = normal", montarDivisao(entrada({}, { regraRemuneracao: "PERCENTUAL_SOBRE_COMPENSADO" })) === null);
ok("boleto único já emitido = normal", montarDivisao(entrada({ asaasChargeId: "pay_1", status: "ENVIADO_ASAAS" })) === null);

const item = { dueDate: "2027-01-10", asaasInvoiceUrl: null, asaasStatus: "PENDING", pagoEm: null };
const pagador = { nome: "Fulano", cpfCnpj: "1", email: "a@b.co", telefone: null, kwh: 200, precoKwh: base.precoKwh, percent: 0.8, token: "t", emailEnviadoEm: null, emailErro: null };
const emitida = JSON.stringify([{ ...item, valor: 958.63, asaasChargeId: "pay_t" }, { ...item, valor: 194.5, asaasChargeId: "pay_o", pagador }]);
ok("separa os boletos", parcelaDoTitular(emitida)?.asaasChargeId === "pay_t" && parcelaDoPagador(emitida)?.asaasChargeId === "pay_o");
const snap = montarDivisao(entrada({ installments: emitida, status: "ENVIADO_ASAAS", instantaneoPagadorKwh: 5 }));
ok("emitida usa os números travados", snap?.emitida === true && snap.kwh === 200 && snap.divisao?.valorTitular === 958.63);
ok("cancelada volta ao cadastro", montarDivisao(entrada({ installments: emitida, status: "CANCELADO" }))?.emitida === false);
ok("parcelada comum não é dividida", parcelaDoTitular(JSON.stringify([{ ...item, valor: 1, asaasChargeId: "x" }])) === null);

const cad = { instantaneoPagadorNome: "Fulano", instantaneoPagadorCpfCnpj: "529.982.247-25", instantaneoPagadorEmail: "a@b.co" };
ok("cadastro válido", lerPagadorInstantaneo(cad, ["61188952000175"]).campos?.instantaneoPagadorCpfCnpj === "52998224725");
ok("cadastro vazio desliga", lerPagadorInstantaneo({}, []).erro === null);
ok("documento ruim, email ruim e titular repetido = erro", [{ ...cad, instantaneoPagadorCpfCnpj: "111" }, { ...cad, instantaneoPagadorEmail: "x" }].every((c) => !!lerPagadorInstantaneo(c, []).erro) && !!lerPagadorInstantaneo(cad, ["52998224725"]).erro);

const exige = (arquivo: string, trechos: string[]) => {
  const corpo = readFileSync(arquivo, "utf8").split("\n").filter((l) => !l.startsWith("import ")).join("\n");
  for (const t of trechos) ok(`${arquivo} usa ${t}`, corpo.includes(t));
};
exige("src/lib/billing-asaas.ts", ["divisaoDaCobranca(", "recusaDivisao(divisao.erro)", "deletePayment(doTitular.id)"]);
exige("src/lib/fatura-publica.ts", ["parcelaDoPagador(", "filter((p) => !p.pagador)", "if (!ctx.pagador)", "ehUuid"]);
exige("src/lib/cobranca-botao.ts", ["!p.pagador"]);
exige("src/lib/notificar-cobranca.ts", ["!p.pagador", "gerarESalvarDemonstrativoPagador("]);

if (falhas) { console.error(`\n${falhas} falha(s) na divisão do instantâneo.`); process.exit(1); }
console.log("Divisão do instantâneo: ok");
