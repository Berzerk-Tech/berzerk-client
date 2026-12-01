// Registro da bancada no Nexus: o código de 8 caracteres que o administrador gera em Nexus → Administração →
// Dispositivos (vale 10 minutos, uso único) casa com a chave pública que ESTE aparelho acabou de gerar. A
// privada fica no cofre do SO. Depois do registro a bancada passa a oferecer o login por rosto.

import { apiRequest } from "./api";
import { codigoPareamentoValido, normalizarCodigoPareamento } from "./assinatura";
import {
  apagarDispositivo,
  gerarChave,
  guardarDispositivo,
  plataformaDoAparelho,
  type DispositivoLocal,
  type TipoDispositivo,
} from "./chaveDispositivo";

export class CodigoInvalidoError extends Error {
  constructor() {
    super("O código tem 8 letras e números (sem 0, O, 1 e I). Confira e tente de novo.");
    this.name = "CodigoInvalidoError";
  }
}

/** `ABCD EFGH` enquanto digita: só pra leitura, o que vai ao servidor é o normalizado. */
export function formatarCodigoPareamento(bruto: string): string {
  const n = normalizarCodigoPareamento(bruto).slice(0, 8);
  return n.length > 4 ? `${n.slice(0, 4)} ${n.slice(4)}` : n;
}

export async function registrarBancada(codigoBruto: string): Promise<DispositivoLocal> {
  const codigo = normalizarCodigoPareamento(codigoBruto);
  if (!codigoPareamentoValido(codigo)) throw new CodigoInvalidoError();

  // Gera o par NO COFRE e manda só a pública. Se o registro falhar, a chave gerada é apagada: não fica
  // uma identidade "meio registrada" no aparelho.
  const chavePublica = await gerarChave();
  try {
    const r = await apiRequest<{ dispositivoId: string; tipo: TipoDispositivo; nome: string }>(
      "/dispositivos/registrar",
      { method: "POST", body: { codigo, chavePublica, plataforma: plataformaDoAparelho() } },
    );
    const dispositivo: DispositivoLocal = { dispositivoId: r.dispositivoId, tipo: r.tipo, nome: r.nome };
    guardarDispositivo(dispositivo);
    return dispositivo;
  } catch (err) {
    await apagarDispositivo();
    throw err;
  }
}
