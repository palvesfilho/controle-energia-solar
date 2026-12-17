/** Regras de `asaas-estado-cobranca.ts`. Só lógica, nada é gravado. `npx tsx scripts/verifica-asaas-estado.ts` */
import assert from "node:assert/strict";
import {
  aplicarNaParcela,
  decidirCobranca,
  resumirParcelas,
  type CobrancaAtual,
} from "../src/lib/asaas-estado-cobranca";
import { turnoDevido } from "../src/lib/asaas-conferencia-scheduler";

const PAGO_EM = new Date("2026-12-10T00:00:00.000Z");
const cob = (x: Partial<CobrancaAtual>): CobrancaAtual => ({
  status: "ENVIADO_ASAAS",
  pagoEm: null,
  formaPagamento: null,
  asaasStatus: "PENDING",
  ...x,
});
const w = { origem: "webhook" } as const;
const c = { origem: "conferencia" } as const;
const paga = cob({ status: "PAGO", pagoEm: PAGO_EM, asaasStatus: "RECEIVED" });

const casos: [string, () => void][] = [
  ["pago dá baixa com a data do Asaas", () => {
    const d = decidirCobranca(cob({}), { status: "RECEIVED", paymentDate: "2026-12-12" }, w);
    assert.deepEqual(d.updates, { asaasStatus: "RECEIVED", status: "PAGO", pagoEm: new Date("2026-12-12") });
  }],
  ["vencido atrasado não desfaz pago", () => {
    for (const op of [w, c]) {
      const d = decidirCobranca(paga, { status: "OVERDUE" }, op);
      assert.equal(d.updates.status, undefined);
      assert.equal("pagoEm" in d.updates, false);
      assert.ok(d.divergencia);
    }
  }],
  ["apagar boleto de cobrança paga por fora não cancela", () => {
    const b = cob({ status: "PAGO", pagoEm: PAGO_EM, formaPagamento: "PIX_DIRETO" });
    const d = decidirCobranca(b, { status: "PENDING", deleted: true }, w);
    assert.deepEqual(d, { updates: { asaasStatus: "DELETED" }, divergencia: null });
  }],
  ["apagado cancela a cobrança em aberto", () => {
    const d = decidirCobranca(cob({}), { status: "PENDING", deleted: true }, w);
    assert.equal(d.updates.status, "CANCELADO");
  }],
  ["estorno cancela e limpa o pagamento", () => {
    const u = decidirCobranca(paga, { status: "REFUNDED" }, w).updates;
    assert.equal(u.status, "CANCELADO");
    assert.equal(u.pagoEm, null);
  }],
  ["restaurado reabre (pendente e vencido)", () => {
    const a = decidirCobranca(cob({ status: "CANCELADO" }), { status: "PENDING" }, { ...w, restaurado: true });
    assert.equal(a.updates.status, "ENVIADO_ASAAS");
    const b = decidirCobranca(cob({ status: "CANCELADO", asaasStatus: "DELETED" }), { status: "OVERDUE" }, c);
    assert.equal(b.updates.status, "ATRASADO");
  }],
  ["cancelada só no Gestor não reabre sozinha", () => {
    const d = decidirCobranca(cob({ status: "CANCELADO" }), { status: "PENDING" }, c);
    assert.deepEqual(d.updates, {});
    assert.ok(d.divergencia);
  }],
  ["pagamento desfeito no Gestor não volta pela conferência", () => {
    const b = cob({ status: "AGUARDANDO_PAGAMENTO", asaasStatus: "RECEIVED" });
    const d = decidirCobranca(b, { status: "RECEIVED" }, c);
    assert.deepEqual(d.updates, {});
    assert.ok(d.divergencia);
  }],
  ["data digitada à mão é mantida; conferência não troca data", () => {
    const p = { status: "RECEIVED", paymentDate: "2026-12-12" };
    assert.deepEqual(decidirCobranca({ ...paga, formaPagamento: "PIX_DIRETO" }, p, w).updates, {});
    assert.deepEqual(decidirCobranca(paga, p, c).updates, {});
  }],
  ["status intermediário não muda a cobrança", () => {
    const d = decidirCobranca(paga, { status: "REFUND_IN_PROGRESS" }, w);
    assert.deepEqual(d.updates, { asaasStatus: "REFUND_IN_PROGRESS" });
  }],
  ["parcelas: cancelado se mantém; parcial; total", () => {
    const it = (id: string) => ({
      dueDate: "2026-12-20", valor: 10, asaasChargeId: id, asaasInvoiceUrl: null, asaasStatus: "PENDING", pagoEm: null,
    });
    // Cancelou tudo: o 1º aviso chega com a 2ª parcela já marcada no banco.
    const del = [it("a"), it("b")].map((i) => aplicarNaParcela(i, { status: "PENDING", deleted: true }));
    assert.equal(resumirParcelas("CANCELADO", del).status, "CANCELADO");
    const um = [aplicarNaParcela(it("a"), { status: "RECEIVED", paymentDate: "2026-12-12" }), it("b")];
    assert.deepEqual(resumirParcelas("ENVIADO_ASAAS", um), { status: "PARCIALMENTE_PAGO", pagoEm: null });
    const dois = [um[0], aplicarNaParcela(it("b"), { status: "RECEIVED", paymentDate: "2026-12-15" })];
    assert.deepEqual(resumirParcelas("PARCIALMENTE_PAGO", dois), { status: "PAGO", pagoEm: new Date("2026-12-15") });
  }],
  ["turnos das 8h e 18h de Brasília", () => {
    assert.equal(turnoDevido(Date.parse("2026-12-17T10:59:00Z")), "2026-12-16T18");
    assert.equal(turnoDevido(Date.parse("2026-12-17T11:00:00Z")), "2026-12-17T08");
    assert.equal(turnoDevido(Date.parse("2026-12-18T02:00:00Z")), "2026-12-17T18");
  }],
];

for (const [nome, f] of casos) {
  f();
  console.log("ok", nome);
}
console.log(`${casos.length} regras conferidas`);
process.exit(0);
