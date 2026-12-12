-- Cobranças criadas no Asaas sem fatura de UC no sistema (espelho do Asaas).
-- Só cria tabela nova: nada é alterado em tabela existente.
CREATE TABLE "cobrancas_avulsas" (
    "id" TEXT NOT NULL,
    "asaas_payment_id" TEXT NOT NULL,
    "asaas_customer_id" TEXT NOT NULL,
    "cliente_nome" TEXT,
    "cpf_cnpj" TEXT,
    "consumer_id" TEXT,
    "origem" TEXT NOT NULL DEFAULT 'MANUAL',
    "descricao" TEXT,
    "valor" DOUBLE PRECISION NOT NULL,
    "valor_liquido" DOUBLE PRECISION,
    "forma_pagamento" TEXT,
    "status" TEXT NOT NULL,
    "vencimento" DATE NOT NULL,
    "pago_em" DATE,
    "invoice_url" TEXT,
    "external_reference" TEXT,
    "parcelamento_id" TEXT,
    "removida" BOOLEAN NOT NULL DEFAULT false,
    "criada_no_asaas_em" DATE,
    "sincronizada_em" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cobrancas_avulsas_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cobrancas_avulsas_asaas_payment_id_key" ON "cobrancas_avulsas"("asaas_payment_id");
CREATE INDEX "cobrancas_avulsas_consumer_id_idx" ON "cobrancas_avulsas"("consumer_id");
CREATE INDEX "cobrancas_avulsas_status_vencimento_idx" ON "cobrancas_avulsas"("status", "vencimento");

ALTER TABLE "cobrancas_avulsas" ADD CONSTRAINT "cobrancas_avulsas_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
