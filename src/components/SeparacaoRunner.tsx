import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SVGProps,
} from "react";
import { BackButton } from "./BackButton";
import { AmbientBackground } from "./AmbientBackground";
import { OperatorChip } from "./OperatorChip";
import { FotoPeca } from "./FotoPeca";
import {
  LARGURA_PADRAO,
  gravarLarguraSidebar,
  gravarMistosPainelAberto,
  lerMistosPainelAberto,
  lerLarguraSidebar,
  limitarLargura,
} from "../lib/sidebarLargura";
import { useRfid, type ReadingSession } from "../contexts/RfidContext";
import { beepError, beepOk } from "../lib/beep";
import { fmtDataHora } from "../lib/datas";
import { ordenarPorTamanho } from "../lib/tamanhos";
import { AVISO_PEDIDO_SAIU, proximoPedidoAposRefresh } from "../lib/pedidoFixo";
import { deixadosAoClicar, proximoDepoisDe } from "../lib/proximoDaMesa";
import { avisoBuscaEsgotada, casaBusca, normalizarTermo, proximoPelaBusca } from "../lib/proximoDaBusca";
import { LARGURA_CARD, imagemRedimensionada, miniatura } from "../lib/imagens";
import { subscribeEventos } from "../lib/realtime";
import {
  MSG_SO_QUEM_TIROU_DEVOLVE,
  MSG_SO_SUPERVISAO_EXCLUSAO,
  MSG_SO_SUPERVISAO_FABRICA,
  adicionarExclusaoGlobal,
  ehExclusaoNaoEncontrada,
  ehExclusaoNaoPermitida,
  getExclusoesGlobais,
  removerExclusaoGlobal,
  termosGlobais,
  type ExclusaoGlobal,
  type ExclusoesGlobais,
} from "../services/exclusoesGlobais";
import {
  avisoDeMudancaNoGalpao,
  faltaDoItem,
  faltaParaOFim,
  idsComFalta,
  quemQuandoFalta,
  rotuloDoTermo,
} from "../lib/faltaNoGalpao";
import { nivelParaEnvio } from "../lib/exclusaoGlobalTamanho";
import { itemParecidoDoPedido, itemSize } from "../lib/itemParecido";
import { onBeforeForcedLogout } from "../lib/idleSession";
import { onAntesDeBloquear } from "../lib/updateGate";
import { SupervisorModal, type SobressalenteInfo } from "./SupervisorModal";
import { EscolhaListaDevolucao } from "./EscolhaListaDevolucao";
import {
  TODAS_AS_LISTAS,
  chaveDaLista,
  faltamNasListas,
  idsDaDevolucao,
  listasDoLote,
  resumirListas,
  textoProgresso,
  type ListaDoServidor,
  type ResumoLista,
} from "../lib/listasDoLote";
import { ConfirmDialog } from "./ConfirmDialog";
import { SoltarPedidoDialog } from "./SoltarPedidoDialog";
import {
  MSG_SERVIDOR_EXIGE_SUPERVISOR,
  ehListaImpressaSemSuporte,
  podeSoltarSemPin,
  textoPedidoSolto,
} from "../lib/soltar-pedido";
import { PickingGeralModal } from "./PickingGeralModal";
import { ItensFaltantesModal } from "./ItensFaltantesModal";
import { nomeDaOperadora } from "./OperatorChip";
import { getOperadorEmail, getOperadorNome, getOperadorSub } from "../lib/operador";
import { SeparacaoHistoryModal } from "./SeparacaoHistoryModal";
import { ListasImpressasModal } from "./ListasImpressasModal";
import { PedirReposicaoModal } from "./PedirReposicaoModal";
import { agoraDoServidor, resumoDosMeus, tamanhoInicial } from "../lib/pedirReposicao";
import { useMeusPedidosReposicao } from "../lib/usePedidosReposicao";
import { TAMANHOS_REPOSICAO, type TamanhoReposicao } from "../services/reposicaoPedidos";
import { avisoDevolvidosPorFiltro, contarOcultos, diaDeEmissao, partesDosOcultos, passaNosFiltros, passaNosProdutos, pedidosDevolviveisPorFiltro, resumoDosOcultos, type OcultosPorMotivo } from "../lib/recorteLote";
import { conhecidosDoLote, mesclarLote, podeSerParcial } from "../lib/loteParcial";
import { mesclarFiltrosIniciais, type DataDaSelecao } from "../lib/dataDaSelecao";
import { PickingFiltersModal, emptyFilters, loadFilters, saveFilters, type Aba } from "./PickingFiltersModal";
import { FiltroGalpaoModal } from "./FiltroGalpaoModal";
import { podeFiltrarGalpao } from "../lib/filtroGalpao";
import { chaveMisto, ordenarLoteMistos, pedidoMistoDoLote, produtosJaTirados } from "../lib/mistos";
import { motivoDaFalhaDoLote, prepararFiltroDaNovaLista, reservarComRollback, type ReservaMistosResultado } from "../lib/reservaMistos";
import { ApiError } from "../lib/api";
import { SeloVariante } from "./SeloVariante";
import { varianteNumerada } from "../lib/varianteNumerada";
import {
  avisoAwbColetado,
  claimLote,
  completeSeparacao,
  devolverEmFalta,
  devolverLote,
  getMe,
  getMeusPedidos,
  getQueueDates,
  iniciarSeparacao,
  leituraDe,
  limiteListasAbertas,
  releaseSeparacao,
  type AwbJaColetadoAviso,
  type EpcLookupItem,
  fonteConfiavel,
  type LiberacaoFaltante,
  type LeituraResolvida,
  type LiberacaoSupervisor,
  type Order,
  type ReleaseBody,
  type ReleaseResponse,
  type OrderItem,
  type CanalSeparacao,
  type QueueDatesResponse,
  type QueueFilters,
  type QueueListItem,
  type SeparationMode,
} from "../services/orders";
import { getListas, recuperarLista, type ListaResumo } from "../services/listas";
import { descricaoMesaDesconectada } from "../lib/leitorNativo";

const SHADOW = import.meta.env.VITE_SEPARACAO_SHADOW === "true";

/** Mesma normalização de GTIN do nexus: só dígitos, sem zeros à esquerda. */
function normGtin(v: string | null | undefined): string | null {
  const d = v?.replace(/\D/g, "").replace(/^0+/, "");
  return d || null;
}

function normSku(v: string | null | undefined): string | null {
  const s = v?.trim().toUpperCase();
  return s || null;
}

/**
 * Identificadores GTIN de um item/tag: o EAN e TAMBÉM o SKU quando ele é um
 * código de barras puro (8–14 dígitos) — o Tiny às vezes manda o EAN no campo
 * SKU com `ean` null, e o card até MOSTRA esse número (ean ?? sku), mas o
 * casamento só por `ean` rejeitava a peça (bug real de campo, pedido #793823).
 */
/**
 * Slot "Surpresa": a tag é de uma peça REAL curada pra este slot
 * (`surpresaPermitidos` vem do nexus, já normalizado). Compara por SKU
 * textual e por GTIN (o allowed pode ser EAN). Só se usa por ÚLTIMO no
 * casamento — produto real do pedido primeiro.
 */
function surpresaAceita(it: OrderItem, look: EpcLookupItem): boolean {
  const allowed = it.surpresaPermitidos;
  if (!allowed || allowed.length === 0) return false;
  const keys = new Set<string>(gtinCandidates(look.ean13, look.sku));
  const lookSku = normSku(look.sku);
  if (lookSku) keys.add(lookSku);
  const lookEan = normSku(look.ean13);
  if (lookEan) keys.add(lookEan);
  return allowed.some((a) => {
    const n = normSku(a);
    if (!n) return false;
    return keys.has(n) || gtinCandidates(a).some((g) => keys.has(g));
  });
}

function gtinCandidates(...vals: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const v of vals) {
    const t = v?.trim();
    if (t && /^\d{8,14}$/.test(t)) {
      const n = normGtin(t);
      if (n) out.add(n);
    }
  }
  return Array.from(out);
}

/** Nome curto da fonte de resolução pra UI/console. */
function rotuloFonte(f: EpcLookupItem["fonte"]): string {
  return f === "nexus"
    ? "nexus (inventário)"
    : f === "sgtin"
      ? "código da etiqueta"
      : f === "itag_espelho"
        ? "iTAG (espelho no nexus)"
        : "iTAG";
}

type Phase = "loading" | "separating" | "empty" | "error";

/**
 * Recorte de data de EMISSÃO da sidebar/Picking Geral: pontas opcionais
 * (`YYYY-MM-DD`), `null` = todas. Substituiu o "dia único" de antes (28/08)
 * depois do relato de campo de 15/09 — a operadora dos Mistos queria "os de
 * pra trás", não um dia específico, e o seletor só dava um dia ou "Todos".
 */
export type RecorteData = { de?: string; ate?: string } | null;

// ---------------------------------------------------------------------------
// Ordem local do lote e filtro DE EXIBIÇÃO
// ---------------------------------------------------------------------------
//
// Desde 27/08 (nexus #164) o `POST /separacao/lote` devolve TUDO o que já é
// dela no modo+tamanho, IGNORANDO os filtros de data/produto — os filtros
// decidem só o que ENTRA de novo. A mudança consertou um bug feio (a conta de
// posse zerava a cada troca de data e uma operadora acumulou 81 pedidos), mas
// levou junto o efeito que a operação usava: excluir "calça" no filtro e ver a
// sidebar sem calça. Então o RECORTE DE EXIBIÇÃO passa a ser do app: a resposta
// do servidor continua sendo a posse (ninguém devolve pedido por causa de
// filtro), e o que ela VÊ e o que o "próximo" percorre é o subconjunto que bate
// com o filtro. O rodapé conta quantos ficaram ocultos, pra não parecer que
// sumiram.
//
// REGRA NOVA (16/11, Matheus): na troca EXPLÍCITA de filtro o que ela VÊ tem
// que ser o que ela TEM. O claim do servidor (`lote()`) já devolve a posse fora
// do recorte (sem `iniciado_em`, lista ou entrega em mãos); o client só
// devolve ANTES (`pedidosDevolviveisPorFiltro` → `devolverLote`, depois
// puxa) quando não há claim que faça isso: mesa presa em lista impressa
// (`getMeusPedidos`) ou filtro invisível ao servidor (só "só únicos"). O
// `devolverLote` NÃO protege `iniciado_em`, então o pedido da mesa nunca vai na
// lista. Não reabre o bug de 27/08 (81 pedidos): a posse é devolvida de fato
// antes do claim, o teto é do servidor e o que passa no filtro novo nunca é
// devolvido. A troca nunca se perde: com a mesa ocupada fica PENDENTE e é
// aplicada ao liberar. WS, recarga de fundo e exclusões do galpão não devolvem.
//
// A regra de casamento é a MESMA do servidor (`produtosNoPedido` em
// `apps/api/src/modules/separacao/separacao.service.ts`): `ilike %termo%` sobre
// o NOME do item — case-insensitive, substring, qualquer item do pedido basta.
// `includes` sobre minúsculas é exatamente isso; `%`/`_` do termo são literais
// dos dois lados (o servidor escapa antes de montar o LIKE).

/**
 * Contagem por dia de emissão de uma lista de pedidos, no MESMO shape que o
 * `/separacao/queue-dates` devolve — é o que deixa o seletor "Data" somar a
 * fila (servidor) com o lote dela (memória). Só o filtro de PRODUTO entra: a
 * data é o que está sendo enumerado.
 */
function datasDoLote(lote: Order[], f: QueueFilters, sizeFila = ""): QueueDatesResponse {
  const porDia = new Map<string, number>();
  let total = 0;
  let semData = 0;
  for (const o of lote) {
    if (!passaNosProdutos(o, f, sizeFila)) continue;
    total += 1;
    const dia = diaDeEmissao(o);
    if (!dia) semData += 1;
    else porDia.set(dia, (porDia.get(dia) ?? 0) + 1);
  }
  return { dates: ordenarDatas(porDia), total, semData };
}

/**
 * Fila (servidor) + lote dela (memória), somados por dia. NÃO há dupla
 * contagem: o `queue-dates` só enxerga pedido `ready` SEM DONO, e o lote dela
 * já saiu da fila (`claimed_by` preenchido) quando o `claimLote` respondeu.
 */
function uniaoDeDatas(fila: QueueDatesResponse | null, lote: QueueDatesResponse): QueueDatesResponse {
  const porDia = new Map<string, number>();
  for (const d of fila?.dates ?? []) porDia.set(d.date, (porDia.get(d.date) ?? 0) + d.count);
  for (const d of lote.dates) porDia.set(d.date, (porDia.get(d.date) ?? 0) + d.count);
  return {
    dates: ordenarDatas(porDia),
    total: (fila?.total ?? 0) + lote.total,
    semData: (fila?.semData ?? 0) + lote.semData,
  };
}

/** Dias ASC — a mesma ordem que o servidor devolve (mais antigo primeiro). */
function ordenarDatas(porDia: Map<string, number>): { date: string; count: number }[] {
  return [...porDia.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * O lote na ORDEM em que ela ataca: a ordem do servidor (prioritário, depois
 * FIFO), com os PULADOS no fim — "a peça ainda não chegou da dobra" tira o
 * pedido da vez sem tirar do lote dela. Pular não fala com o servidor: o pedido
 * continua reservado, só muda de lugar na fila local.
 */
/** Marcador interno: `claimLote` com `novaLista` voltou sem `novos` (nexus sem a feature). */
const NEXUS_SEM_NOVA_LISTA = "nexus_sem_nova_lista";

function ordenarLote(lote: Order[], pulados: Set<string>, sizeFila: string, porProduto: boolean): Order[] {
  // Entrega em mãos vem primeiro: ela veio separar ESSE pedido, antes da lista.
  // Dentro de cada lista impressa os pedidos seguem a ordem do picking
  // (tamanho P→XG, depois a ordem dos produtos na folha); sem lista, com Filtro
  // Mistos (`porProduto`) agrupa por produto (06/11, Nicole via Roger).
  const base = sizeFila ? ordenarLoteMistos(ordenarPorLista(lote), sizeFila, porProduto) : ordenarPorLista(lote);
  const porLista = base.some((o) => o.entregaEmMaos)
    ? [...base.filter((o) => o.entregaEmMaos), ...base.filter((o) => !o.entregaEmMaos)]
    : base;
  if (pulados.size === 0) return porLista;
  return [...porLista.filter((o) => !pulados.has(o.id)), ...porLista.filter((o) => pulados.has(o.id))];
}

/**
 * Pipeline de listas nos mistos (15/10): com duas listas na mesa, a lista
 * MAIS ANTIGA vem primeiro (ela confere a lista 1 inteira antes da 2) e o que
 * ainda não tem lista impressa fica por último. Ordenação ESTÁVEL: dentro da
 * mesma lista a ordem do servidor é mantida. Sem `listaEm` em ninguém (puros,
 * lote sem folha) devolve o array como veio.
 */
function ordenarPorLista(lote: Order[]): Order[] {
  if (!lote.some((o) => !!o.listaEm)) return lote;
  const chave = (o: Order) => (o.listaEm ? Date.parse(o.listaEm) || 0 : Number.POSITIVE_INFINITY);
  return lote
    .map((o, i) => ({ o, i, k: chave(o) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.o);
}

/**
 * Número humano de cada lista impressa no lote dela ("Lista 1", "Lista 2"),
 * pela ordem de `listaEm` distinto (agrupa por `listaId` quando existe, senão
 * pelo carimbo). Só tem sentido com DUAS ou mais listas: com uma, o chip
 * "lista impressa" de sempre já diz tudo.
 */
function numerarListas(lote: Order[]): Map<string, number> {
  const chaves = new Map<string, number>(); // chave da lista → menor listaEm
  for (const o of lote) {
    if (!o.listaEm) continue;
    const chave = o.listaId ?? o.listaEm;
    const t = Date.parse(o.listaEm) || 0;
    const atual = chaves.get(chave);
    if (atual === undefined || t < atual) chaves.set(chave, t);
  }
  const ordem = [...chaves.entries()].sort((a, b) => a[1] - b[1]).map(([chave]) => chave);
  const numero = new Map<string, number>();
  if (ordem.length < 2) return numero;
  for (const o of lote) {
    if (!o.listaEm) continue;
    numero.set(o.id, ordem.indexOf(o.listaId ?? o.listaEm) + 1);
  }
  return numero;
}

/** União case-insensitive de termos (a primeira ocorrência vence). */
function uniaoTermos(...listas: (string[] | undefined)[]): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const l of listas) {
    for (const t of l ?? []) {
      const k = t.trim().toLowerCase();
      if (!k || vistos.has(k)) continue;
      vistos.add(k);
      out.push(t);
    }
  }
  return out;
}

/**
 * Filtros que recortam EM MEMÓRIA: local ∪ exclusão do galpão. Só pra tela —
 * pro nexus vai o LOCAL (`semGlobais`): ele une a global sozinho, e o body
 * aceita no máximo 100 termos (galpão com 70 + estação com 35 → 400 no lote
 * e a mesa parava; revisão 04/11).
 */
/**
 * Filtro do galpão (12/2026): Exclusão e Adição LOCAIS saíram (só a supervisão filtra, e pro galpão inteiro).
 * O que ficou salvo na estação de antes é ignorado; data, Mistos e "só únicos" seguem.
 */
function semFiltroDeProduto(f: QueueFilters): QueueFilters {
  if (!f.includeProducts?.length && !f.excludeProducts?.length) return f;
  const { includeProducts: _i, excludeProducts: _e, ...resto } = f;
  return resto;
}

function comGlobais(f: QueueFilters, globais: string[]): QueueFilters {
  if (globais.length === 0) return f;
  return { ...f, excludeProducts: uniaoTermos(f.excludeProducts, globais) };
}

/**
 * Filtro Mistos só vale quando o nexus já manda `produto` nos itens do lote:
 * nexus antigo descarta `mistosProdutos` (zod strip), reserva 50 mistos
 * quaisquer e a tela esconderia quase todos — presos nesta estação. Sem
 * suporte, o campo salvo é ignorado como se não existisse.
 */
function nexusSuportaMistos(lote: Order[]): boolean {
  return lote.some((o) => o.items.some((i) => i.produto != null));
}
function comGateMistos(f: QueueFilters, suporta: boolean): QueueFilters {
  if (suporta || !f.mistosProdutos?.length) return f;
  return { ...f, mistosProdutos: undefined };
}

/** Array vazio ESTÁVEL (referência fixa) pros memos que dependem dele. */
const SEM_PRODUTOS: string[] = [];
const SEM_TIRADOS: ReadonlyMap<string, number> = new Map();

/** A lista que a sidebar mostra e que o "próximo" percorre. */
function loteVisivel(lote: Order[], pulados: Set<string>, filters: QueueFilters, sizeFila = ""): Order[] {
  // `filters` já passou por `comGateMistos` em todos os chamadores; o próprio
  // `passaNosFiltros` só aplica `mistosProdutos` em pedido de modo "total".
  const porProduto = !!filters.mistosProdutos?.length && lote.some((o) => o.separationMode === "total");
  return ordenarLote(lote, pulados, sizeFila, porProduto).filter((o) => passaNosFiltros(o, filters, sizeFila));
}

/** 422 `{ error: "liberacao_necessaria", faltantes }` do complete → lista de
 *  faltantes do servidor (vazia se o body não trouxe); null se é outro erro. */
function liberacaoNecessaria(e: unknown): LiberacaoFaltante[] | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== "object") return null;
  const body = e.body as { error?: unknown; faltantes?: unknown };
  if (body.error !== "liberacao_necessaria") return null;
  if (!Array.isArray(body.faltantes)) return [];
  return body.faltantes
    .filter((f): f is Record<string, unknown> => !!f && typeof f === "object")
    .map((f) => ({
      itemId: String(f.itemId ?? ""),
      nome: typeof f.nome === "string" ? f.nome : null,
      tamanho: typeof f.tamanho === "string" ? f.tamanho : null,
      faltam: typeof f.faltam === "number" ? f.faltam : 1,
    }));
}

/**
 * 409 `{ error: "separado_no_legado", message, separadoPor }` do complete → o
 * nome de quem separou no sistema antigo; null se é outro erro.
 *
 * Este é o desfecho do incidente de 27/08: enquanto a operadora conferia o
 * pedido aqui, alguém o separou no minhacontaberzerk e o espelho derrubou o
 * claim dela. Antes o servidor devolvia "pedido não está em separação
 * (status=awaiting_pickup)" e a tela só mostrava esse texto — que convida a
 * tentar de novo, e tentar de novo é como saem dois pacotes.
 */
function separadoNoLegado(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 409 || !e.body || typeof e.body !== "object") return null;
  const body = e.body as { error?: unknown; separadoPor?: unknown };
  if (body.error !== "separado_no_legado") return null;
  return typeof body.separadoPor === "string" && body.separadoPor.trim() ? body.separadoPor : "outra pessoa";
}

/** Progresso de conferência de um item. */
type ItemProgress = { count: number; epcs: string[] };

/**
 * Sobressalente: tag lida que NÃO cabe no pedido. `excedente` = unidade a mais
 * de um produto do pedido; `alheia` = peça de outro pedido; `desconhecida` =
 * EPC que nenhuma fonte resolveu. Enquanto houver sobressalente o pedido NÃO
 * conclui (paridade com o legado: ele garantia só o faltante; aqui garantimos
 * também que não vai peça a mais) — a operadora tira a peça da mesa e
 * reinicia a leitura (R).
 */
type ExtraTag = {
  epc: string;
  label: string;
  kind: "excedente" | "alheia" | "desconhecida";
  /** Item do pedido excedido (pinta o card de vermelho). */
  itemId?: string;
  /** Foto da peça (quando é excedente de item do pedido) — ajuda a achar na mesa. */
  imagemUrl?: string | null;
  /** Só pra `kind === "alheia"`: nome do item do pedido mais PARECIDO com a
   *  peça lida (mesmo tamanho, nome parecido — ver `itemParecidoDoPedido`),
   *  pra operadora perceber "produto errado" em vez de "bug entre pedidos". */
  parecidoNome?: string | null;
  /** De onde saiu a resolução. Não sendo a nuvem iTAG, é PROVISÓRIA — o
   *  inventário do nexus tinha tamanho trocado (14/09/2026) e o SGTIN não
   *  distingue grade; a UI manda apertar R pra consultar a iTAG de novo. */
  fonte?: EpcLookupItem["fonte"];
};

/** Entrada do console de leitura (o que o leitor viu e como resolvemos). */
type LogEntry = {
  ts: number;
  epc: string;
  desc: string;
  status: "ok" | "extra" | "unknown";
  /** Quem resolveu o EPC (iTAG/nexus/SGTIN) — sempre visível no console pra
   *  confrontar com a peça física (23/09: Hana P × Hana M só diferem no último
   *  dígito do EAN, que o SGTIN não carrega). */
  fonte?: EpcLookupItem["fonte"];
};

const LOG_MAX = 50;

type Props = {
  title: string;
  kicker: string;
  /** Texto quando a fila esvazia. */
  emptyHint: string;
  /**
   * Fila ativa. `size` é o rótulo (uma das 5 filas fixas) e `sizes` são os
   * tamanhos REAIS do bucket — é a lista que vai no lote, pra XG cobrir
   * XXG/G1/G2/G3 e nenhum pedido ficar órfão.
   */
  queue: { mode: SeparationMode; size: string; sizes: string[]; canal?: CanalSeparacao };
  /**
   * Entrou RETOMANDO uma lista de picking já impressa. Nesse caso o app NÃO
   * puxa pedido novo: a folha na mão da coleta tem exatamente estes números, e
   * completar o lote até o alvo colocaria na mesa pedido que não está nela.
   */
  retomandoLista?: boolean;
  /**
   * ENTREGA EM MÃOS (15/10): o pedido que ela acabou de pegar pelo
   * `claimOrder` na aba "Entrega em mãos". Abre direto na mesa, por cima de
   * filtro salvo, e entra no lote mesmo que o `meus-pedidos` ainda não o
   * liste. Vem sempre com `retomandoLista: true`: a mesa NÃO pode completar o
   * lote com a fila automática só porque ela veio separar um pedido avulso.
   */
  pedidoInicial?: Order;
  /**
   * Data de emissão escolhida na tela de seleção das filas: entra por cima da
   * data salva (os demais filtros salvos da fila ficam). Ignorada na entrega em mãos.
   */
  dataInicial?: DataDaSelecao | null;
  onBack: () => void;
};

export function SeparacaoRunner({
  title,
  kicker,
  emptyHint,
  queue,
  retomandoLista,
  pedidoInicial,
  dataInicial,
  onBack,
}: Props) {
  const rfid = useRfid();
  const [phase, setPhase] = useState<Phase>("loading");
  const [order, setOrder] = useState<Order | null>(null);
  // LOTE da operadora (0.9.0): ela entra na fila e leva um punhado de pedidos
  // que aparecem SÓ pra ela — a sidebar é o lote, não a fila inteira. Puxar 1
  // por vez era o que as separadoras reclamavam no cutover.
  //
  // Desde a 0.9.3 quem decide o TAMANHO é o servidor (configuração
  // `separacao_lote_tamanho`), e quando a fila esgota ele REDISTRIBUI: uma
  // estação que entra numa fila vazia recebe metade do lote de quem já estava.
  // Por isso a resposta do `claimLote` SUBSTITUI a sidebar inteira — ela pode
  // vir menor. O que ela já abriu pra conferir está protegido pelo
  // `iniciarSeparacao` (ver o efeito mais abaixo).
  const [lote, setLote] = useState<Order[]>([]);
  /** Pedidos ainda SEM DONO na fila (o "faltam X"). null = servidor não disse. */
  const [restantes, setRestantes] = useState<number | null>(null);
  const loteRef = useRef<Order[]>([]);
  /** Ids na ordem que a sidebar mostra (ordem local + filtros) — a base do
   *  "próximo". Preenchido no corpo do render, lido dentro dos callbacks. */
  const sequenciaRef = useRef<string[]>([]);
  /**
   * Ela entrou RETOMANDO uma lista de picking impressa: o lote não se completa
   * sozinho, porque a folha na mão da coleta tem exatamente aqueles números.
   * Ref, e não o prop direto, porque a trava CAI quando ela devolve a lista
   * pelo banner — sem isso a mesa ficaria presa ao `meus-pedidos` até fechar a
   * tela, sem puxar pedido novo nenhum.
   */
  const presaNaListaRef = useRef(retomandoLista === true);
  /** Consumido no primeiro `puxarLote` (ver `Props.pedidoInicial`). */
  const pedidoInicialRef = useRef<Order | null>(pedidoInicial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const completingRef = useRef(false);
  /** Uma reposição por vez — o push do WS não pode atropelar a do complete. */
  const puxandoRef = useRef(false);
  // progresso por item (ref pra ler dentro do closure de leitura; state pra render)
  const progressRef = useRef<Map<string, ItemProgress>>(new Map());
  // Sobressalentes por EPC (bloqueiam o Concluir até reiniciar a leitura).
  const extrasRef = useRef<Map<string, ExtraTag>>(new Map());
  // Console de leitura (mais novo primeiro, cap LOG_MAX).
  const logRef = useRef<LogEntry[]>([]);
  const [, forceRender] = useState(0);
  const tick = () => forceRender((n) => n + 1);
  const orderRef = useRef<Order | null>(null);
  orderRef.current = order;
  loteRef.current = lote;
  // Época da leitura: bump = reset da sessão (zera dedupe + limpa o buffer da
  // mesa, sem desarmar o leitor) — é o "Reiniciar (R)".
  const [sessionEpoch, setSessionEpoch] = useState(0);
  // Espelho síncrono pro handler de tags: uma resposta da nuvem iTAG que chega
  // depois de "Pular"/"R"/troca de pedido não pode escrever no pedido novo.
  const sessionEpochRef = useRef(0);
  // Filtros de picking (data + produtos) — por estação E por fila (mode+size),
  // sobrevivem a reload. Ver comentário em PickingFiltersModal.tsx sobre o
  // filtro fantasma que a chave global (v1) causava entre filas diferentes.
  // Entrega em mãos: começa SEM filtro (o salvo da fila esconderia o pedido
  // que ela veio separar); nada é gravado até ela aplicar um.
  const [filters, setFilters] = useState<QueueFilters>(() => {
    if (pedidoInicial) return emptyFilters();
    const salvos = semFiltroDeProduto(loadFilters(queue.mode, queue.size, queue.canal));
    const iniciais = mesclarFiltrosIniciais(salvos, dataInicial);
    // Data vinda da seleção vira o filtro salvo da fila (carimbo de hoje).
    if (iniciais !== salvos) saveFilters(queue.mode, queue.size, iniciais, queue.canal);
    return iniciais;
  });
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  // Quantidade do lote de mistos (06/11, Nicole via Roger): teto por estação;
  // null = a configuração do nexus manda. Ref pro `puxarLote` não mudar de
  // identidade (o efeito de entrada na fila re-puxaria o lote).
  const [quantidadeMistos, setQuantidadeMistosState] = useState<number | null>(() => carregarQuantidadeMistos());
  const quantidadeMistosRef = useRef(quantidadeMistos);
  quantidadeMistosRef.current = quantidadeMistos;
  // Com Filtro Mistos marcado o nexus ignora `quantidade` e o teto (puxa tudo
  // que casa): o seletor vira "Sem limite" e o claim não manda `quantidade`.
  // Olha o filtro LOCAL, o mesmo que vai no body. O valor salvo não é apagado.
  const semLimiteMistos = queue.mode === "total" && (filters.mistosProdutos?.length ?? 0) > 0;
  const semLimiteMistosRef = useRef(semLimiteMistos);
  semLimiteMistosRef.current = semLimiteMistos;
  const setQuantidadeMistos = useCallback((n: number | null) => {
    quantidadeMistosRef.current = n;
    setQuantidadeMistosState(n);
    salvarQuantidadeMistos(n);
  }, []);
  // Exclusão GLOBAL ("falta no galpão"): mora no nexus, vale pra todas as
  // estações. `null` = nexus antigo (sem a rota) → tela igual à de antes.
  // `filters` (e o que vai pro localStorage) continua sendo só o LOCAL;
  // `filtrosEfetivos` = local ∪ global é o que recorta e consulta.
  const [exclusoesGlobais, setExclusoesGlobais] = useState<ExclusoesGlobais | null>(null);
  const termosDoGalpao = useMemo(() => termosGlobais(exclusoesGlobais), [exclusoesGlobais]);
  /** Lista completa do galpão (com tamanho e nível): é ela que marca a peça em falta na mesa. */
  const termosFalta = useMemo(() => exclusoesGlobais?.termos ?? null, [exclusoesGlobais]);
  /** Enquanto esta estação grava na lista (ou logo depois), o aviso de "outra estação marcou" fica quieto. */
  const salvandoGlobalRef = useRef(0);
  const marcarEscritaPropria = useCallback((salvando: boolean) => {
    salvandoGlobalRef.current = salvando ? Number.MAX_SAFE_INTEGER : Date.now() + 4000;
  }, []);
  const suportaMistos = useMemo(() => nexusSuportaMistos(lote), [lote]);
  const suportaMistosRef = useRef(suportaMistos);
  suportaMistosRef.current = suportaMistos;
  /**
   * O que vai pro nexus e pros modais: o LOCAL, inteiro — `mistosProdutos`
   * sempre vai (nexus antigo descarta sem efeito; nexus novo precisa dele JÁ
   * no primeiro claim, quando o lote ainda está vazio e o gate abaixo nem
   * tem como saber se há suporte).
   */
  const filtrosLocais = filters;
  const locaisRef = useRef(filtrosLocais);
  locaisRef.current = filtrosLocais;
  /** O que recorta em memória: local (com o Filtro Mistos gateado pelo suporte) ∪ galpão. */
  const filtrosEfetivos = useMemo(
    () => comGlobais(comGateMistos(filters, suportaMistos), termosDoGalpao),
    [filters, suportaMistos, termosDoGalpao],
  );
  const efetivosRef = useRef(filtrosEfetivos);
  efetivosRef.current = filtrosEfetivos;
  const globaisRef = useRef<ExclusoesGlobais | null>(null);
  globaisRef.current = exclusoesGlobais;
  /**
   * Pedidos PULADOS: a peça ainda não chegou da dobra, então o pedido vai pro
   * FIM da ordem local e ela segue. Continua reservado pra ela (nenhuma
   * chamada ao servidor) — pular é decisão de ordem, não de posse.
   */
  const [pulados, setPulados] = useState<Set<string>>(() => new Set<string>());
  const puladosRef = useRef(pulados);
  puladosRef.current = pulados;
  /**
   * Trava `separacao_liberacao_supervisor_ativa` do nexus, lida do `/me` ao
   * entrar na fila. `true` (exigir PIN) é o padrão e o que vale enquanto a
   * resposta não chega, com nexus antigo ou se o `/me` falhar: afrouxar uma
   * trava por causa de rede seria o erro caro.
   */
  const [exigirSupervisor, setExigirSupervisor] = useState(true);
  const exigirSupervisorRef = useRef(true);
  exigirSupervisorRef.current = exigirSupervisor;
  // Aviso não-bloqueante (claim por clique falhou, degradação de endpoint…).
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 8000);
  }, []);
  /**
   * Aviso antecipado de AWB já coletado (NEXUS_EXPEDICAO.md §8) — o `complete`
   * pode devolvê-lo mesmo com a conclusão dando certo. NÃO some sozinho (nem
   * com timeout, nem ao pular pro pedido seguinte): fica até a operadora
   * dispensar (Esc ou clique), pra não passar batido enquanto ela já está
   * conferindo o próximo card.
   */
  const [avisoAwb, setAvisoAwb] = useState<AwbJaColetadoAviso | null>(null);

  /**
   * Termo da busca da sidebar. Mora aqui (e não na sidebar) pra o "próximo" depois de
   * concluir/pular/soltar enxergá-lo: com busca ativa o próximo é o que casa (10/12).
   */
  const [busca, setBuscaState] = useState("");
  const buscaRef = useRef("");
  /** Chip de lista da sidebar (estado aqui pro próximo pela busca ficar dentro da lista). */
  const [listaSel, setListaSelState] = useState<string | null>(null);
  const listaSelRef = useRef<string | null>(null);
  const setListaSel = useCallback((v: string | null) => {
    listaSelRef.current = v;
    setListaSelState(v);
  }, []);
  /**
   * Candidatos do próximo PELA BUSCA: na ordem da mesa, só o que passa nos filtros efetivos
   * e, com chip de lista ativo, só daquela lista. (O clique manual num card segue livre.)
   */
  const candidatosDaBusca = useCallback(
    (pedidos: Order[], pulados: Set<string>, filtros: QueueFilters): Order[] => {
      const porProduto = !!filtros.mistosProdutos?.length && pedidos.some((o) => o.separationMode === "total");
      const chip = listaSelRef.current;
      const chipValido = chip !== null && pedidos.some((o) => chaveDaLista(o) === chip);
      return ordenarLote(pedidos, pulados, queue.size, porProduto).filter(
        (o) => passaNosFiltros(o, filtros, queue.size) && (!chipValido || chaveDaLista(o) === chip),
      );
    },
    [queue.size],
  );
  const setBusca = useCallback((v: string) => {
    buscaRef.current = v;
    setBuscaState(v);
  }, []);

  /** O pedido da mesa saiu da resposta do servidor (redistribuído/devolvido): aviso fixo até ela escolher outro. */
  const [pedidoSaiu, setPedidoSaiuState] = useState(false);
  const pedidoSaiuRef = useRef(false);
  const setPedidoSaiu = useCallback((v: boolean) => {
    pedidoSaiuRef.current = v;
    setPedidoSaiuState(v);
  }, []);
  /** Sequência dos `puxarLote`: só a resposta do mais recente é aplicada (evita resposta velha de fundo zerar a mesa). */
  const seqPuxarRef = useRef(0);
  /** Quando chegou o último lote COMPLETO (0 = nunca): passado o intervalo, o próximo refresh pede tudo de novo. */
  const ultimoLoteCompletoRef = useRef(0);
  /** A devolução da data escolhida na seleção das filas já rodou nesta mesa. */
  const entradaAjustadaRef = useRef(false);
  const trocarFiltroDevolvendoRef = useRef<() => void>(() => {});
  const consumirPendenteRef = useRef<() => void>(() => {});
  // O aviso some assim que há pedido na mesa de novo (clique num card, etc.).
  useEffect(() => {
    if (order) setPedidoSaiu(false);
  }, [order, setPedidoSaiu]);

  const resetLeitura = useCallback(() => {
    progressRef.current = new Map();
    extrasRef.current = new Map();
    logRef.current = [];
    setServerFaltantes(null);
  }, []);

  /**
   * Ids na ordem de tentativa a PARTIR do pedido que acabou de sair da mesa:
   * primeiro os que vinham depois dele, depois (dando a volta) os anteriores.
   * É o que faz "concluí o 3º" abrir o 4º, e não o 1º de novo.
   */
  /** Pedidos que já receberam o `POST /separacao/:id/iniciar` nesta sessão —
   *  podado a cada `puxarLote` pro Set não virar o histórico do turno. */
  const iniciadosRef = useRef<Set<string>>(new Set());

  /** Pedidos que ela pulou de propósito ao clicar num mais abaixo (ver `lib/proximoDaMesa`). */
  const deixadosRef = useRef<Set<string>>(new Set());

  const candidatosDepoisDe = useCallback((id: string): string[] => {
    const seq = sequenciaRef.current;
    const i = seq.indexOf(id);
    if (i < 0) return seq;
    return [...seq.slice(i + 1), ...seq.slice(0, i)];
  }, []);

  /**
   * (Re)carrega o lote e coloca um pedido na mesa. É o MESMO caminho pra
   * entrar na fila e pra repor depois de concluir/devolver: o endpoint é
   * idempotente (devolve tudo o que já é dela e completa até o alvo do
   * servidor), então chamar de novo nunca duplica nem perde pedido.
   *
   * `preservarAtual` mantém na mesa o pedido que a operadora está conferindo
   * (troca de filtro/data no meio do pedido não pode zerar a leitura dela).
   *
   * `depoisDe` é o pedido que ACABOU de sair (concluído/devolvido): a mesa
   * segue SEQUENCIAL a partir dele, e só volta pro começo quando não sobrou
   * nenhum dos que vinham depois — que é exatamente o caso "a lista acabou, o
   * servidor repôs, continue do primeiro NOVO". Sem isso a mesa voltava pro
   * primeiro card a cada conclusão, e as separadoras reconferiam o que já
   * tinham feito (relato do 1º dia na 0.9.4).
   */
  /**
   * `loteVisivel` + pedidos com peça em falta no galpão no fim (o da mesa e os
   * já iniciados não saem do lugar): a ordem em que a mesa ESCOLHE o próximo.
   */
  const ordemDaMesa = useCallback(
    (pedidos: Order[], pulados: Set<string>, filtros: QueueFilters): Order[] => {
      const protegidos = new Set<string>(iniciadosRef.current);
      if (orderRef.current) protegidos.add(orderRef.current.id);
      for (const o of pedidos) if (o.iniciadoEm) protegidos.add(o.id);
      return faltaParaOFim(loteVisivel(pedidos, pulados, filtros, queue.size), globaisRef.current?.termos, protegidos);
    },
    [queue.size],
  );
  const puxarLote = useCallback(
    async (opts?: { preservarAtual?: boolean; depoisDe?: string; novaLista?: boolean; reserva?: boolean; porFiltro?: boolean; forcar?: boolean }): Promise<Order[] | undefined> => {
      // Reposição em background (push do WS, troca de filtro) cede a vez: o
      // caminho do complete já vai repor, e duas chamadas em voo trocariam o
      // pedido da mesa no meio da conferência.
      // Enquanto o Picking Geral carimba+imprime, NENHUM claimLote de fundo:
      // um lote() com recorte no meio soltava pedidos que a folha já tem e
      // eles ficavam fora do snapshot — irrecuperáveis (achado da revisão 04/09).
      // `reserva`: o "Imprimir e reservar" já segurou `imprimindoRef` de propósito e é ele quem puxa.
      // `forcar`: a troca de filtro que acabou de devolver segura `puxandoRef` ela mesma.
      if (opts?.preservarAtual && ((puxandoRef.current && !opts.forcar) || completingRef.current || (imprimindoRef.current && !opts.reserva))) return;
      const atual = opts?.preservarAtual ? orderRef.current : null;
      const seq = ++seqPuxarRef.current;
      // Refresh de FUNDO com a mesa vazia porque o pedido saiu: só atualiza o
      // lote — não passa por "loading" nem escolhe pedido (o aviso fica até ela clicar).
      const fundo = !!opts?.preservarAtual && !opts.porFiltro && !opts.novaLista && !opts.reserva && !opts.depoisDe;
      const mesaVaziaPorSaida = fundo && !atual && pedidoSaiuRef.current;
      if (!atual && !mesaVaziaPorSaida) {
        setPhase("loading");
        resetLeitura();
      }
      setError(null);
      puxandoRef.current = true;
      try {
        // LISTA IMPRESSA na mesa: não puxa pedido novo, só recarrega o que já é
        // dela. A folha que a coleta está usando lista exatamente estes
        // números; completar o lote até o alvo colocaria peça na mesa sem
        // ninguém ter ido buscar. Volta ao normal sozinho quando o último
        // pedido da lista sair (concluído ou devolvido).
        // Exceção (15/10, pipeline de listas nos mistos): `novaLista` é a ÚNICA
        // porta pra pedido novo com lista na mesa — o botão "Tirar nova lista".
        // O servidor completa só a lista em montagem e devolve os ids dela em
        // `novos`; a lista impressa continua presa, igual.
        const presaEmLista = presaNaListaRef.current || loteRef.current.some((o) => !!o.listaEm);
        // Lote em memória que a resposta parcial do nexus pode mesclar. O Runner
        // é remontado por fila (`key` em Separacao.tsx), então nunca é de outra fila.
        const loteAntes = loteRef.current;
        const chamarClaim = (comConhecidos: boolean) =>
          claimLote({
            mode: queue.mode,
            sizes: queue.sizes,
            filters: locaisRef.current,
            canal: queue.canal,
            ...(opts?.novaLista ? { novaLista: true } : {}),
            // Teto do lote só nos mistos; nos puros nunca vai.
            ...(queue.mode === "total" && !semLimiteMistosRef.current && quantidadeMistosRef.current !== null
              ? { quantidade: quantidadeMistosRef.current }
              : {}),
            ...(comConhecidos ? { conhecidos: conhecidosDoLote(loteAntes) } : {}),
          });
        // Parcial só com lote em memória e dentro da janela desde o último lote completo.
        const pedirParcial = loteAntes.length > 0 && podeSerParcial(Date.now(), ultimoLoteCompletoRef.current);
        let resposta: Awaited<ReturnType<typeof claimLote>>;
        if (presaEmLista && !opts?.novaLista) {
          resposta = { ...(await getMeusPedidos()), fila: undefined, novos: undefined };
        } else {
          resposta = await chamarClaim(pedirParcial);
          // Resposta parcial que não fecha com o lote em memória: refaz completa, uma vez.
          const mesclada = mesclarLote(loteAntes, resposta);
          if (mesclada === null) {
            resposta = await chamarClaim(false);
            ultimoLoteCompletoRef.current = Date.now();
          } else {
            if (resposta.parcial !== true) ultimoLoteCompletoRef.current = Date.now();
            resposta = { ...resposta, orders: mesclada };
          }
        }
        // Resposta velha (outro `puxarLote` começou depois) ou de fundo que
        // chegou com o complete em andamento: descarta, não mexe na mesa.
        if (!opts?.novaLista && (seq !== seqPuxarRef.current || (fundo && completingRef.current))) return undefined;
        const { fila, novos } = resposta;
        let orders = resposta.orders;
        // Pedido pego pelo clique (entrega em mãos): garante que está no lote
        // — o `claim-order` já o reservou pra ela, mesmo que a listagem ainda
        // não o traga — e abre ele na mesa, não o primeiro card.
        const inicial = pedidoInicialRef.current;
        pedidoInicialRef.current = null;
        if (inicial && !orders.some((o) => o.id === inicial.id)) orders = [inicial, ...orders];
        // Nexus com `/lote` mas SEM `novaLista` (responde sem `novos`): ele
        // ignorou o campo e completou o lote contando a lista impressa — pode
        // ter posto pedido NOVO sem folha na mesa, que é o que `presaEmLista`
        // existe pra impedir. Devolve o que entrou agora e não aplica nada.
        if (opts?.novaLista && novos === undefined) {
          const antes = new Set(loteRef.current.map((o) => o.id));
          const entraram = orders.filter((o) => !antes.has(o.id) && !o.listaEm).map((o) => o.id);
          if (entraram.length > 0) await devolverLote(entraram).catch(() => undefined);
          throw new Error(NEXUS_SEM_NOVA_LISTA);
        }
        // Entrou pelo tile (sem "Retomar") com lista de ontem/hoje na mesa: a
        // partir daqui é `meus-pedidos`, sem completar o lote com a fila.
        if (orders.some((o) => !!o.listaEm)) presaNaListaRef.current = true;
        // Ordem de tentativa capturada ANTES de o lote ser substituído — a
        // sequência nova já não sabe onde o pedido concluído estava.
        setLote(orders);
        loteRef.current = orders;
        // Pulado que saiu do lote (concluído por ela, devolvido, redistribuído)
        // não pode continuar marcado: se o pedido voltar, volta do zero.
        const idsAgora = new Set(orders.map((o) => o.id));
        // A marca de "já avisei o servidor que abri este pedido" só interessa
        // enquanto o pedido é dela. Sem podar, o Set acumulava um id por
        // pedido separado — o turno inteiro de conclusões nunca saía da
        // memória, e a informação já não servia pra nada.
        for (const id of iniciadosRef.current) if (!idsAgora.has(id)) iniciadosRef.current.delete(id);
        setPulados((atuais) => {
          const restantes = new Set([...atuais].filter((id) => idsAgora.has(id)));
          return restantes.size === atuais.size ? atuais : restantes;
        });
        setRestantes(fila?.restantes ?? null);
        // O "próximo" percorre a lista VISÍVEL (ordem local + filtros), nunca a
        // resposta crua: o que está oculto pelo filtro não pode cair na mesa.
        // O gate do Filtro Mistos se decide pelo lote que ACABOU de chegar (no
        // primeiro claim o lote anterior era vazio e a ref ainda estava sem ele).
        const filtrosAgora = comGlobais(
          comGateMistos(locaisRef.current, nexusSuportaMistos(orders)),
          termosGlobais(globaisRef.current),
        );
        efetivosRef.current = filtrosAgora;
        const visiveisAgora = ordemDaMesa(orders, puladosRef.current, filtrosAgora);
        // PEDIDO FIXO (10/11): refresh nunca troca o pedido da mesa. Se ele
        // ainda vem na resposta, fica (filtro e leitura não importam); só a
        // troca de filtro pela própria operadora (`porFiltro`) cede o pedido
        // escondido que ainda não tem leitura. Se ele não vem mais
        // (redistribuído/devolvido/expirado), a mesa fica sem pedido e avisa —
        // não escolhe outro sozinha.
        const temLeitura = Array.from(progressRef.current.values()).some((pr) => pr.count > 0);
        const decisao = proximoPedidoAposRefresh({
          atual,
          orders,
          acaoExplicita: opts?.porFiltro,
          foraDoFiltroSemLeitura: !!atual && !temLeitura && !passaNosFiltros(atual, filtrosAgora, queue.size),
        });
        if (mesaVaziaPorSaida && !inicial) {
          setPhase(visiveisAgora.length > 0 ? "separating" : "empty");
          return undefined;
        }
        if (decisao.tipo === "saiu") {
          resetLeitura();
          orderRef.current = null;
          setOrder(null);
          setPedidoSaiu(true);
          setPhase(visiveisAgora.length > 0 ? "separating" : "empty");
          return opts?.novaLista
            ? orders.filter((o) => new Set(novos ?? []).has(o.id) && !o.listaEm && !o.entregaEmMaos)
            : undefined;
        }
        // BUSCA ativa (10/12): depois de concluir/soltar, o próximo é o que casa
        // com a busca (lote inteiro, como a lista); acabou = limpa e segue a regra de sempre.
        const daBusca = opts?.depoisDe
          ? proximoPelaBusca({
              termo: normalizarTermo(buscaRef.current),
              lote: candidatosDaBusca(orders, puladosRef.current, filtrosAgora),
              saiu: opts.depoisDe,
              deixados: deixadosRef.current,
            })
          : null;
        if (daBusca?.esgotou) {
          showNotice(avisoBuscaEsgotada(buscaRef.current));
          setBusca("");
        }
        const depoisDoQueSaiu = opts?.depoisDe
          ? proximoDepoisDe(deixadosRef.current, opts.depoisDe, visiveisAgora)
          : null;
        const proximo =
          (inicial ? orders.find((o) => o.id === inicial.id) : undefined) ??
          (decisao.tipo === "manter" ? decisao.pedido : undefined) ??
          daBusca?.pedido ??
          // Segue em frente a partir do que saiu, pela lista NOVA: pedido que
          // chegou agora (mais antigo, vindo de outra mesa) entra na vez.
          depoisDoQueSaiu?.pedido ??
          visiveisAgora[0] ??
          null;
        // Deu a volta (só sobravam os que ela tinha pulado): a marca recomeça.
        if (depoisDoQueSaiu?.voltou && !daBusca?.pedido) deixadosRef.current = new Set();
        if (proximo?.id !== atual?.id) resetLeitura();
        setOrder(proximo);
        setPhase(proximo ? "separating" : "empty");
        // A lista em montagem, na ordem do lote. Nexus antigo: sem `novos` =
        // nada novo (o alvo já estava cheio) — quem chamou avisa.
        if (opts?.novaLista) {
          const idsNovos = new Set(novos ?? []);
          // Entrega em mãos não tem folha: ela separa pessoalmente, fora da lista.
          return orders.filter((o) => idsNovos.has(o.id) && !o.listaEm && !o.entregaEmMaos);
        }
        return undefined;
      } catch (e) {
        // "Tirar nova lista" trata o próprio erro (409 do limite tem mensagem própria).
        if (opts?.novaLista) {
          if (!atual) setPhase("empty"); // sem pedido na mesa a fase tinha ido pra "loading"
          throw e;
        }
        const msg = e instanceof Error ? e.message : String(e);
        // Com pedido na mesa a falha é só aviso: o lote dela continua válido.
        if (atual) {
          showNotice(`Não deu pra atualizar o lote: ${msg}`);
          return;
        }
        setError(msg);
        setPhase("error");
        return undefined;
      } finally {
        if (seq === seqPuxarRef.current) {
          puxandoRef.current = false;
          // Troca de filtro que esperou a mesa liberar.
          setTimeout(() => consumirPendenteRef.current(), 0);
        }
      }
    },
    [queue.mode, queue.sizes, resetLeitura, showNotice, setPedidoSaiu, setBusca, candidatosDaBusca],
  );


  // Entrar na fila = puxar o lote.
  useEffect(() => {
    // Data escolhida na seleção das filas: a posse que ela já tinha de outro
    // dia volta pra fila e o lote é puxado de novo com a data (uma vez só).
    const aplicarDataDaEntrada = !!dataInicial && !pedidoInicial && !entradaAjustadaRef.current;
    const primeiraPuxada = puxarLote();
    void primeiraPuxada.then(() => {
      if (!aplicarDataDaEntrada || entradaAjustadaRef.current) return;
      entradaAjustadaRef.current = true;
      trocarFiltroDevolvendoRef.current();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puxarLote]);

  // A trava da liberação por supervisor vem do `/me` ao entrar na fila. Falhou
  // (rede, nexus antigo sem o campo)? Fica no padrão: EXIGIR.
  useEffect(() => {
    let alive = true;
    getMe()
      .then((me) => {
        if (alive) setExigirSupervisor(me.liberacaoSupervisorAtiva ?? true);
        if (alive) setPodeFiltrar(podeFiltrarGalpao(me.permissions));
      })
      .catch(() => {
        /* padrão seguro já está no state */
      });
    return () => {
      alive = false;
    };
  }, []);

  // UMA conexão WS pra dois eventos (cada `subscribeEvento` abre um socket):
  // - `queue.changed` (pedido novo do tiny-sync, pedido devolvido por outra
  //   estação) completa o lote sem a operadora fazer nada — é o que tira o
  //   "Procurar de novo" do caminho quando a fila estava vazia. Debounce
  //   porque o evento vem em rajada num sync; `preservarAtual` garante que o
  //   pedido em conferência não sai da mesa.
  // - `exclusoes-globais.changed`: outra estação (ou o Nexus web) mudou a
  //   exclusão do galpão → refaz o GET; se mudou de verdade, avisa e reaplica
  //   o lote (o servidor já devolveu pra fila o que saiu do recorte).
  // O GET do mount não avisa; e o "open" do WS só conta depois dele resolver,
  // senão a tela entrava na fila dizendo "Exclusão do galpão atualizada".
  useEffect(() => {
    let vivo = true;
    let carregado = false;
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const carregar = (aviso: boolean) => {
      const minha = ++seq;
      return getExclusoesGlobais()
        .then((g) => {
          // Resposta mais velha chegando depois da mais nova: descarta.
          if (!vivo || minha !== seq) return;
          const mudou = carregado && (globaisRef.current?.atualizadoEm ?? null) !== (g?.atualizadoEm ?? null);
          const antes = carregado ? (globaisRef.current?.termos ?? null) : null;
          carregado = true;
          globaisRef.current = g;
          setExclusoesGlobais(g);
          if (aviso && mudou) {
            // Termo novo/que saiu: diz qual e quantos pedidos dela têm a peça. Escrita desta
            // estação (modal, botão "Faltou") não avisa a própria operadora.
            const propria = Date.now() < salvandoGlobalRef.current;
            const frase = !propria && antes && g ? avisoDeMudancaNoGalpao(antes, g.termos, loteRef.current) : null;
            if (!propria) showNotice(frase ?? "Exclusão do galpão atualizada.");
            efetivosRef.current = comGlobais(locaisRef.current, termosGlobais(g));
            void puxarLote({ preservarAtual: true });
          }
        })
        .catch((e) => {
          // Falhou no mount (cold start, timeout)? Marca como carregado mesmo
          // assim — senão o evento WS e o "open" ficavam ignorados a sessão inteira.
          carregado = true;
          console.warn("exclusões globais:", e);
        });
    };
    void carregar(false);
    const unsubscribe = subscribeEventos(["queue.changed", "exclusoes-globais.changed"], (tipo) => {
      if (tipo === "queue.changed" || tipo === "open") {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void puxarLote({ preservarAtual: true }), 3000);
      }
      if ((tipo === "exclusoes-globais.changed" || tipo === "open") && carregado) void carregar(true);
    });
    return () => {
      vivo = false;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [puxarLote, showNotice]);

  /**
   * Avisa o servidor que a conferência deste pedido COMEÇOU
   * (`orders.iniciado_em`). É o que impede a redistribuição de tirar da mesa
   * dela um pedido cujas peças já estão na bancada: o `POST /separacao/lote`
   * de outra estação só pode levar pedido SEM `iniciado_em`.
   *
   * Chamado na PRIMEIRA LEITURA VÁLIDA do pedido, nunca ao abrir o card
   * (28/08). Marcar na abertura prendia com ela qualquer pedido em que ela só
   * passou o olho: o mesmo `iniciado_em` também é o que faz o servidor MANTER
   * o pedido no lote quando ela troca o filtro/a data (`lote()` só devolve à
   * fila o que está fora do recorte E não foi iniciado nem teve lista
   * impressa). Resultado em campo: a mesa acumulava pedidos de outro dia/
   * produto que ela nunca tinha conferido e que ninguém mais podia pegar.
   *
   * Uma vez por pedido (o `Set` evita repetir), best-effort — falha de rede
   * não trava a conferência, e o id sai do `Set` pra tentativa acontecer de
   * novo na leitura seguinte ou quando a janela voltar ao foco.
   */
  const marcarIniciado = useCallback((orderId: string) => {
    if (iniciadosRef.current.has(orderId)) return;
    iniciadosRef.current.add(orderId);
    void iniciarSeparacao(orderId).catch(() => {
      iniciadosRef.current.delete(orderId);
    });
  }, []);

  /** O pedido já tem ao menos uma peça lida nesta sessão de conferência. */
  const temLeituraDe = useCallback(
    (ord: Order) => ord.items.some((it) => (progressRef.current.get(it.id)?.count ?? 0) > 0),
    [],
  );

  // Retentativa no foco: se a marca não subiu (rede caiu), o pedido que ela
  // ESTÁ conferindo fica exposto à redistribuição até a próxima chance. Só
  // vale pra pedido com leitura — sem leitura não há nada a proteger.
  useEffect(() => {
    const aoFocar = () => {
      const ord = orderRef.current;
      if (ord && temLeituraDe(ord)) marcarIniciado(ord.id);
    };
    window.addEventListener("focus", aoFocar);
    return () => window.removeEventListener("focus", aoFocar);
  }, [marcarIniciado, temLeituraDe]);

  const allDone = useCallback((ord: Order): boolean => {
    const prog = progressRef.current;
    return ord.items.every((it) => (prog.get(it.id)?.count ?? 0) >= it.quantidade);
  }, []);

  const collectedTags = useCallback((): string[] => {
    const tags: string[] = [];
    for (const p of progressRef.current.values()) tags.push(...p.epcs);
    return tags;
  }, []);

  /** Resolução que o app fez de cada EPC lido (cache — sem ida à rede na
   *  prática), pro nexus usar de fallback quando o EPC não está na réplica. */
  const resolveEpcs = rfid.resolveEpcs;
  const leiturasPayload = useCallback(
    async (tags: string[]): Promise<LeituraResolvida[]> => {
      try {
        const map = await resolveEpcs(tags);
        return tags.flatMap((t) => {
          const epc = t.toUpperCase();
          const l = map.get(epc);
          return l ? [leituraDe(epc, l)] : [];
        });
      } catch {
        return [];
      }
    },
    [resolveEpcs],
  );

  /**
   * Entrega em mãos: o complete já encerrou o pedido (`shipped`) — não passa
   * pela embalagem, não tem etiqueta J&T. Diz isso pra ela não procurar o
   * pacote na expedição. Nos DOIS caminhos de complete (normal e com PIN).
   */
  const avisarEntregaEmMaos = useCallback(
    (ord: Order, res: Order | null | undefined) => {
      if (!(ord.entregaEmMaos || res?.entregaEmMaos)) return;
      showNotice(`Pedido #${ord.numero ?? ord.tinyOrderId ?? ""} concluído como entrega em mãos. Ele não vai pra expedição: entregue as peças direto.`);
    },
    [showNotice],
  );

  const finish = useCallback(async () => {
    const ord = orderRef.current;
    // Sobressalente na mesa TRAVA o complete — senão iria peça a mais.
    if (!ord || completingRef.current || extrasRef.current.size > 0) return; // ref: duplo clique antes do re-render
    setCompleting(true);
    completingRef.current = true;
    try {
      const tags = collectedTags();
      const res = await completeSeparacao(ord.id, tags, undefined, await leiturasPayload(tags));
      // Best-effort, não bloqueia: mesmo pedido concluído normalmente, o
      // servidor pode ter achado que este AWB (reaproveitado de uma separação
      // anterior devolvida) já foi coletado pela J&T — avisa ANTES da mesa de
      // embalagem, sem segurar a conclusão nem sumir sozinho (ver `avisoAwb`).
      const aviso = avisoAwbColetado(res);
      if (aviso) setAvisoAwb(aviso);
      avisarEntregaEmMaos(ord, res);
      // Reposição: o lote volta a ter 10 (ou o que a fila ainda tiver) e a mesa
      // abre o pedido SEGUINTE a este, não o primeiro card.
      await puxarLote({ depoisDe: ord.id });
    } catch (e) {
      // 422 `liberacao_necessaria`: a contagem local fechou mas o servidor NÃO
      // reconheceu todas as peças (EPC fora do inventário do nexus, surpresa
      // sem mapping…). Contrato da liberação: abre o modal do supervisor com
      // os faltantes DO SERVIDOR e diz QUAL peça — antes virava "HTTP 422" mudo
      // e o pedido não saía de jeito nenhum (go-live XG, 21/08).
      const srv = liberacaoNecessaria(e);
      if (srv) {
        setServerFaltantes(srv.length > 0 ? srv : null);
        setSupervisorOpen(true);
        const quais = srv
          .map((f) => `${f.nome ?? "item"}${f.tamanho ? ` ${f.tamanho}` : ""} (faltam ${f.faltam})`)
          .slice(0, 4)
          .join(", ");
        showNotice(
          srv.length > 0
            ? `O servidor não reconheceu a leitura de: ${quais}. Confira a peça na mesa (releia com R) ou libere com supervisor.`
            : "O servidor exige liberação de supervisor pra concluir este pedido.",
        );
        return;
      }
      // 409 `separado_no_legado`: o pedido JÁ SAIU pelo sistema antigo. Não há
      // o que tentar de novo — o que existe pra fazer é tirar as peças da mesa
      // e seguir. Por isso a mesa AVANÇA (o pedido some do lote dela) em vez de
      // ficar mostrando um erro sobre um card que não é mais dela.
      const quemSeparouLa = separadoNoLegado(e);
      if (quemSeparouLa) {
        showNotice(
          `Este pedido já foi separado no sistema antigo por ${quemSeparouLa}. Tire as peças da mesa e devolva pra arara.`,
        );
        await puxarLote({ depoisDe: ord.id });
        return;
      }
      // Banner (não setError): a fase segue "separating" e o setError só
      // renderiza na fase de erro — sem isso a falha do complete ficava muda.
      // Recusa de negócio do nexus (`{ error, message }` — ex.: JT_TRACKING_REQUIRED:
      // pedido J&T cuja etiqueta ainda não chegou) já vem com mensagem pro
      // operador; "tenta de novo" só confunde nesses casos.
      const negocio = e instanceof ApiError && !!e.body && typeof e.body === "object" && "error" in e.body;
      const msg = e instanceof Error ? e.message : String(e);
      // Tag presa a outro pedido (peça voltou pra arara com a tag "vinculada"):
      // o supervisor pode realocar a tag pelo PIN (nexus #213) — abre o PIN
      // direto em vez de deixar a operadora descobrir o K.
      if (negocio && (e.body as { error?: unknown }).error === "tag_duplicada") {
        setServerFaltantes(null);
        setSupervisorOpen(true);
        showNotice(`Não dá pra concluir: ${msg} Um supervisor pode liberar com o PIN.`);
        return;
      }
      showNotice(negocio ? `Não dá pra concluir: ${msg}` : `Falha ao concluir: ${msg} — tenta de novo ou chama o suporte.`);
    } finally {
      completingRef.current = false;
      setTimeout(() => consumirPendenteRef.current(), 0);
      setCompleting(false);
    }
  }, [completing, collectedTags, puxarLote, showNotice, leiturasPayload, avisarEntregaEmMaos]);

  /**
   * Reinicia a conferência do pedido atual: a operadora tirou a peça errada da
   * mesa e relê tudo do zero (as peças certas continuam lá e voltam no próximo
   * inventário). Zera progresso/sobressalentes/console e reseta a sessão de
   * leitura — limpa o buffer físico da mesa sem desarmar o leitor.
   */
  const restartLeitura = useCallback(() => {
    if (completing) return;
    resetLeitura();
    sessionEpochRef.current += 1;
    setSessionEpoch(sessionEpochRef.current);
    tick();
  }, [completing, resetLeitura]);

  /**
   * Troca o pedido da mesa por outro DO PRÓPRIO LOTE (clique no card). Sem
   * release nem claim: os dez já estão reservados pra ela — decidir a ordem de
   * atacar é escolha local, não ida ao servidor.
   */
  const selecionarPedido = useCallback(
    (alvo: Order) => {
      if (completing || orderRef.current?.id === alvo.id) return;
      // O que estava acima do pedido que ela escolheu fica pra depois.
      deixadosRef.current = deixadosAoClicar(sequenciaRef.current, alvo.id);
      resetLeitura();
      setOrder(alvo);
      setPhase("separating");
    },
    [completing, resetLeitura],
  );

  // === Devolver lista impressa com a chave do supervisor ===
  const [devolverListaOpen, setDevolverListaOpen] = useState(false);
  /** Qual lista o diálogo devolve: a chave de UMA lista ou `TODAS_AS_LISTAS`. */
  const [devolverEscolha, setDevolverEscolha] = useState<string>(TODAS_AS_LISTAS);
  /**
   * Abre o diálogo já apontando pra lista do pedido que está na mesa quando
   * há duas em aberto (11/11: acabou a peça da Lista 1, devolver levava a 2
   * junto). Com uma lista só, é o lote inteiro como sempre.
   */
  const abrirDevolverLista = useCallback(() => {
    const listas = listasDoLote(loteRef.current);
    const daMesa = chaveDaLista(loteRef.current.find((o) => o.id === orderRef.current?.id) ?? orderRef.current);
    setDevolverEscolha(
      listas.length < 2 ? TODAS_AS_LISTAS : (listas.find((l) => l.chave === daMesa)?.chave ?? listas[0].chave),
    );
    setDevolverListaOpen(true);
  }, []);

  /** Devolve SÓ o pedido da mesa e repõe o lote (o resto continua dela). */
  const devolverAtual = useCallback(async () => {
    const ord = orderRef.current;
    if (!ord || completing) return;
    const naLista = ord.listaEm || loteRef.current.find((o) => o.id === ord.id)?.listaEm;
    if (naLista) {
      // Lista impressa fica com quem imprimiu até o fim do dia; devolver
      // antes é com a chave do supervisor (08/09: lista de mistos de 100
      // impressa sem filtro, 50 feitos, e "Devolver" só mostrava um aviso que
      // ninguém via). O modal devolve a LISTA que sobrou (com duas em aberto,
      // ela escolhe qual), não só este.
      abrirDevolverLista();
      return;
    }
    setPhase("loading");
    orderRef.current = null;
    setOrder(null);
    await releaseSeparacao(ord.id).catch((e: unknown) => {
      // 409 `lista_impressa` (nexus #219) e afins: diz por quê em vez de fingir.
      const msg = e instanceof ApiError && e.body && typeof e.body === "object" && "message" in e.body
        ? String((e.body as { message?: unknown }).message ?? "")
        : "";
      if (msg) showNotice(`Não devolvido: ${msg}`);
    });
    await puxarLote({ depoisDe: ord.id });
  }, [completing, puxarLote, showNotice, abrirDevolverLista]);

  // === Soltar UM pedido da lista impressa (falta peça), sem PIN ===
  const [soltarOpen, setSoltarOpen] = useState(false);
  const soltarAtual = useCallback(
    async (body: ReleaseBody) => {
      const ord = orderRef.current;
      if (!ord) return;
      let r: ReleaseResponse;
      try {
        r = await releaseSeparacao(ord.id, body);
      } catch (e) {
        if (ehListaImpressaSemSuporte(e)) {
          // Nexus sem suporte: volta ao caminho do supervisor.
          setSoltarOpen(false);
          showNotice(MSG_SERVIDOR_EXIGE_SUPERVISOR);
          abrirDevolverLista();
          return;
        }
        throw e;
      }
      setSoltarOpen(false);
      const resto = loteRef.current.filter((o) => o.id !== ord.id);
      const restantes = typeof r.restantesNaLista === "number" ? r.restantesNaLista : resto.filter((o) => !!o.listaEm).length;
      // Sem pedido de lista em mãos o modo "lista" cai e a mesa volta a puxar lote.
      if (restantes === 0 && !resto.some((o) => !!o.listaEm)) presaNaListaRef.current = false;
      showNotice(textoPedidoSolto(ord.numero, { restantesNaLista: restantes }));
      setPhase("loading");
      orderRef.current = null;
      setOrder(null);
      loteRef.current = resto;
      setLote(resto);
      await puxarLote({ depoisDe: ord.id });
    },
    [puxarLote, showNotice, abrirDevolverLista],
  );

  /**
   * PULAR (27/08): a peça ainda não chegou da dobra. O pedido CONTINUA dela —
   * nenhuma chamada ao servidor além do `iniciar` que o próximo disparar — só
   * vai pro fim da ordem local e a mesa segue pro seguinte. Os pulados voltam
   * depois do último, e a marca cai sozinha quando o pedido sai do lote.
   */
  const pularAtual = useCallback(() => {
    const ord = orderRef.current;
    if (!ord || completing) return;
    // Pedido de lista impressa não sai da mesa dela: pular só reordena o lote
    // (ele vai pro fim), nunca devolve — a lista fica até o fim do dia.
    const candidatos = candidatosDepoisDe(ord.id);
    const puladosNovos = new Set(puladosRef.current).add(ord.id);
    const visiveisAgora = ordemDaMesa(loteRef.current, puladosNovos, efetivosRef.current);
    // Busca ativa: o próximo é o que casa (ordem da lista; este vai pro fim). Nada casa mais = limpa e segue normal.
    const termoBusca = normalizarTermo(buscaRef.current);
    const daBusca = proximoPelaBusca({
      termo: termoBusca,
      lote: candidatosDaBusca(loteRef.current, puladosNovos, efetivosRef.current),
      saiu: ord.id,
    });
    const proximo =
      daBusca.pedido ??
      candidatos.map((id) => visiveisAgora.find((o) => o.id === id)).find(Boolean) ??
      visiveisAgora.find((o) => o.id !== ord.id) ??
      null;
    // Sobrou só ele: nem marca como pulado (a marca sem efeito só confundiria).
    if (!proximo) {
      showNotice("Este é o único pedido do seu lote agora — não há pra onde pular.");
      return;
    }
    // Só limpa a busca com pulo confirmado, e não quando o único que casa é o próprio pedido da mesa.
    if (daBusca.esgotou && !casaBusca(ord, termoBusca)) {
      showNotice(avisoBuscaEsgotada(buscaRef.current));
      setBusca("");
    }
    puladosRef.current = puladosNovos;
    setPulados(puladosNovos);
    resetLeitura();
    setOrder(proximo);
    setPhase("separating");
  }, [completing, candidatosDepoisDe, resetLeitura, showNotice, setBusca, candidatosDaBusca]);

  /**
   * Sair da fila devolve o LOTE INTEIRO. Sem isto os pedidos reservados
   * ficariam invisíveis pras outras estações até o janitor expirar o claim —
   * que é justamente o que o lote não pode causar.
   */
  const saindoRef = useRef(false);
  const devolverTudo = useCallback(async (opts?: { incluirLista?: boolean }) => {
    if (saindoRef.current) return;
    // Devolve SÓ os ids que ela tem de fato. Sem lista o servidor devolveria
    // "todos os em aberto" — e o remonte do StrictMode (dev) chegaria aqui com
    // o lote ainda em voo, jogando fora o que acabou de ser reservado.
    //
    // Pedido com LISTA impressa fica FORA das devoluções automáticas (sair da
    // tela, logout por inatividade, bloqueio de atualização): o `devolver` do
    // nexus limpa o `lista_em` junto, e a folha que a coleta está carregando
    // viraria papel de pedido que já é de outra estação. Ela é dela até o fim
    // do dia — a tela de filas oferece Retomar/Devolver. Só a ação EXPLÍCITA
    // do banner ("devolver à fila") leva a lista junto.
    const ids = loteRef.current
      .filter((o) => opts?.incluirLista === true || !o.listaEm)
      .map((o) => o.id);
    if (ids.length === 0) return;
    saindoRef.current = true;
    orderRef.current = null;
    await devolverLote(ids, { incluirLista: opts?.incluirLista === true }).catch(() => {
      /* best-effort: o janitor recupera */
    });
  }, []);

  const devolverListaConfirm = useCallback(
    async (liberacao: LiberacaoSupervisor) => {
      const ids = idsDaDevolucao(loteRef.current, devolverEscolha);
      if (ids.length === 0) {
        setDevolverListaOpen(false);
        return;
      }
      // Erros (PIN errado, 409) sobem pro modal. Só sai da fila quando o
      // nexus confirmar — senão a lista continuaria dela e a tela de filas
      // mostraria o banner de retomada na mesma hora.
      await devolverLote(ids, { incluirLista: true, liberacao });
      setDevolverListaOpen(false);
      const foram = new Set(ids);
      const resto = loteRef.current.filter((o) => !foram.has(o.id));
      if (resto.length === 0) {
        saindoRef.current = true;
        orderRef.current = null;
        setPhase("loading");
        onBack();
        return;
      }
      // Devolveu UMA lista: a outra continua dela e a mesa segue nela.
      if (!resto.some((o) => !!o.listaEm)) presaNaListaRef.current = false;
      showNotice(
        `${ids.length} ${ids.length === 1 ? "pedido devolvido" : "pedidos devolvidos"} pra fila. ` +
          `${resto.length === 1 ? "Continua 1 pedido" : `Continuam ${resto.length} pedidos`} com você.`,
      );
      const daMesa = orderRef.current;
      loteRef.current = resto;
      setLote(resto);
      if (daMesa && foram.has(daMesa.id)) {
        setPhase("loading");
        orderRef.current = null;
        setOrder(null);
        await puxarLote({ depoisDe: daMesa.id });
      }
    },
    [onBack, devolverEscolha, puxarLote, showNotice],
  );

  // === Liberação por supervisor (concluir SEM todas as peças no RFID) ===
  const [supervisorOpen, setSupervisorOpen] = useState(false);
  /** Faltantes segundo o SERVIDOR (422 `liberacao_necessaria`). Prevalecem
   *  sobre a contagem local no modal: o nexus resolve EPC→peça pelo inventário
   *  dele (rfid_epc_inventory), o app pela nuvem iTAG — quando divergem, o que
   *  vale pro complete é o que o servidor enxerga. */
  const [serverFaltantes, setServerFaltantes] = useState<LiberacaoFaltante[] | null>(null);

  /** Itens com saldo não lido — contexto do modal + auditoria no nexus. */
  const faltantes = useCallback((): LiberacaoFaltante[] => {
    const ord = orderRef.current;
    if (!ord) return [];
    return ord.items
      .map((it) => ({
        itemId: it.id,
        nome: it.nome,
        tamanho: itemSize(it),
        faltam: it.quantidade - (progressRef.current.get(it.id)?.count ?? 0),
      }))
      .filter((f) => f.faltam > 0);
  }, []);

  /**
   * O que **K** (e o botão ao lado do Concluir) faz, agora que a exigência do
   * supervisor é uma configuração:
   *
   *  - trava LIGADA → abre o diálogo do PIN, como sempre;
   *  - trava DESLIGADA → conclui direto, com um confirm dizendo quantas peças
   *    faltam. Se o servidor ainda assim recusar (a trava mudou depois do
   *    `/me`, ou o nexus é anterior à flag), o 422 `liberacao_necessaria` do
   *    `finish` abre o diálogo do PIN — o caminho antigo continua inteiro.
   */
  const liberarOuConcluir = useCallback(() => {
    const ord = orderRef.current;
    if (!ord || completing) return;
    // Sobressalente na mesa: concluir SEM ela só com PIN de supervisor, mesmo
    // com a trava de faltantes desligada — o modal mostra o que fica de fora.
    // Antes a operadora ficava presa quando a peça a mais era só uma pilha
    // vizinha no alcance da antena (R não resolve, a tag continua no campo).
    if (exigirSupervisorRef.current || extrasRef.current.size > 0) {
      setSupervisorOpen(true);
      return;
    }
    const lista = faltantes();
    if (lista.length > 0) {
      // Diálogo in-app (não window.confirm — morre calado no WebView do Tauri).
      setConfirmFaltam(lista);
      return;
    }
    void finish();
  }, [completing, faltantes, finish]);

  const supervisorConfirm = useCallback(
    async (liberacao: LiberacaoSupervisor) => {
      const ord = orderRef.current;
      if (!ord) return;
      // Erros sobem pro modal (PIN errado etc.) — só fecha quando concluir.
      const tags = collectedTags();
      // Rastro na auditoria do nexus: o motivo leva as sobressalentes que
      // ficaram na mesa (nunca entram em `rfidTags`/`leituras`).
      const sobras = Array.from(extrasRef.current.values());
      const lib: LiberacaoSupervisor =
        sobras.length > 0
          ? {
              ...liberacao,
              motivo: `${liberacao.motivo} · sobressalente na mesa: ${sobras
                .slice(0, 5)
                .map((x) => `${x.label} (…${x.epc.slice(-4)})`)
                .join(", ")}${sobras.length > 5 ? ` +${sobras.length - 5}` : ""}`,
            }
          : liberacao;
      const res = await completeSeparacao(ord.id, tags, lib, await leiturasPayload(tags));
      // Mesmo aviso antecipado do caminho normal (ver `finish`) — a liberação
      // de supervisor não é motivo pra perder o aviso de AWB já coletado.
      const aviso = avisoAwbColetado(res);
      if (aviso) setAvisoAwb(aviso);
      avisarEntregaEmMaos(ord, res);
      setSupervisorOpen(false);
      setServerFaltantes(null);
      await puxarLote({ depoisDe: ord.id });
    },
    [collectedTags, puxarLote, leiturasPayload],
  );

  // Acha o item esperado que casa com a tag lida. Casa por QUALQUER
  // identificador GTIN dos dois lados (ean OU sku-que-é-código-de-barras,
  // normalizados — Tiny mistura os campos), com fallback de SKU textual.
  const matchItem = useCallback((ord: Order, look: EpcLookupItem): OrderItem | null => {
    const prog = progressRef.current;
    const remaining = (it: OrderItem) => it.quantidade - (prog.get(it.id)?.count ?? 0);
    const tagGtins = gtinCandidates(look.ean13, look.sku);
    // 1) GTIN cruzado (ean↔ean, ean↔sku-numérico, etc.)
    const byGtin = ord.items.find((it) => {
      if (remaining(it) <= 0) return false;
      const itemGtins = gtinCandidates(it.ean, it.sku);
      return tagGtins.some((g) => itemGtins.includes(g));
    });
    if (byGtin) return byGtin;
    // 2) skuEquivalence: mesmo SKU textual (EAN legado do mesmo produto/tamanho)
    const lookSku = normSku(look.sku);
    const bySku = ord.items.find(
      (it) => lookSku && normSku(it.sku) === lookSku && remaining(it) > 0,
    );
    if (bySku) return bySku;
    // 3) Slot "Surpresa": peça real curada pro slot (mesma etapa do nexus).
    const bySurpresa = ord.items.find((it) => remaining(it) > 0 && surpresaAceita(it, look));
    if (bySurpresa) return bySurpresa;
    return null;
  }, []);

  /**
   * Item do pedido que a tag referencia IGNORANDO o saldo — usado pra
   * classificar sobressalente: se casa aqui mas não no matchItem, é unidade a
   * MAIS de um produto do pedido (excedente), não peça alheia.
   */
  const itemDoPedido = useCallback((ord: Order, look: EpcLookupItem): OrderItem | null => {
    const tagGtins = gtinCandidates(look.ean13, look.sku);
    const byGtin = ord.items.find((it) => {
      const itemGtins = gtinCandidates(it.ean, it.sku);
      return tagGtins.some((g) => itemGtins.includes(g));
    });
    if (byGtin) return byGtin;
    const lookSku = normSku(look.sku);
    const bySku = ord.items.find((it) => lookSku && normSku(it.sku) === lookSku);
    if (bySku) return bySku;
    return ord.items.find((it) => surpresaAceita(it, look)) ?? null;
  }, []);

  // Última tag lida que NÃO pertence ao pedido — mostrada num banner pra
  // operadora (e pra debug em campo: diz o que a tag É, não só que falhou).
  const [reject, setReject] = useState<string | null>(null);
  const rejectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showReject = useCallback((msg: string) => {
    setReject(msg);
    if (rejectTimerRef.current) clearTimeout(rejectTimerRef.current);
    rejectTimerRef.current = setTimeout(() => setReject(null), 8000);
  }, []);

  /** Registra uma entrada no console de leitura (mais novo primeiro). */
  const pushLog = useCallback((entry: Omit<LogEntry, "ts">) => {
    logRef.current = [{ ...entry, ts: Date.now() }, ...logRef.current].slice(0, LOG_MAX);
  }, []);

  // Handler de tags lido sempre fresco via ref — assim a sessão de leitura NÃO
  // reinicia a cada render (só quando muda o pedido).
  const onTagsRef = useRef<(newEpcs: string[]) => void>(() => {});
  onTagsRef.current = (newEpcs: string[]) => {
    void (async () => {
      const ord = orderRef.current;
      if (!ord) return;
      const epoch = sessionEpochRef.current;
      const resolved = await rfid.resolveEpcs(newEpcs);
      // Pedido/sessão mudou durante a resolução: descarta — senão a tag de A
      // entrava no progresso (e no complete) de B, ou concluía o pedido errado.
      if (orderRef.current?.id !== ord.id || sessionEpochRef.current !== epoch) return;
      let changed = false;
      // Guarda local contra tag repetida (na mesma leva ou entre levas): uma
      // tag já contada ou já marcada como sobressalente não é processada de
      // novo — senão a 2ª passagem da MESMA tag vira "unidade a MAIS".
      const jaVistas = new Set<string>();
      for (const p of progressRef.current.values()) for (const e of p.epcs) jaVistas.add(e);
      for (const e of extrasRef.current.keys()) jaVistas.add(e);
      for (const epc of newEpcs) {
        const epcU = epc.toUpperCase();
        if (jaVistas.has(epcU)) continue;
        jaVistas.add(epcU);
        const look = resolved.get(epcU);
        const item = look ? matchItem(ord, look) : null;
        if (item) {
          const prog = progressRef.current.get(item.id) ?? { count: 0, epcs: [] };
          prog.count += 1;
          // Uma tag por unidade lida (o nexus valida rfidTags.length vs grade).
          prog.epcs.push(epcU);
          progressRef.current.set(item.id, prog);
          // PRIMEIRA leitura válida = a conferência começou de verdade. É aqui
          // (e só aqui) que o pedido vira `iniciado_em` no servidor.
          marcarIniciado(ord.id);
          pushLog({
            epc: epcU,
            desc: [look!.name ?? item.nome, look!.size, look!.ean13].filter(Boolean).join(" · "),
            status: "ok",
            fonte: look!.fonte,
          });
          changed = true;
          beepOk();
        } else {
          beepError();
          if (look) {
            const desc = [look.name, look.size, look.ean13].filter(Boolean).join(" · ");
            const provisoria = !fonteConfiavel(look.fonte);
            // Excedente do próprio pedido (produto certo, unidade a mais) ou
            // peça de outro produto? Muda a mensagem E o card que fica vermelho.
            const excedido = itemDoPedido(ord, look);
            // Itens do pedido que ainda faltam — base pro diagnóstico de campo
            // e pra heurística do "parecido" (só faz sentido comparar com o
            // que falta, não com o que já foi conferido).
            const faltam = ord.items.filter(
              (it) => it.quantidade - (progressRef.current.get(it.id)?.count ?? 0) > 0,
            );
            const parecido = excedido ? null : itemParecidoDoPedido(faltam, look);
            extrasRef.current.set(epcU, {
              epc: epcU,
              label: desc || epcU,
              kind: excedido ? "excedente" : "alheia",
              itemId: excedido?.id,
              imagemUrl: excedido?.imagemUrl ?? null,
              parecidoNome: parecido?.nome ?? null,
              fonte: look.fonte,
            });
            pushLog({
              epc: epcU,
              desc: (desc || "(sem descrição)") + (provisoria ? ` · via ${rotuloFonte(look.fonte)}` : ""),
              status: "extra",
              fonte: look.fonte,
            });
            if (excedido) {
              showReject(
                `Peça SOBRESSALENTE: ${desc} — o pedido já tem as unidades desse produto. Tire a peça da mesa e reinicie (R).`,
              );
            } else {
              // Diagnóstico de campo: mostra os códigos que o pedido ainda espera
              // (ean/sku dos itens com saldo) pra divergência aparecer na hora.
              const esperados = faltam
                .map((it) => it.ean ?? it.sku ?? "?")
                .slice(0, 5)
                .join(", ");
              showReject(
                `Peça lida não pertence a este pedido: ${desc} — pedido espera: ${esperados}. Tire a peça da mesa e reinicie (R).`,
              );
            }
          } else {
            extrasRef.current.set(epcU, { epc: epcU, label: epcU, kind: "desconhecida" });
            pushLog({ epc: epcU, desc: "não identificada em nenhuma fonte", status: "unknown" });
            showReject(`Tag não identificada em nenhuma fonte: ${epcU}`);
          }
          tick();
        }
      }
      if (changed) {
        tick();
        if (allDone(ord) && extrasRef.current.size === 0) {
          setReject(null);
          void finish();
        }
      }
    })();
  };

  // Sessão de leitura contínua pela vida INTEIRA da fila (montar → desmontar):
  // o leitor arma ao entrar na fila e só desarma ao sair dela. Trocar de pedido
  // NÃO fecha a sessão — antes fechava/abria por pedido e, como o claim do
  // próximo demora mais que o linger do provider, virava `parar`+`iniciar` no
  // iTAG Monitor, que mostra um aviso a cada comando (o tempo todo no turno).
  // Depende só de startReadingSession (estável) — NUNCA do objeto `rfid` inteiro,
  // que é recriado a cada render do provider e reiniciava a leitura à toa.
  const startReadingSession = rfid.startReadingSession;
  const sessionRef = useRef<ReadingSession | null>(null);
  useEffect(() => {
    const session = startReadingSession((newEpcs) => onTagsRef.current(newEpcs));
    sessionRef.current = session;
    return () => {
      sessionRef.current = null;
      session.stop();
    };
  }, [startReadingSession]);

  // Novo pedido na mesa ou "Reiniciar (R)" (sessionEpoch): só RESET — zera o
  // dedupe e limpa o buffer físico (`limparLeitura`, sem aviso no Monitor) pra
  // recontar as peças que estão na mesa. Tags lidas durante o `loading` caem
  // no dedupe (o handler ignora sem pedido) e o reset as devolve.
  useEffect(() => {
    if (phase !== "separating" || !order) return;
    void sessionRef.current?.reset().catch(() => {
      /* leitor fora: o poll já reporta desconexão */
    });
  }, [phase, order?.id, sessionEpoch]);

  // Declarados aqui (e não perto de onde abrem) porque o guard do atalho
  // global logo abaixo precisa deles — precisam existir ANTES do useEffect
  // que os lê no array de deps.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [listasOpen, setListasOpen] = useState(false);
  /**
   * VIGIA DAS LISTAS IMPRESSAS (04/09, "os mistos sumiram"): a cada 60 s e a
   * cada carga do lote, pergunta ao nexus quantos pedidos das listas de HOJE
   * desta operadora estão na fila sem claim (`pedidosRecuperaveis`). Se algum
   * escapou — por qualquer caminho, bug ou não — o banner vermelho aparece com
   * "Recuperar agora" e traz tudo de volta num clique. Não depende de ninguém
   * lembrar de abrir "Listas impressas".
   */
  const [listasEscapadas, setListasEscapadas] = useState<ListaResumo[]>([]);
  /** Listas de HOJE desta operadora (mesma chamada do vigia): dão o total de cada uma pro "13 de 50". */
  const [listasDoServidor, setListasDoServidor] = useState<ListaDoServidor[]>([]);
  /** Teto de listas abertas, só quando o servidor já o informou (409 `limite_listas_abertas`). */
  const [limiteListas, setLimiteListas] = useState<number | null>(null);
  const imprimindoRef = useRef(false);
  /** Pedidos da lista fora da mesa dela: na fila sem claim + com outra mesa que ainda não começou. */
  const escapados = (l: ListaResumo) => l.pedidosRecuperaveis + (l.pedidosRetomaveis ?? 0);
  const [recuperandoListas, setRecuperandoListas] = useState(false);
  const vigiarListas = useCallback(async () => {
    try {
      const { listas } = await getListas();
      // Dia em America/Sao_Paulo (`diaDe`), não o fuso da máquina — estação
      // Windows em UTC às 21h30 já "virou o dia" e descartava a lista de hoje.
      const hoje = diaDe(new Date().toISOString());
      // Lista DEVOLVIDA (PIN) não escapou: ela abriu mão. Sem isto o banner
      // oferecia a lista que ela acabou de devolver (16/09: 173 pedidos).
      setListasEscapadas(
        listas.filter((l) => !l.devolvidaEm && escapados(l) > 0 && diaDe(l.criadoEm) === hoje),
      );
      setListasDoServidor(listas.filter((l) => !l.devolvidaEm && diaDe(l.criadoEm) === hoje));
    } catch {
      /* rede: tenta no próximo ciclo */
    }
  }, []);
  useEffect(() => {
    void vigiarListas();
    const id = setInterval(() => void vigiarListas(), 60_000);
    return () => clearInterval(id);
  }, [vigiarListas]);
  // E a cada mudança de tamanho do lote (carga/devolução/conclusão).
  useEffect(() => {
    void vigiarListas();
  }, [lote.length, vigiarListas]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Filtro do galpão: só curadoria/admin (vem do `/me`); a separadora não tem botão de filtro.
  const [galpaoOpen, setGalpaoOpen] = useState(false);
  const [podeFiltrar, setPodeFiltrar] = useState(false);
  /** Aba com que o Filtro Inteligente abre (o indicador da sidebar abre em "mistos"). */
  const [filtersAba, setFiltersAba] = useState<Aba>("exclusao");
  /** produto → imagem dos marcados no Filtro Mistos (vem do modal ao aplicar). */
  const [mistosImagens, setMistosImagens] = useState<Record<string, string | null>>({});
  const [pickingOpen, setPickingOpen] = useState(false);
  // Pedir reposição (nexus 10/11): só aparece com suporte detectado (404/403 = some).
  const [reposicaoOpen, setReposicaoOpen] = useState(false);
  const reposicao = useMeusPedidosReposicao(reposicaoOpen);
  const fecharReposicao = useCallback(() => setReposicaoOpen(false), []);
  const tamanhoReposicao = tamanhoInicial(queue, TAMANHOS_REPOSICAO) as TamanhoReposicao | null;
  /**
   * NOVA LISTA de mistos (Roger, CD, 15/10): a lista 1 está na coleta (~2 h)
   * e a operadora já quer "tirar" a lista 2, pra coleta e conferência
   * andarem em paralelo. Puxa só a lista em montagem (`novaLista`), mantém o
   * pedido da mesa, e abre o Picking Geral num escopo que agrega SÓ esses
   * pedidos — "Imprimir Tudo" carimba e imprime só eles, nunca a lista 1.
   */
  const [novaLista, setNovaLista] = useState<Order[] | null>(null);
  const [tirandoLista, setTirandoLista] = useState(false);
  const tirarNovaLista = useCallback(async () => {
    if (puxandoRef.current || completingRef.current || imprimindoRef.current) {
      showNotice("Aguarde terminar a operação atual pra tirar a lista nova.");
      return;
    }
    setTirandoLista(true);
    try {
      const novos = await puxarLote({ preservarAtual: true, novaLista: true });
      if (!novos || novos.length === 0) {
        showNotice("Fila sem pedidos novos. Nada pra tirar agora.");
        return;
      }
      setNovaLista(novos);
      setPickingOpen(true);
    } catch (e) {
      const limite = limiteListasAbertas(e);
      if (limite) {
        if (limite.limite !== null) setLimiteListas(limite.limite);
        showReject(limite.message);
        return;
      }
      if (e instanceof Error && e.message === NEXUS_SEM_NOVA_LISTA) {
        showReject("O servidor ainda não sabe tirar lista nova. Peça pra atualizar o Nexus.");
        return;
      }
      showNotice(`Não deu pra tirar a lista nova: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTirandoLista(false);
    }
  }, [puxarLote, showNotice, showReject]);
  const [faltantesOpen, setFaltantesOpen] = useState(false);
  // Confirmação in-app do "concluir com faltantes" (K / botão) — substitui o
  // window.confirm, que no WebView do Tauri volta false calado.
  const [confirmFaltam, setConfirmFaltam] = useState<LiberacaoFaltante[] | null>(null);

  // Atalhos migrados do posvenda (as atendentes já têm decorado):
  //   K = concluir sem todas as peças lidas — pelo PIN do supervisor quando a
  //       trava está ligada, direto (com confirm) quando está desligada;
  //   P = pular o pedido (peça ainda não chegou da dobra) — vai pro fim do lote;
  //   R = reiniciar a leitura (sobressalente/divergência na mesa).
  // Ignorados digitando em input/textarea/select (e modificadores), e com
  // QUALQUER modal por cima (supervisor, histórico, picking geral, faltantes
  // ou filtros) — sem isso a tecla vaza por trás do modal e mexe na mesa por
  // baixo dele (ex.: "k" com o modal de faltantes aberto podia concluir o
  // MESMO pedido que estava sendo marcado como ruptura).
  // Diálogos da peça em falta (declarados aqui porque o efeito dos atalhos abaixo os lê).
  const [devolverFaltaOpen, setDevolverFaltaOpen] = useState(false);
  const [faltouItem, setFaltouItem] = useState<OrderItem | null>(null);
  useEffect(() => {
    const modalAberto =
      supervisorOpen ||
      historyOpen ||
      listasOpen ||
      pickingOpen ||
      reposicaoOpen ||
      faltantesOpen ||
      filtersOpen ||
      confirmFaltam !== null ||
      faltouItem !== null ||
      devolverFaltaOpen;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable)
          return;
      }
      const key = e.key.toLowerCase();
      // Aviso de AWB já coletado (§8): Esc dispensa, mas nunca por baixo de um
      // modal — senão a MESMA tecla que fecha o modal apagava o aviso junto.
      if (key === "escape") {
        if (avisoAwb && !modalAberto) {
          e.preventDefault();
          setAvisoAwb(null);
        }
        return;
      }
      if (key === "k") {
        if (phase !== "separating" || !orderRef.current || completing || modalAberto) return;
        e.preventDefault();
        liberarOuConcluir();
        return;
      }
      if (key === "p") {
        if (phase !== "separating" || !orderRef.current || completing || modalAberto) return;
        e.preventDefault();
        pularAtual();
        return;
      }
      if (key === "r") {
        if (phase !== "separating" || !orderRef.current || completing || modalAberto) return;
        const temLeitura =
          extrasRef.current.size > 0 ||
          Array.from(progressRef.current.values()).some((p) => p.count > 0);
        if (!temLeitura) return;
        e.preventDefault();
        restartLeitura();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    phase,
    completing,
    supervisorOpen,
    historyOpen,
    listasOpen,
    pickingOpen,
    reposicaoOpen,
    faltantesOpen,
    filtersOpen,
    confirmFaltam,
    faltouItem,
    devolverFaltaOpen,
    avisoAwb,
    restartLeitura,
    liberarOuConcluir,
    pularAtual,
  ]);

  // Devolve o lote se a tela sair de cena por qualquer caminho.
  useEffect(() => {
    return () => {
      void devolverTudo();
    };
  }, [devolverTudo]);

  // Os avisos (banner de notice/reject) agendam um setTimeout que só era
  // cancelado pelo aviso SEGUINTE. Sair da tela deixava o timer vivo pra
  // chamar setState numa árvore que já não existe.
  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (rejectTimerRef.current) clearTimeout(rejectTimerRef.current);
    };
  }, []);

  // Logout forçado (inatividade/nexus): devolve o lote ANTES de perder o
  // token — no desmontar acima já seria tarde (a chamada iria sem Authorization).
  useEffect(() => onBeforeForcedLogout(() => devolverTudo()), [devolverTudo]);

  // Trava de atualização (426 do nexus ou versão nova no updater): devolve o
  // lote ANTES de a tela de bloqueio entrar. O desmontar acima também
  // devolveria, mas depois — e a mesa bloqueada teria segurado os pedidos das
  // outras estações nesse meio-tempo. O `devolver` pode voltar 426 também;
  // `devolverTudo` já engole a falha (o janitor recupera).
  useEffect(() => onAntesDeBloquear(() => devolverTudo()), [devolverTudo]);

  // Não existe mais "devolver à fila" pra lista impressa (decisão do Leonardo,
  // 04/09): uma vez que a operadora pegou a lista, os pedidos ficam com ela
  // até o fim do dia — o nexus zera à meia-noite. Soltar antes é só pelo
  // admin no Nexus.

  const handleBack = () => {
    // Espera devolver antes de sair: a tela de filas consulta os pedidos em
    // aberto assim que aparece e mostraria o banner de retomada do lote que
    // acabou de ser devolvido.
    setPhase("loading");
    void devolverTudo().finally(() => onBack());
  };

  const recuperarListasEscapadas = async () => {
    if (recuperandoListas || listasEscapadas.length === 0) return;
    setRecuperandoListas(true);
    let voltaram = 0;
    let retomados = 0;
    let falhas = 0;
    try {
      // Todas as listas, mesmo que uma falhe; o resultado conta o que passou.
      const rs = await Promise.allSettled(listasEscapadas.map((l) => recuperarLista(l.id)));
      for (const r of rs) {
        if (r.status === "fulfilled") {
          voltaram += r.value.recuperados;
          retomados += r.value.retomados ?? 0;
        } else {
          falhas += 1;
        }
      }
      aplicarFiltros(emptyFilters());
      // preservarAtual: não zera a leitura do pedido que está na mesa.
      await puxarLote({ preservarAtual: true });
      showNotice(
        `${voltaram} ${voltaram === 1 ? "pedido da lista voltou" : "pedidos da lista voltaram"} pra sua mesa` +
          (retomados > 0 ? ` (+${retomados} retomados de outra mesa)` : "") +
          (falhas > 0 ? ` — ${falhas} lista(s) falharam, tente de novo` : "") +
          ".",
      );
    } finally {
      setRecuperandoListas(false);
      void vigiarListas();
    }
  };

  const extras = Array.from(extrasRef.current.values());
  /**
   * O lote como ela VÊ: ordem local (pulados no fim) + filtros de exibição. É
   * esta lista que a sidebar mostra, que o Picking Geral agrega e que o
   * "próximo" percorre — o servidor devolve a posse inteira (ver `loteVisivel`).
   */
  // Memoizado: o runner re-renderiza a cada leitura RFID e o Filtro Mistos
  // reconstrói peças por pedido — não é pra rodar por leitura.
  const idsProtegidosDaFalta = useMemo(() => {
    const ids = new Set<string>(iniciadosRef.current);
    if (order) ids.add(order.id);
    for (const o of lote) if (o.iniciadoEm) ids.add(o.id);
    return ids;
  }, [lote, order]);
  const visiveis = useMemo(() => {
    const base = loteVisivel(lote, pulados, filtrosEfetivos, queue.size);
    // Pedido com peça em falta vai pro fim; o da mesa e os já iniciados não saem do lugar.
    return faltaParaOFim(base, termosFalta, idsProtegidosDaFalta);
  }, [lote, pulados, filtrosEfetivos, queue.size, termosFalta, idsProtegidosDaFalta]);
  /** Pedidos do lote com peça em falta (todos, pro selo) e os que dá pra devolver (fora o da mesa e os iniciados). */
  const faltaIds = useMemo(() => new Set(idsComFalta(lote, termosFalta)), [lote, termosFalta]);
  const idsDevolviveisEmFalta = useMemo(
    () => [...faltaIds].filter((id) => !idsProtegidosDaFalta.has(id)),
    [faltaIds, idsProtegidosDaFalta],
  );
  // === Peça em falta no galpão: devolver os pedidos e marcar/tirar direto do card ===
  const [devolvendoFalta, setDevolvendoFalta] = useState(false);
  const [semRotaDevolverFalta, setSemRotaDevolverFalta] = useState(false);
  const podeDevolverEmFalta =
    exclusoesGlobais?.devolverEmFalta === true && !semRotaDevolverFalta && idsDevolviveisEmFalta.length > 0;
  const devolverEmFaltaConfirmar = async () => {
    setDevolverFaltaOpen(false);
    if (devolvendoFalta) return;
    if (puxandoRef.current || completingRef.current) {
      showNotice("Aguarde terminar a operação atual e tente de novo. Nada foi devolvido.");
      return;
    }
    setDevolvendoFalta(true);
    try {
      const r = await devolverEmFalta(idsDevolviveisEmFalta);
      if (!r) {
        setSemRotaDevolverFalta(true);
        showNotice("O servidor ainda não aceita devolver os pedidos com peça em falta.");
        return;
      }
      const foram = new Set(r.ids);
      if (foram.size > 0) {
        const resto = loteRef.current.filter((o) => !foram.has(o.id));
        loteRef.current = resto;
        setLote(resto);
        for (const id of foram) iniciadosRef.current.delete(id);
      }
      const iniciados = r.mantidos.filter((m) => m.motivo === "iniciado").length;
      const outros = r.mantidos.length - iniciados;
      showNotice(
        `${r.devolvidos} ${r.devolvidos === 1 ? "pedido devolvido" : "pedidos devolvidos"}.` +
          (iniciados > 0 ? ` ${iniciados} ${iniciados === 1 ? "ficou" : "ficaram"}: já ${iniciados === 1 ? "iniciado" : "iniciados"}.` : "") +
          (outros > 0 ? ` ${outros} ${outros === 1 ? "ficou" : "ficaram"} com você.` : ""),
      );
      void puxarLote({ preservarAtual: true });
    } catch (e) {
      showNotice(`Não devolvi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDevolvendoFalta(false);
    }
  };

  const [faltouNivel, setFaltouNivel] = useState<"bancada" | "fabrica">("bancada");
  const aplicarGalpao = (g: ExclusoesGlobais) => {
    globaisRef.current = g;
    setExclusoesGlobais(g);
    efetivosRef.current = comGlobais(locaisRef.current, termosGlobais(g));
    void puxarLote({ preservarAtual: true });
  };
  const faltouConfirmar = async () => {
    const it = faltouItem;
    setFaltouItem(null);
    if (!it?.nome) return;
    marcarEscritaPropria(true);
    try {
      const g0 = globaisRef.current;
      const tam = g0?.aceitaTamanho ? itemSize(it, { sufixoSemHifen: true }) : null;
      const nivel = nivelParaEnvio(g0, faltouNivel);
      const r = await adicionarExclusaoGlobal(it.nome, tam, nivel);
      if (!r) {
        showNotice("O servidor ainda não aceita a exclusão do galpão.");
        return;
      }
      aplicarGalpao(r);
      showNotice(`${it.nome} marcado em falta pro galpão.`);
    } catch (e) {
      showNotice(
        ehExclusaoNaoPermitida(e)
          ? nivelParaEnvio(globaisRef.current, faltouNivel) === "fabrica"
            ? MSG_SO_SUPERVISAO_FABRICA
            : MSG_SO_SUPERVISAO_EXCLUSAO
          : `Não consegui marcar: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      marcarEscritaPropria(false);
    }
  };
  const voltouTermo = async (t: ExclusaoGlobal) => {
    marcarEscritaPropria(true);
    try {
      const r = await removerExclusaoGlobal(t.id);
      if (!r) {
        showNotice("O servidor ainda não aceita a exclusão do galpão.");
        return;
      }
      aplicarGalpao(r);
      showNotice(`${rotuloDoTermo(t)} voltou.`);
    } catch (e) {
      showNotice(
        ehExclusaoNaoPermitida(e)
          ? MSG_SO_QUEM_TIROU_DEVOLVE
          : ehExclusaoNaoEncontrada(e)
            ? "Esse item já saiu do galpão."
            : `Não consegui tirar: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      marcarEscritaPropria(false);
    }
  };

  const ocultos = lote.length - visiveis.length;
  // Por que cada pedido ficou de fora (data → galpão → produto → únicos → mistos):
  // o rodapé diz o motivo, senão "87 ocultos pelo filtro" não diz QUAL filtro.
  const ocultosPorMotivo = useMemo(
    () => contarOcultos(lote, filtrosEfetivos, queue.size, termosDoGalpao),
    [lote, filtrosEfetivos, queue.size, termosDoGalpao],
  );
  // Listas impressas em aberto (Mistos: até 2) pro seletor de reimpressão do
  // Picking Geral — só pedidos COM lista, na ordem do número ("Lista 1/2").
  const listasDoPicking = useMemo(() => {
    const doModal = visiveis.filter((o) => !o.entregaEmMaos);
    // Numera sobre o lote INTEIRO (como o chip "Lista N" do card): um filtro que
    // esconde a Lista 1 inteira não pode renumerar a 2 como 1 só no modal.
    const numeros = numerarListas(lote);
    const porChave = new Map<string, { chave: string; numero: number; qtd: number }>();
    for (const o of doModal) {
      if (!o.listaEm) continue;
      const numero = numeros.get(o.id);
      if (!numero) continue;
      const chave = o.listaId ?? o.listaEm;
      const atual = porChave.get(chave);
      if (atual) atual.qtd += 1;
      else porChave.set(chave, { chave, numero, qtd: 1 });
    }
    return [...porChave.values()].sort((a, b) => a.numero - b.numero);
  }, [lote, visiveis]);
  /**
   * O pedido da MESA quando ele ficou FORA do recorte: com leitura começada,
   * `aplicarFiltros` o mantém na mesa (jogar fora a conferência dela seria
   * pior) e o servidor o mantém no lote (`iniciado_em`). Ele some da lista
   * filtrada, mas não pode sumir da vista dela — aparece à parte na sidebar e
   * numa seção própria da folha de picking, nunca misturado com o recorte.
   */
  const emConferenciaForaDoFiltro =
    order && !passaNosFiltros(order, filtrosEfetivos, queue.size) && lote.some((o) => o.id === order.id)
      ? order
      : null;
  sequenciaRef.current = visiveis.map((o) => o.id);
  // A DATA conta como filtro (27/08): ela sobrevive à troca de fila (fica no
  // localStorage da estação) e, quando ficava fora desta conta, a operadora
  // entrava numa fila nova com um recorte de outro dia ativo e sem nenhum
  // sinal no topo — a fila e o Picking Geral vinham vazios "sem motivo".
  // O chip "Filtros (N)" conta SÓ o que está escondido dentro do modal: os
  // produtos. A data tem seletor próprio na barra, sempre à vista — contá-la
  // aqui fazia a mesa procurar um filtro de produto que não existia.
  const filtrosAtivos =
    (filtrosEfetivos.includeProducts?.length ?? 0) +
    (filtrosEfetivos.excludeProducts?.length ?? 0) +
    (filtrosEfetivos.mistosProdutos?.length ?? 0) +
    (filtrosEfetivos.soUnicos ? 1 : 0);
  // Filtro Mistos ativo (só filas de mistos, nexus com suporte): liga o indicador da sidebar e o destaque no pedido.
  const filtroMistos = queue.mode === "total" && (filtrosEfetivos.mistosProdutos?.length ?? 0) > 0;
  const mistosAtivos = filtroMistos ? (filtrosEfetivos.mistosProdutos ?? SEM_PRODUTOS) : SEM_PRODUTOS;
  // Miniaturas do indicador: o que o modal mandou ao aplicar; filtro salvo de
  // ontem cai no lote. Memoizado — varrer o lote por leitura RFID pesava.
  const imagensMistos = useMemo(() => {
    const out: Record<string, string | null> = {};
    if (mistosAtivos.length === 0) return out;
    const faltam = new Map<string, string>();
    for (const nome of mistosAtivos) {
      const img = mistosImagens[nome] ?? null;
      out[nome] = img;
      if (!img) faltam.set(chaveMisto(nome), nome);
    }
    if (faltam.size > 0) {
      for (const o of lote) {
        for (const peca of pedidoMistoDoLote(o, queue.size).fora) {
          const nome = faltam.get(chaveMisto(peca.produto));
          if (nome && peca.imagemUrl) {
            out[nome] = peca.imagemUrl;
            faltam.delete(chaveMisto(peca.produto));
          }
        }
        if (faltam.size === 0) break;
      }
    }
    return out;
  }, [mistosAtivos, mistosImagens, lote, queue.size]);
  // Estampas que já estão numa lista impressa em aberto: o modal as desabilita
  // (o nexus as deixaria de fora de uma lista nova). Vazio = nenhuma lista.
  const jaTiradosMistos = useMemo(
    () => (queue.mode === "total" ? produtosJaTirados(lote, queue.size) : SEM_TIRADOS),
    [lote, queue.mode, queue.size],
  );
  // Já o estado vazio precisa explicar QUALQUER recorte, data inclusive.
  const temRecorte = filtrosAtivos > 0 || Boolean(filters.dateFrom || filters.dateTo);

  const aplicarFiltros = (f: QueueFilters, opts?: { puxar?: boolean }) => {
    setFilters(f);
    filtersRef.current = f;
    // As refs só sincronizam no próximo render; o `puxarLote` abaixo lê AGORA
    // (`locaisRef` vai no body do claim, `efetivosRef` recorta em memória).
    locaisRef.current = f;
    const fe = comGlobais(
      comGateMistos(f, suportaMistosRef.current),
      termosGlobais(globaisRef.current),
    );
    efetivosRef.current = fe;
    // Sessão de entrega em mãos não grava: a chave seria a da fila real
    // derivada do pedido, e o recorte apareceria lá depois (filtro fantasma).
    if (!pedidoInicial) saveFilters(queue.mode, queue.size, f, queue.canal);
    // O pedido da mesa saiu do filtro? Se ela ainda não leu nada, a mesa segue
    // pro primeiro VISÍVEL (era isso que ela pediu ao filtrar). Se já tem
    // leitura, o pedido FICA — jogar fora a conferência dela seria pior — e o
    // aviso explica por que ele não está mais na lista.
    const atual = orderRef.current;
    if (atual && !passaNosFiltros(atual, fe, queue.size)) {
      const temLeitura = Array.from(progressRef.current.values()).some((pr) => pr.count > 0);
      const proximo = ordemDaMesa(loteRef.current, puladosRef.current, fe)[0];
      if (!temLeitura && proximo) {
        resetLeitura();
        setOrder(proximo);
        // A ref só sincroniza no próximo render; o `puxarLote` logo abaixo lê
        // a ref AGORA, e com ela ainda no pedido antigo o "preservar atual"
        // desfazia a troca.
        orderRef.current = proximo;
        setPhase("separating");
      } else if (temLeitura) {
        showNotice("O pedido da mesa ficou fora do filtro. Conclua ou devolva antes de seguir.");
      }
    }
    // "Imprimir e reservar" puxa a lista nova logo em seguida (`reservarMistos`):
    // um lote de fundo aqui deixaria `puxandoRef` ocupado e a lista não sairia.
    if (opts?.puxar === false) return;
    // Troca explícita: devolve o que ficou fora do filtro e só então puxa.
    void trocarFiltroDevolvendo();
  };

  /**
   * Desliga o Filtro Mistos num clique (volta pro misto antigo). Só tira as
   * estampas do filtro: nenhum pedido sai da mesa dela, com ou sem lista
   * impressa (sem `mistosProdutos` nada fica "fora do filtro" por estampa).
   */
  const desligarFiltroMistos = () => {
    const temLista = loteRef.current.some((o) => !!o.listaEm);
    aplicarFiltros({ ...filtersRef.current, mistosProdutos: undefined });
    showNotice(
      temLista
        ? 'Filtro Mistos desligado. Suas listas continuam com você. Pra puxar mistos sem filtro, use "Tirar nova lista".'
        : "Filtro Mistos desligado. Seus pedidos continuam com você.",
    );
  };

  /** Sequência das trocas de filtro: só a mais nova devolve/puxa (as anteriores, ainda na fila, não fazem nada). */
  const filtroSeqRef = useRef(0);
  /** Trocas serializadas: devolver → puxar de uma termina antes de a próxima começar. */
  const filtroFilaRef = useRef<Promise<void>>(Promise.resolve());

  /**
   * Ids do lote que o filtro EFETIVO atual deixa fora e que o CLIENT pode
   * devolver. O pedido da MESA nunca entra (nem sem leitura: uma leitura pode
   * estar em voo no `resolveEpcs` e o servidor soltaria o pedido com as peças
   * na bancada — `devolverLote` não olha `iniciado_em`); nem os pulados, os
   * abertos nesta sessão e os `iniciadoEm`. O que continua oculto aqui o claim
   * seguinte trata no servidor (que respeita `iniciado_em`).
   */
  const devolviveisPorFiltro = () => {
    const protegidos = new Set<string>([...iniciadosRef.current, ...puladosRef.current]);
    if (orderRef.current) protegidos.add(orderRef.current.id);
    const fixo = pedidoInicial?.id ?? pedidoInicialRef.current?.id;
    if (fixo) protegidos.add(fixo);
    return pedidosDevolviveisPorFiltro(loteRef.current, efetivosRef.current, {
      sizeFila: queue.size,
      termosGalpao: termosGlobais(globaisRef.current),
      protegidos,
    });
  };

  const mesaOcupada = () => puxandoRef.current || completingRef.current || imprimindoRef.current;

  /** Há troca esperando a mesa liberar (a última sempre acaba aplicada). */
  const filtroPendenteRef = useRef(false);
  consumirPendenteRef.current = () => {
    if (!filtroPendenteRef.current || mesaOcupada()) return;
    filtroPendenteRef.current = false;
    trocarFiltroDevolvendoRef.current();
  };

  /**
   * Troca explícita de filtro (ou entrada com data escolhida). O claim do
   * servidor (`lote()`) já devolve a posse que ficou fora do recorte; o client
   * só devolve ANTES quando não há claim que faça isso: mesa presa em lista
   * impressa (`getMeusPedidos`) ou filtro que o servidor não enxerga (só
   * "só únicos"). Ordem: devolver → puxar, no máximo uma de cada por troca.
   * Falha ao devolver não aborta a troca (o claim segue; a posse no servidor
   * conta sem filtro, então não acumula). Mesa ocupada além da espera: a troca
   * fica PENDENTE e é aplicada quando ela liberar.
   */
  const trocarFiltroDevolvendo = () => {
    const meu = ++filtroSeqRef.current;
    const rodar = async () => {
      // Outra troca chegou depois: ela calcula tudo de novo com o filtro mais novo.
      if (meu !== filtroSeqRef.current) return;
      // Um lote de fundo/complete/impressão em voo: espera (e o claim dele não
      // re-reserva o que devolvermos).
      for (let i = 0; i < 100 && mesaOcupada(); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (meu !== filtroSeqRef.current) return;
      if (mesaOcupada()) {
        filtroPendenteRef.current = true; // consumida ao liberar (finally do puxarLote/complete/impressão)
        return;
      }
      filtroPendenteRef.current = false;
      const f = efetivosRef.current;
      const servidorRecorta =
        !!(f.dateFrom || f.dateTo || f.includeProducts?.length || f.excludeProducts?.length || f.mistosProdutos?.length);
      const presaEmLista = presaNaListaRef.current || loteRef.current.some((o) => !!o.listaEm);
      const { ids, porMotivo } = !servidorRecorta || presaEmLista ? devolviveisPorFiltro() : { ids: [], porMotivo: null };
      if (ids.length === 0 || !porMotivo) {
        await puxarLote({ preservarAtual: true, porFiltro: true });
        return;
      }
      let chamouPuxar = false;
      puxandoRef.current = true; // segura os lotes de fundo até o claim abaixo assumir
      try {
        let devolveu = false;
        try {
          await devolverLote(ids);
          devolveu = true;
        } catch {
          // Segue pro claim: o erro só aparece se ele também falhar (o próprio puxarLote avisa).
        }
        if (devolveu) {
          const foram = new Set(ids);
          const resto = loteRef.current.filter((o) => !foram.has(o.id));
          loteRef.current = resto;
          setLote(resto);
          for (const id of foram) iniciadosRef.current.delete(id);
          showNotice(avisoDevolvidosPorFiltro(porMotivo));
        }
        // Ocupou no meio (complete/impressão): o claim fica pendente.
        if (completingRef.current || imprimindoRef.current) {
          filtroPendenteRef.current = true;
          return;
        }
        if (meu !== filtroSeqRef.current) return; // a troca mais nova puxa
        chamouPuxar = true;
        await puxarLote({ preservarAtual: true, porFiltro: true, forcar: true });
      } finally {
        // O `puxarLote` solta a trava no próprio finally; se nem chegou lá, solta aqui.
        if (!chamouPuxar) {
          puxandoRef.current = false;
          setTimeout(() => consumirPendenteRef.current(), 0);
        }
      }
    };
    filtroFilaRef.current = filtroFilaRef.current.then(rodar, rodar).catch(() => undefined);
  };
  trocarFiltroDevolvendoRef.current = trocarFiltroDevolvendo;

  /**
   * "Imprimir e reservar" do Filtro Mistos: aplica o filtro escolhido no modal e
   * puxa a lista nova no servidor (`lote` com `novaLista`), devolvendo os pedidos
   * que ficaram REALMENTE com ela. O carimbo e a impressão são do modal. Mesmos
   * erros do "Tirar nova lista" (limite de listas, produto reservado, fila vazia).
   */
  const reservarMistos = async (
    f: QueueFilters,
    extra?: { imagens: Record<string, string | null>; exclusoesGlobais?: ExclusoesGlobais },
  ): Promise<ReservaMistosResultado> => {
    // `imprimindoRef` já vem ligado pelo modal (segura o `lote()` de fundo durante todo o fluxo).
    if (puxandoRef.current || completingRef.current) {
      return { ok: false, motivo: "Aguarde terminar a operação atual (a mesa está sendo atualizada) e tente de novo. Nada foi reservado." };
    }
    if (extra) {
      setMistosImagens(extra.imagens);
      if (extra.exclusoesGlobais) {
        globaisRef.current = extra.exclusoesGlobais;
        setExclusoesGlobais(extra.exclusoesGlobais);
      }
    }
    // Estampa que já está numa lista em aberto não entra na lista nova.
    const prep = prepararFiltroDaNovaLista(f, loteRef.current, queue.size);
    if (!prep.ok) return { ok: false, motivo: prep.motivo };
    return reservarComRollback(
      {
        filtrosAnteriores: filtersRef.current,
        aplicarFiltro: (x) => aplicarFiltros(x, { puxar: false }),
        puxar: () => puxarLote({ preservarAtual: true, novaLista: true, reserva: true }),
        idsNaMesa: () => [...(orderRef.current ? [orderRef.current.id] : []), ...iniciadosRef.current],
        traduzirErro: (e) => {
          const motivo = motivoDaFalhaDoLote(e);
          if (motivo) return motivo;
          if (e instanceof Error && e.message === NEXUS_SEM_NOVA_LISTA) {
            return "O servidor ainda não sabe tirar lista nova. Peça pra atualizar o Nexus. Nada foi reservado.";
          }
          return `Não deu pra reservar: ${e instanceof Error ? e.message : String(e)}. Nada foi impresso.`;
        },
      },
      prep.f,
    );
  };

  /** Recorte de data de emissão escolhido no seletor — null = todas. */
  const dataSel: RecorteData =
    filters.dateFrom || filters.dateTo ? { de: filters.dateFrom, ate: filters.dateTo } : null;
  /**
   * Datas do LOTE DELA pro seletor "Data" (relato de campo de 28/08: com um
   * filtro de produto ativo o seletor não deixava escolher a data; na ordem
   * inversa — data antes do filtro — funcionava).
   *
   * O `/separacao/queue-dates` enumera só a fila `ready` SEM DONO. Quando ela
   * aplica um filtro de produto, o `claimLote` que vem junto puxa pro lote dela
   * exatamente os pedidos que casam — eles saem da fila, e a fila que sobra
   * pode não ter mais nenhum dia daquele produto. O menu vinha então só com
   * "Todos (0)" ou com dias que não são os do lote na frente dela: nada pra
   * clicar. Sem filtro de produto a fila continua cheia, e por isso a ordem
   * inversa nunca falhou.
   *
   * O lote dela é a outra metade do que ela pode recortar, e já está em
   * memória — o seletor passa a somar as duas origens.
   */
  const datasDoLoteDela = useMemo(() => datasDoLote(lote, filtrosEfetivos, queue.size), [lote, filtrosEfetivos, queue.size]);
  const escolherData = (r: RecorteData) =>
    aplicarFiltros({ ...filters, dateFrom: r?.de, dateTo: r?.ate });

  /**
   * Carimba `listaEm`/`listaId` no lote EM MEMÓRIA depois que a folha foi
   * impressa. O servidor já gravou; isto é só pra sidebar mostrar "lista
   * impressa" na hora, sem esperar o próximo `puxarLote`.
   */
  const marcarLotePresoLocalmente = useCallback((ids: string[], listaId: string | null) => {
    const alvo = new Set(ids);
    const agora = new Date().toISOString();
    setLote((atual) =>
      atual.map((o) => (alvo.has(o.id) && !o.listaEm ? { ...o, listaEm: agora, listaId } : o)),
    );
    // O pedido da MESA é outro objeto (state `order`): carimba ele também,
    // senão o guard do "Devolver" via `orderRef` não enxerga a lista.
    setOrder((o) => (o && alvo.has(o.id) && !o.listaEm ? { ...o, listaEm: agora, listaId } : o));
  }, []);

  /** Pedidos do lote com lista impressa — o banner e o chip da sidebar. */
  const comLista = lote.filter((o) => !!o.listaEm);
  const resumoListas = useMemo(() => resumirListas(lote, listasDoServidor), [lote, listasDoServidor]);
  /** Pedidos das listas fora da mesa (na fila ou em outra mesa) — vira alerta dentro da barra. */
  const foraDaMesa = listasEscapadas.reduce((n, l) => n + escapados(l), 0);
  /** Já teve lista nesta mesa: lote vazio = "terminou as listas", não "fila vazia". */
  const teveListaRef = useRef(false);
  if (comLista.length > 0) teveListaRef.current = true;

  const operadora = nomeDaOperadora(getOperadorEmail() ?? getOperadorNome());

  return (
    <div style={page}>
      <AmbientBackground />
      <header style={topBar}>
        <BackButton onClick={handleBack} />
        <div style={titleWrap}>
          <span style={kickerStyle}>― {kicker} ―</span>
          <h1 style={titleStyle}>{title}</h1>
        </div>
        {/* Segunda porta pro Picking Geral, no lugar em que a operadora já
            procura (ao lado de Filtros/Histórico). O chip da sidebar continua
            lá — este existe porque "não achei o Picking" foi relato de campo, e
            uma porta no topo não depende de largura de sidebar nem de a coluna
            do lote estar visível. */}
        <button style={topBarBtn} onClick={() => setPickingOpen(true)}>
          🖨 Picking Geral
        </button>
        {reposicao.suporte && <BotaoPedirReposicao meus={reposicao.meus} onClick={() => setReposicaoOpen(true)} />}
        {queue.mode === "total" && !pedidoInicial && (
          <SeletorQuantidadeMistos valor={quantidadeMistos} onChange={setQuantidadeMistos} semLimite={semLimiteMistos} />
        )}
        {podeFiltrar && (
          <button style={topBarBtn} onClick={() => setGalpaoOpen(true)}>
            Filtro{termosDoGalpao.length > 0 ? ` (${termosDoGalpao.length})` : ""}
          </button>
        )}
        <button style={topBarBtn} onClick={() => setHistoryOpen(true)}>
          🕐 Histórico
        </button>
        <button style={topBarBtn} onClick={() => setListasOpen(true)}>
          📋 Listas impressas
        </button>
        <OperatorChip />
        <MesaStatus
          connected={rfid.connected}
          host={rfid.host}
          onReconnect={() => void rfid.reconnect()}
        />
      </header>

      {SHADOW && (
        <div style={shadowBanner}>
          MODO SHADOW — rodando em paralelo ao pós-venda; não é sistema-de-registro.
        </div>
      )}
      {!rfid.connected && (
        <div style={mesaDownBanner}>
          {descricaoMesaDesconectada(rfid.host, rfid.lastError)}. A leitura volta sozinha ao reconectar.{" "}
          <button style={inlineReconnect} onClick={() => void rfid.reconnect()}>
            tentar agora
          </button>
        </div>
      )}
      {extras.length > 0 && (
        <div style={extrasBanner}>
          ⛔{" "}
          {extras.length === 1
            ? "1 peça sobressalente na mesa: "
            : `${extras.length} peças sobressalentes na mesa: `}
          <strong>
            {extras
              .slice(0, 3)
              .map((x) => `${x.label} (…${x.epc.slice(-4)})`)
              .join(", ")}
            {extras.length > 3 ? ` +${extras.length - 3}` : ""}
          </strong>
          . Tire do alcance da antena (pode ser uma pilha ao lado) e aperte <strong>R</strong>.
          Pra concluir com ela sobrando na mesa, use <strong>Liberar com supervisor (K)</strong>.
        </div>
      )}
      {avisoAwb && (
        <div style={avisoAwbBanner} onClick={() => setAvisoAwb(null)}>
          <span>
            ⛔ AWB {avisoAwb.awb} já foi coletado pela J&amp;T em {fmtDataHora(avisoAwb.primeiroScanEm)} — pacote
            duplicado. Avise o supervisor antes de embalar.
          </span>
          <button
            type="button"
            style={avisoAwbDismissBtn}
            onClick={(e) => {
              e.stopPropagation();
              setAvisoAwb(null);
            }}
          >
            Ciente (Esc)
          </button>
        </div>
      )}
      {reject && extras.length === 0 && <div style={rejectBanner}>⚠ {reject}</div>}
      {notice && <div style={noticeBanner}>ℹ {notice}</div>}
      {pedidoSaiu && !order && <div style={rejectBanner}>⚠ {AVISO_PEDIDO_SAIU}</div>}
      {(comLista.length > 0 || listasEscapadas.length > 0) && (
        <BarraListas
          resumo={resumoListas}
          fora={foraDaMesa}
          recuperando={recuperandoListas}
          onRecuperar={() => void recuperarListasEscapadas()}
          onReimprimir={() => setListasOpen(true)}
          onNovaLista={
            queue.mode === "total" && comLista.length > 0 && !pedidoInicial ? () => void tirarNovaLista() : undefined
          }
          tirandoLista={tirandoLista}
          onDevolver={comLista.length > 0 ? abrirDevolverLista : undefined}
        />
      )}

      <div style={layoutRow}>
        <LoteSidebar
          queue={queue}
          lote={visiveis}
          todos={lote}
          busca={busca}
          onBusca={setBusca}
          listaSel={listaSel}
          onListaSel={setListaSel}
          resumoListas={resumoListas}
          limiteListas={limiteListas}
          pulados={pulados}
          ocultos={ocultos}
          ocultosPorMotivo={ocultosPorMotivo}
          onVerTodasAsDatas={() => aplicarFiltros({ ...filters, dateFrom: undefined, dateTo: undefined })}
          restantes={restantes}
          atualId={order?.id ?? null}
          carregando={phase === "loading"}
          filters={filtrosLocais}
          data={dataSel}
          datasDoLote={datasDoLoteDela}
          emConferencia={emConferenciaForaDoFiltro}
          onSelecionar={selecionarPedido}
          onEscolherData={escolherData}
          onAlternarSoUnicos={() => aplicarFiltros({ ...filters, soUnicos: filters.soUnicos ? undefined : true })}
          onPickingGeral={() => setPickingOpen(true)}
          podeFiltrarMistos={queue.mode === "total" && !pedidoInicial}
          mistosProdutos={mistosAtivos}
          mistosImagens={imagensMistos}
          onAbrirFiltroMistos={() => {
            setFiltersAba("mistos");
            setFiltersOpen(true);
          }}
          onDesligarFiltroMistos={desligarFiltroMistos}
          faltaIds={faltaIds}
          nEmFalta={idsDevolviveisEmFalta.length}
          onDevolverEmFalta={podeDevolverEmFalta ? () => setDevolverFaltaOpen(true) : undefined}
          devolvendoFalta={devolvendoFalta}
        />
        <main style={main}>
          {phase === "loading" && <Centered>Puxando próximo pedido…</Centered>}
          {phase === "error" && (
            <Centered>
              <div style={errorBox}>{error}</div>
              {queue.mode === "total" && <SeletorQuantidadeMistos valor={quantidadeMistos} onChange={setQuantidadeMistos} semLimite={semLimiteMistos} />}
              <button style={primaryBtn} onClick={() => void puxarLote()}>
                Tentar de novo
              </button>
            </Centered>
          )}
          {phase === "empty" && teveListaRef.current && lote.length === 0 && !temRecorte && (
            <Centered>
              <div style={emptyTitle}>Você terminou suas listas.</div>
              <p style={emptyText}>Tire uma nova lista ou volte pra fila.</p>
              <div style={{ display: "flex", gap: 10 }}>
                {queue.mode === "total" && !pedidoInicial && (
                  <button style={primaryBtn} onClick={() => void tirarNovaLista()} disabled={tirandoLista}>
                    {tirandoLista ? "Puxando…" : "➕ Tirar nova lista"}
                  </button>
                )}
                <button style={ghostBtn} onClick={handleBack}>
                  Voltar pra fila
                </button>
              </div>
            </Centered>
          )}
          {phase === "empty" && !(teveListaRef.current && lote.length === 0 && !temRecorte) && (
            <Centered>
              <div style={emptyTitle}>{ocultos > 0 ? "Nada visível no filtro" : "Fila vazia"}</div>
              <p style={emptyText}>
                {ocultos > 0
                  ? `Você tem ${lote.length} ${lote.length === 1 ? "pedido" : "pedidos"} no lote, ${ocultos === lote.length ? "todos" : `${ocultos}`} fora do filtro atual (${partesDosOcultos(ocultosPorMotivo).map((p) => p.texto).join(" · ")}).`
                  : restantes && restantes > 0
                    ? `Seu lote acabou, mas ainda há ${restantes} na fila — procure de novo.`
                    : emptyHint}
              </p>
              {temRecorte && (
                <p style={emptyText}>
                  Filtro ativo (data e/ou produto) — ele recorta o que entra no lote e o que
                  aparece aqui.{" "}
                  {podeFiltrar && (
                    <button style={inlineReconnect} onClick={() => setGalpaoOpen(true)}>
                      revisar filtro
                    </button>
                  )}
                </p>
              )}
              {queue.mode === "total" && <SeletorQuantidadeMistos valor={quantidadeMistos} onChange={setQuantidadeMistos} semLimite={semLimiteMistos} />}
              <button style={primaryBtn} onClick={() => void puxarLote()}>
                Procurar de novo
              </button>
            </Centered>
          )}
          {phase === "separating" && !order && pedidoSaiu && <Centered>{AVISO_PEDIDO_SAIU}</Centered>}
          {phase === "separating" && order && (
            <OrderView
              order={order}
              progress={progressRef.current}
              extras={extras}
              completing={completing}
              exigirSupervisor={exigirSupervisor}
              filtroMistos={filtroMistos}
              podePular={visiveis.length > 1}
              onComplete={() => void finish()}
              onRestart={restartLeitura}
              onSkip={() => void devolverAtual()}
              onSoltar={podeSoltarSemPin(order, getOperadorSub()) ? () => setSoltarOpen(true) : undefined}
              onPular={pularAtual}
              onSupervisor={liberarOuConcluir}
              onFaltantes={() => setFaltantesOpen(true)}
              galpao={exclusoesGlobais}
              onFaltou={(it) => {
                setFaltouNivel("bancada");
                setFaltouItem(it);
              }}
              onVoltou={(t) => void voltouTermo(t)}
            />
          )}
        </main>
        {phase === "separating" && order && (
          <ReadLogPanel entries={logRef.current} extras={extras} reading={rfid.connected} />
        )}
      </div>

      {supervisorOpen && (
        <SupervisorModal
          faltantes={serverFaltantes ?? faltantes()}
          sobressalentes={extras.map((x): SobressalenteInfo => ({ epc: x.epc, label: x.label }))}
          onCancel={() => {
            setSupervisorOpen(false);
            setServerFaltantes(null);
          }}
          onConfirm={supervisorConfirm}
        />
      )}
      {soltarOpen && order && (
        <SoltarPedidoDialog numero={order.numero} onConfirm={soltarAtual} onCancel={() => setSoltarOpen(false)} />
      )}
      {devolverListaOpen && (
        <SupervisorModal
          faltantes={[]}
          contexto={{
            titulo: "Devolver a lista impressa",
            descricao: (() => {
              const n = idsDaDevolucao(loteRef.current, devolverEscolha).length;
              return `A lista fica com quem imprimiu até o fim do dia. Devolver ${n === 1 ? "o pedido que sobrou" : `os ${n} pedidos que sobraram`} pra fila antes disso precisa da chave do supervisor. A folha impressa perde a validade.`;
            })(),
            motivosRapidos: ["Lista impressa sem o filtro", "Troca de mesa / turno", "Peças não vão chegar hoje"],
            botao: devolverEscolha === TODAS_AS_LISTAS ? "Devolver lista" : "Devolver só esta lista",
            extra: (
              <EscolhaListaDevolucao
                listas={listasDoLote(loteRef.current)}
                total={loteRef.current.length}
                valor={devolverEscolha}
                onChange={setDevolverEscolha}
              />
            ),
          }}
          onCancel={() => setDevolverListaOpen(false)}
          onConfirm={devolverListaConfirm}
        />
      )}
      {confirmFaltam !== null && (
        <ConfirmDialog
          tom="warning"
          titulo={(() => {
            const n = confirmFaltam.reduce((a, f) => a + f.faltam, 0);
            return `Faltam ${n} ${n === 1 ? "peça" : "peças"} neste pedido`;
          })()}
          mensagem="Concluir a separação mesmo assim? As peças abaixo vão ficar como faltantes."
          detalhes={confirmFaltam.map((f) => ({
            label: f.nome ?? "Item",
            meta: f.tamanho,
            valor: `falta ${f.faltam}`,
          }))}
          confirmarLabel="Concluir com faltantes"
          cancelarLabel="Voltar"
          onCancel={() => setConfirmFaltam(null)}
          onConfirm={() => {
            setConfirmFaltam(null);
            void finish();
          }}
        />
      )}
      {historyOpen && <SeparacaoHistoryModal onClose={() => setHistoryOpen(false)} />}
      {listasOpen && (
        <ListasImpressasModal
          onClose={() => setListasOpen(false)}
          onRecuperado={() => {
            // Recuperar lista = ver a lista: um recorte antigo (data/produto) não
            // pode esconder o que acabou de voltar pra mesa.
            aplicarFiltros(emptyFilters());
            void puxarLote();
          }}
        />
      )}
      {reposicaoOpen && reposicao.suporte && (
        <PedirReposicaoModal
          tamanhoFila={tamanhoReposicao}
          pedidosMesa={lote}
          meus={reposicao.meus}
          onRecarregarMeus={reposicao.recarregar}
          onClose={fecharReposicao}
        />
      )}
      {pickingOpen && (
        <PickingGeralModal
          queue={queue}
          filters={filtrosLocais}
          // Nova lista: só a lista em montagem (sem o recorte de exibição —
          // o servidor já aplicou os filtros no claim). Senão, o lote visível.
          // Entrega em mãos fica fora da folha (ela separa pessoalmente) e,
          // por tabela, fora do carimbo `marcarListaImpressa`.
          loteBruto={novaLista ?? visiveis.filter((o) => !o.entregaEmMaos)}
          listas={novaLista ? [] : listasDoPicking}
          emConferencia={novaLista || emConferenciaForaDoFiltro?.entregaEmMaos ? null : emConferenciaForaDoFiltro}
          operadora={operadora}
          exclusoesGlobais={termosDoGalpao}
          termosFalta={termosFalta}
          onListaImpressa={marcarLotePresoLocalmente}
          onImprimindo={(v) => {
            imprimindoRef.current = v;
            if (!v) consumirPendenteRef.current();
          }}
          onLimparFiltros={() => aplicarFiltros(emptyFilters())}
          rotuloLote={novaLista ? `Nova lista (${novaLista.length})` : undefined}
          onClose={() => {
            setPickingOpen(false);
            setNovaLista(null);
          }}
        />
      )}
      {faltantesOpen && order && (
        <ItensFaltantesModal
          order={order}
          lidos={new Map([...progressRef.current].map(([id, p]) => [id, p.count]))}
          onMarcado={() => {
            setFaltantesOpen(false);
            showNotice(
              "Itens faltantes marcados. O pedido saiu da fila e o cliente foi avisado; a supervisão resolve pelo Nexus.",
            );
            // O pedido saiu da fila ⇒ repõe o lote (ele não volta na resposta).
            void puxarLote();
          }}
          onClose={() => setFaltantesOpen(false)}
        />
      )}
      {devolverFaltaOpen && (
        <ConfirmDialog
          titulo="Devolver pedidos com peça em falta"
          mensagem={`Devolver ${idsDevolviveisEmFalta.length} ${idsDevolviveisEmFalta.length === 1 ? "pedido com peça em falta" : "pedidos com peça em falta"} pra fila? Eles voltam quando a peça for reposta.`}
          confirmarLabel="Devolver"
          tom="warning"
          onConfirm={() => void devolverEmFaltaConfirmar()}
          onCancel={() => setDevolverFaltaOpen(false)}
        />
      )}
      {faltouItem && (
        <ConfirmDialog
          titulo="Peça em falta"
          mensagem={
            <span style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <span>{`Marcar ${rotuloDoItem(faltouItem)} em falta pro galpão inteiro?`}</span>
              {exclusoesGlobais?.aceitaNivel && exclusoesGlobais.podeMarcarFabrica && (
                <span style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    style={faltouNivel === "bancada" ? faltaNivelOn : faltaNivelOff}
                    onClick={() => setFaltouNivel("bancada")}
                  >
                    Faltou na bancada
                  </button>
                  <button
                    type="button"
                    style={faltouNivel === "fabrica" ? faltaNivelOn : faltaNivelOff}
                    onClick={() => setFaltouNivel("fabrica")}
                  >
                    Acabou na fábrica
                  </button>
                </span>
              )}
            </span>
          }
          confirmarLabel="Marcar em falta"
          tom="warning"
          onConfirm={() => void faltouConfirmar()}
          onCancel={() => setFaltouItem(null)}
        />
      )}
      {galpaoOpen && (
        <FiltroGalpaoModal
          exclusoesIniciais={exclusoesGlobais}
          canal={queue.canal}
          onSalvando={marcarEscritaPropria}
          onAviso={showNotice}
          onAplicado={(l) => {
            globaisRef.current = l;
            setExclusoesGlobais(l);
            aplicarFiltros(filtersRef.current);
          }}
          onClose={() => setGalpaoOpen(false)}
        />
      )}
      {filtersOpen && (
        <PickingFiltersModal
          soMistos
          filters={filters}
          queue={queue}
          lote={lote}
          exclusoesGlobaisIniciais={exclusoesGlobais}
          onSalvandoExclusao={marcarEscritaPropria}
          abaInicial={filtersAba}
          onReservarMistos={queue.mode === "total" && !pedidoInicial ? reservarMistos : undefined}
          jaTirados={jaTiradosMistos}
          onRecarregarPedidos={async () => (await getMeusPedidos()).orders}
          onAviso={showNotice}
          onListaImpressa={marcarLotePresoLocalmente}
          onImprimindo={(v) => {
            imprimindoRef.current = v;
            if (!v) consumirPendenteRef.current();
          }}
          onApply={(f, extra) => {
            if (extra) {
              setMistosImagens(extra.imagens);
              if (extra.exclusoesGlobais) {
                // Já vale pro `puxarLote` do aplicarFiltros logo abaixo.
                globaisRef.current = extra.exclusoesGlobais;
                setExclusoesGlobais(extra.exclusoesGlobais);
              }
            }
            aplicarFiltros(f);
            setFiltersOpen(false);
          }}
          onClear={() => {
            aplicarFiltros(emptyFilters());
            setFiltersOpen(false);
          }}
          onClose={() => setFiltersOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * Console de leitura ao vivo (coluna direita — o espaço que sobrava): cada tag
 * que o leitor viu e COMO foi resolvida (peça do pedido, sobressalente, não
 * identificada). É o feedback visual que a operadora tinha no posvenda.
 */
function ReadLogPanel({
  entries,
  extras,
  reading,
}: {
  entries: LogEntry[];
  extras: ExtraTag[];
  reading: boolean;
}) {
  return (
    <aside style={logPanel}>
      <div style={logHeader}>
        <span style={{ ...logDot, background: reading ? "var(--success-dot)" : "var(--danger-text)" }} />
        <span style={logTitle}>Leitura ao vivo</span>
        <span style={logCount}>{entries.length > 0 ? `${entries.length}` : ""}</span>
      </div>
      {/* Sobressalentes PINADOS fora do scroll: num pedido grande a entrada ⛔
          afunda no console conforme chegam leituras — a dor do legado era caçar
          item a item qual peça sobrou. Aqui a peça errada fica cravada no topo,
          com foto quando dá, até a operadora tirar da mesa e reiniciar (R). */}
      {extras.length > 0 && (
        <div style={extrasPinned}>
          <div style={extrasPinnedTitle}>
            ⛔ Tire da mesa ({extras.length})
          </div>
          {extras.map((x) => (
            <div key={x.epc} style={extrasPinnedItem}>
              {x.imagemUrl && (
                <FotoPeca src={miniatura(x.imagemUrl) ?? x.imagemUrl} style={extrasPinnedThumb} />
              )}
              <div style={extrasPinnedBody}>
                <span style={extrasPinnedLabel}>{x.label}</span>
                <span style={extrasPinnedKind}>
                  {x.kind === "excedente"
                    ? "unidade a MAIS deste pedido"
                    : x.kind === "alheia"
                      ? `Não é deste pedido — ${x.label} não está na lista`
                      : "tag não identificada"}
                </span>
                {x.kind === "alheia" && x.parecidoNome && (
                  <span style={extrasPinnedSimilar}>O pedido pede: {x.parecidoNome}</span>
                )}
                {x.kind !== "desconhecida" && x.fonte && (
                  <span style={extrasPinnedSimilar}>
                    {fonteConfiavel(x.fonte)
                      ? `Identificada pela ${rotuloFonte(x.fonte)} — a etiqueta impressa.`
                      : `Identificada pelo ${rotuloFonte(x.fonte)}, não pela iTAG — pode estar errada. Aperte R pra consultar de novo.`}
                  </span>
                )}
                <span style={logEpc}>{x.epc}</span>
              </div>
            </div>
          ))}
          <span style={extrasPinnedHint}>
            Depois de tirar, aperte R pra reler. Se a peça não está na mesa, ela está perto da antena — afaste a pilha.
          </span>
        </div>
      )}
      <div className="thin-scroll" style={logList}>
        {entries.length === 0 && (
          <span style={logEmpty}>
            Aproxime as peças da mesa — cada tag lida aparece aqui com o que ela é.
          </span>
        )}
        {entries.map((e) => (
          <div key={`${e.epc}-${e.ts}`} style={logEntryStyle(e.status)}>
            <div style={logEntryTop}>
              <span style={logStatusIcon}>
                {e.status === "ok" ? "✓" : e.status === "extra" ? "⛔" : "?"}
              </span>
              <span style={logDesc}>{e.desc}</span>
            </div>
            <div style={logMetaRow}>
              <span style={logEpc}>
                {e.epc}
                {e.fonte ? ` · ${rotuloFonte(e.fonte)}` : ""}
              </span>
              <span style={logTime}>
                {new Date(e.ts).toLocaleTimeString("pt-BR", {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

/**
 * Sidebar do LOTE (0.9.0): os pedidos QUE JÁ SÃO DELA, na ordem da fila. Antes
 * esta coluna mostrava a fila inteira e cada pedido exigia um claim; agora a
 * operadora entra na fila, recebe o lote e a coluna é a lista dela — clicar num
 * card só decide qual vem agora (nada de ida ao servidor, nada de disputa com
 * outra estação). O contador da fila (o que ainda não tem dono) abre o
 * Picking Geral, e o seletor "Data" recorta tudo por dia de emissão.
 */
/**
 * Sidebar redimensionável: a operadora arrasta a borda direita e a largura
 * fica gravada na estação. Duplo clique na borda volta ao padrão. O fit dos
 * cards de itens já observa a própria área (ResizeObserver), então ele se
 * refaz sozinho enquanto ela arrasta.
 */
function useLarguraSidebar() {
  const [largura, setLargura] = useState<number>(() => lerLarguraSidebar());
  const [arrastando, setArrastando] = useState(false);
  const [sobre, setSobre] = useState(false);
  const arrasto = useRef<{ x0: number; w0: number } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    arrasto.current = { x0: e.clientX, w0: largura };
    setArrastando(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const a = arrasto.current;
    if (!a) return;
    setLargura(limitarLargura(a.w0 + (e.clientX - a.x0)));
  };
  const terminar = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!arrasto.current) return;
    arrasto.current = null;
    setArrastando(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setLargura((w) => {
      gravarLarguraSidebar(w);
      return w;
    });
  };
  const resetar = () => {
    setLargura(LARGURA_PADRAO);
    gravarLarguraSidebar(LARGURA_PADRAO);
  };

  const alca = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Redimensionar fila"
      title="Arraste pra redimensionar a fila · duplo clique volta ao padrão"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={terminar}
      onPointerCancel={terminar}
      onDoubleClick={resetar}
      onPointerEnter={() => setSobre(true)}
      onPointerLeave={() => setSobre(false)}
      style={{ ...sidebarAlca, ...(arrastando || sobre ? sidebarAlcaAtiva : null) }}
    />
  );
  return { largura, alca };
}

/**
 * Barra única de estado das listas impressas (0.9.92): substitui as duas faixas
 * ("fora da sua mesa" e "lista impressa de hoje"). Só apresentação — as ações
 * são as que já existiam (Listas impressas, tirar nova lista, devolver, recuperar).
 */
function BarraListas({
  resumo,
  fora,
  recuperando,
  onRecuperar,
  onReimprimir,
  onNovaLista,
  tirandoLista,
  onDevolver,
}: {
  resumo: ResumoLista[];
  fora: number;
  recuperando: boolean;
  onRecuperar: () => void;
  onReimprimir: () => void;
  onNovaLista?: () => void;
  tirandoLista: boolean;
  onDevolver?: () => void;
}) {
  const faltam = faltamNasListas(resumo);
  const outroDia = resumo.find((r) => r.deOutroDia);
  return (
    <div style={barraListas} role="status" aria-label="Estado das suas listas">
      <div style={barraListasLinha}>
        <span style={barraListasTexto}>
          <strong>Você está nas suas listas impressas</strong>
          {resumo.map((r) => (
            <span key={r.chave}>
              {" · "}
              {r.rotulo}: {r.total !== null && r.feitos !== null ? `${r.feitos} de ${r.total}` : textoProgresso(r)}
              {r.deOutroDia ? ` (de ${r.dia})` : ""}
            </span>
          ))}
          {" · "}
          <strong>faltam {faltam}</strong>
        </span>
        <span style={barraListasAcoes}>
          <button type="button" style={barraBtn} onClick={onReimprimir} title="Ver e reimprimir as listas impressas">
            🖨 Reimprimir
          </button>
          {onNovaLista && (
            <button
              type="button"
              style={barraBtn}
              onClick={onNovaLista}
              disabled={tirandoLista}
              title="Puxa pedidos novos da fila e imprime só a lista nova; a lista que está na coleta continua na mesa"
            >
              {tirandoLista ? "Puxando…" : "➕ Tirar nova lista"}
            </button>
          )}
          {onDevolver && (
            <button type="button" style={barraBtn} onClick={onDevolver} title="Devolver lista à fila (chave do supervisor)">
              Devolver listas…
            </button>
          )}
        </span>
      </div>
      {outroDia && !fora && (
        <div style={barraAlerta}>
          ⚠ Há lista de {outroDia.dia}: ela continua com você — retome ou peça ao supervisor pra devolver.
        </div>
      )}
      {fora > 0 && (
        <div style={barraAlerta}>
          🚨 {fora} {fora === 1 ? "pedido da sua lista está" : "pedidos da sua lista estão"} fora da sua mesa — eles são
          seus até o fim do dia.{" "}
          <button type="button" style={barraBtn} disabled={recuperando} onClick={onRecuperar}>
            {recuperando ? "recuperando…" : "Recuperar agora"}
          </button>
        </div>
      )}
    </div>
  );
}

function LoteSidebar({
  queue,
  lote,
  todos,
  resumoListas,
  limiteListas,
  pulados,
  ocultos,
  ocultosPorMotivo,
  onVerTodasAsDatas,
  restantes,
  atualId,
  filters,
  data,
  datasDoLote,
  emConferencia,
  onSelecionar,
  onEscolherData,
  onAlternarSoUnicos,
  onPickingGeral,
  mistosProdutos,
  mistosImagens,
  onAbrirFiltroMistos,
  onDesligarFiltroMistos,
  podeFiltrarMistos,
  faltaIds,
  nEmFalta,
  onDevolverEmFalta,
  devolvendoFalta,
  carregando,
  busca,
  onBusca: setBusca,
  listaSel,
  onListaSel: setListaSel,
}: {
  /** Lote ainda vindo do servidor: a lista vazia diz "carregando", não "lote vazio". */
  carregando?: boolean;
  queue: { mode: SeparationMode; size: string; sizes: string[]; canal?: CanalSeparacao };
  /** JÁ na ordem local e JÁ filtrado — a sidebar não recorta nada por conta. */
  lote: Order[];
  /** Lote INTEIRO (sem os filtros de exibição): a busca olha aqui, senão pedido recuperado fora do recorte "some". */
  todos: Order[];
  /** Uma linha por lista impressa do lote (vazio = sem lista). */
  resumoListas: ResumoLista[];
  /** Teto de listas abertas quando o servidor já informou; null = não sei. */
  limiteListas: number | null;
  /** Ids pulados (mostrados no fim, com marca). */
  pulados: Set<string>;
  /** Pedidos do lote escondidos pelo filtro — contados no rodapé. */
  ocultos: number;
  /** Os mesmos ocultos, por motivo (data, produto em falta, filtro de produto…). */
  ocultosPorMotivo: OcultosPorMotivo;
  /** Limpa só o filtro de DATA (o resto do recorte fica). */
  onVerTodasAsDatas: () => void;
  restantes: number | null;
  atualId: string | null;
  filters: QueueFilters;
  data: RecorteData;
  /** Datas do lote DELA (o `queue-dates` só enxerga a fila sem dono). */
  datasDoLote: QueueDatesResponse;
  /** Pedido da mesa que ficou fora do recorte — mostrado à parte, no topo. */
  emConferencia: Order | null;
  onSelecionar: (o: Order) => void;
  onEscolherData: (r: RecorteData) => void;
  onAlternarSoUnicos: () => void;
  onPickingGeral: () => void;
  /** Fila de mistos: o botão do Filtro Mistos aparece pra toda separadora, mesmo sem nada marcado (é a única entrada do modal). */
  podeFiltrarMistos: boolean;
  /** Produtos do Filtro Mistos ativo (vazio = botão desligado). */
  mistosProdutos: string[];
  mistosImagens: Record<string, string | null>;
  onAbrirFiltroMistos: () => void;
  /** Desliga o filtro na hora, sem abrir o modal e sem devolver pedido. */
  onDesligarFiltroMistos: () => void;
  /** Pedidos do lote com peça em falta no galpão (selo no card). */
  faltaIds: ReadonlySet<string>;
  /** Quantos deles dá pra devolver (fora o da mesa e os iniciados). */
  nEmFalta: number;
  /** Ausente = o nexus não aceita a rota (botão escondido). */
  onDevolverEmFalta?: () => void;
  devolvendoFalta: boolean;
  /** Termo da busca (estado do runner: o "próximo" depois de concluir/pular o respeita). */
  busca: string;
  onBusca: (v: string) => void;
  listaSel: string | null;
  onListaSel: (v: string | null) => void;
}) {
  const [mistosAberto, setMistosAberto] = useState<boolean>(lerMistosPainelAberto);
  const alternarMistos = () => {
    setMistosAberto((v) => {
      gravarMistosPainelAberto(!v);
      return !v;
    });
  };
  const termo = normalizarTermo(busca);
  // Busca LOCAL: o lote inteiro já está em memória com os itens (até 50 nos
  // mistos) — ir ao servidor pra filtrar essa lista seria latência à toa.
  // Com termo, busca no lote INTEIRO (ignora data/produto do filtro): a
  // operadora que recuperou a lista impressa e não achava o pedido estava
  // com um recorte antigo escondendo (04/09).
  const presaEmListas = resumoListas.length > 0;
  // Chip de lista (só exibição): some se a lista acabou.
  const listaAtiva = presaEmListas && resumoListas.some((r) => r.chave === listaSel) ? listaSel : null;
  const visiveisBusca = termo.length === 0 ? lote : todos.filter((o) => casaBusca(o, termo));
  const visiveis = listaAtiva ? visiveisBusca.filter((o) => chaveDaLista(o) === listaAtiva) : visiveisBusca;
  const pendentesListas = resumoListas.reduce((n, r) => n + r.pendentes, 0);
  const totalListas = resumoListas.every((r) => r.total !== null)
    ? resumoListas.reduce((n, r) => n + (r.total ?? 0), 0)
    : null;
  const regraListas = (() => {
    const abertas = resumoListas.length;
    const sufixo = limiteListas !== null ? ` (${abertas} de ${limiteListas} abertas)` : "";
    return `Pedido novo só entra tirando nova lista${sufixo}.`;
  })();
  const comLista = todos.filter((o) => !!o.listaEm).length; // lote inteiro, não o recorte
  // "Lista 1"/"Lista 2" só com duas ou mais listas na mesa (pipeline dos mistos).
  const numeroDaLista = numerarListas(todos);
  const { largura, alca } = useLarguraSidebar();

  return (
    <aside style={{ ...sidebar, width: largura }}>
      {alca}
      <div style={sidebarHeader}>
        <div style={sidebarHeaderTop}>
          <span style={sidebarTitle}>
            {presaEmListas ? "Suas listas" : `Fila ${queue.size}`} — {presaEmListas ? `${queue.size} ` : ""}
            {queue.mode === "total" ? "Mistos" : "Puro"}
            {queue.canal === "mercado_livre" ? " · Mercado Livre" : ""}
          </span>
          <span style={sidebarCount}>
            {presaEmListas && totalListas !== null
              ? `${pendentesListas}/${totalListas} pendentes`
              : carregando && lote.length === 0
                ? "carregando…"
                : `${lote.length} ${lote.length === 1 ? "pedido" : "pedidos"}`}
          </span>
          {comLista > 0 && (
            <span style={listaChip} title="Lista de picking impressa — estes pedidos ficam reservados">
              🖨 {comLista}
            </span>
          )}
        </div>
        <div style={sidebarHeaderRow}>
          <button
            style={pickingChip}
            onClick={onPickingGeral}
            title="Ver e imprimir o Picking Geral desta fila"
          >
            🖨 Picking Geral
          </button>
          <DataMenu
            queue={queue}
            filters={filters}
            doLote={datasDoLote}
            valor={data}
            onEscolher={onEscolherData}
          />
        </div>
        {resumoListas.length > 1 && (
          <div style={listaChips} role="group" aria-label="Filtrar por lista">
            <button type="button" style={listaAtiva === null ? listaChipOn : listaChipOff} onClick={() => setListaSel(null)}>
              Todas
            </button>
            {resumoListas.map((r) => (
              <button
                key={r.chave}
                type="button"
                style={listaAtiva === r.chave ? listaChipOn : listaChipOff}
                onClick={() => setListaSel(r.chave)}
                title={textoProgresso(r)}
              >
                {r.rotulo} · {r.pendentes}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          style={filters.soUnicos ? soUnicosLigado : soUnicosChip}
          onClick={onAlternarSoUnicos}
          aria-pressed={!!filters.soUnicos}
          title="Ligado: esta fila só traz pedidos de uma peça (ou peça + order bump)"
        >
          {filters.soUnicos ? "✓ Só únicos (1 peça + bump): ligado" : "Só únicos (1 peça + bump)"}
        </button>
        {podeFiltrarMistos && mistosProdutos.length === 0 && (
          <div style={mistosWrap}>
            <button type="button" style={mistosDeslig} onClick={onAbrirFiltroMistos} title="Abrir o Filtro Mistos">
              <span style={mistosSwOff} aria-hidden="true">
                <span style={mistosSwKnobOff} />
              </span>
              Filtro Mistos
            </button>
          </div>
        )}
        {mistosProdutos.length > 0 && (
          <div style={mistosWrap}>
            <button
              type="button"
              style={mistosLig}
              onClick={onDesligarFiltroMistos}
              title="Desligar o Filtro Mistos (seus pedidos continuam com você)"
            >
              <span style={mistosSw} aria-hidden="true">
                <span style={mistosSwKnob} />
              </span>
              Filtro Mistos ativo
            </button>
            <button type="button" style={mistosResumoBtn} onClick={onAbrirFiltroMistos} title="Abrir o Filtro Mistos">
              Trocar produtos
            </button>
            <button
              type="button"
              style={mistosResumoBtn}
              onClick={alternarMistos}
              aria-expanded={mistosAberto}
              title={mistosAberto ? "Recolher os produtos" : "Mostrar os produtos"}
            >
              <span>
                {mistosProdutos.length} {mistosProdutos.length === 1 ? "produto" : "produtos"}
                {ocultos > 0 ? ` · ${resumoDosOcultos(ocultosPorMotivo)}` : ""}
              </span>
              <span aria-hidden="true">{mistosAberto ? "▾" : "▸"}</span>
            </button>
            {mistosAberto && (
            <div style={mistosProdsRow}>
              {mistosProdutos.map((nome) =>
                mistosImagens[nome] ? (
                  <img
                    key={nome}
                    src={miniatura(mistosImagens[nome]) ?? undefined}
                    alt=""
                    title={nome}
                    style={mistosMini}
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span key={nome} title={nome} style={{ ...mistosMini, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 700, color: "#6b6b73" }}>
                    ?
                  </span>
                ),
              )}
            </div>
            )}
          </div>
        )}
      </div>
      <input
        style={sidebarSearch}
        value={busca}
        onChange={(e) => setBusca(e.target.value)}
        placeholder="Buscar item…"
        spellCheck={false}
      />
      <span style={sidebarHint}>
        {termo
          ? "Buscando dentro do seu lote."
          : presaEmListas && queue.mode === "total"
            ? regraListas
            : "Estes pedidos são só seus. Clique pra escolher qual vem agora, ou aperte P pra pular o da mesa."}
      </span>
      <div className="thin-scroll" style={sidebarList}>
        {/* O pedido em conferência que saiu do recorte: fica à parte, com o
            motivo à vista. Antes ele simplesmente sumia da coluna enquanto
            continuava na mesa — a operadora via um pedido que "não existia". */}
        {emConferencia && (
          <div style={cardSlot}>
            <span style={foraDoFiltroChip}>em conferência · fora do filtro</span>
            <QueueCard item={queueItemFromOrder(emConferencia, 0)} pinned />
          </div>
        )}
        {/* `cardSlot` liga `content-visibility: auto`: com 50 mistos na coluna
            (Black Friday), o navegador pula a renderização do que está fora da
            viewport em vez de montar 50 cards com 150 thumbnails. Sem cálculo
            de janela — a rolagem continua nativa e a busca continua vendo a
            lista inteira. Onde a propriedade não existe, tudo renderiza como
            antes. As fotos já sobem com `loading="lazy"`. */}
        {visiveis.map((o, i) => (
          <div key={o.id} style={cardSlot}>
            {pulados.has(o.id) && <span style={puladoChip}>pulado</span>}
            {!pulados.has(o.id) && o.entregaEmMaos && <span style={entregaChip}>Entrega em mãos</span>}
            {faltaIds.has(o.id) && <span style={faltaChip}>peça em falta</span>}
            {!pulados.has(o.id) && !o.entregaEmMaos && numeroDaLista.has(o.id) && (
              <span style={numeroListaChip}>Lista {numeroDaLista.get(o.id)}</span>
            )}
            <QueueCard
              item={queueItemFromOrder(o, i + 1)}
              pinned={o.id === atualId}
              onClick={o.id === atualId ? undefined : () => onSelecionar(o)}
            />
          </div>
        ))}
        {visiveis.length === 0 && (
          <span style={sidebarEmpty}>
            {termo ? "Nada encontrado no seu lote." : carregando ? "Carregando seus pedidos…" : "Lote vazio."}
          </span>
        )}
      </div>
      {(restantes !== null || ocultos > 0 || nEmFalta > 0) && (
        <div style={sidebarFooter}>
          {nEmFalta > 0 && (
            <div style={faltaRodape}>
              <span>
                {nEmFalta} com peça em falta
              </span>
              {onDevolverEmFalta && (
                <button type="button" style={faltaDevolverBtn} onClick={onDevolverEmFalta} disabled={devolvendoFalta}>
                  {devolvendoFalta ? "Devolvendo…" : `Devolver os ${nEmFalta} com peça em falta`}
                </button>
              )}
            </div>
          )}
          {/* Os OCULTOS são pedidos que continuam reservados pra ela — o filtro
              só some com eles da vista. Sem esta linha o lote "encolhia" sem
              explicação e ela achava que tinha perdido pedido. */}
          {ocultos > 0 && (
            <div>
              {ocultos} {ocultos === 1 ? "oculto" : "ocultos"}:{" "}
              {partesDosOcultos(ocultosPorMotivo).map((p, i) => (
                <span key={p.motivo}>
                  {i > 0 ? " · " : ""}
                  {p.texto}
                  {p.motivo === "data" && (
                    <>
                      {" "}
                      <button type="button" style={verTodosBtn} onClick={onVerTodasAsDatas}>
                        ver todos
                      </button>
                    </>
                  )}
                </span>
              ))}
            </div>
          )}
          {restantes !== null && (
            <div>
              {restantes > 0
                ? `faltam ${restantes} na fila`
                : "fila vazia — só o que está no seu lote"}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * Seletor "Data" da sidebar: uma linha por data de EMISSÃO presente na fila,
 * com quantos pedidos ela tem ("14/08/2026 (168)"), "Todos", um atalho "Até
 * ontem" e um recorte De/Até livre. Clicar num dia continua mandando
 * `dateFrom = dateTo` em tudo — lote, produtos e picking —, como sempre foi;
 * os dois caminhos novos mandam pontas independentes. Pedido de campo de
 * 15/09: a operadora dos Mistos queria atacar "os de pra trás" e o seletor só
 * dava um dia por vez ou "Todos".
 */
function DataMenu({
  queue,
  filters,
  doLote,
  valor,
  onEscolher,
}: {
  queue: { mode: SeparationMode; size: string; sizes: string[]; canal?: CanalSeparacao };
  filters: QueueFilters;
  /** Datas do lote DELA — ver `datasDoLoteDela` em `SeparacaoRunner`. */
  doLote: QueueDatesResponse;
  valor: RecorteData;
  onEscolher: (r: RecorteData) => void;
}) {
  const [aberto, setAberto] = useState(false);
  const [dados, setDados] = useState<QueueDatesResponse | null>(null);
  const [indisponivel, setIndisponivel] = useState(false);
  // Pontas em edição do bloco "De/até + Aplicar" — sincronizam com o recorte
  // atual sempre que o menu abre (efeito abaixo), não a cada tecla.
  const [de, setDe] = useState(valor?.de ?? "");
  const [ate, setAte] = useState(valor?.ate ?? "");

  // Troca de fila/filtro invalida a contagem — recarrega na próxima abertura.
  useEffect(() => setDados(null), [queue.mode, queue.size, queue.canal, filters]);

  useEffect(() => {
    if (!aberto) return;
    setDe(valor?.de ?? "");
    setAte(valor?.ate ?? "");
    let alive = true;
    // `sizes` é o BUCKET da fila (XG cobre XXG/G1/G2/G3): sem ele o seletor
    // contava só o tamanho-rótulo e mostrava menos pedidos do que a fila tem.
    getQueueDates({ mode: queue.mode, size: queue.size, sizes: queue.sizes, filters, canal: queue.canal })
      .then((d) => {
        if (!alive) return;
        setDados(d);
        setIndisponivel(false);
      })
      .catch((e) => {
        if (!alive) return;
        setDados({ dates: [], total: 0, semData: 0 });
        setIndisponivel(e instanceof ApiError && e.status === 404);
      });
    return () => {
      alive = false;
    };
  }, [aberto, queue.mode, queue.size, queue.canal, filters]);

  useEffect(() => {
    if (!aberto) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAberto(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aberto]);

  const escolher = (r: RecorteData) => {
    onEscolher(r);
    setAberto(false);
  };

  const aplicarIntervalo = () => {
    let d: string | undefined = de || undefined;
    let a: string | undefined = ate || undefined;
    // Pontas trocadas (ela escolheu "até" antes de "de", ou ao contrário) —
    // inverte em silêncio em vez de travar o "Aplicar" ou mandar um filtro
    // impossível pro servidor.
    if (d && a && d > a) [d, a] = [a, d];
    escolher(d || a ? { de: d, ate: a } : null);
  };

  // O que a operadora pode recortar = fila sem dono (servidor) + lote dela.
  // Enquanto o fetch não volta já dá pra clicar nos dias do lote.
  const datas = useMemo(() => uniaoDeDatas(dados, doLote), [dados, doLote]);
  const temContagem = dados !== null || doLote.total > 0;

  // "Até ontem": o caso de campo de 15/09 em um clique. `ontem` é sempre o
  // dia de SP — mesmo fuso de `diaDeEmissao`/`hojeSP`, senão o atalho erra
  // perto da virada da meia-noite se a estação estiver em outro fuso. Recalcula
  // a cada abertura: a sidebar nunca desmonta, e uma estação que fica logada
  // de um dia pro outro mandaria "ontem" de anteontem.
  const ontem = useMemo(() => diaAnterior(hojeSP()), [aberto]);
  const contagemAteOntem = useMemo(
    () => datas.dates.filter((d) => d.date <= ontem).reduce((n, d) => n + d.count, 0),
    [datas, ontem],
  );
  const ateOntemAtivo = !valor?.de && valor?.ate === ontem;
  // Opções dos selects: as datas da fila/lote + a ponta atual quando ela não
  // está na lista (ex.: "Até ontem" numa segunda grava domingo, dia sem
  // emissão). Sem isso o select mostrava "—" com um limite escondido por trás.
  const opcoesDe = useMemo(() => opcoesComPonta(datas.dates, de), [datas, de]);
  const opcoesAte = useMemo(() => opcoesComPonta(datas.dates, ate), [datas, ate]);

  return (
    <div style={dataWrap}>
      <button style={valor ? dataBtnOn : dataBtn} onClick={() => setAberto((v) => !v)}>
        {labelBotaoData(valor)} ▾
      </button>
      {aberto && (
        <>
          <div style={dataBackdrop} onClick={() => setAberto(false)} />
          <div className="thin-scroll" style={dataMenu}>
            <div style={dataIntervaloBox}>
              <div style={dataIntervaloLinha}>
                <span style={dataIntervaloRotulo}>De</span>
                <select
                  aria-label="De"
                  style={dataIntervaloSelect}
                  value={de}
                  onChange={(e) => setDe(e.target.value)}
                >
                  <option value="">—</option>
                  {opcoesDe.map((d) => (
                    <option key={d} value={d}>
                      {fmtDataISO(d)}
                    </option>
                  ))}
                </select>
              </div>
              <div style={dataIntervaloLinha}>
                <span style={dataIntervaloRotulo}>até</span>
                <select
                  aria-label="Até"
                  style={dataIntervaloSelect}
                  value={ate}
                  onChange={(e) => setAte(e.target.value)}
                >
                  <option value="">—</option>
                  {opcoesAte.map((d) => (
                    <option key={d} value={d}>
                      {fmtDataISO(d)}
                    </option>
                  ))}
                </select>
              </div>
              <button style={dataIntervaloBtn} onClick={aplicarIntervalo}>
                Aplicar
              </button>
            </div>
            <div style={dataDivider} />
            <button style={valor === null ? dataItemOn : dataItem} onClick={() => escolher(null)}>
              <span style={dataItemLabel}>Todos</span>
              <span style={dataItemCount}>{temContagem ? `(${datas.total})` : ""}</span>
            </button>
            {contagemAteOntem > 0 && (
              <button
                style={ateOntemAtivo ? dataItemOn : dataItem}
                onClick={() => escolher({ ate: ontem })}
              >
                <span style={dataItemLabel}>Até ontem</span>
                <span style={dataItemCount}>({contagemAteOntem})</span>
              </button>
            )}
            {dados === null && datas.dates.length === 0 && (
              <span style={dataAviso}>Carregando datas…</span>
            )}
            {indisponivel && (
              <span style={dataAviso}>
                O servidor ainda não separa a fila por data (aguardando atualização do nexus).
              </span>
            )}
            {datas.dates.map((d) => (
              <button
                key={d.date}
                style={valor?.de === d.date && valor?.ate === d.date ? dataItemOn : dataItem}
                onClick={() => escolher({ de: d.date, ate: d.date })}
              >
                <span style={dataItemLabel}>{fmtDataISO(d.date)}</span>
                <span style={dataItemCount}>({d.count})</span>
              </button>
            ))}
            {dados !== null && datas.semData > 0 && (
              <span style={dataAviso}>
                {datas.semData} sem data de emissão — só aparecem em "Todos".
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** ISO completo → `YYYY-MM-DD` no fuso local (o dia que a operadora enxerga). */
function diaDe(iso: string): string {
  // Mesmo fuso de `diaDeEmissao`: o dia da operação é sempre o de SP, e este
  // valor alimenta o mesmo campo que ela usa pra filtrar/agrupar — sem o
  // timeZone, a data exibida podia divergir do dia usado no filtro.
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** YYYY-MM-DD → dd/mm/aaaa (o seletor mostra a data como o posvenda mostrava). */
function fmtDataISO(iso: string): string {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

/** Datas (YYYY-MM-DD, ordenadas) pros selects De/Até: a lista da fila mais a
 *  `ponta` atual, se ela não estiver lá — ver `opcoesDe` no `DataMenu`. */
function opcoesComPonta(dates: { date: string }[], ponta: string): string[] {
  const out = dates.map((d) => d.date);
  if (ponta && !out.includes(ponta)) out.push(ponta);
  return out.sort();
}

/** Ponta "de" do recorte no botão da sidebar quando as duas aparecem juntas:
 *  dd/mm pra caber ("01/09 → 10/09/2026"), mas com o ano se as pontas
 *  estiverem em anos diferentes ("31/12/2026 → 02/01/2027"). */
function fmtDataCurta(iso: string, ate: string): string {
  const [y, m, d] = iso.split("-");
  if (!(y && m && d)) return iso;
  return y === ate.slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`;
}

/** Dia de HOJE em `YYYY-MM-DD`, fuso de São Paulo — mesmo padrão de `diaDe`,
 *  mas partindo do instante atual em vez de um ISO do pedido: é o que o
 *  atalho "Até ontem" precisa pra não errar o dia perto da virada se a
 *  estação estiver em outro fuso. */
function hojeSP(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Dia anterior a um `YYYY-MM-DD`, sem depender do fuso da máquina: monta
 *  meio-dia UTC pro dia dado (foge de DST) e subtrai 24h. */
function diaAnterior(diaISO: string): string {
  const [y, m, d] = diaISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

/** Texto do gatilho "Data ▾" a partir do recorte atual. */
function labelBotaoData(r: RecorteData): string {
  if (!r) return "Data";
  if (r.de && r.ate) return r.de === r.ate ? fmtDataISO(r.de) : `${fmtDataCurta(r.de, r.ate)} → ${fmtDataISO(r.ate)}`;
  if (r.ate) return `até ${fmtDataISO(r.ate)}`;
  if (r.de) return `de ${fmtDataISO(r.de)}`;
  return "Data";
}

/** Card da sidebar a partir do pedido do lote (o resumo da fila não serve: os
 *  pedidos do lote já vêm completos no `POST /separacao/lote`). */
function queueItemFromOrder(order: Order, position: number): QueueListItem {
  return {
    position,
    id: order.id,
    numero: order.numero ?? order.tinyOrderId,
    clienteNome: order.clienteNome ?? null,
    dataEmissao: order.dataEmissao ?? null,
    prioritario: order.prioritario ?? false,
    predominantSize: order.predominantSize,
    separationMode: order.separationMode,
    itemCount: order.items.reduce((a, it) => a + it.quantidade, 0),
    imagens: order.items
      .map((it) => it.imagemUrl)
      .filter((u): u is string => !!u)
      .slice(0, 4),
    createdAt: order.createdAt,
  };
}

function QueueCard({
  item,
  pinned,
  onClick,
}: {
  item: QueueListItem;
  pinned?: boolean;
  onClick?: () => void;
}) {
  const shownThumbs = item.imagens.slice(0, 3);
  const extra = item.itemCount - shownThumbs.length;
  return (
    <div
      onClick={onClick}
      title={onClick ? "Avançar pra este pedido" : undefined}
      style={{
        ...qCard,
        ...(item.prioritario ? qCardPrio : null),
        ...(pinned ? qCardActive : null),
        ...(onClick ? { cursor: "pointer" } : null),
      }}
    >
      <span style={qPos}>{pinned ? "▶" : String(item.position).padStart(2, "0")}</span>
      <div style={qBody}>
        <div style={qTopRow}>
          <span style={qNumero}>#{item.numero ?? "—"}</span>
          {item.prioritario && <span style={qPrioBadge}>Prio</span>}
        </div>
        {item.clienteNome && <span style={qCliente}>{item.clienteNome}</span>}
        <div style={qThumbRow}>
          {shownThumbs.map((u, i) => (
            <FotoPeca key={i} src={miniatura(u) ?? u} style={qThumb} />
          ))}
          {shownThumbs.length === 0 && <span style={qThumbEmpty}>{item.itemCount} itens</span>}
          {shownThumbs.length > 0 && extra > 0 && <span style={qThumbMore}>+{extra}</span>}
        </div>
      </div>
      <div style={qRight}>
        {item.predominantSize && <span style={qSizeChip}>{item.predominantSize}</span>}
        {item.dataEmissao && <span style={qDate}>{fmtData(item.dataEmissao)}</span>}
      </div>
    </div>
  );
}

/** "Oversized - Zeus M": nome do item com o tamanho quando o nome não o traz. */
function rotuloDoItem(it: OrderItem): string {
  const nome = it.nome ?? it.sku ?? "a peça";
  const t = itemSize(it, { sufixoSemHifen: true });
  return t && !nome.toUpperCase().endsWith(t) ? `${nome} ${t}` : nome;
}

/** Tamanho pra EXIBIR/ordenar no card: aceita o token final sem hífen ("Symbol GG"). */
const tamanhoDoCard = (it: OrderItem): string | null => itemSize(it, { sufixoSemHifen: true });

/** Corpo do card: paddings + nome + rodapé (compacto quando o card estreita).
    Estimativa CONSERVADORA — subestimar corta fileira no overflow. */
function cardBodyHeight(cardW: number): number {
  // Faixa de tamanho (topo) + corpo (nome + rodapé). A foto é a parte que encolhe.
  return cardW < 200 ? 70 + 22 : 96 + 28;
}


/**
 * Tamanho dos cards — regra do Leonardo (21/08/2026, go-live XG):
 * - cards GRANDES, sempre LADO A LADO, no máximo `MAX_COLS` por linha;
 * - até 2 linhas o pedido inteiro cabe SEM scroll (o card encolhe pra caber
 *   na altura, nunca abaixo de MINW);
 * - da 3ª linha em diante a área ROLA, com o card do MESMO tamanho de um
 *   pedido de 2 linhas (não espreme pra caber).
 * O fit antigo testava todas as contagens de coluna e ficava com a que dava o
 * card maior — num pedido de 2 itens, com a área estreitada pela sidebar da
 * fila, vencia 1 COLUNA + scroll: cards empilhados e barra no meio da tela.
 */

/**
 * Quantos cards de item cabem numa fileira. Era 5; virou 4 a pedido das
 * separadoras (26/08) — a foto do card é o que elas usam pra reconhecer a
 * peça, e a 5 colunas ela ficava pequena demais no monitor do galpão.
 */
const MAX_COLS = 4;

/** Altura a mais da faixa de tamanho quando o selo de variante (46px) entra nela. */
const EXTRA_FAIXA_SELO = 28;

function useFitCards(nMain: number, nOff: number, extraFaixa = 0) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<{ cardW: number; cols: number; fits: boolean }>({
    cardW: 310,
    cols: MAX_COLS,
    fits: true,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const GAP = 14;
    // Teto de 5 → 4 colunas (26/08): as separadoras acharam a foto pequena
    // demais pra reconhecer a peça de longe. Com 4 colunas o card ganha ~25%
    // de largura e a imagem cresce junto, sem estourar a altura: os limites de
    // 1366×768 continuam valendo (MINW), e em 1920×1080 o MAXW é o que segura
    // o card num tamanho legível em vez de gigante.
    const MAXW = 260;
    const MINW = 110;
    const ROWS_SEM_SCROLL = 2;
    // Folga: se a estimativa do corpo errar por poucos px pro lado otimista,
    // o overflow decepa uma fileira (visto em campo no misto de 14 itens).
    const SLACK = 8;
    const BANNER = nOff > 0 ? 46 + GAP : 0;
    const total = nMain + nOff;
    const compute = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (!W || !H || total === 0) return;
      const cols = Math.min(total, MAX_COLS);
      const rows = Math.ceil(nMain / cols) + (nOff > 0 ? Math.ceil(nOff / cols) : 0);
      // Altura dimensiona pra no máximo 2 linhas; com mais linhas o card fica
      // do tamanho de "2 linhas" e o viewport rola.
      const rowsFit = Math.min(rows, ROWS_SEM_SCROLL);
      const wByWidth = Math.min((W - (cols - 1) * GAP) / cols, MAXW);
      const rowH = (H - SLACK - BANNER - (rowsFit - 1) * GAP) / rowsFit;
      // Foto QUADRADA (nunca cortar a estampa): altura do card = faixa + corpo + largura.
      const wByHeight = rowH - cardBodyHeight(wByWidth) - extraFaixa;
      const w = Math.floor(Math.min(wByWidth, wByHeight));
      const next = {
        cardW: Math.max(MINW, w),
        cols,
        fits: rows <= ROWS_SEM_SCROLL && w >= MINW,
      };
      setFit((prev) =>
        prev.cardW === next.cardW && prev.cols === next.cols && prev.fits === next.fits ? prev : next,
      );
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [nMain, nOff, extraFaixa]);

  return { ref, ...fit };
}

function OrderView({
  order,
  progress,
  extras,
  completing,
  exigirSupervisor,
  filtroMistos,
  podePular,
  onComplete,
  onRestart,
  onSkip,
  onSoltar,
  onPular,
  onSupervisor,
  onFaltantes,
  galpao,
  onFaltou,
  onVoltou,
}: {
  order: Order;
  progress: Map<string, ItemProgress>;
  extras: ExtraTag[];
  completing: boolean;
  /** Trava do nexus: `false` deixa concluir com faltantes sem PIN. */
  exigirSupervisor: boolean;
  /** Filtro Mistos ativo: as peças de outro tamanho "saem do Filtro Mistos" (destaque âmbar). */
  filtroMistos: boolean;
  /** Há outro pedido visível pra onde pular. */
  podePular: boolean;
  onComplete: () => void;
  onRestart: () => void;
  onSkip: () => void;
  /** Só com pedido de lista que é dela: solta sem PIN (falta peça). */
  onSoltar?: () => void;
  onPular: () => void;
  onSupervisor: () => void;
  onFaltantes: () => void;
  /** Lista do galpão (null = nexus antigo: sem selo nem botão). */
  galpao: ExclusoesGlobais | null;
  onFaltou: (item: OrderItem) => void;
  onVoltou: (termo: ExclusaoGlobal) => void;
}) {
  const totalExpected = order.items.reduce((a, it) => a + it.quantidade, 0);
  const totalDone = order.items.reduce(
    (a, it) => a + Math.min(progress.get(it.id)?.count ?? 0, it.quantidade),
    0,
  );
  const temExtras = extras.length > 0;
  const done = totalExpected > 0 && totalDone >= totalExpected && !temExtras;
  // Itens do pedido com unidade excedente lida — o card fica vermelho.
  const excedidos = new Set(extras.map((e) => e.itemId).filter(Boolean) as string[]);

  // Mesma leitura do posvenda: itens do tamanho da fila em cima; os de tamanho
  // diferente (pedido misto) ficam numa seção própria, com divisor de alerta.
  // Compara pelo tamanho EFETIVO (campo ou nome, normalizado); item sem tamanho
  // resolvível fica em cima — não dá pra afirmar que difere.
  const predominant = order.predominantSize?.trim().toUpperCase() ?? null;
  const isMixed = order.separationMode === "total" && !!predominant;
  const differs = (it: OrderItem) => {
    const s = tamanhoDoCard(it);
    return s !== null && s !== predominant;
  };
  // Em ordem de tamanho (estável): a "linha de baixo" do misto sai P, M, G… e não na ordem do pedido.
  const mainItems = ordenarPorTamanho(isMixed ? order.items.filter((it) => !differs(it)) : order.items, tamanhoDoCard);
  const offSizeItems = ordenarPorTamanho(isMixed ? order.items.filter(differs) : [], tamanhoDoCard);

  const { ref: fitRef, cardW, cols } = useFitCards(
    mainItems.length,
    offSizeItems.length,
    order.items.some((it) => varianteNumerada(it.nome) != null) ? EXTRA_FAIXA_SELO : 0,
  );
  const grid: CSSProperties = {
    ...cardsGrid,
    gridTemplateColumns: `repeat(auto-fit, ${cardW}px)`,
    // Trava física do teto de colunas: com largura ≤ cols faixas, o auto-fit
    // não tem onde criar a coluna extra.
    maxWidth: cols * cardW + (cols - 1) * 14,
    margin: "0 auto",
    width: "100%",
  };

  return (
    <div style={orderWrap}>
      <div style={orderHeader}>
        <div>
          <span style={orderLabel}>Pedido</span>
          <div style={orderNumber}>
            #{order.numero ?? order.tinyOrderId ?? order.id.slice(0, 8)}
          </div>
        </div>
        <div style={orderMeta}>
          {order.canal === "mercado_livre" && <span style={badgeMercadoLivre}>MERCADO LIVRE</span>}
          {order.entregaEmMaos && <span style={badgeEntrega}>Entrega em mãos</span>}
          {order.prioritario && <span style={badgePrio}>Prioritário</span>}
          {order.channel && <span style={badge}>{order.channel}</span>}
          {order.dataEmissao && <span style={badge}>{fmtData(order.dataEmissao)}</span>}
          {order.predominantSize && <span style={badgeStrong}>{order.predominantSize}</span>}
          {order.separationMode === "total" && <span style={badgeWarn}>MISTO</span>}
        </div>
        {order.clienteNome && <span style={clienteNomeStyle}>{order.clienteNome}</span>}
        <div style={progressBadge}>
          {totalDone}/{totalExpected} itens
        </div>
      </div>

      {order.items.length === 0 && <div style={emptyText}>Pedido sem itens cadastrados.</div>}

      {/* Viewport SEMPRE rolável (roda do mouse; barra fininha .thin-scroll) —
          centralização via margin:auto do conteúdo, que ao contrário do
          justify-content:center NÃO decepa o topo quando estoura. */}
      <div ref={fitRef} className="thin-scroll" style={cardsViewport}>
        <div style={cardsContent}>
        <div style={grid}>
          {mainItems.map((it) => (
            <ItemCard
              key={it.id}
              item={it}
              count={progress.get(it.id)?.count ?? 0}
              cardW={cardW}
              excedido={excedidos.has(it.id)}
              galpao={galpao}
              onFaltou={onFaltou}
              onVoltou={onVoltou}
            />
          ))}
        </div>

        {offSizeItems.length > 0 && (
          <>
            <div style={filtroMistos ? sizeBannerMistos : sizeBanner}>
              ⚠{" "}
              {offSizeItems.length === 1
                ? "1 item de tamanho diferente neste pedido"
                : `${offSizeItems.length} itens de tamanho diferente neste pedido`}{" "}
              — {filtroMistos ? "saem do Filtro Mistos" : "confira antes de concluir"}
            </div>
            <div style={grid}>
              {offSizeItems.map((it) => (
                <ItemCard
                  key={it.id}
                  item={it}
                  count={progress.get(it.id)?.count ?? 0}
                  cardW={cardW}
                  excedido={excedidos.has(it.id)}
                  offSize
                  destaque={filtroMistos}
                  galpao={galpao}
                  onFaltou={onFaltou}
                  onVoltou={onVoltou}
                />
              ))}
            </div>
          </>
        )}
        </div>
      </div>

      <div style={actionsRow}>
        <button style={ghostBtn} onClick={onSkip} disabled={completing}>
          Devolver à fila
        </button>
        {onSoltar && (
          <button style={ghostBtn} onClick={onSoltar} disabled={completing}>
            Falta peça — soltar pedido
          </button>
        )}
        {/* PULAR ≠ devolver: a peça ainda não chegou da dobra, o pedido
            continua reservado pra ela e só vai pro fim do lote. */}
        <button
          style={ghostBtn}
          onClick={onPular}
          disabled={completing || !podePular}
          title={
            podePular
              ? "Pedido vai pro fim do seu lote — você volta nele depois (P)"
              : "É o único pedido visível no seu lote"
          }
        >
          Pular (P)
        </button>
        {/* "ITENS FALTANTES" do pós-venda legado: a peça não está na
            prateleira. Sai da fila e o cliente é avisado — diferente de
            "devolver", que devolve o pedido inteiro pra outra estação pegar e
            bater na mesma falta. */}
        <button style={faltantesBtn} onClick={onFaltantes} disabled={completing}>
          Itens faltantes
        </button>
        {temExtras && (
          <button style={restartBtn} onClick={onRestart} disabled={completing}>
            ↺ Reiniciar leitura (R)
          </button>
        )}
        {!done && (
          <button style={supervisorBtn} onClick={onSupervisor} disabled={completing}>
            {temExtras
              ? "🔓 Concluir com sobressalente (K)"
              : exigirSupervisor
                ? "🔓 Liberar com supervisor (K)"
                : "✅ Concluir com faltantes (K)"}
          </button>
        )}
        <button
          style={done && !completing ? primaryBtn : temExtras ? primaryBtnBlocked : primaryBtnDisabled}
          onClick={onComplete}
          disabled={!done || completing}
        >
          {completing
            ? "Concluindo…"
            : done
              ? "Concluir separação"
              : temExtras
                ? "Sobressalente na mesa — tire (R) ou libere (K)"
                : "Aguardando leitura…"}
        </button>
      </div>
    </div>
  );
}

/** Card de item no estilo do posvenda: foto grande, xN, nome, EAN e chip do tamanho. */
function ItemCard({
  item,
  count,
  offSize,
  cardW,
  excedido,
  destaque,
  galpao,
  onFaltou,
  onVoltou,
}: {
  item: OrderItem;
  galpao: ExclusoesGlobais | null;
  onFaltou: (item: OrderItem) => void;
  onVoltou: (termo: ExclusaoGlobal) => void;
  count: number;
  offSize?: boolean;
  /** Peça do Filtro Mistos: borda âmbar + faixa "FILTRO MISTOS" no pé da imagem. */
  destaque?: boolean;
  /** Largura calculada pelo fit — abaixo de 200px o corpo compacta. */
  cardW: number;
  /** Unidade sobressalente lida deste produto — card fica vermelho. */
  excedido?: boolean;
}) {
  const dense = cardW < 200;
  const ok = count >= item.quantidade && !excedido;
  const size = tamanhoDoCard(item);
  const temVariante = varianteNumerada(item.nome) != null;
  const falta = faltaDoItem(item, galpao?.termos);
  const fabrica = falta?.nivel === "fabrica";
  const quemQuando = falta ? quemQuandoFalta(falta, fmtDataHora) : "";
  const podeEditarGalpao = galpao !== null && galpao.podeEditar !== false;
  return (
    <div
      style={{
        ...card,
        ...(offSize ? cardOffSize : null),
        ...(destaque ? cardMistos : null),
        ...(ok ? cardDone : null),
        ...(excedido ? cardExcedido : null),
      }}
    >
      {(size || temVariante) && (
        <div
          style={{
            ...(destaque ? sizeHeaderMistos : offSize ? sizeHeaderOff : sizeHeader),
            ...(dense ? sizeHeaderDense : null),
            ...(temVariante ? sizeHeaderComSelo : null),
          }}
        >
          <SeloVariante nome={item.nome} tamanho="grande" />
          {size && <span>{offSize ? `↔ ${size}` : size}</span>}
        </div>
      )}
      <div style={cardImageWrap}>
        {item.imagemUrl ? (
          <FotoPeca
            src={imagemRedimensionada(item.imagemUrl, LARGURA_CARD) ?? item.imagemUrl}
            style={cardImage}
          />
        ) : (
          <div style={cardImageEmpty}>
            <IconShirt style={dense ? emptyShirtIconDense : emptyShirtIcon} />
            sem imagem
          </div>
        )}
        <span style={item.quantidade > 1 ? qtyBadgeMulti : qtyBadge}>x{item.quantidade}</span>
        <span style={checkRing(ok)}>{ok ? "✓" : excedido ? "!" : ""}</span>
        {destaque && <span style={faixaMistos}>FILTRO MISTOS</span>}
        {falta && (
          <span
            style={fabrica ? tarjaFabrica : tarjaFalta}
            title={`${fabrica ? "Acabou na fábrica" : "Em falta"}${quemQuando ? `: ${quemQuando}` : ""}`}
          >
            {fabrica ? "ACABOU NA FÁBRICA" : "EM FALTA"}
            {quemQuando && <span style={tarjaQuem}>{quemQuando}</span>}
          </span>
        )}
        <SeloVariante nome={item.nome} tamanho="medio" style={destaque ? { ...seloNaFoto, bottom: 32 } : seloNaFoto} />
      </div>
      <div style={dense ? cardBodyDense : cardBody}>
        <span style={dense ? cardNameDense : cardName}>
          {item.nome ?? item.sku ?? item.ean ?? "Item"}
        </span>
        <div style={cardFooter}>
          <span style={cardEan}>{item.ean ?? item.sku ?? "—"}</span>
          <span style={cardFooterRight}>
            {galpao !== null && !falta && podeEditarGalpao && (
              <button type="button" style={faltouBtn} onClick={() => onFaltou(item)} title="Marcar esta peça em falta pro galpão">
                Faltou
              </button>
            )}
            {falta &&
              (falta.podeRemover === false || galpao?.podeEditar === false ? (
                <span style={faltouBtn} title={MSG_SO_QUEM_TIROU_DEVOLVE}>
                  🔒
                </span>
              ) : (
                <button type="button" style={faltouBtn} onClick={() => onVoltou(falta)} title="Tirar a peça da lista de falta">
                  Voltou
                </button>
              ))}
            <span style={excedido ? cardCountExcedido : cardCount}>
              {excedido ? `${count}/${item.quantidade}!` : `${Math.min(count, item.quantidade)}/${item.quantidade}`}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Camiseta em contorno pro placeholder de imagem — "sem imagem" deixa de
    parecer erro de carregamento. */
function IconShirt(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z" />
    </svg>
  );
}

function fmtData(iso: string): string {
  const d = new Date(iso);
  // Mesmo fuso de `diaDeEmissao` — o dia da operação é sempre o de SP.
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        timeZone: "America/Sao_Paulo",
      });
}


function MesaStatus({
  connected,
  host,
  onReconnect,
}: {
  connected: boolean;
  host: string;
  onReconnect: () => void;
}) {
  return (
    <button style={mesaChip} onClick={onReconnect} title={host}>
      <span style={{ ...mesaDot, background: connected ? "var(--success-dot)" : "var(--danger-text)" }} />
      <span style={mesaText}>{connected ? "Mesa conectada" : "Mesa offline"}</span>
    </button>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div style={centered}>{children}</div>;
}

// ============================================================
// Styles
// ============================================================
const page: CSSProperties = {
  height: "100vh",
  background: "var(--bg)",
  color: "var(--text)",
  display: "flex",
  flexDirection: "column",
  position: "relative",
  overflow: "hidden",
};

const topBar: CSSProperties = {
  position: "relative",
  display: "flex",
  alignItems: "center",
  gap: 18,
  padding: "16px 32px",
  borderBottom: "1px solid var(--border)",
};

const titleWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 2, flex: 1 };

const kickerStyle: CSSProperties = {
  fontSize: 10,
  letterSpacing: 3,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const titleStyle: CSSProperties = {
  margin: 0,
  fontSize: 20,
  fontWeight: 700,
  letterSpacing: -0.3,
  color: "var(--text)",
};

const layoutRow: CSSProperties = {
  position: "relative",
  flex: 1,
  minHeight: 0,
  display: "flex",
};

/** Sem overflow aqui: quem decide rolar (só no pedido gigante) é a área de
    cards — o scrollbar no meio da tela parecia um divisor entre o pedido e a
    Leitura ao vivo. */
const main: CSSProperties = {
  position: "relative",
  flex: 1,
  display: "flex",
  flexDirection: "column",
  padding: "24px 32px",
  maxWidth: 1100,
  width: "100%",
  margin: "0 auto",
  boxSizing: "border-box",
  overflow: "hidden",
  minHeight: 0,
};

// --- Sidebar da fila (réplica do painel esquerdo do posvenda) ---

const sidebar: CSSProperties = {
  // A largura vem do `useLarguraSidebar` (arrastável, gravada na estação).
  position: "relative",
  flexShrink: 0,
  display: "flex",
  flexDirection: "column",
  borderRight: "1px solid var(--border)",
  background: "var(--bg-elevated)",
  minHeight: 0,
};

/** Faixa invisível sobre a borda direita da sidebar — a pegada do arrasto.
 *  Um pouco pra fora da borda pra não roubar o clique do último pixel da lista. */
const sidebarAlca: CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: 0,
  right: -4,
  width: 9,
  cursor: "col-resize",
  zIndex: 2,
  touchAction: "none",
};

/** Como o VS Code: a linha da borda acende ao passar o mouse e enquanto arrasta. */
const sidebarAlcaAtiva: CSSProperties = {
  background: "var(--accent)",
  opacity: 0.4,
};

const sidebarHeader: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: "14px 16px",
  borderBottom: "1px solid var(--border)",
};

const sidebarHeaderTop: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 8,
};

const sidebarHeaderRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };

const soUnicosChip: CSSProperties = { width: "100%", marginTop: 6, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-card)", color: "var(--text)", fontSize: 13, fontWeight: 700, cursor: "pointer", textAlign: "center" };
const soUnicosLigado: CSSProperties = { ...soUnicosChip, border: "1px solid var(--info-text, #1d4ed8)", background: "var(--info-bg, #dbeafe)", color: "var(--info-text, #1d4ed8)" };
const pickingChip: CSSProperties = {
  flex: 1,
  padding: "7px 10px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  color: "var(--text)",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

/** "faltam X na fila" — o que ainda está sem dono, fora do lote dela. */
const verTodosBtn: CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  font: "inherit",
  color: "var(--accent, #4da3ff)",
  textDecoration: "underline",
  cursor: "pointer",
};

const sidebarFooter: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "9px 16px",
  borderTop: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-muted)",
  textAlign: "center",
};

// --- Seletor "Data" (dropdown com contagem por dia de emissão) ---

/** Marca do pedido que continua na mesa mesmo fora do recorte. */
const foraDoFiltroChip: CSSProperties = {
  position: "absolute",
  top: 4,
  left: 6,
  zIndex: 2,
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.4,
  textTransform: "uppercase",
  padding: "1px 6px",
  borderRadius: 999,
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  pointerEvents: "none",
};

const dataWrap: CSSProperties = { position: "relative", flexShrink: 0 };

const dataBtn: CSSProperties = {
  padding: "7px 12px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const dataBtnOn: CSSProperties = {
  ...dataBtn,
  background: "var(--info-bg)",
  border: "1px solid var(--info-border)",
  color: "var(--info-text)",
};

/** Captura o clique fora sem depender de listener global. */
const dataBackdrop: CSSProperties = { position: "fixed", inset: 0, zIndex: 40 };

const dataMenu: CSSProperties = {
  position: "absolute",
  top: "calc(100% + 6px)",
  right: 0,
  zIndex: 41,
  width: 232,
  maxHeight: 380,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: 6,
  background: "var(--bg-elevated)",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
  boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
};

const dataItem: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  padding: "7px 10px",
  background: "transparent",
  border: 0,
  borderRadius: 7,
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  textAlign: "left",
  width: "100%",
};

const dataItemOn: CSSProperties = {
  ...dataItem,
  background: "var(--info-bg)",
  color: "var(--info-text)",
};

const dataItemLabel: CSSProperties = { fontFamily: "var(--font-mono)" };

const dataItemCount: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-muted)",
};

const dataAviso: CSSProperties = {
  padding: "6px 10px",
  fontSize: 11,
  color: "var(--text-muted)",
  lineHeight: 1.4,
};

const dataIntervaloBox: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  padding: "4px 4px 8px",
};

const dataIntervaloLinha: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
};

const dataIntervaloRotulo: CSSProperties = {
  width: 26,
  flexShrink: 0,
  fontSize: 11,
  fontWeight: 700,
  color: "var(--text-muted)",
};

const dataIntervaloSelect: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: "5px 6px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 6,
  color: "var(--text)",
  fontSize: 12,
  fontFamily: "var(--font-mono)",
};

const dataIntervaloBtn: CSSProperties = {
  padding: "7px 10px",
  background: "var(--info-bg)",
  border: "1px solid var(--info-border)",
  borderRadius: 7,
  color: "var(--info-text)",
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

/** Separa o bloco De/até+Aplicar do resto do menu (dias/atalhos). */
const dataDivider: CSSProperties = {
  height: 1,
  background: "var(--border)",
  margin: "2px 4px",
};

const sidebarTitle: CSSProperties = {
  fontSize: 14,
  fontWeight: 700,
  color: "var(--text)",
};

const sidebarCount: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-muted)",
};

const sidebarSearch: CSSProperties = {
  margin: "10px 12px 0",
  padding: "8px 12px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 9,
  color: "var(--text)",
  fontSize: 13,
  outline: "none",
};

const sidebarList: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
};

const sidebarEmpty: CSSProperties = {
  fontSize: 13,
  color: "var(--text-muted)",
  padding: "12px 4px",
};

/**
 * Slot de um card na sidebar. `contentVisibility: auto` deixa o navegador
 * pular a renderização do que está fora da viewport; `containIntrinsicSize`
 * dá a altura estimada pro scrollbar não pular enquanto isso. É o que segura
 * a coluna de 50 mistos sem virtualização manual.
 */
const cardSlot: CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 92px",
  position: "relative",
};

/** "Lista 1"/"Lista 2" no card — mesmo lugar do "pulado", tom neutro. */
const numeroListaChip: CSSProperties = {
  position: "absolute",
  top: 4,
  right: 6,
  zIndex: 1,
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.4,
  textTransform: "uppercase",
  padding: "1px 6px",
  borderRadius: 999,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  color: "var(--text-secondary)",
  pointerEvents: "none",
};

/** "Entrega em mãos" no card — mesmo lugar do "pulado", tom de destaque. */
const entregaChip: CSSProperties = {
  position: "absolute",
  top: 4,
  right: 6,
  zIndex: 1,
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.4,
  textTransform: "uppercase",
  padding: "1px 6px",
  borderRadius: 999,
  background: "var(--info-bg)",
  border: "1px solid var(--info-text)",
  color: "var(--info-text)",
  pointerEvents: "none",
};

/** Marca do pedido PULADO (fim do lote) — o card em si não muda de forma. */
const faltaChip: CSSProperties = {
  position: "absolute",
  top: 4,
  right: 6,
  zIndex: 1,
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.4,
  textTransform: "uppercase",
  padding: "1px 6px",
  borderRadius: 999,
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  pointerEvents: "none",
};

const faltaRodape: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 6,
  color: "var(--warning-text)",
  fontWeight: 700,
};

const faltaDevolverBtn: CSSProperties = {
  padding: "6px 10px",
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  border: "1px solid var(--warning-border, var(--border-strong))",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 700,
};

const faltaNivelOn: CSSProperties = { ...faltaDevolverBtn, background: "var(--warning-dot)", color: "#1a1405" };
const faltaNivelOff: CSSProperties = { ...faltaDevolverBtn, background: "transparent", color: "var(--text-secondary)", border: "1px solid var(--border-strong)" };

/** Tarja sobre a foto da peça em falta (não pega clique: a leitura RFID e o card seguem normais). */
const tarjaBase: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  top: "38%",
  zIndex: 3,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  padding: "4px 0",
  fontSize: 13,
  fontWeight: 800,
  letterSpacing: "0.1em",
  textAlign: "center",
  pointerEvents: "none",
};
const tarjaFalta: CSSProperties = { ...tarjaBase, background: "rgba(245, 158, 11, 0.92)", color: "#1a1405" };
const tarjaFabrica: CSSProperties = { ...tarjaBase, background: "rgba(220, 38, 38, 0.92)", color: "#fff" };
const tarjaQuem: CSSProperties = { fontSize: 10, fontWeight: 600, letterSpacing: 0, opacity: 0.9 };

const faltouBtn: CSSProperties = {
  padding: "2px 8px",
  background: "transparent",
  color: "var(--text-secondary)",
  border: "1px solid var(--border-strong)",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: 11,
  fontWeight: 700,
};

const puladoChip: CSSProperties = {
  position: "absolute",
  top: 4,
  right: 6,
  zIndex: 1,
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.4,
  textTransform: "uppercase",
  padding: "1px 6px",
  borderRadius: 999,
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  pointerEvents: "none",
};

const listaChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 800,
  padding: "2px 7px",
  borderRadius: 999,
  background: "var(--info-bg)",
  color: "var(--info-text)",
  border: "1px solid var(--info-border)",
};

const qCard: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 10,
  padding: "10px 12px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
};

const qCardPrio: CSSProperties = {
  border: "1px solid var(--danger-border)",
};

const qCardActive: CSSProperties = {
  border: "1px solid var(--info-border)",
  background: "var(--info-bg)",
};

const qPos: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontWeight: 700,
  color: "var(--text-faint)",
  paddingTop: 2,
  flexShrink: 0,
  width: 18,
};

const qBody: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  flex: 1,
  minWidth: 0,
};

const qTopRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };

const qNumero: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 14,
  fontWeight: 700,
  color: "var(--text)",
};

const qPrioBadge: CSSProperties = {
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 1,
  textTransform: "uppercase",
  padding: "1px 7px",
  borderRadius: 999,
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
};

const qCliente: CSSProperties = {
  fontSize: 12,
  color: "var(--text-secondary)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const qThumbRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };

const qThumb: CSSProperties = {
  width: 34,
  height: 34,
  borderRadius: 6,
  flexShrink: 0,
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
};

const qThumbEmpty: CSSProperties = {
  fontSize: 11,
  color: "var(--text-muted)",
  fontFamily: "var(--font-mono)",
};

const qThumbMore: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontWeight: 700,
  color: "var(--text-secondary)",
  padding: "0 6px",
};

const qRight: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  gap: 4,
  flexShrink: 0,
};

const qSizeChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--bg-input)",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
};

const qDate: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  color: "var(--text-muted)",
};

const centered: CSSProperties = {
  flex: 1,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 16,
  color: "var(--text-secondary)",
  textAlign: "center",
};

const shadowBanner: CSSProperties = {
  padding: "8px 32px",
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: 1,
  textTransform: "uppercase",
  textAlign: "center",
};

const mesaDownBanner: CSSProperties = {
  padding: "10px 32px",
  background: "var(--danger-bg, var(--warning-bg))",
  color: "var(--danger-text, var(--warning-text))",
  fontSize: 13,
  textAlign: "center",
};

/** Lista de picking impressa: informa que o lote está reservado pra ela. */
const barraListas: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  padding: "8px 32px",
  background: "var(--bg-card)",
  borderBottom: "1px solid var(--border)",
  color: "var(--text-secondary)",
  fontSize: 13,
};

const barraListasLinha: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  flexWrap: "wrap",
  gap: 8,
};

const barraListasTexto: CSSProperties = { lineHeight: 1.4 };

const barraListasAcoes: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" };

const barraBtn: CSSProperties = {
  padding: "4px 10px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  color: "var(--text-secondary)",
  fontSize: 11,
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

/** Alerta dentro da barra (lista de outro dia / pedido fora da mesa): discreto, não pinta a barra. */
const barraAlerta: CSSProperties = {
  padding: "4px 0 2px 10px",
  borderLeft: "3px solid var(--warning-border)",
  color: "var(--warning-text)",
  fontSize: 12,
};

const listaChips: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 };
const listaChipOff: CSSProperties = {
  padding: "3px 10px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  color: "var(--text-secondary)",
  fontSize: 11,
  fontWeight: 700,
  cursor: "pointer",
};
const listaChipOn: CSSProperties = {
  ...listaChipOff,
  background: "var(--info-bg)",
  border: "1px solid var(--info-border)",
  color: "var(--info-text)",
};

/** "Itens faltantes": ação destrutiva-ish (tira o pedido da fila) mas comum. */
const faltantesBtn: CSSProperties = {
  padding: "12px 20px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: 10,
  color: "var(--warning-text)",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
};

const rejectBanner: CSSProperties = {
  padding: "10px 32px",
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  fontSize: 13,
  fontWeight: 600,
  textAlign: "center",
};

const inlineReconnect: CSSProperties = {
  background: "transparent",
  border: 0,
  color: "inherit",
  textDecoration: "underline",
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 700,
};

/** Preenche o main inteiro — a área de cards (flex 1) é quem dita o fit. */
const orderWrap: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 16,
  width: "100%",
  flex: 1,
  minHeight: 0,
};

/**
 * Viewport dos cards: SEMPRE aceita rolagem (no caso normal o useFitCards faz
 * tudo caber e a barra nem aparece; no pedido gigante rola com barra fininha).
 */
const cardsViewport: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  overflowX: "hidden",
  // A barra reserva o lugar dela mesmo sem rolar. Sem isto o `useFitCards`
  // entrava em laço: card estoura a altura → barra aparece → a largura cai →
  // a 3ª coluna quebra pra baixo → o card encolhe → barra some → card cresce…
  // e a mesa ficava piscando entre os dois layouts (15/12/2026).
  scrollbarGutter: "stable",
  display: "flex",
  flexDirection: "column",
};

/** margin:auto centraliza quando sobra espaço SEM decepar o topo no overflow
    (justify-content:center cortava — o começo ficava inalcançável). */
const cardsContent: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 14,
  margin: "auto 0",
  paddingBottom: 2,
};

const orderHeader: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 16,
  flexWrap: "wrap",
};

const orderLabel: CSSProperties = {
  fontSize: 10,
  letterSpacing: 2,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const orderNumber: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 28,
  fontWeight: 700,
  color: "var(--text)",
};

const orderMeta: CSSProperties = { display: "flex", gap: 8, alignItems: "center" };

const badge: CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  padding: "3px 10px",
  borderRadius: 6,
  background: "var(--bg-elevated)",
  border: "1px solid var(--border)",
  color: "var(--text-secondary)",
  textTransform: "uppercase",
  letterSpacing: 1,
};

const badgeStrong: CSSProperties = { ...badge, color: "var(--text)", background: "var(--bg-card)" };
const badgeWarn: CSSProperties = {
  ...badge,
  color: "var(--warning-text)",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
};
const badgePrio: CSSProperties = {
  ...badge,
  color: "var(--danger-text)",
  background: "var(--danger-bg)",
  border: "1px solid var(--danger-border)",
};
const badgeEntrega: CSSProperties = {
  ...badge,
  color: "var(--info-text)",
  background: "var(--info-bg)",
  border: "1px solid var(--info-text)",
};

// Selo grande: a etiqueta do Mercado Livre é outra e vai pra outro lugar.
const badgeMercadoLivre: CSSProperties = {
  ...badgeEntrega,
  fontSize: 16,
  fontWeight: 800,
  letterSpacing: 1,
  padding: "6px 14px",
};

const clienteNomeStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: "var(--text-secondary)",
};

const progressBadge: CSSProperties = {
  marginLeft: "auto",
  fontFamily: "var(--font-mono)",
  fontSize: 16,
  fontWeight: 700,
  color: "var(--text)",
  padding: "6px 14px",
  borderRadius: 10,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
};

/** auto-fit + largura máxima + centralizado: pedido de 2 itens não deixa a
    direita da tela morta (cards ficam no meio, tamanho estável). */
const cardsGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(200px, 250px))",
  gap: 14,
  justifyContent: "center",
};

const card: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 14,
  overflow: "hidden",
};

const cardDone: CSSProperties = {
  border: "1px solid var(--success-border)",
  boxShadow: "0 0 0 1px var(--success-border)",
};

const cardOffSize: CSSProperties = {
  border: "1px solid var(--info-border)",
};

/** Peça de outro tamanho que o Filtro Mistos traz: âmbar no lugar do azul. */
const cardMistos: CSSProperties = {
  border: "1px solid var(--warning-dot)",
  boxShadow: "0 0 0 1px var(--warning-dot)",
};

const faixaMistos: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  padding: "3px 0",
  background: "var(--warning-dot)",
  color: "#1a1405",
  fontSize: 11,
  fontWeight: 800,
  letterSpacing: "0.12em",
  textAlign: "center",
};

/** Indicador "Filtro Mistos ativo" da sidebar (switch ligado + miniaturas). */
const mistosWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, marginTop: 8 };

const mistosLig: CSSProperties = {
  width: "100%",
  height: 44,
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "0 12px",
  boxSizing: "border-box",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: 10,
  color: "var(--warning-text)",
  fontSize: 13,
  fontWeight: 800,
  cursor: "pointer",
  textAlign: "left",
};

const mistosSw: CSSProperties = {
  position: "relative",
  width: 34,
  height: 20,
  borderRadius: 999,
  background: "var(--warning-dot)",
  flexShrink: 0,
};

const mistosSwKnob: CSSProperties = {
  position: "absolute",
  top: 2,
  right: 2,
  width: 16,
  height: 16,
  borderRadius: "50%",
  background: "#1a1405",
};

/** Filtro Mistos sem nada marcado: mesmo botão, apagado. */
const mistosDeslig: CSSProperties = {
  ...mistosLig,
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  color: "var(--text)",
};
const mistosSwOff: CSSProperties = { ...mistosSw, background: "var(--border-strong)" };
const mistosSwKnobOff: CSSProperties = { ...mistosSwKnob, right: "auto", left: 2, background: "var(--bg-card)" };

const mistosProdsRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 5,
  maxHeight: 96,
  overflowY: "auto",
};

const mistosResumoBtn: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  padding: 0,
  background: "none",
  border: "none",
  cursor: "pointer",
  fontSize: 11,
  color: "var(--text-faint)",
};

const mistosMini: CSSProperties = {
  width: 30,
  height: 30,
  borderRadius: 5,
  objectFit: "cover",
  background: "#fff",
  outline: "2px solid var(--warning-dot)",
  outlineOffset: -1,
};


/** Quadro da foto SEMPRE quadrado. A foto fica solta por cima (`absolute`):
 *  como item de flex em coluna, o quadro tinha altura mínima = altura natural
 *  da imagem, e foto em retrato esticava o quadro (08/12: cada card com a foto
 *  de um tamanho). */
const cardImageWrap: CSSProperties = {
  position: "relative",
  flex: "0 0 auto",
  width: "100%",
  aspectRatio: "1",
  minHeight: 0,
  overflow: "hidden",
  background: "var(--bg-elevated)",
};

/** Caixa da foto — o corte (cover / metade da composição) é do `FotoPeca`. */
const cardImage: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
};

const cardImageEmpty: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
  fontSize: 11,
  letterSpacing: 1,
  textTransform: "uppercase",
  color: "var(--text-faint)",
};

const emptyShirtIcon: CSSProperties = { width: 38, height: 38, opacity: 0.6 };

const qtyBadge: CSSProperties = {
  position: "absolute",
  top: 8,
  right: 8,
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  fontWeight: 700,
  padding: "3px 8px",
  borderRadius: 8,
  background: "rgba(0, 0, 0, 0.65)",
  color: "#fafafa",
};

const qtyBadgeMulti: CSSProperties = {
  ...qtyBadge,
  background: "var(--warning-dot)",
  color: "#0a0a0a",
  fontSize: 14,
};

const checkRing = (ok: boolean): CSSProperties => ({
  position: "absolute",
  top: 8,
  left: 8,
  width: 26,
  height: 26,
  borderRadius: "50%",
  display: "grid",
  placeItems: "center",
  fontSize: 14,
  fontWeight: 800,
  color: ok ? "#0a0a0a" : "transparent",
  background: ok ? "var(--success-dot)" : "rgba(0, 0, 0, 0.4)",
  border: `2px solid ${ok ? "var(--success-dot)" : "rgba(255, 255, 255, 0.35)"}`,
});

const cardBody: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "10px 12px 12px",
  flex: "1 1 auto",
};

/** Duas linhas fixas: nome curto ou comprido, EAN e "Faltou" ficam na mesma altura em todos os cards. */
const cardName: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: "var(--text)",
  lineHeight: 1.3,
  height: 37,
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
};

const cardFooter: CSSProperties = {
  marginTop: "auto",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
};

const cardFooterRight: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
};

const cardEan: CSSProperties = {
  fontSize: 11,
  color: "var(--text-muted)",
  fontFamily: "var(--font-mono)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const cardCount: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  fontWeight: 700,
  color: "var(--text)",
};

/** Tamanho em destaque no topo do card (0.9.78) — mesmas cores/estados do chip de antes. */
const sizeHeader: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: 700,
  background: "var(--success-bg)",
  color: "var(--success-text)",
  borderBottom: "1px solid var(--success-border)",
  padding: "3px 8px",
  fontSize: 18,
  lineHeight: "22px",
  textAlign: "center",
};
/** Faixa de tamanho com o selo de variante ao lado do tamanho. */
const sizeHeaderComSelo: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
};
/** Selo médio no canto da foto (a foto é o que a separadora usa pra reconhecer a peça). */
const seloNaFoto: CSSProperties = { position: "absolute", left: 6, bottom: 6, zIndex: 2 };
const sizeHeaderDense: CSSProperties = { fontSize: 15, lineHeight: "18px", padding: "2px 6px" };

/** Alerta de grade mista: banner de verdade, não texto solto — o operador
    precisa bater o olho e ver que tem tamanho diferente no pedido. */
const sizeBanner: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "11px 16px",
  background: "var(--info-bg)",
  border: "1px solid var(--info-border)",
  borderRadius: 10,
  color: "var(--info-text)",
  fontSize: 14,
  fontWeight: 700,
  textAlign: "center",
};

const sizeHeaderOff: CSSProperties = {
  ...sizeHeader,
  background: "var(--info-bg)",
  color: "var(--info-text)",
  borderBottom: "1px solid var(--info-border)",
};

const sizeHeaderMistos: CSSProperties = {
  ...sizeHeader,
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  borderBottom: "1px solid var(--warning-border)",
};

const sizeBannerMistos: CSSProperties = {
  ...sizeBanner,
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  color: "var(--warning-text)",
};

const actionsRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  marginTop: 8,
};

/** Ação principal: verde sólido de alto contraste. */
const primaryBtn: CSSProperties = {
  padding: "13px 24px",
  background: "var(--success-dot)",
  color: "#04150c",
  border: "1px solid var(--success-dot)",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 800,
};

/** Estado de espera ("Aguardando leitura…"): verde suave, mas legível — não some. */
const primaryBtnDisabled: CSSProperties = {
  ...primaryBtn,
  background: "var(--success-bg)",
  border: "1px solid var(--success-border)",
  color: "var(--success-text)",
  cursor: "not-allowed",
  fontWeight: 700,
};

const ghostBtn: CSSProperties = {
  padding: "13px 20px",
  background: "transparent",
  color: "var(--text-secondary)",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 600,
};

const supervisorBtn: CSSProperties = {
  ...ghostBtn,
  color: "var(--warning-text)",
  border: "1px dashed var(--border-strong)",
};

const errorBox: CSSProperties = {
  padding: "12px 16px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: 10,
  color: "var(--warning-text)",
  fontSize: 13,
  maxWidth: 460,
};

const emptyTitle: CSSProperties = {
  fontFamily: "var(--font-display)",
  fontSize: 44,
  color: "var(--text)",
};

const emptyText: CSSProperties = { fontSize: 14, color: "var(--text-secondary)", maxWidth: 420 };

const mesaChip: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  padding: "7px 12px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  cursor: "pointer",
  color: "var(--text-secondary)",
};

const mesaDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%" };

const mesaText: CSSProperties = { fontSize: 12, fontWeight: 600 };

// --- Novidades v0.5: sobressalentes, console de leitura, filtros, histórico ---

const QUANTIDADES_MISTOS = [25, 50, 100, 150, 200];
const QUANTIDADE_MISTOS_KEY = "separacao.quantidadeMistos";

function carregarQuantidadeMistos(): number | null {
  try {
    const n = Number(localStorage.getItem(QUANTIDADE_MISTOS_KEY));
    return QUANTIDADES_MISTOS.includes(n) ? n : null;
  } catch {
    return null;
  }
}

function salvarQuantidadeMistos(n: number | null): void {
  try {
    if (n === null) localStorage.removeItem(QUANTIDADE_MISTOS_KEY);
    else localStorage.setItem(QUANTIDADE_MISTOS_KEY, String(n));
  } catch {
    /* sem storage: vale só nesta sessão */
  }
}

/** Trocar não puxa nada: só vale no próximo puxar / "Tirar nova lista". */
function SeletorQuantidadeMistos({
  valor,
  onChange,
  semLimite = false,
}: {
  valor: number | null;
  onChange: (n: number | null) => void;
  /** Filtro Mistos ativo: o nexus puxa tudo que casa, a quantidade não vale. */
  semLimite?: boolean;
}) {
  if (semLimite) {
    return (
      <span
        style={{ ...topBarBtn, display: "inline-flex", alignItems: "center", gap: 6, cursor: "default", opacity: 0.7 }}
        title="Com Filtro Mistos a lista leva todos os pedidos que casam"
      >
        Lote: Sem limite
      </span>
    );
  }
  return (
    <label
      style={{ ...topBarBtn, display: "inline-flex", alignItems: "center", gap: 6, cursor: "default" }}
      title="Quantos pedidos cada lista de mistos puxa (o máximo é a configuração do Nexus)"
    >
      Lote:
      <select
        aria-label="Quantidade de pedidos do lote de mistos"
        value={valor === null ? "" : String(valor)}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        style={{ background: "transparent", color: "inherit", border: "none", font: "inherit", cursor: "pointer" }}
      >
        <option value="">Padrão</option>
        {QUANTIDADES_MISTOS.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Botão "Pedir reposição": contador dos pendentes, destaque em "não tem"/reposto. */
function BotaoPedirReposicao({
  meus,
  onClick,
}: {
  meus: Parameters<typeof resumoDosMeus>[0];
  onClick: () => void;
}) {
  const r = resumoDosMeus(meus, agoraDoServidor(meus, Date.now()));
  const estilo: CSSProperties =
    r.destaque === "falta"
      ? { ...topBarBtn, background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid var(--danger-border, var(--border))" }
      : r.destaque === "reposto"
        ? { ...topBarBtn, background: "var(--success-bg, var(--bg-card))", color: "var(--success-text, var(--text))" }
        : topBarBtn;
  return (
    <button
      style={estilo}
      onClick={onClick}
      title={
        r.destaque === "falta"
          ? "Algum pedido seu está marcado como 'não tem'"
          : r.destaque === "reposto"
            ? "Chegou reposição pra você"
            : "Pedir peças pros repositores"
      }
    >
      📦 Pedir reposição
      {r.destaque === "falta" ? " · não tem!" : r.destaque === "reposto" ? " · reposto!" : r.pendentes > 0 ? ` · ${r.pendentes}` : ""}
    </button>
  );
}

const topBarBtn: CSSProperties = {
  padding: "8px 14px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

/** Sobressalente é BLOQUEIO, não aviso — vermelho de verdade, como no legado. */
const extrasBanner: CSSProperties = {
  padding: "12px 32px",
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  fontSize: 14,
  fontWeight: 700,
  textAlign: "center",
};

/** AWB já coletado (NEXUS_EXPEDICAO.md §8) — persistente, some só por Esc/clique. */
const avisoAwbBanner: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  padding: "12px 32px",
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
};

const avisoAwbDismissBtn: CSSProperties = {
  padding: "8px 14px",
  fontSize: 12,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: 0.5,
  border: "1px solid var(--danger-border)",
  borderRadius: 8,
  background: "transparent",
  color: "var(--danger-text)",
  cursor: "pointer",
  flexShrink: 0,
};

const noticeBanner: CSSProperties = {
  padding: "9px 32px",
  background: "var(--info-bg)",
  color: "var(--info-text)",
  fontSize: 13,
  fontWeight: 600,
  textAlign: "center",
};

const sidebarHint: CSSProperties = {
  margin: "6px 14px 0",
  fontSize: 11,
  color: "var(--text-faint)",
};

const cardExcedido: CSSProperties = {
  border: "1px solid var(--danger-border)",
  boxShadow: "0 0 0 2px var(--danger-border)",
};

const cardBodyDense: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 3,
  padding: "6px 10px 8px",
  flex: "1 1 auto",
};

const cardNameDense: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--text)",
  lineHeight: 1.25,
  height: 30,
  overflow: "hidden",
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
};

const cardCountExcedido: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  fontWeight: 800,
  color: "var(--danger-text)",
};

const emptyShirtIconDense: CSSProperties = { width: 26, height: 26, opacity: 0.6 };

const restartBtn: CSSProperties = {
  padding: "13px 20px",
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 800,
};

/** Concluir travado por sobressalente: vermelho apagado, mensagem no botão. */
const primaryBtnBlocked: CSSProperties = {
  padding: "13px 24px",
  background: "var(--danger-bg)",
  border: "1px solid var(--danger-border)",
  color: "var(--danger-text)",
  borderRadius: 10,
  cursor: "not-allowed",
  fontSize: 15,
  fontWeight: 700,
};

// --- Console de leitura (coluna direita) ---

const logPanel: CSSProperties = {
  width: 300,
  flexShrink: 0,
  display: "flex",
  flexDirection: "column",
  borderLeft: "1px solid var(--border)",
  background: "var(--bg-elevated)",
  minHeight: 0,
};

const logHeader: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "14px 16px",
  borderBottom: "1px solid var(--border)",
};

const logDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%", flexShrink: 0 };

const logTitle: CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--text)", flex: 1 };

const logCount: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-muted)",
};

/** Sobressalentes pinados no topo do console — fora do scroll, não afundam. */
const extrasPinned: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
  background: "var(--danger-bg)",
  borderBottom: "2px solid var(--danger-border)",
  animation: "extra-pulse 1.6s ease-in-out infinite",
};

const extrasPinnedTitle: CSSProperties = {
  fontSize: 13,
  fontWeight: 800,
  color: "var(--danger-text)",
  letterSpacing: 0.3,
};

const extrasPinnedItem: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "8px 10px",
  borderRadius: 10,
  background: "var(--bg-card)",
  border: "1px solid var(--danger-border)",
};

const extrasPinnedThumb: CSSProperties = {
  width: 44,
  height: 44,
  borderRadius: 8,
  flexShrink: 0,
  border: "1px solid var(--danger-border)",
};

const extrasPinnedBody: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  minWidth: 0,
};

const extrasPinnedLabel: CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: "var(--text)",
  lineHeight: 1.3,
};

const extrasPinnedKind: CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: "var(--danger-text)",
};

/** Linha "O pedido pede: ..." — pista do item parecido, sem competir com o
 *  alerta principal acima. */
const extrasPinnedSimilar: CSSProperties = {
  fontSize: 11,
  color: "var(--text-muted)",
};

const extrasPinnedHint: CSSProperties = {
  fontSize: 11,
  color: "var(--danger-text)",
  opacity: 0.85,
};

const logList: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 6,
  padding: 12,
};

const logEmpty: CSSProperties = {
  fontSize: 12,
  color: "var(--text-muted)",
  lineHeight: 1.5,
  padding: "8px 4px",
};

const logEntryStyle = (status: LogEntry["status"]): CSSProperties => ({
  display: "flex",
  flexDirection: "column",
  gap: 3,
  padding: "8px 10px",
  borderRadius: 10,
  background:
    status === "ok" ? "var(--success-bg)" : status === "extra" ? "var(--danger-bg)" : "var(--warning-bg)",
  border: `1px solid ${
    status === "ok"
      ? "var(--success-border)"
      : status === "extra"
        ? "var(--danger-border)"
        : "var(--warning-border)"
  }`,
});

const logEntryTop: CSSProperties = { display: "flex", alignItems: "baseline", gap: 7 };

const logStatusIcon: CSSProperties = { fontSize: 12, fontWeight: 800, flexShrink: 0 };

const logDesc: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--text)",
  lineHeight: 1.3,
  minWidth: 0,
};

const logMetaRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
};

const logEpc: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  color: "var(--text-muted)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const logTime: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  color: "var(--text-faint)",
  flexShrink: 0,
};
