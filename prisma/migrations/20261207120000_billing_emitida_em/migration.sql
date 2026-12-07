-- Data de emissao travada no "Realizar cobranca" (criacao no Asaas). O PDF
-- passa a ler esta data em vez da data do dia. So ADD COLUMN anulavel.
ALTER TABLE "consumer_unit_billings" ADD COLUMN "emitida_em" TIMESTAMP(3);
