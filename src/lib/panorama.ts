// Panorama da Separação — funções puras que arrumam a resposta de
// `GET /separacao/panorama` (contrato em NEXUS_PANORAMA.md) para a tela.
// O nexus manda o tamanho CRU; o bucket (P/M/G/GG/XG/Sem tamanho) é regra
// do client (`queueFor`), a mesma que a tela de filas usa nos contadores.

import { QUEUES, SEM_TAMANHO, queueFor, type Queue } from "./filas";
import type {
  CanalSeparacao,
  PanoramaOperadora,
  PanoramaResponse,
} from "../services/orders";

export type ModoPanorama = "puro" | "mistos";

export type ResumoFila = {
  /** Prontos e sem dono. */
  aguardando: number;
  /** Operadoras já fundidas pelo `sub`, "você" primeiro e depois por pedidos. */
  operadoras: PanoramaOperadora[];
  /** Soma dos pedidos que estão com operadoras. */
  comOperadoras: number;
  /** `aguardando + comOperadoras`. */
  total: number;
};

export type ItemGeral = {
  canal: CanalSeparacao;
  modo: ModoPanorama;
  queue: Queue;
  resumo: ResumoFila;
};

export type ResumoGeral = {
  itens: ItemGeral[];
  aguardando: number;
  comOperadoras: number;
  total: number;
  /** Operadoras distintas (por `sub`) com pedido em alguma fila. */
  operadoras: number;
};

const ORDEM_FILAS: Queue[] = [...QUEUES, SEM_TAMANHO];
const CANAIS: CanalSeparacao[] = ["ecommerce", "mercado_livre"];
const MODOS: ModoPanorama[] = ["puro", "mistos"];

function menorDesde(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return tb < ta ? b : a;
}

export function resumoDaFila(
  resp: PanoramaResponse,
  canal: CanalSeparacao,
  modo: ModoPanorama,
  queue: Queue,
  meuSub?: string | null,
): ResumoFila {
  let aguardando = 0;
  const porSub = new Map<string, PanoramaOperadora>();
  for (const f of resp.filas) {
    if (f.canal !== canal || f.modo !== modo) continue;
    const q = f.tamanho === null ? SEM_TAMANHO : queueFor(f.tamanho);
    if (q !== queue) continue;
    aguardando += f.aguardando;
    for (const o of f.operadoras) {
      const atual = porSub.get(o.sub);
      if (!atual) {
        porSub.set(o.sub, { ...o, numeros: [...o.numeros] });
      } else {
        atual.nome = atual.nome ?? o.nome;
        atual.pedidos += o.pedidos;
        atual.pecas += o.pecas;
        atual.naLista += o.naLista;
        atual.desde = menorDesde(atual.desde, o.desde);
        atual.numeros.push(...o.numeros);
      }
    }
  }
  const operadoras = [...porSub.values()].sort((a, b) => {
    if (meuSub) {
      if (a.sub === meuSub && b.sub !== meuSub) return -1;
      if (b.sub === meuSub && a.sub !== meuSub) return 1;
    }
    return b.pedidos - a.pedidos;
  });
  const comOperadoras = operadoras.reduce((acc, o) => acc + o.pedidos, 0);
  return { aguardando, operadoras, comOperadoras, total: aguardando + comOperadoras };
}

export function resumoGeral(resp: PanoramaResponse, meuSub?: string | null): ResumoGeral {
  const itens: ItemGeral[] = [];
  for (const canal of CANAIS) {
    for (const modo of MODOS) {
      for (const queue of ORDEM_FILAS) {
        const resumo = resumoDaFila(resp, canal, modo, queue, meuSub);
        if (resumo.total > 0) itens.push({ canal, modo, queue, resumo });
      }
    }
  }
  const subs = new Set<string>();
  let aguardando = 0;
  let comOperadoras = 0;
  for (const it of itens) {
    aguardando += it.resumo.aguardando;
    comOperadoras += it.resumo.comOperadoras;
    for (const o of it.resumo.operadoras) subs.add(o.sub);
  }
  return { itens, aguardando, comOperadoras, total: aguardando + comOperadoras, operadoras: subs.size };
}

/** "agora" (< 1 min), "há 8 min", "há 1 h 20"; `null` se a data não vale. */
export function haQuanto(iso: string | null | undefined, agora: Date | number = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const ref = typeof agora === "number" ? agora : agora.getTime();
  const min = Math.floor((ref - t) / 60_000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `há ${h} h` : `há ${h} h ${m}`;
}
