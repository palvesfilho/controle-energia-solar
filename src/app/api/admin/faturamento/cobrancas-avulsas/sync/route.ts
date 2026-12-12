/**
 * Botão "Atualizar agora" da tela Cobranças avulsas: roda a varredura completa
 * do Asaas na hora, sem esperar as 7h. Regras em `lib/cobrancas-avulsas.ts`.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth-compat";
import { authOptions } from "@/lib/auth-options";
import { isAdminRole } from "@/lib/roles";
import { sincronizarCobrancasAvulsas } from "@/lib/cobrancas-avulsas";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST() {
  const session = await getServerSession(authOptions);
  if (!session || !isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await sincronizarCobrancasAvulsas());
  } catch (e) {
    console.error("[cobrancas-avulsas] botão falhou:", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
