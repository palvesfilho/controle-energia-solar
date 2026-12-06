-- Marca a data de vencimento digitada pelo operador, para o recálculo da
-- fatura não voltar ao padrão da regra da UC. Só ADD COLUMN com default.
ALTER TABLE "consumer_unit_billings" ADD COLUMN "data_vencimento_manual" BOOLEAN NOT NULL DEFAULT false;
