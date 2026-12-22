-- Regra de cobrança por período (lib/regra-periodo.ts) — só CREATE TABLE.
CREATE TABLE "regras_cobranca_periodo" (
    "id" TEXT NOT NULL,
    "consumer_unit_id" TEXT NOT NULL,
    "inicio_ref" INTEGER NOT NULL,
    "fim_ref" INTEGER,
    "regra_remuneracao" TEXT,
    "percent_compensado" DOUBLE PRECISION,
    "percent_bandeira" DOUBLE PRECISION,
    "percent_instantaneo" DOUBLE PRECISION,
    "pagador_fatura_energia" TEXT NOT NULL DEFAULT 'GESTORA',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "regras_cobranca_periodo_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "regras_cobranca_log" (
    "id" TEXT NOT NULL,
    "consumer_unit_id" TEXT NOT NULL,
    "antes" TEXT NOT NULL,
    "depois" TEXT NOT NULL,
    "usuario" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "regras_cobranca_log_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "regras_cobranca_periodo_consumer_unit_id_inicio_ref_key" ON "regras_cobranca_periodo"("consumer_unit_id", "inicio_ref");

CREATE INDEX "regras_cobranca_log_consumer_unit_id_idx" ON "regras_cobranca_log"("consumer_unit_id");

ALTER TABLE "regras_cobranca_periodo" ADD CONSTRAINT "regras_cobranca_periodo_consumer_unit_id_fkey" FOREIGN KEY ("consumer_unit_id") REFERENCES "consumer_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;
