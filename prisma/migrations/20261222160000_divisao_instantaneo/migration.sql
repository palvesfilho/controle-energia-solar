-- Parte do consumo instantâneo paga por outra pessoa (lib/divisao-instantaneo.ts) — só ADD COLUMN anulável.
ALTER TABLE "consumer_units" ADD COLUMN "instantaneo_pagador_nome" TEXT;
ALTER TABLE "consumer_units" ADD COLUMN "instantaneo_pagador_cpf_cnpj" TEXT;
ALTER TABLE "consumer_units" ADD COLUMN "instantaneo_pagador_email" TEXT;
ALTER TABLE "consumer_units" ADD COLUMN "instantaneo_pagador_telefone" TEXT;
ALTER TABLE "consumer_unit_billings" ADD COLUMN "instantaneo_pagador_kwh" DOUBLE PRECISION;
