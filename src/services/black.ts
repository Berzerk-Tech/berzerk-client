// Dados do filtro BLACK: `GET /separacao/black` (o Nexus calcula; qualquer
// separadora lê). Cache em módulo de 60 s por recorte de tamanhos, com dedupe
// de chamada em voo. 404 = Nexus antigo: fica `indisponivel` até fechar o app,
// sem repetir. Erro de rede: devolve o último valor e só tenta de novo depois
// de 60 s.

import { ApiError, apiRequest } from "../lib/api";
import type { RespostaBlack } from "../lib/black";

const TTL_MS = 60_000;

export type EstadoBlack =
  | { tipo: "ok"; dados: RespostaBlack; atualizadoEm: number }
  | { tipo: "indisponivel" }
  | { tipo: "erro"; mensagem: string };

type Entrada = { em: number; estado: EstadoBlack };

const cache = new Map<string, Entrada>();
const emVoo = new Map<string, Promise<EstadoBlack>>();
let indisponivel = false;

/** Só pra teste: zera o módulo. */
export function _resetBlack(): void {
  cache.clear();
  emVoo.clear();
  indisponivel = false;
}

/** BLACK ligado no servidor, pelo último valor em memória (leitura síncrona). */
export function blackAtivoEmCache(): boolean {
  for (const e of cache.values()) if (e.estado.tipo === "ok" && e.estado.dados.ativo) return true;
  return false;
}

/** Resumo do BLACK (com cache). `tamanhos` recorta itens/totais pela fila; `forcar` ignora o cache. */
export function carregarBlack(tamanhos?: string, forcar = false): Promise<EstadoBlack> {
  if (indisponivel) return Promise.resolve({ tipo: "indisponivel" });
  const chave = tamanhos ?? "";
  const salvo = cache.get(chave);
  if (!forcar && salvo && Date.now() - salvo.em < TTL_MS) return Promise.resolve(salvo.estado);
  const voo = emVoo.get(chave);
  if (voo) return voo;
  const p = (async (): Promise<EstadoBlack> => {
    try {
      const dados = await apiRequest<RespostaBlack>("/separacao/black", { query: { tamanhos } });
      const estado: EstadoBlack = { tipo: "ok", dados, atualizadoEm: Date.now() };
      cache.set(chave, { em: Date.now(), estado });
      return estado;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        indisponivel = true;
        return { tipo: "indisponivel" };
      }
      // Falhou: usa o último valor e só tenta de novo daqui a 60 s.
      const ultimo = salvo?.estado.tipo === "ok" ? salvo.estado : null;
      const estado: EstadoBlack = ultimo ?? { tipo: "erro", mensagem: e instanceof Error ? e.message : String(e) };
      cache.set(chave, { em: Date.now(), estado });
      return estado;
    } finally {
      emVoo.delete(chave);
    }
  })();
  emVoo.set(chave, p);
  return p;
}
