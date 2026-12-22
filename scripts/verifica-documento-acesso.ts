// Guarda: leitura do "CPF/CNPJ de acesso à RGE" digitado na credencial.
import assert from "node:assert/strict";
import { lerDocumentoAcesso } from "../src/lib/documento";
assert.deepEqual(lerDocumentoAcesso("66.840.928/0001-92"), { valor: "66840928000192" });
assert.deepEqual(lerDocumentoAcesso("011.235.190-56"), { valor: "01123519056" });
assert.deepEqual(lerDocumentoAcesso("1123519056"), { valor: "01123519056" });
for (const v of ["", "  ", null, undefined]) assert.deepEqual(lerDocumentoAcesso(v), { valor: null });
for (const v of ["123", "11.518.950/001-29", "abc"]) if (v !== "abc") assert.ok(lerDocumentoAcesso(v).erro, v);
assert.ok(lerDocumentoAcesso("abc").erro);
console.log("ok: documento de acesso");
