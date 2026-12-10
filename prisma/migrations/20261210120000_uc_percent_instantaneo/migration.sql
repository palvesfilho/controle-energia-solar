-- Percentual proprio do consumo instantaneo (regra DESC_COMPENSADA_INSTANTEO):
-- negociacao pode ter um % no compensado e outro no instantaneo.
-- So ADD COLUMN anulavel.
ALTER TABLE "consumer_units" ADD COLUMN "percent_instantaneo" DOUBLE PRECISION;
