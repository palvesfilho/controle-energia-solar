-- Pagamento da venda vindo do CRM (propostas.venda_data_pagamento / venda_forma_pagamento).
ALTER TABLE "crm_venda_importada" ADD COLUMN "data_pagamento" DATE,
ADD COLUMN "forma_pagamento" TEXT;
