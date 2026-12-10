-- Valor da cobranca DIGITADO pelo operador: o recalculo (sync, troca de
-- cadastro) e a trava de valor desatualizado na emissao preservam o valor.
-- So ADD COLUMN com default false.
ALTER TABLE "consumer_unit_billings" ADD COLUMN "valor_cobranca_manual" BOOLEAN NOT NULL DEFAULT false;
