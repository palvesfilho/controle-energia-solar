-- Bloqueio manual de cobrança (lib/cobranca-bloqueio.ts) — só ADD COLUMN / CREATE TABLE.
ALTER TABLE "consumer_unit_billings" ADD COLUMN     "bloqueada_em" TIMESTAMP(3),
ADD COLUMN     "bloqueada_por" TEXT,
ADD COLUMN     "bloqueio_explicacao" TEXT,
ADD COLUMN     "bloqueio_motivo" TEXT,
ADD COLUMN     "bloqueio_rever_em" DATE;

ALTER TABLE "consumer_units" ADD COLUMN     "cobranca_bloqueada_em" TIMESTAMP(3),
ADD COLUMN     "cobranca_bloqueada_por" TEXT,
ADD COLUMN     "cobranca_bloqueio_explicacao" TEXT,
ADD COLUMN     "cobranca_bloqueio_motivo" TEXT,
ADD COLUMN     "cobranca_bloqueio_rever_em" DATE;

CREATE TABLE "cobranca_bloqueio_log" (
    "id" TEXT NOT NULL,
    "consumer_unit_id" TEXT NOT NULL,
    "billing_id" TEXT,
    "ano" INTEGER,
    "mes" INTEGER,
    "acao" TEXT NOT NULL,
    "escopo" TEXT NOT NULL,
    "motivo" TEXT,
    "explicacao" TEXT,
    "rever_em" DATE,
    "usuario" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cobranca_bloqueio_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "cobranca_bloqueio_log_consumer_unit_id_idx" ON "cobranca_bloqueio_log"("consumer_unit_id");
