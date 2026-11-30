// Dados do filtro BLACK (regra em `lib/black.ts`): o estoque da loja agora
// (`GET /loja/estoque`, com `subido` por variante) + as fotos dos dias de
// bombada (`GET /loja/historico/dia/:dia`). As duas rotas pedem
// `relatorios:read`: o papel de separação ganhou essa permissão enquanto o
// BLACK durar. Sem ela (403), o BLACK fica indisponível e nada muda na fila.
//
// Cache em memória: estoque 10 min (o recebimento confirmado aparece no
// próximo ciclo); as fotos dos dias nunca mudam, então ficam até fechar o app.

import { ApiError, apiRequest } from "../lib/api";
import { calcularBlack, DIAS_BOMBADA, type EstoqueLoja, type HistoricoDia, type ResumoBlack } from "../lib/black";

const TTL_ESTOQUE_MS = 10 * 60_000;

export type EstadoBlack =
  | { tipo: "ok"; resumo: ResumoBlack; atualizadoEm: number }
  | { tipo: "sem_permissao" }
  | { tipo: "erro"; mensagem: string };

const historicos = new Map<string, HistoricoDia>();
// Guarda os dados CRUS e recalcula o resumo a cada chamada. O "Desconsiderar"
// por lote (`calcularBlack(…, desconsiderados)`) só entra quando a lista morar
// no nexus: guardada no PC, valeria só na estação de quem clicou.
let cache: { em: number; estoque: EstoqueLoja; hs: HistoricoDia[] } | null = null;
const resumir = (c: { estoque: EstoqueLoja; hs: HistoricoDia[] }): ResumoBlack => calcularBlack(c.estoque, c.hs);
let emVoo: Promise<EstadoBlack> | null = null;

async function historicoDoDia(dia: string): Promise<HistoricoDia | null> {
  const salvo = historicos.get(dia);
  if (salvo) return salvo;
  try {
    const h = await apiRequest<HistoricoDia>(`/loja/historico/dia/${dia}`);
    historicos.set(dia, h);
    return h;
  } catch (e) {
    // Dia sem leitura: segue sem a foto (o item fica sem "dia 0", a conta não muda).
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** Resumo do BLACK (com cache). `forcar` ignora o cache do estoque. */
export function carregarBlack(forcar = false): Promise<EstadoBlack> {
  if (!forcar && cache && Date.now() - cache.em < TTL_ESTOQUE_MS) {
    return Promise.resolve({ tipo: "ok", resumo: resumir(cache), atualizadoEm: cache.em });
  }
  if (emVoo) return emVoo;
  emVoo = (async (): Promise<EstadoBlack> => {
    try {
      const estoque = await apiRequest<EstoqueLoja>("/loja/estoque");
      const hs: HistoricoDia[] = [];
      for (const dia of DIAS_BOMBADA) {
        const h = await historicoDoDia(dia);
        if (h) hs.push(h);
      }
      cache = { em: Date.now(), estoque, hs };
      return { tipo: "ok", resumo: resumir(cache), atualizadoEm: cache.em };
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) return { tipo: "sem_permissao" };
      if (cache) return { tipo: "ok", resumo: resumir(cache), atualizadoEm: cache.em };
      return { tipo: "erro", mensagem: e instanceof Error ? e.message : String(e) };
    } finally {
      emVoo = null;
    }
  })();
  return emVoo;
}
