// Filtro Inteligente de picking — MESMO formato do SmartFilter do posvenda:
// lista dos PRODUTOS presentes na fila com checkbox (foto, tamanho, quantidade,
// nº de pedidos), busca, e o rodapé dizendo quantos pedidos serão ocultados.
// Duas abas: Exclusão ("marque o que você NÃO tem" — pedidos com eles somem)
// e Adição (só pedidos com os marcados aparecem). Tudo vale pra FILA e pro
// LOTE (o nexus aplica as mesmas condições) e persiste por estação. ESC fecha.
// Nexus antigo (sem /queue-products) degrada pra entrada manual de termos.
//
// A DATA saiu daqui (0.9.0): virou o seletor "Data" da sidebar, com contagem
// por dia de emissão — do jeito que as separadoras usavam no posvenda. Os
// campos `dateFrom`/`dateTo` continuam sendo o transporte dela nos filtros
// (dia único: `dateFrom === dateTo`), e este modal só os repassa intactos.
//
// A aba Exclusão tem duas listas: a do GALPÃO (servidor, vale pra todas as
// estações — "falta a peça, falta pra todo mundo") e a LOCAL (esta estação).
// O switch "Em todas as estações" decide pra onde vai uma marcação nova. Nexus
// antigo (GET → null) = só a local, sem switch, como antes.
//
// Terceira aba, só nas filas de MISTOS: "Filtro Mistos" (protótipo do Lucas,
// 04/11/2026). Em vez de itens, marca-se PRODUTOS inteiros (todos os
// tamanhos); ficam na fila só os mistos cujas peças de outro tamanho são
// todas desses produtos. A regra e os cálculos vivem em `lib/mistos.ts`.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ApiError } from "../lib/api";
import { miniatura } from "../lib/imagens";
import { agregarLote, mesclarProdutos } from "../lib/agregarLote";
import {
  chaveMisto,
  fechamCom,
  pedidosMistos,
  pedidosMistosNosFiltros,
  pickingMistos,
  rankingMistos,
  TAMANHOS_MISTOS,
  tamanhosDaLinha,
  textoReservadosPorOutras,
  totalFora,
} from "../lib/mistos";
import { gerarMistosPdf } from "../lib/mistosPdf";
import { printPdfBase64 } from "../lib/printer";
import { folhaDosReservados, separarFolha, textoCarimbo, textoForaDaFolha, textoReservados, type ReservaMistosResultado } from "../lib/reservaMistos";
import { QUEUES } from "../lib/filas";
import { ORDEM_TAMANHOS } from "../lib/tamanhos";
import {
  acharGlobal,
  chaveGlobal,
  chaveProdutoGlobal,
  diffGlobal,
  fundirComServidor,
  nivelParaEnvio,
  podeTirarItem,
  selDeTermos,
  tamanhoParaEnvio,
  temSel,
  TODOS_TAMANHOS,
  type SelGlobal,
} from "../lib/exclusaoGlobalTamanho";
import {
  adicionarExclusaoGlobal,
  ehExclusaoNaoEncontrada,
  ehExclusaoNaoPermitida,
  MSG_ITEM_JA_SAIU,
  MSG_SO_QUEM_TIROU_DEVOLVE,
  MSG_SO_SUPERVISAO_EXCLUSAO,
  MSG_SO_SUPERVISAO_FABRICA,
  getExclusoesGlobais,
  mudarNivel,
  removerExclusaoGlobal,
  type ExclusaoGlobal,
  type ExclusoesGlobais,
  type NivelExclusao,
} from "../services/exclusoesGlobais";
import { getLabelPrinter } from "../services/printerConfig";
import { mensagemDeImpressao, temImpressora } from "../lib/mensagemImpressao";
import { carregarBlack, type EstadoBlack } from "../services/black";
import { itensDaFila, ordenarItens, tamanhosDaFila as tamanhosParaBlack } from "../lib/black";
import { blackLigado, definirBlack } from "../lib/blackPreferencia";
import {
  getQueueProducts,
  marcarListaImpressa,
  type ProdutoReservado,
  type CanalSeparacao,
  type Order,
  type QueueFilters,
  type QueueProduct,
  type SeparationMode,
} from "../services/orders";
import { SeloVariante } from "./SeloVariante";
import { MenuPopover } from "./MenuPopover";
import { nomeDaOperadora } from "./OperatorChip";
import { getOperadorEmail, getOperadorNome } from "../lib/operador";
import { pedidosMistosSemFalta, tamanhoEmFalta, termosDaSelecao } from "../lib/faltaNoGalpao";

// v1 era uma chave ÚNICA e GLOBAL — o filtro escolhido na fila "Único M"
// continuava ativo ao entrar em "Misto XG", recortando o lote sem a
// operadora perceber (filtro fantasma). v2 guarda um objeto por fila
// (mode+size, que já identifica uma das 5 filas fixas) dentro da MESMA
// chave do localStorage. A v1 antiga fica pra trás sem migração: não dá
// pra saber de qual fila era aquele filtro salvo, então herdar ele pra
// qualquer fila nova erraria do mesmo jeito — cada fila começa limpa, e o
// pior caso é a operadora reaplicar um filtro que já tinha marcado.
const STORAGE_KEY = "berzerk_picking_filters_v2";
/** Preferência do switch "Em todas as estações" ("1"/"0"). */
const GLOBAL_KEY = "berzerk_exclusao_global_v1";

function fmtQuando(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function queueKey(mode: SeparationMode, size: string, canal?: CanalSeparacao): string {
  // Fila do Mercado Livre tem chave própria (`ml:mode:size`): não mistura com o e-commerce.
  return canal === "mercado_livre" ? `ml:${mode}:${size}` : `${mode}:${size}`;
}

export function emptyFilters(): QueueFilters {
  return {};
}

/** Dia de hoje em `YYYY-MM-DD` no fuso de São Paulo (o dia da operação). */
export function hojeSP(agora: Date = new Date()): string {
  return agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Entrada gravada: os filtros + o dia (SP) em que foram salvos (`salvoEm`). */
type FiltrosSalvos = QueueFilters & { salvoEm?: string };

export function loadFilters(mode: SeparationMode, size: string, canal?: CanalSeparacao): QueueFilters {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const all = JSON.parse(raw) as Record<string, FiltrosSalvos | undefined>;
    const f = all[queueKey(mode, size, canal)];
    if (!f) return {};
    // Janela de data salva por uma versão anterior (dateFrom ≠ dateTo) é
    // DESCARTADA: o seletor novo é de dia único e não teria como mostrar a
    // janela — ela ficaria filtrando a fila sem aparecer em lugar nenhum.
    // O filtro de data também NÃO atravessa o dia: um chip de ontem esconderia
    // pedido hoje sem ela lembrar que o marcou (16/11). Entrada sem o carimbo
    // `salvoEm` (formato antigo) é descartada do mesmo jeito; os demais filtros ficam.
    const diaUnico =
      typeof f.dateFrom === "string" && f.dateFrom === f.dateTo && f.salvoEm === hojeSP()
        ? f.dateFrom
        : undefined;
    return {
      dateFrom: diaUnico,
      dateTo: diaUnico,
      includeProducts: Array.isArray(f.includeProducts) ? f.includeProducts : undefined,
      excludeProducts: Array.isArray(f.excludeProducts) ? f.excludeProducts : undefined,
      mistosProdutos: Array.isArray(f.mistosProdutos) ? f.mistosProdutos : undefined,
      soUnicos: f.soUnicos === true ? true : undefined,
    };
  } catch {
    return {};
  }
}

export function saveFilters(mode: SeparationMode, size: string, f: QueueFilters, canal?: CanalSeparacao): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const all = raw ? (JSON.parse(raw) as Record<string, FiltrosSalvos | undefined>) : {};
    all[queueKey(mode, size, canal)] = { ...f, salvoEm: hojeSP() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* localStorage indisponível ou corrompido: filtros valem só na sessão */
  }
}

export type Aba = "exclusao" | "adicao" | "mistos";

type Props = {
  filters: QueueFilters;
  /** Fila ativa — busca os produtos DELA (mesma visão da sidebar).
   *  `sizes` é o BUCKET real (XG cobre XXG/G1/G2/G3; P cobre PP — ver
   *  `src/lib/filas.ts` e o comentário em `src/services/orders.ts`); sem ele
   *  a lista de produtos do filtro fica incompleta em filas P/XG. */
  queue?: { mode: SeparationMode; size: string; sizes?: string[]; canal?: CanalSeparacao };
  /** Lote da operadora (memória). O `queue-products` do nexus só enxerga a
   *  FILA (pedidos sem dono); o que ela já puxou só aparece por aqui. */
  lote?: Order[];
  /** Aba que abre primeiro (o indicador da sidebar abre em "mistos"). */
  abaInicial?: Aba;
  /** `extra.imagens`: produto → imagem dos marcados no Filtro Mistos (miniaturas do indicador da sidebar). */
  onApply: (
    f: QueueFilters,
    extra?: { imagens: Record<string, string | null>; exclusoesGlobais?: ExclusoesGlobais },
  ) => void;
  /** "Imprimir e reservar" (aba Mistos): aplica o filtro e puxa a lista nova no servidor (quem tem a mesa). Ausente = só a folha de consulta. */
  onReservarMistos?: (
    f: QueueFilters,
    extra?: { imagens: Record<string, string | null>; exclusoesGlobais?: ExclusoesGlobais },
  ) => Promise<ReservaMistosResultado>;
  /** Estampas (chave `chaveMisto`) que já estão numa lista impressa em aberto → nº da lista. Ficam desabilitadas ("na Lista N") e fora da seleção. Ausente/vazio = modal como sempre. */
  jaTirados?: ReadonlyMap<string, number>;
  /** Pedidos carimbados no servidor (lista impressa) — a tela marca o lote em memória. */
  onListaImpressa?: (ids: string[], listaId: string | null) => void;
  /** Carimbo + impressão em andamento: a tela segura o `lote()` de fundo (como no Picking Geral). */
  onImprimindo?: (imprimindo: boolean) => void;
  /** Pedidos que ela tem agora no servidor (pra saber quais o carimbo parcial prendeu). */
  onRecarregarPedidos?: () => Promise<Order[]>;
  /** Desfecho do "Imprimir e reservar" no canal de aviso da tela (vale mesmo com o modal fechado/desmontado). */
  onAviso?: (msg: string) => void;
  /** Lista do galpão que a mesa já tem (WS/último GET): o modal abre com ela e o GET só refresca. */
  exclusoesGlobaisIniciais?: ExclusoesGlobais | null;
  /** Avisa a mesa que esta estação está gravando na lista do galpão (o aviso "outra estação marcou" fica quieto). */
  onSalvandoExclusao?: (salvando: boolean) => void;
  onClear: () => void;
  onClose: () => void;
};

export function PickingFiltersModal({ exclusoesGlobaisIniciais = null, onSalvandoExclusao, filters, queue, lote, abaInicial = "exclusao", onApply, onReservarMistos, jaTirados, onListaImpressa, onImprimindo, onRecarregarPedidos, onAviso, onClear, onClose: onCloseProp }: Props) {
  const [exclude, setExclude] = useState<string[]>(filters.excludeProducts ?? []);
  const [include, setInclude] = useState<string[]>(filters.includeProducts ?? []);
  const [mistos, setMistos] = useState<string[]>(filters.mistosProdutos ?? []);
  const [abaSel, setAba] = useState<Aba>(abaInicial);
  // Filtro BLACK: o Nexus calcula e marca os pedidos (`GET /separacao/black`); aqui só o
  // liga/desliga da estação (`lib/blackPreferencia.ts`, gravado ao aplicar) e o resumo desta fila.
  const [black, setBlack] = useState<boolean>(blackLigado);
  const [blackEstado, setBlackEstado] = useState<EstadoBlack | null>(null);
  const tamanhosBlack = useMemo(
    () => (queue ? tamanhosParaBlack(queue.mode === "total" ? "total" : "normal", queue.sizes ?? [queue.size]) : undefined),
    [queue],
  );
  useEffect(() => {
    let vivo = true;
    void carregarBlack(tamanhosBlack).then((e) => {
      if (vivo) setBlackEstado(e);
    });
    return () => {
      vivo = false;
    };
  }, [tamanhosBlack]);
  const blackDaFila = useMemo(
    () =>
      blackEstado?.tipo === "ok" && queue
        ? ordenarItens(
            itensDaFila(blackEstado.dados.itens, queue.mode === "total" ? "total" : "normal", queue.sizes ?? [queue.size]),
          )
        : [],
    [blackEstado, queue],
  );
  const [blackAberto, setBlackAberto] = useState(false);
  // Exclusão do galpão (servidor). `globais === null` = nexus antigo / ainda carregando.
  const [globais, setGlobais] = useState<ExclusoesGlobais | null>(exclusoesGlobaisIniciais);
  const [globalSel, setGlobalSel] = useState<SelGlobal[]>(() => (exclusoesGlobaisIniciais ? selDeTermos(exclusoesGlobaisIniciais.termos) : []));
  const [globalBase, setGlobalBase] = useState<SelGlobal[]>(() => (exclusoesGlobaisIniciais ? selDeTermos(exclusoesGlobaisIniciais.termos) : []));
  // Estado da lista do galpão: sem lista inicial começa `carregando` até o GET responder.
  const [estadoGlobal, setEstadoGlobal] = useState<"carregando" | "ok" | "sem_rota" | "erro">(
    exclusoesGlobaisIniciais ? "ok" : "carregando",
  );
  const [tentativaGlobal, setTentativaGlobal] = useState(0);
  // Seletor de tamanho aberto ao excluir no galpão (só com `aceitaTamanho`).
  const [escolha, setEscolha] = useState<SelGlobal | null>(null);
  const [modoGlobal, setModoGlobal] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GLOBAL_KEY) !== "0";
    } catch {
      return true;
    }
  });
  // Recorte da lista "Em falta agora" e o campo do termo digitado à mão (link abaixo da busca).
  const [recorte, setRecorte] = useState<"tamanho" | "meus" | "todos">("tamanho");
  const [manualAberto, setManualAberto] = useState(false);
  const blackInicial = useRef(black).current;
  const [mudandoNivel, setMudandoNivel] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erroSalvar, setErroSalvar] = useState<string | null>(null);
  const [statusMistos, setStatusMistos] = useState<string | null>(null);
  const [imprimindoMistos, setImprimindoMistos] = useState(false);
  const [search, setSearch] = useState("");
  const [manual, setManual] = useState("");
  const [daFila, setDaFila] = useState<QueueProduct[] | null>(null);
  const [prodErro, setProdErro] = useState<string | null>(null);
  // Filtro Mistos reservado por operadora (Nexus ≥ 05/11; ausente = nexus antigo).
  const [reservados, setReservados] = useState<ProdutoReservado[] | undefined>(undefined);
  const [meusReservados, setMeusReservados] = useState<string[] | undefined>(undefined);
  // A aba Filtro Mistos só existe se o nexus entende `produto` (nexus antigo
  // descarta `mistosProdutos` no claim e reservaria pedidos que a tela esconde).
  const temMistos =
    queue?.mode === "total" &&
    (!!daFila?.some((p) => p.produto != null) || !!lote?.some((o) => o.items.some((i) => i.produto != null)));
  const aba: Aba = abaSel === "mistos" && !temMistos ? "exclusao" : abaSel;

  // Reservando/imprimindo o modal não fecha: o desfecho (carimbo, folha) precisa chegar na tela.
  const onClose = useCallback(() => {
    if (imprimindoMistos) return;
    onCloseProp();
  }, [imprimindoMistos, onCloseProp]);

  // ESC fecha (as atendentes esperam isso do posvenda).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    getExclusoesGlobais()
      .then((g) => {
        if (!alive) return;
        if (!g) {
          setEstadoGlobal("sem_rota");
          return;
        }
        // Funde com o rascunho: o que ela marcou enquanto carregava não some.
        trocarBaseRef.current(g);
        setEstadoGlobal("ok");
        // O local fica intacto (o nexus une); o dedupe é só de exibição.
      })
      .catch(() => {
        // Sem a global a aba segue só com a lista local (e avisa).
        if (alive) setEstadoGlobal((e) => (e === "ok" ? e : "erro"));
      });
    return () => {
      alive = false;
    };
  }, [tentativaGlobal]);

  // Produtos da fila (refaz quando a data escolhida muda — a lista deve
  // refletir exatamente o que a operadora está vendo).
  const dataSel = filters.dateFrom ?? undefined;
  useEffect(() => {
    if (!queue) return;
    let alive = true;
    setProdErro(null);
    getQueueProducts({
      mode: queue.mode,
      size: queue.size,
      sizes: queue.sizes,
      dateFrom: dataSel,
      dateTo: dataSel,
      canal: queue.canal,
    })
      .then((d) => {
        if (!alive) return;
        setDaFila(d.products);
        setReservados(d.reservados);
        setMeusReservados(d.meusReservados);
      })
      .catch((e) => {
        if (!alive) return;
        setDaFila([]);
        setProdErro(
          e instanceof ApiError && e.status === 404
            ? "O servidor ainda não lista os produtos da fila (aguardando atualização do nexus) — dá pra filtrar digitando o nome abaixo."
            : e instanceof Error
              ? e.message
              : String(e),
        );
      });
    return () => {
      alive = false;
    };
  }, [queue, dataSel]);

  // Fila (servidor) ∪ lote (memória). Enquanto a fila carrega, o lote já
  // aparece — é o que está na mesa dela, e não depende de rede.
  const doLote = useMemo(
    () => (queue && lote?.length ? agregarLote(lote, queue.mode) : []),
    [queue, lote],
  );
  const carregandoFila = !!queue && daFila === null && !prodErro;
  const products = useMemo(() => {
    if (!queue) return null;
    if (daFila === null && doLote.length === 0) return null;
    return mesclarProdutos(queue.mode, daFila ?? [], doLote);
  }, [queue, daFila, doLote]);

  const comGlobal = globais !== null;
  const aceitaTamanho = globais?.aceitaTamanho === true;
  // Só a supervisão edita a lista do galpão (`podeEditar === false`): a lista segue visível, sem controles.
  const globalSoLeitura = globais?.podeEditar === false;
  const modoGlobalEfetivo = modoGlobal && !globalSoLeitura;
  /** Item do galpão que esta estação pode tirar. Nexus com tamanho: `podeRemover` por item; antigo: tudo ou nada. */
  const podeTirar = (x: SelGlobal): boolean => podeTirarItem(globais, x, globalSoLeitura);
  // Níveis (Nexus novo): bancada x fábrica. Sem `aceitaNivel` nada disso aparece.
  const aceitaNivel = globais?.aceitaNivel === true;
  const podeFabrica = aceitaNivel && globais?.podeMarcarFabrica === true;
  /** Base nova do servidor com o modal aberto: rascunho preservado (`fundirComServidor`), nada ressuscita. */
  const globalBaseRef = useRef<SelGlobal[]>([]);
  globalBaseRef.current = globalBase;
  const trocarBase = (r: ExclusoesGlobais) => {
    const velha = globalBaseRef.current;
    globalBaseRef.current = selDeTermos(r.termos);
    setGlobais(r);
    setGlobalBase(selDeTermos(r.termos));
    setGlobalSel((prev) => fundirComServidor(prev, velha, r.termos));
  };
  const trocarBaseRef = useRef(trocarBase);
  trocarBaseRef.current = trocarBase;
  const globalCarregando = estadoGlobal === "carregando";
  const tentarGlobalDeNovo = () => {
    setEstadoGlobal("carregando");
    setTentativaGlobal((n) => n + 1);
  };
  /** Promove/rebaixa um termo já salvo, na hora (um clique, sem esperar o "Aplicar"). */
  const trocarNivel = async (g: ExclusaoGlobal, nivel: NivelExclusao) => {
    if (mudandoNivel) return;
    setMudandoNivel(g.id);
    setErroSalvar(null);
    try {
      const r = await mudarNivel(g.id, nivel);
      if (!r) throw new Error("o servidor ainda não aceita níveis");
      trocarBase(r);
    } catch (e) {
      try {
        const atual = await getExclusoesGlobais();
        if (atual) trocarBase(atual);
      } catch {
        /* mantém o que está na tela */
      }
      setErroSalvar(
        ehExclusaoNaoPermitida(e)
          ? nivel === "fabrica"
            ? MSG_SO_SUPERVISAO_FABRICA
            : MSG_SO_QUEM_TIROU_DEVOLVE
          : ehExclusaoNaoEncontrada(e)
            ? MSG_ITEM_JA_SAIU
            : `Não consegui mudar o nível: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setMudandoNivel(null);
    }
  };
  const globalNomes = useMemo(() => {
    const vistos = new Set<string>();
    return globalSel.map((x) => x.produto).filter((t) => !vistos.has(t.toLowerCase()) && !!vistos.add(t.toLowerCase()));
  }, [globalSel]);
  const globalLower = useMemo(() => new Set(globalNomes.map((t) => t.toLowerCase())), [globalNomes]);
  const selected = useMemo(
    () =>
      aba === "exclusao"
        ? [...globalNomes, ...exclude.filter((t) => !globalLower.has(t.toLowerCase()))]
        : include,
    [aba, globalNomes, exclude, include, globalLower],
  );
  const selectedLower = useMemo(() => new Set(selected.map((t) => t.toLowerCase())), [selected]);

  /** A linha (produto + tamanho) está excluída? Na exclusão, exclusão por tamanho só marca o tamanho dela. */
  const linhaMarcada = (p: QueueProduct): boolean => {
    const k = p.nome.toLowerCase();
    if (aba !== "exclusao") return selectedLower.has(k);
    if (exclude.some((t) => t.toLowerCase() === k)) return true;
    const tam = (p.tamanho ?? "").toUpperCase();
    // Produto sem o tamanho dos dois lados: o termo do galpão é "produto" + tamanho, a linha traz o tamanho no nome.
    const kp = chaveProdutoGlobal(p.produto ?? p.nome, p.tamanho);
    return globalSel.some((x) => chaveProdutoGlobal(x.produto) === kp && (x.tamanho === null || x.tamanho.toUpperCase() === tam));
  };

  const filtered = useMemo(() => {
    if (!products) return [];
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) => p.nome.toLowerCase().includes(q) || (p.ean ?? "").toLowerCase().includes(q),
    );
  }, [products, search]);

  const tamanhoPadraoDaMesa = (): string | null => {
    // Puros: o tamanho da mesa. Mistos não têm tamanho fixo: todos.
    if (queue?.mode !== "normal") return null;
    return (QUEUES as readonly string[]).includes(queue.size) ? queue.size : null;
  };

  /** `tamanho` undefined = qualquer tamanho do produto (chip de órfão). */
  const toggle = (nome: string, tamanho?: string | null, nivelEscolhido: NivelExclusao = "bancada") => {
    const k = nome.toLowerCase();
    const sem = (l: string[]) => l.filter((t) => t.toLowerCase() !== k);
    const tem = (l: string[]) => l.some((t) => t.toLowerCase() === k);
    if (aba === "adicao") {
      setInclude((prev) => (tem(prev) ? sem(prev) : [...prev, nome]));
      return;
    }
    // Lista do galpão ainda não chegou: marcar agora cairia só na lista local.
    if (globalCarregando) return;
    const tam = (tamanho ?? "").toUpperCase();
    // Linha da fila (tamanho informado): casa pelo produto sem o tamanho. Chip/termo digitado: pelo texto.
    const kp = tamanho === undefined ? null : chaveProdutoGlobal(nome, tamanho);
    const doItem = (x: SelGlobal) =>
      (kp === null ? x.produto.toLowerCase() === k : chaveProdutoGlobal(x.produto) === kp) &&
      (tamanho === undefined || x.tamanho === null || x.tamanho.toUpperCase() === tam);
    // Exclusão: desmarcar tira da lista em que o item estiver; marcação nova vai pra do switch.
    if (globalSel.some(doItem) || tem(exclude)) {
      // Desmarcar tira das duas (o item pode estar na global e na local); o que a estação não pode tirar do galpão fica.
      setGlobalSel(globalSel.filter((x) => !doItem(x) || !podeTirar(x)));
      setExclude(sem(exclude));
      setEscolha(null);
    } else if (comGlobal && modoGlobalEfetivo) {
      // O clique JÁ marca (no tamanho da mesa); a faixa de tamanhos é só ajuste.
      // Antes o clique só abria a faixa e pedia um "Excluir" a mais: a linha
      // ficava sem ✓ e a operadora clicava de novo sem parar (Stefhany, 23/11).
      const nivel = nivelParaEnvio(globais, nivelEscolhido);
      // Tamanho da própria LINHA (nos mistos a linha é de outro tamanho que o da mesa); sem ele, o da mesa.
      // O nome vai como está na fila, com o tamanho no fim: o Nexus casa "contém o termo" e assim
      // "Symbol - G" não prende "Symbol Terra - G".
      const novo: SelGlobal = { produto: nome, tamanho: aceitaTamanho ? tam || tamanhoPadraoDaMesa() : null, ...(nivel ? { nivel } : null) };
      if (!temSel(globalSel, novo.produto, novo.tamanho)) setGlobalSel([...globalSel, novo]);
      if (aceitaTamanho) setEscolha(novo);
    } else setExclude([...exclude, nome]);
  };

  /** A marcação da faixa já existia no servidor quando a tela abriu? (essa a faixa não mexe) */
  const escolhaJaSalva = (x: SelGlobal) => temSel(globalBase, x.produto, x.tamanho);
  const semEscolha = (x: SelGlobal) =>
    escolhaJaSalva(x) ? globalSel : globalSel.filter((y) => chaveGlobal(y.produto, y.tamanho) !== chaveGlobal(x.produto, x.tamanho));

  /** Troca o tamanho da marcação recém-feita (a anterior sai, a nova entra). */
  const trocarTamanhoDaEscolha = (t: string | null) => {
    if (!escolha) return;
    const novo: SelGlobal = { ...escolha, tamanho: t }; // mantém o nível da marcação
    const resto = semEscolha(escolha);
    setGlobalSel(temSel(resto, novo.produto, novo.tamanho) ? resto : [...resto, novo]);
    setEscolha(novo);
  };

  const nExcluidos = globalNomes.length + exclude.filter((t) => !globalLower.has(t.toLowerCase())).length;

  const mudarModoGlobal = () => {
    const v = !modoGlobal;
    setModoGlobal(v);
    try {
      localStorage.setItem(GLOBAL_KEY, v ? "1" : "0");
    } catch {
      /* preferência só da sessão */
    }
  };

  /** Origem de um termo marcado na aba Exclusão (null fora dela / sem global). */
  const origemDe = (nome: string): { chave: "galpao" | "local"; title: string } | null => {
    if (aba !== "exclusao" || !comGlobal) return null;
    const k = nome.toLowerCase();
    const kp = chaveProdutoGlobal(nome);
    const g = globais?.termos.find((t) => (t.produto ?? t.termo).toLowerCase() === k || chaveProdutoGlobal(t.produto ?? t.termo) === kp);
    if (globalLower.has(k) || g || globalSel.some((x) => chaveProdutoGlobal(x.produto) === kp)) {
      const quando = g?.criadoEm ? fmtQuando(g.criadoEm) : null;
      return {
        chave: "galpao",
        title: g?.criadoPor
          ? `Excluído no galpão por ${g.criadoPor}${quando ? ` em ${quando}` : ""}`
          : "Excluído no galpão",
      };
    }
    return { chave: "local", title: "Só nesta estação" };
  };
  const chipOrigem = (nome: string) => {
    const o = origemDe(nome);
    if (!o) return null;
    return (
      <span style={o.chave === "galpao" ? galpaoChip : localChip} title={o.title}>
        {o.chave === "galpao" ? "galpão" : "só aqui"}
      </span>
    );
  };

  /** Item da coluna "Em falta agora": produto, tamanho, quem/quando, selos e o "Voltou". */
  const renderItemGalpao = ({ x, g, nivel }: { x: SelGlobal; g: ExclusaoGlobal | undefined; nivel: NivelExclusao }) => {
    const travado = !podeTirar(x);
    const quando = g?.criadoEm ? fmtQuando(g.criadoEm) : null;
    const chave = chaveGlobal(x.produto, x.tamanho);
    const emEscolha = !!escolha && chaveGlobal(escolha.produto, escolha.tamanho) === chave;
    return (
      <div key={chave} style={galpaoItemCol}>
        <div style={galpaoItem}>
          <span style={{ flex: 1, minWidth: 120 }}>
            <SeloVariante nome={x.produto} tamanho="pequeno" style={{ marginRight: 6, verticalAlign: "middle" }} />
            {x.produto}
          </span>
          {aceitaTamanho && <span style={tamChip}>{x.tamanho ?? "Todos"}</span>}
          {aceitaNivel && (
            <span style={nivel === "fabrica" ? nivelFabricaChip : nivelBancadaChip} data-testid="selo-nivel">
              {nivel === "fabrica" ? "Fábrica" : "Bancada"}
            </span>
          )}
          {aceitaNivel && g?.semPecaEm && (
            <span style={nivelBancadaChip} title={g.semPecaPorNome ? `Repositor: ${g.semPecaPorNome}` : undefined} data-testid="selo-sem-peca">
              Repositor: não tem
            </span>
          )}
          <small style={mistosSmall}>
            {g ? `${g.criadoPor ?? "galpão"}${quando ? ` · ${quando}` : ""}` : "novo, ainda não salvo"}
            {g?.pedidosPresos ? ` · prende ${g.pedidosPresos.total} pedido${g.pedidosPresos.total === 1 ? "" : "s"}` : ""}
          </small>
          {aceitaNivel && g?.podeMudarNivel && (
            <button
              style={limparBtn}
              disabled={mudandoNivel !== null}
              onClick={() => void trocarNivel(g, g.nivel === "fabrica" ? "bancada" : "fabrica")}
              data-testid="mudar-nivel"
            >
              {g.nivel === "fabrica" ? "Voltar pra bancada" : "Acabou na fábrica"}
            </button>
          )}
          {travado ? (
            <small style={mistosSmall} title={MSG_SO_QUEM_TIROU_DEVOLVE} data-testid="item-travado">
              🔒 {MSG_SO_QUEM_TIROU_DEVOLVE}
            </small>
          ) : (
            <button
              style={voltouBtn}
              onClick={() => {
                setGlobalSel(globalSel.filter((y) => chaveGlobal(y.produto, y.tamanho) !== chave));
                if (emEscolha) setEscolha(null);
              }}
              aria-label={`Tirar ${x.produto} ${x.tamanho ?? "todos os tamanhos"} do galpão`}
            >
              Voltou
            </button>
          )}
        </div>
        {emEscolha && escolha && (
          <div style={escolhaBox} data-testid="escolha-tamanho">
            <small style={mistosSmall}>Tamanho:</small>
            {[null, ...ORDEM_TAMANHOS].map((t) => (
              <button
                key={t ?? "todos"}
                style={escolha.tamanho === t ? tamSelOn : tamSelOff}
                onClick={() => trocarTamanhoDaEscolha(t)}
                aria-pressed={escolha.tamanho === t}
              >
                {t ?? TODOS_TAMANHOS}
              </button>
            ))}
            <small style={mistosSmall}>Vale depois de “Aplicar filtros”.</small>
          </div>
        )}
      </div>
    );
  };

  const globalMudou = useMemo(() => {
    const d = diffGlobal(globalBase, globalSel);
    return d.entraram.length > 0 || d.sairam.length > 0;
  }, [globalSel, globalBase]);

  // ---- Aba Exclusão em duas colunas ----
  const meuNome = useMemo(() => {
    try {
      const email = getOperadorEmail() ?? getOperadorNome();
      return email ? nomeDaOperadora(email).toLowerCase() : null;
    } catch {
      return null;
    }
  }, []);
  const tamanhosDaFila = useMemo(
    () => new Set((queue?.sizes?.length ? queue.sizes : queue ? [queue.size] : []).map((t) => t.toUpperCase())),
    [queue],
  );
  type ItemGalpao = { x: SelGlobal; g: ExclusaoGlobal | undefined; nivel: NivelExclusao };
  const itensGalpao = useMemo<ItemGalpao[]>(
    () =>
      globalSel.map((x) => {
        const g = globais ? acharGlobal(globais.termos, x.produto, x.tamanho) : undefined;
        return { x, g, nivel: (g?.nivel ?? x.nivel) === "fabrica" ? "fabrica" : "bancada" };
      }),
    [globalSel, globais],
  );
  const noRecorte = (i: ItemGalpao): boolean => {
    // O que ela acabou de marcar (ainda não salvo) aparece em qualquer recorte.
    if (!i.g) return true;
    if (recorte === "todos") return true;
    if (recorte === "meus") return !!meuNome && (i.g.criadoPor ?? "").trim().toLowerCase().startsWith(meuNome);
    return i.x.tamanho === null || tamanhosDaFila.size === 0 || tamanhosDaFila.has(i.x.tamanho.toUpperCase());
  };
  const itensVisiveis = itensGalpao.filter(noRecorte);
  const gruposGalpao = {
    fabrica: itensVisiveis.filter((i) => aceitaNivel && i.nivel === "fabrica"),
    bancada: itensVisiveis.filter((i) => !aceitaNivel || i.nivel === "bancada"),
  };
  const soAqui = exclude;
  /** Frase do rodapé: o que muda ao aplicar. */
  const resumoDoQueMuda = useMemo(() => {
    const d = diffGlobal(globalBase, globalSel);
    const locais = filters.excludeProducts ?? [];
    const k = (t: string) => t.trim().toLowerCase();
    const localEntrou = exclude.filter((t) => !locais.some((l) => k(l) === k(t))).length;
    const localSaiu = locais.filter((l) => !exclude.some((t) => k(t) === k(l))).length;
    const entram = d.entraram.length + localEntrou;
    const voltam = d.sairam.length + localSaiu;
    const partes: string[] = [];
    if (entram > 0) partes.push(`${entram} ${entram === 1 ? "entra" : "entram"} em falta`);
    if (voltam > 0) partes.push(`${voltam} ${voltam === 1 ? "volta" : "voltam"} pra fila`);
    if (black !== blackInicial) partes.push(black ? "o BLACK liga" : "o BLACK desliga");
    if (partes.length === 0) return "Nada mudou.";
    return `Ainda não salvo: ${partes.join(", ")}.`;
  }, [globalBase, globalSel, exclude, filters.excludeProducts, black, blackInicial]);

  // Termos marcados que NÃO estão na lista atual (persistidos de outra fila,
  // ou digitados à mão) — chips removíveis, senão ficam invisíveis.
  const orfaos = useMemo(() => {
    const nomes = new Set((products ?? []).map((p) => p.nome.toLowerCase()));
    const produtos = new Set((products ?? []).map((p) => chaveProdutoGlobal(p.produto ?? p.nome, p.tamanho)));
    return selected.filter((t) => !nomes.has(t.toLowerCase()) && !(globalLower.has(t.toLowerCase()) && produtos.has(chaveProdutoGlobal(t))));
  }, [selected, products, globalLower]);

  /** Pedidos afetados pela seleção da aba ativa (união dos orderIds). */
  const pedidosAfetados = useMemo(() => {
    if (!products || selected.length === 0) return 0;
    const ids = new Set<string>();
    for (const p of products) {
      if (linhaMarcada(p)) for (const id of p.orderIds) ids.add(id);
    }
    return ids.size;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, selected, selectedLower, globalSel, exclude, aba]);

  // ---- Filtro Mistos ----
  const pedidosMTodos = useMemo(
    () =>
      temMistos && queue
        ? pedidosMistos({ fila: daFila ?? [], lote: lote ?? [], size: queue.size, sizes: queue.sizes })
        : [],
    [temMistos, queue, daFila, lote],
  );
  // Exclusão que vai valer no claim: a do galpão (como ficar depois do Aplicar,
  // ou a atual se o switch "Em todas as estações" está desligado) ∪ a local.
  // Sem isso o quadro prometia 58 e o servidor entregava 2 (Victor, 07/11).
  const exclusaoAtiva = useMemo(
    // Exclusão por tamanho só o servidor aplica; o filtro local por nome só conhece as de todos os tamanhos.
    () => [
      ...(comGlobal ? (modoGlobalEfetivo ? globalSel : globalBase) : []).filter((x) => x.tamanho === null).map((x) => x.produto),
      ...exclude,
    ],
    [comGlobal, modoGlobalEfetivo, globalSel, globalBase, exclude],
  );
  // A do galpão com tamanho casa nome + tamanho, como o servidor: a peça marcada "Faltou" some da lista.
  const faltaAtiva = useMemo(
    () => termosDaSelecao(comGlobal ? (modoGlobalEfetivo ? globalSel : globalBase) : []),
    [comGlobal, modoGlobalEfetivo, globalSel, globalBase],
  );
  const pedidosM = useMemo(
    () => pedidosMistosSemFalta(pedidosMistosNosFiltros(pedidosMTodos, exclusaoAtiva, include), faltaAtiva),
    [pedidosMTodos, exclusaoAtiva, include, faltaAtiva],
  );
  const mistosForaPorFiltro = pedidosMTodos.length - pedidosM.length;
  const ranking = useMemo(() => rankingMistos(pedidosM), [pedidosM]);
  const fechados = useMemo(() => (mistos.length ? fechamCom(pedidosM, mistos) : []), [pedidosM, mistos]);
  const pick = useMemo(() => (queue ? pickingMistos(fechados, queue.size) : []), [fechados, queue]);
  const pickPorProduto = useMemo(() => new Map(pick.map((x) => [chaveMisto(x.produto), x])), [pick]);
  const mistosSet = useMemo(() => new Set(mistos.map(chaveMisto)), [mistos]);
  const rankingFiltrado = useMemo(() => {
    const q = semAcento(search.trim());
    return q ? ranking.filter((x) => semAcento(x.produto).includes(q)) : ranking;
  }, [ranking, search]);
  const orfaosMistos = useMemo(() => {
    const noRanking = new Set(ranking.map((x) => chaveMisto(x.produto)));
    return mistos.filter((t) => !noRanking.has(chaveMisto(t)));
  }, [ranking, mistos]);
  // Peça em falta no galpão: os tamanhos que cada produto precisa nos mistos e quais deles acabaram.
  const termosFalta = globais?.termos ?? null;
  const faltaPorProduto = useMemo(() => {
    const out = new Map<string, { faltam: string[]; necessarios: number }>();
    if (!termosFalta || termosFalta.length === 0) return out;
    const tamanhos = new Map<string, { produto: string; tams: Set<string> }>();
    for (const p of pedidosM) {
      for (const i of p.fora) {
        if (!TAMANHOS_MISTOS.includes(i.tamanho)) continue;
        const k = chaveMisto(i.produto);
        const x = tamanhos.get(k) ?? { produto: i.produto, tams: new Set<string>() };
        x.tams.add(i.tamanho);
        tamanhos.set(k, x);
      }
    }
    for (const [k, { produto, tams }] of tamanhos) {
      const faltam = [...tams].filter((t) => tamanhoEmFalta(produto, t, termosFalta));
      if (faltam.length > 0) out.set(k, { faltam, necessarios: tams.size });
    }
    return out;
  }, [pedidosM, termosFalta]);
  const emMistos = aba === "mistos" && temMistos;
  const meusReservadosSet = useMemo(() => new Set((meusReservados ?? []).map(chaveMisto)), [meusReservados]);

  // Estampa já tirada numa lista em aberto sai da seleção (também a que veio do filtro salvo).
  useEffect(() => {
    if (!jaTirados || jaTirados.size === 0) return;
    setMistos((prev) => (prev.some((t) => jaTirados.has(chaveMisto(t))) ? prev.filter((t) => !jaTirados.has(chaveMisto(t))) : prev));
  }, [jaTirados]);

  const toggleMisto = (produto: string) => {
    const k = chaveMisto(produto);
    if (jaTirados?.has(k)) return;
    setMistos((prev) => (prev.some((t) => chaveMisto(t) === k) ? prev.filter((t) => chaveMisto(t) !== k) : [...prev, produto]));
  };

  /** Folha de CONSULTA: não aplica filtro, não carimba, não reserva (a supervisão olha a demanda). */
  const imprimirMistos = async () => {
    if (!queue || imprimindoMistos || fechados.length === 0) return;
    setImprimindoMistos(true);
    setStatusMistos("Enviando pra impressora…");
    try {
      const base64 = gerarMistosPdf({ fila: queue.size, pedidos: fechados.length, linhas: pick, consulta: true, termosFalta });
      const out = await printPdfBase64(base64, {
        printer: getLabelPrinter(),
        jobName: `Mistos ${queue.size} (consulta)`,
      });
      setStatusMistos(
        out.ok
          ? `${mensagemDeImpressao(getLabelPrinter())}${temImpressora(getLabelPrinter()) ? "." : ""} Folha de CONSULTA — não reserva pedidos.`
          : `Falha ao imprimir: ${out.message ?? "motivo desconhecido"}`,
      );
    } catch (e) {
      setStatusMistos(`Falha ao imprimir: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImprimindoMistos(false);
    }
  };

  /**
   * "Imprimir e reservar": (1) aplica o filtro como o "Aplicar", (2) puxa a lista
   * nova no servidor, (3) CARIMBA os pedidos que ficaram com ela, (4) só então
   * imprime a folha dos pedidos reservados. Carimbo primeiro, papel depois (a
   * mesma ordem do Picking Geral): folha sem carimbo é o "mistos sumiram".
   */
  const imprimirEReservar = async () => {
    if (!queue || !onReservarMistos || imprimindoMistos || mistos.length === 0 || fechados.length === 0) return;
    const prometidos = fechados.length;
    setImprimindoMistos(true);
    setStatusMistos("Aplicando o filtro e reservando os pedidos…");
    // Segura o `lote()` de fundo do começo ao fim (o runner puxa a lista nova por baixo disto).
    onImprimindo?.(true);
    const finalizar = (msg: string) => {
      setStatusMistos(msg);
      onAviso?.(msg);
    };
    try {
      const prep = await prepararFiltros();
      if (!prep) {
        setStatusMistos("O filtro não foi aplicado. Nada foi reservado nem impresso.");
        return;
      }
      const r = await onReservarMistos(prep.f, prep.extra);
      if (!r.ok) {
        finalizar(r.motivo);
        return;
      }
      const novos = r.novos;
      if (novos.length === 0) {
        finalizar("Nenhum pedido novo com essas estampas. Nada foi reservado nem impresso.");
        return;
      }
      // Quem já estava na mão dela (pedido da mesa, já iniciado) é carimbado como no
      // "Tirar nova lista", mas não manda buscar a peça de novo na folha.
      const foraSet = new Set(r.foraDaFolha ?? []);
      const ids = novos.map((o) => o.id);
      const folhaPrevia = folhaDosReservados(novos.filter((o) => !foraSet.has(o.id)), queue.size);
      let listaId: string | null = null;
      let presos = 0;
      try {
        const resultado = await marcarListaImpressa({
          orderIds: ids,
          escopo: "lote",
          filtros: r.filtros,
          secoes: [{ tamanho: "MISTOS", linhas: folhaPrevia.linhas.map((l) => ({ produto: l.produto, qtd: l.total })) }],
        });
        if (resultado.presos <= 0) throw new Error("o servidor não confirmou a lista");
        listaId = resultado.listaId;
        presos = resultado.presos;
      } catch (e) {
        finalizar(
          `Os ${novos.length} pedidos saíram da fila e estão na SUA mesa, mas a lista NÃO foi carimbada (${e instanceof Error ? e.message : String(e)}) ` +
            "e a folha não foi impressa. Sem o carimbo eles podem voltar pra fila se ficarem parados — " +
            "tire a folha agora pelo Picking Geral (Meu lote).",
        );
        return;
      }
      // Carimbo parcial: só entram na folha (e no carimbo local) os que ficaram presos de fato.
      let presosIds = ids;
      const parcial = textoCarimbo(presos, ids.length);
      if (parcial) {
        let meus: Order[] | null = null;
        try {
          meus = onRecarregarPedidos ? await onRecarregarPedidos() : null;
        } catch {
          meus = null;
        }
        if (!meus) {
          finalizar(
            `${parcial} Não consegui conferir quais ficaram presos, então a folha NÃO foi impressa. ` +
              "Tire a folha pelo Picking Geral (Meu lote).",
          );
          return;
        }
        const presosNoServidor = new Set(meus.filter((o) => !!o.listaEm).map((o) => o.id));
        presosIds = ids.filter((id) => presosNoServidor.has(id));
      }
      if (presosIds.length > 0) onListaImpressa?.(presosIds, listaId);
      const presosSet = new Set(presosIds);
      const { paraFolha, fora } = separarFolha(
        novos.filter((o) => presosSet.has(o.id)),
        (o) => foraSet.has(o.id),
      );
      const avisoFora = textoForaDaFolha(fora.length);
      const quantos = [textoReservados(novos.length, prometidos), parcial, avisoFora].filter(Boolean).join(" ");
      if (paraFolha.length === 0) {
        finalizar(
          `${quantos} Nenhum pedido sobrou pra folha (as peças deles já estão com você), então nada foi impresso.`,
        );
        return;
      }
      setStatusMistos("Enviando pra impressora…");
      const folha = folhaDosReservados(paraFolha, queue.size);
      try {
        const base64 = gerarMistosPdf({ fila: queue.size, pedidos: folha.pedidos, linhas: folha.linhas, termosFalta });
        const out = await printPdfBase64(base64, { printer: getLabelPrinter(), jobName: `Mistos ${queue.size}` });
        finalizar(
          out.ok
            ? temImpressora(getLabelPrinter())
              ? `${quantos} ${mensagemDeImpressao(getLabelPrinter(), "Folha enviada")}; eles ficam com você até o fim do dia.`
              : `${quantos} ${mensagemDeImpressao(null)} Os pedidos ficam com você até o fim do dia.`
            : `${quantos} Falha ao imprimir: ${out.message ?? "motivo desconhecido"}. Os pedidos JÁ estão reservados com você — reimprima pelo Picking Geral (Meu lote).`,
        );
      } catch (e) {
        finalizar(
          `${quantos} Falha ao imprimir: ${e instanceof Error ? e.message : String(e)}. Os pedidos JÁ estão reservados com você — reimprima pelo Picking Geral (Meu lote).`,
        );
      }
    } catch (e) {
      finalizar(`Não deu pra reservar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      onImprimindo?.(false);
      setImprimindoMistos(false);
    }
  };

  const addManual = () => {
    const t = manual.trim();
    if (t.length < 2) return;
    toggle(t);
    setManual("");
  };

  /**
   * O que o "Aplicar" faz antes de entregar o filtro: grava o diff da exclusão do
   * galpão (termo a termo) e monta o filtro + extras. `null` = não deu pra salvar
   * a exclusão (o erro já está em `erroSalvar`).
   */
  const prepararFiltros = async (): Promise<{
    f: QueueFilters;
    extra: { imagens: Record<string, string | null>; exclusoesGlobais?: ExclusoesGlobais };
  } | null> => {
    let salvas: ExclusoesGlobais | undefined;
    if (comGlobal && globalMudou) {
      setSalvando(true);
      setErroSalvar(null);
      onSalvandoExclusao?.(true);
      // Diff contra o que a tela carregou: só o que ESTA estação mudou vai pro
      // servidor, termo a termo — nunca "substitui a lista" (apagaria o que
      // outra estação pôs enquanto o modal estava aberto).
      // A chave é termo + tamanho: "Moletom|P" entrar não toca em "Moletom|todos".
      const { entraram, sairam } = diffGlobal(globalBase, globalSel);
      let removendo = false;
      let enviandoFabrica = false;
      try {
        for (const t of entraram) {
          const tam = tamanhoParaEnvio(globais?.aceitaTamanho, t.tamanho);
          const nivel = nivelParaEnvio(globais, t.nivel ?? "bancada");
          enviandoFabrica = nivel === "fabrica";
          const r = await (nivel
            ? adicionarExclusaoGlobal(t.produto, tam, nivel)
            : tam
              ? adicionarExclusaoGlobal(t.produto, tam)
              : adicionarExclusaoGlobal(t.produto));
          if (!r) throw new Error("o servidor ainda não aceita a exclusão do galpão");
          salvas = r;
        }
        removendo = true;
        for (const t of sairam) {
          const id = globais ? acharGlobal(globais.termos, t.produto, t.tamanho)?.id : undefined;
          if (!id) continue;
          const r = await removerExclusaoGlobal(id);
          if (!r) throw new Error("o servidor ainda não aceita a exclusão do galpão");
          salvas = r;
        }
      } catch (e) {
        // O que já salvou fica salvo: o rascunho passa a refletir o servidor.
        try {
          const g = await getExclusoesGlobais();
          if (g) trocarBase(g);
        } catch {
          /* mantém o rascunho */
        }
        setErroSalvar(
          ehExclusaoNaoPermitida(e)
            ? aceitaNivel && !removendo && enviandoFabrica
              ? MSG_SO_SUPERVISAO_FABRICA
              : MSG_SO_QUEM_TIROU_DEVOLVE
            : e instanceof ApiError && e.status === 403
            ? MSG_SO_SUPERVISAO_EXCLUSAO
            : `Não consegui salvar a exclusão do galpão: ${e instanceof Error ? e.message : String(e)}`,
        );
        setSalvando(false);
        onSalvandoExclusao?.(false);
        return null;
      }
      if (salvas) {
        // O modal pode seguir aberto (Imprimir e reservar): a base passa a ser o que o servidor tem.
        trocarBase(salvas);
      }
      setSalvando(false);
      onSalvandoExclusao?.(false);
    }
    const f: QueueFilters = {
      // A data é do seletor da sidebar — passa intacta.
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      excludeProducts: exclude.length ? exclude : undefined,
      includeProducts: include.length ? include : undefined,
      // Sem a aba (fila carregando / nexus antigo) o filtro salvo passa INTACTO —
      // mexer só numa exclusão não pode apagar o Filtro Mistos de ontem.
      mistosProdutos: temMistos ? (mistos.length ? mistos : undefined) : filters.mistosProdutos,
      // "Só únicos" é o botão da sidebar — passa intacto.
      soUnicos: filters.soUnicos,
    };
    const extra = {
      imagens: Object.fromEntries(
        ranking.filter((x) => mistosSet.has(chaveMisto(x.produto))).map((x) => [x.produto, x.imagemUrl]),
      ),
      ...(salvas ? { exclusoesGlobais: salvas } : null),
    };
    return { f, extra };
  };

  const aplicar = async () => {
    if (salvando || imprimindoMistos || mudandoNivel !== null) return;
    const prep = await prepararFiltros();
    if (prep) {
      definirBlack(black);
      onApply(prep.f, prep.extra);
    }
  };

  return (
    <div style={overlay} onClick={onClose}>
      <div style={box} onClick={(e) => e.stopPropagation()}>
        <div style={headerRow}>
          <h2 style={titulo}>Filtro Inteligente</h2>
          {queue && <span style={filaChip}>Fila {queue.size}</span>}
          <div style={{ flex: 1 }} />
          <button style={fecharBtn} onClick={onClose} title="Fechar (Esc)">
            ×
          </button>
        </div>

        <div style={abasRow}>
          <button style={aba === "exclusao" ? abaOn : abaOff} onClick={() => setAba("exclusao")}>
            Filtro Exclusão{nExcluidos > 0 ? ` (${nExcluidos})` : ""}
          </button>
          <button style={aba === "adicao" ? abaOn : abaOff} onClick={() => setAba("adicao")}>
            Filtro Adição{include.length > 0 ? ` (${include.length})` : ""}
          </button>
          {temMistos && (
            <button style={aba === "mistos" ? abaMistosOn : abaOff} onClick={() => setAba("mistos")}>
              Filtro Mistos{mistos.length > 0 ? ` (${mistos.length})` : ""}
            </button>
          )}
        </div>
        <p style={abaHint}>
          {aba === "mistos" ? (
            <>
              Marque os produtos que ficam nesta separação (em todos os tamanhos) — só ficam na fila os{" "}
              <strong>mistos do {queue?.size}</strong> cujas peças de outro tamanho são <strong>todas</strong>{" "}
              desses produtos.
            </>
          ) : aba === "exclusao" ? (
            <>
              Marque o que <strong>acabou</strong>: os pedidos com essa peça <strong>saem</strong> da fila e
              as outras mesas recebem o aviso.
            </>
          ) : (
            <>
              Marque produtos pra ver <strong>só</strong> pedidos que os contêm.
            </>
          )}
        </p>

        {emMistos && (
          <div style={quadroMistos} data-testid="quadro-mistos">
            {mistos.length > 0 ? (
              <>
                Com {mistos.length === 1 ? "esse produto" : `esses ${mistos.length} produtos`}{" "}
                <b style={quadroNum}>{fechados.length}</b> mistos do {queue?.size} fecham (de {pedidosM.length}) ·
                picking de <b style={quadroDestaque}>{totalFora(fechados)} peças</b>
                {mistosForaPorFiltro > 0 && (
                  <small style={mistosSmall}>
                    {" "}
                    · {mistosForaPorFiltro} misto{mistosForaPorFiltro === 1 ? "" : "s"} já fora pelo filtro de exclusão/adição
                  </small>
                )}
              </>
            ) : (
              <>
                Do que mais fecha mistos do {queue?.size} sozinho pro que menos. Marque pra ver a grade que
                precisa ser pega.
                {mistosForaPorFiltro > 0 && (
                  <small style={mistosSmall}>
                    {" "}
                    · {mistosForaPorFiltro} misto{mistosForaPorFiltro === 1 ? "" : "s"} já fora pelo filtro de exclusão/adição
                  </small>
                )}
              </>
            )}
          </div>
        )}

        {aba === "exclusao" && (
          <div style={colunasWrap} data-testid="exclusao-colunas">
            {/* ---- Esquerda: o que tem na fila dela ---- */}
            <section style={colunaBox} aria-label="Na sua fila">
              <div style={colunaTitulo}>
                <strong>Na sua fila</strong>
                <small style={mistosSmall}>marque o que acabou</small>
              </div>
              {globalCarregando && (
                <small style={mistosSmall} data-testid="global-carregando">
                  Carregando a lista do galpão…
                </small>
              )}
              {estadoGlobal === "erro" && (
                <div style={globalRow}>
                  <small style={mistosSmall} data-testid="global-erro">
                    Não consegui carregar a lista do galpão. O que você marcar agora vale só nesta estação.
                  </small>
                  <button style={tamSelOff} onClick={tentarGlobalDeNovo}>
                    Tentar de novo
                  </button>
                </div>
              )}
              {comGlobal && globalSoLeitura && (
                <small style={mistosSmall} data-testid="global-so-leitura">
                  {MSG_SO_SUPERVISAO_EXCLUSAO}
                </small>
              )}
              {comGlobal && !globalSoLeitura && (
                <label style={soEstacaoLabel} title="Por padrão a falta vale pro galpão inteiro">
                  <input type="checkbox" checked={!modoGlobal} onChange={mudarModoGlobal} />
                  Marcar só nesta estação
                </label>
              )}
              <input
                style={buscaInput}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar produto ou EAN…"
                spellCheck={false}
              />
              <button type="button" style={linkBtn} onClick={() => setManualAberto((v) => !v)} aria-expanded={manualAberto}>
                Não achou? Tirar tudo que contém…
              </button>
              {manualAberto && (
                <div style={manualRow}>
                  <input
                    style={manualInput}
                    value={manual}
                    placeholder="Adicionar termo manual (ex.: Moletom)…"
                    onChange={(e) => setManual(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addManual();
                      }
                    }}
                    spellCheck={false}
                    autoFocus
                  />
                  <button style={addBtn} onClick={addManual}>
                    Adicionar
                  </button>
                </div>
              )}
              <div style={listaColuna} className="thin-scroll">
                {prodErro && <div style={avisoBox}>{prodErro}</div>}
                {carregandoFila && <span style={vazio}>Carregando produtos da fila…</span>}
                {!carregandoFila && products !== null && filtered.length === 0 && (
                  <span style={vazio}>Nenhum produto encontrado nesta fila nem no seu lote.</span>
                )}
                {filtered.map((p) => {
                  const marcado = linhaMarcada(p);
                  const kp = chaveProdutoGlobal(p.produto ?? p.nome, p.tamanho);
                  const tamP = (p.tamanho ?? "").toUpperCase();
                  const sel = globalSel.find((x) => chaveProdutoGlobal(x.produto) === kp && (x.tamanho === null || x.tamanho.toUpperCase() === tamP));
                  const g = sel && globais ? acharGlobal(globais.termos, sel.produto, sel.tamanho) : undefined;
                  const travado = !!sel && !podeTirar(sel);
                  const quando = g?.criadoEm ? fmtQuando(g.criadoEm) : null;
                  return (
                    <div key={`${p.nome}|${p.tamanho ?? ""}|${p.ean ?? ""}`} style={marcado ? linhaOn : linha} data-testid="linha-fila" data-marcado={marcado ? "1" : "0"}>
                      {p.imagemUrl ? (
                        <img
                          src={miniatura(p.imagemUrl) ?? undefined}
                          alt=""
                          style={{ ...thumb, ...(marcado ? thumbOff : null) }}
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <span style={thumbEmpty}>?</span>
                      )}
                      <span style={linhaCorpo}>
                        <span style={{ ...rowNome, ...(marcado ? rowNomeOff : null) }}>
                          <SeloVariante nome={p.nome} tamanho="medio" style={{ marginRight: 6, verticalAlign: "middle" }} />
                          {p.nome}
                        </span>
                        <span style={linhaMeta}>
                          {p.tamanho && <span style={tamChip}>{p.tamanho}</span>}
                          {marcado && chipOrigem(p.nome)}
                          {p.noLote && (
                            <span style={loteChip} title="Está num pedido do seu lote">
                              no lote
                            </span>
                          )}
                          <span style={qtdChip}>{p.quantidade}x</span>
                          <span style={pedChip}>
                            {p.pedidos} ped{p.pedidos === 1 ? "" : "s"}
                          </span>
                          {marcado && g && (
                            <small style={mistosSmall}>
                              {g.criadoPor ?? "galpão"}
                              {quando ? ` · ${quando}` : ""}
                            </small>
                          )}
                        </span>
                      </span>
                      <span style={linhaAcoes}>
                        {marcado ? (
                          travado ? (
                            <small style={mistosSmall} title={MSG_SO_QUEM_TIROU_DEVOLVE}>
                              🔒
                            </small>
                          ) : (
                            <button style={voltouBtn} onClick={() => toggle(p.nome, p.tamanho ?? null)} aria-label={`Voltou ${p.nome}`}>
                              Voltou
                            </button>
                          )
                        ) : (
                          <>
                            <button style={faltouBtn} onClick={() => toggle(p.nome, p.tamanho ?? null, "bancada")} aria-label={`Faltou ${p.nome}`}>
                              Faltou
                            </button>
                            {podeFabrica && modoGlobalEfetivo && (
                              <button style={fabricaBtn} onClick={() => toggle(p.nome, p.tamanho ?? null, "fabrica")} aria-label={`Acabou na fábrica ${p.nome}`}>
                                Acabou na fábrica
                              </button>
                            )}
                          </>
                        )}
                      </span>
                    </div>
                  );
                })}
                {orfaos.length > 0 && (
                  <div style={orfaosWrap}>
                    <span style={secaoTitulo}>Marcados fora desta lista</span>
                    <div style={orfaosRow}>
                      {orfaos.map((t) => (
                        <span key={t} style={orfaoChip}>
                          {t}
                          {chipOrigem(t)}
                          <button style={orfaoRemove} onClick={() => toggle(t)} title="Remover">
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* ---- Direita: o que está em falta agora ---- */}
            <section style={colunaBox} aria-label="Em falta agora">
              <div style={colunaTitulo}>
                <strong>Em falta agora</strong>
                <span style={{ display: "inline-flex", gap: 4 }} role="group" aria-label="Recorte da lista">
                  {([
                    ["tamanho", queue?.mode === "normal" ? `Do tamanho ${queue.size}` : "Do tamanho da fila"],
                    ["meus", "Que eu marquei"],
                    ["todos", "Galpão inteiro"],
                  ] as const).map(([chave, rotulo]) => (
                    <button
                      key={chave}
                      style={recorte === chave ? tamSelOn : tamSelOff}
                      onClick={() => setRecorte(chave)}
                      aria-pressed={recorte === chave}
                    >
                      {rotulo}
                    </button>
                  ))}
                </span>
              </div>
              <div style={listaColuna} className="thin-scroll" data-testid="lista-galpao">
                {aceitaNivel && (
                  <GrupoFalta
                    titulo="Acabou na fábrica"
                    frase="Só a supervisão devolve."
                    quantos={gruposGalpao.fabrica.length}
                    vazio="Nada acabou na fábrica."
                  >
                    {gruposGalpao.fabrica.map(renderItemGalpao)}
                  </GrupoFalta>
                )}
                <GrupoFalta
                  titulo={aceitaNivel ? "Faltou na bancada" : "No galpão"}
                  frase={
                    aceitaNivel
                      ? "O repositor foi avisado. Volta quando ele repõe ou alguém tira."
                      : "Vale pra todas as estações até alguém tirar."
                  }
                  quantos={gruposGalpao.bancada.length}
                  vazio="Nada em falta na bancada."
                >
                  {gruposGalpao.bancada.map(renderItemGalpao)}
                </GrupoFalta>
                <GrupoFalta
                  titulo="Só nesta estação"
                  frase="As outras mesas não veem."
                  quantos={soAqui.length}
                  vazio="Nada marcado só aqui."
                >
                  {soAqui.map((t) => (
                    <div key={t} style={galpaoItem}>
                      <span style={{ flex: 1 }}>{t}</span>
                      <button style={voltouBtn} onClick={() => toggle(t)} aria-label={`Voltou ${t}`}>
                        Voltou
                      </button>
                    </div>
                  ))}
                </GrupoFalta>
                <div style={blackBox} data-testid="filtro-black">
                  <div style={globalRow}>
                    <button
                      style={globalSw}
                      onClick={() => setBlack((v) => !v)}
                      role="switch"
                      aria-checked={black}
                      disabled={blackEstado?.tipo === "indisponivel"}
                      title="BLACK: esconde o que foi vendido além do estoque real"
                    >
                      <span style={black ? swTrackOn : swTrackOff} aria-hidden="true">
                        <span style={black ? swKnobOn : swKnobOff} />
                      </span>
                      <strong>BLACK</strong>
                    </button>
                    <small style={mistosSmall}>
                      {blackEstado === null
                        ? "carregando…"
                        : blackEstado.tipo === "indisponivel"
                          ? "indisponível neste servidor"
                          : blackEstado.tipo === "erro"
                            ? `não carregou: ${blackEstado.mensagem}`
                            : !blackEstado.dados.ativo
                              ? "desligado pela gestão"
                              : blackEstado.dados.totais.pedidos === 0
                                ? "nada a esconder nesta fila"
                                : `${blackEstado.dados.totais.pedidos.toLocaleString("pt-BR")} pedidos fora · ${blackEstado.dados.totais.pecas.toLocaleString("pt-BR")} peças vendidas além do estoque real`}
                    </small>
                    {blackEstado?.tipo === "ok" && blackEstado.dados.ativo && blackDaFila.length > 0 && (
                      <button style={limparBtn} onClick={() => setBlackAberto((v) => !v)}>
                        {blackAberto ? "Ocultar lista" : "Ver lista"}
                      </button>
                    )}
                  </div>
                  {blackAberto && blackDaFila.length > 0 && (
                    <div style={blackLista}>
                      {blackDaFila.map((i) => (
                        <div key={i.varianteId} style={blackLinha}>
                          <span style={{ flex: 1 }}>
                            {i.produto} - {i.tamanho}
                          </span>
                          <span style={mistosSmall}>
                            subiu {i.subidoNaoRecebido} · site {i.siteAgora} · faltam {i.excedente} · {i.pedidos}{" "}
                            {i.pedidos === 1 ? "pedido" : "pedidos"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}
        {aba !== "exclusao" && (
          <>
        <input
          style={buscaInput}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={emMistos ? "Buscar produto…" : "Buscar produto ou EAN…"}
          spellCheck={false}
        />

        <div style={lista}>
          {prodErro && <div style={avisoBox}>{prodErro}</div>}
          {carregandoFila && <span style={vazio}>Carregando produtos da fila…</span>}
          {!carregandoFila && !emMistos && products !== null && filtered.length === 0 && (
            <span style={vazio}>Nenhum produto encontrado nesta fila nem no seu lote.</span>
          )}
          {!carregandoFila && emMistos && rankingFiltrado.length === 0 && (
            <span style={vazio}>Nenhum misto com peça de outro tamanho nesta fila.</span>
          )}
          {emMistos &&
            rankingFiltrado.slice(0, 300).map((x) => {
              const listaN = jaTirados?.get(chaveMisto(x.produto));
              const marcado = listaN === undefined && mistosSet.has(chaveMisto(x.produto));
              const g = pickPorProduto.get(chaveMisto(x.produto));
              return (
                <button
                  key={chaveMisto(x.produto)}
                  style={listaN !== undefined ? { ...row, opacity: 0.5, cursor: "not-allowed" } : marcado ? rowMistosOn : row}
                  onClick={() => toggleMisto(x.produto)}
                  disabled={listaN !== undefined}
                  title={listaN !== undefined ? `Já está na Lista ${listaN}` : undefined}
                >
                  <span style={marcado ? checkMistosOn : checkOff}>{marcado ? "✓" : ""}</span>
                  {x.imagemUrl ? (
                    <img
                      src={miniatura(x.imagemUrl) ?? undefined}
                      alt=""
                      style={thumbMistos}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <span style={{ ...thumbMistos, display: "grid", placeItems: "center", color: "var(--text-faint)", fontWeight: 700 }}>
                      ?
                    </span>
                  )}
                  <span style={mistosNomeCol}>
                    <span style={mistosNome}><SeloVariante nome={x.produto} tamanho="pequeno" style={{ marginRight: 6, verticalAlign: "middle" }} />{x.produto}</span>
                    {listaN !== undefined && <small style={mistosSmall}>na Lista {listaN}</small>}
                    {marcado && meusReservadosSet.has(chaveMisto(x.produto)) && (
                      <small style={mistosSmall}>reservado pra você</small>
                    )}
                    <small style={mistosSmall}>
                      de outro tamanho em {x.aparece} mistos do {queue?.size}
                    </small>
                    {faltaPorProduto.get(chaveMisto(x.produto)) && (
                      <span style={gradeRow} data-testid="mistos-em-falta">
                        {faltaPorProduto.get(chaveMisto(x.produto))!.faltam.map((t) => (
                          <span key={t} style={gradeChipFalta} title="Em falta no galpão">
                            <s>{t}</s> em falta
                          </span>
                        ))}
                        {faltaPorProduto.get(chaveMisto(x.produto))!.faltam.length === faltaPorProduto.get(chaveMisto(x.produto))!.necessarios && (
                          <span style={gradeChipFalta}>produto em falta</span>
                        )}
                      </span>
                    )}
                    {marcado && queue && (
                      <span style={gradeRow}>
                        {tamanhosDaLinha(g ?? { grade: {} }, queue.size).map((t) => {
                          const n = g?.grade[t] ?? 0;
                          const falta = n > 0 && !!tamanhoEmFalta(x.produto, t, termosFalta);
                          return (
                            <span key={t} style={falta ? gradeChipFalta : n ? gradeChip : gradeChipZero} title={falta ? "Em falta no galpão" : undefined}>
                              <b>{t}</b> {falta ? <s>{n}</s> : n}
                              {falta ? " em falta" : ""}
                            </span>
                          );
                        })}
                        <span style={pegarChip}>
                          <b>pegar</b> {g?.total ?? 0}
                        </span>
                      </span>
                    )}
                  </span>
                  <span style={sozinhoCol}>
                    <b style={marcado ? sozinhoNumOn : sozinhoNum}>{x.sozinho}</b>
                    <small style={mistosSmall}>fecha sozinho</small>
                  </span>
                </button>
              );
            })}
          {!emMistos && filtered.map((p) => {
            const marcado = linhaMarcada(p);
            return (
              <button
                key={`${p.nome}|${p.tamanho ?? ""}|${p.ean ?? ""}`}
                style={marcado ? rowOn : row}
                onClick={() => toggle(p.nome, p.tamanho ?? null)}
              >
                <span style={marcado ? checkOn : checkOff}>{marcado ? "✓" : ""}</span>
                {p.imagemUrl ? (
                  <img
                    src={miniatura(p.imagemUrl) ?? undefined}
                    alt=""
                    style={{ ...thumb, ...(marcado ? thumbOff : null) }}
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span style={thumbEmpty}>?</span>
                )}
                <span style={rowNome}>
                  <SeloVariante nome={p.nome} tamanho="medio" style={{ marginRight: 6, verticalAlign: "middle" }} />
                  {p.nome}
                </span>
                {p.tamanho && <span style={tamChip}>{p.tamanho}</span>}
                {marcado && chipOrigem(p.nome)}
                {p.noLote && (
                  <span style={loteChip} title="Está num pedido do seu lote">
                    no lote
                  </span>
                )}
                <span style={qtdChip}>{p.quantidade}x</span>
                <span style={pedChip}>
                  {p.pedidos} ped{p.pedidos === 1 ? "" : "s"}
                </span>
              </button>
            );
          })}
          {(emMistos ? orfaosMistos : orfaos).length > 0 && (
            <div style={orfaosWrap}>
              <span style={secaoTitulo}>Marcados fora desta lista</span>
              <div style={orfaosRow}>
                {(emMistos ? orfaosMistos : orfaos).map((t) => (
                  <span key={t} style={orfaoChip}>
                    {t}
                    {!emMistos && chipOrigem(t)}
                    <button style={orfaoRemove} onClick={() => (emMistos ? toggleMisto(t) : toggle(t))} title="Remover">
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {!emMistos && (
        <div style={manualRow}>
          <input
            style={manualInput}
            value={manual}
            placeholder="Adicionar termo manual (ex.: Moletom)…"
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addManual();
              }
            }}
            spellCheck={false}
          />
          <button style={addBtn} onClick={addManual}>
            Adicionar
          </button>
        </div>
        )}

          </>
        )}

        {erroSalvar && <div style={avisoBox}>{erroSalvar}</div>}
        {emMistos && statusMistos && <div style={statusMistosBox}>{statusMistos}</div>}
        {emMistos && textoReservadosPorOutras(reservados) && (
          <div style={reservadosBox}>{textoReservadosPorOutras(reservados)}</div>
        )}

        {aba === "exclusao" ? (
          <div style={acoesRow}>
            <span style={rodapeInfo} data-testid="resumo-exclusao">
              {resumoDoQueMuda}
              {resumoDoQueMuda !== "Nada mudou." && pedidosAfetados > 0
                ? ` ${pedidosAfetados} ${pedidosAfetados === 1 ? "pedido sai" : "pedidos saem"} da fila.`
                : ""}
            </span>
            <div style={{ flex: 1 }} />
            <MenuPopover
              rotuloAria="Mais opções"
              itens={[
                { chave: "limpar-tudo", rotulo: "Limpar tudo", onSelecionar: onClear },
                ...(comGlobal && !globalSoLeitura && globalSel.some(podeTirar)
                  ? [{ chave: "limpar-galpao", rotulo: "Limpar do galpão", onSelecionar: () => setGlobalSel(globalSel.filter((x) => !podeTirar(x))) }]
                  : []),
              ]}
            />
            <button style={cancelarBtn} onClick={onClose}>
              Cancelar
            </button>
            <button style={salvando ? { ...aplicarBtn, opacity: 0.6, cursor: "wait" } : aplicarBtn} onClick={() => void aplicar()} disabled={salvando || imprimindoMistos || mudandoNivel !== null}>
              {salvando ? "Salvando…" : "Aplicar filtros"}
            </button>
          </div>
        ) : (
        <div style={acoesRow}>
          <span style={rodapeInfo}>
            {emMistos ? (
              mistos.length > 0 ? (
                <>
                  <strong>{mistos.length}</strong> produto{mistos.length === 1 ? "" : "s"} marcado
                  {mistos.length === 1 ? "" : "s"}
                </>
              ) : (
                "Nenhum produto marcado"
              )
            ) : selected.length > 0 ? (
              (
                <>
                  <strong>{pedidosAfetados}</strong> pedido{pedidosAfetados === 1 ? "" : "s"}{" "}
                  fica{pedidosAfetados === 1 ? "" : "m"} visív{pedidosAfetados === 1 ? "el" : "eis"}
                </>
              )
            ) : (
              "Nenhum item marcado"
            )}
          </span>
          <div style={{ flex: 1 }} />
          <button style={limparBtn} onClick={emMistos ? () => setMistos([]) : onClear} disabled={imprimindoMistos}>
            {emMistos ? "Limpar" : "Limpar tudo"}
          </button>
          <button style={cancelarBtn} onClick={onClose}>
            Cancelar
          </button>
          {emMistos && mistos.length > 0 && (
            <button
              style={imprimindoMistos ? consultaBtnOff : consultaBtn}
              onClick={() => void imprimirMistos()}
              disabled={imprimindoMistos || fechados.length === 0}
              title="Imprime a folha pra olhar a demanda — NÃO reserva os pedidos"
            >
              Só consultar (não reserva)
            </button>
          )}
          {emMistos && mistos.length > 0 && onReservarMistos && (
            <button
              style={imprimindoMistos ? imprimirMistosBtnOff : imprimirMistosBtn}
              onClick={() => void imprimirEReservar()}
              disabled={imprimindoMistos || salvando || fechados.length === 0}
              title="Tira os pedidos da fila pra todo mundo, deixa só com você e imprime a folha"
            >
              🖨 Imprimir e reservar
            </button>
          )}
          <button style={salvando ? { ...aplicarBtn, opacity: 0.6, cursor: "wait" } : aplicarBtn} onClick={() => void aplicar()} disabled={salvando || imprimindoMistos || mudandoNivel !== null}>
            {salvando ? "Salvando…" : "Aplicar filtros"}
          </button>
        </div>
        )}
      </div>
    </div>
  );
}

/** Grupo da coluna "Em falta agora": título, contagem e uma frase. */
function GrupoFalta({ titulo, frase, quantos, vazio, children }: { titulo: string; frase: string; quantos: number; vazio: string; children: ReactNode }) {
  return (
    <div style={grupoBox}>
      <div style={grupoTitulo}>
        <strong>{titulo}</strong>
        <span style={grupoContagem}>{quantos}</span>
      </div>
      <small style={mistosSmall}>{frase}</small>
      {quantos === 0 ? <small style={vazio_}>{vazio}</small> : children}
    </div>
  );
}

// ---- Aba Exclusão em duas colunas ----
const colunasWrap: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
  gap: 14,
  overflowY: "auto",
};
const colunaBox: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  minHeight: 0,
  minWidth: 0,
  padding: 10,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
};
const colunaTitulo: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", color: "var(--text)", fontSize: 14 };
const listaColuna: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, paddingRight: 2 };
const soEstacaoLabel: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)", cursor: "pointer" };
const linkBtn: CSSProperties = { background: "none", border: "none", padding: 0, font: "inherit", fontSize: 12, color: "var(--accent, #4da3ff)", textDecoration: "underline", cursor: "pointer", alignSelf: "flex-start" };
const linha: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "7px 9px", background: "var(--bg-input)", border: "1px solid var(--border)", borderRadius: 10 };
const linhaOn: CSSProperties = { ...linha, borderColor: "var(--danger-border)", background: "var(--danger-bg)" };
const linhaCorpo: CSSProperties = { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 };
const linhaMeta: CSSProperties = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
const linhaAcoes: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 };
const faltouBtn: CSSProperties = { padding: "6px 12px", background: "var(--warning-bg)", color: "var(--warning-text)", border: "1px solid var(--warning-dot)", borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: "pointer" };
const fabricaBtn: CSSProperties = { padding: "6px 10px", background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid var(--danger-border)", borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: "pointer" };
const voltouBtn: CSSProperties = { padding: "5px 11px", background: "transparent", color: "var(--text-secondary)", border: "1px solid var(--border-strong)", borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: "pointer" };
const gradeChipFalta: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, padding: "1px 7px", borderRadius: 6, background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid var(--danger-border)" };
const grupoBox: CSSProperties = { display: "flex", flexDirection: "column", gap: 5, padding: "8px 0", borderBottom: "1px solid var(--border)" };
const grupoTitulo: CSSProperties = { display: "flex", alignItems: "center", gap: 8, color: "var(--text)", fontSize: 13 };
const grupoContagem: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 800, padding: "1px 8px", borderRadius: 999, background: "var(--bg-input)", border: "1px solid var(--border)", color: "var(--text-secondary)" };
const vazio_: CSSProperties = { color: "var(--text-faint)", fontSize: 12 };
const galpaoItemCol: CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const overlay: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0, 0, 0, 0.6)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 60,
};

const box: CSSProperties = {
  width: 980,
  maxWidth: "96vw",
  height: "min(720px, 90vh)",
  background: "var(--bg-elevated)",
  border: "1px solid var(--border-strong)",
  borderRadius: 16,
  padding: "20px 22px",
  display: "flex",
  flexDirection: "column",
  gap: 10,
  boxSizing: "border-box",
};

const headerRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10 };

const titulo: CSSProperties = { margin: 0, fontSize: 18, fontWeight: 800, color: "var(--text)" };

const filaChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontWeight: 700,
  padding: "2px 10px",
  borderRadius: 999,
  background: "var(--info-bg)",
  color: "var(--info-text)",
  border: "1px solid var(--info-border)",
};

const fecharBtn: CSSProperties = {
  background: "transparent",
  border: 0,
  color: "var(--text-muted)",
  fontSize: 24,
  fontWeight: 700,
  cursor: "pointer",
  lineHeight: 1,
};

const secaoTitulo: CSSProperties = {
  fontSize: 10,
  fontWeight: 800,
  letterSpacing: 1,
  textTransform: "uppercase",
  color: "var(--text-muted)",
};

const abasRow: CSSProperties = {
  display: "flex",
  gap: 4,
  padding: 4,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  alignSelf: "flex-start",
};

const abaOff: CSSProperties = {
  padding: "7px 16px",
  background: "transparent",
  border: 0,
  borderRadius: 7,
  color: "var(--text-secondary)",
  fontSize: 13,
  fontWeight: 700,
  cursor: "pointer",
};

const abaOn: CSSProperties = {
  ...abaOff,
  background: "var(--bg-input)",
  color: "var(--text)",
  boxShadow: "inset 0 0 0 1px var(--border-strong)",
};

const abaHint: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: "var(--text-secondary)",
  lineHeight: 1.4,
};

const buscaInput: CSSProperties = {
  padding: "9px 12px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 9,
  color: "var(--text)",
  fontSize: 13,
  outline: "none",
};

const lista: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const vazio: CSSProperties = { fontSize: 13, color: "var(--text-muted)", padding: "12px 4px" };

const avisoBox: CSSProperties = {
  padding: "10px 14px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: 10,
  color: "var(--warning-text)",
  fontSize: 12,
  lineHeight: 1.4,
};

const row: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "8px 10px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  cursor: "pointer",
  textAlign: "left",
  width: "100%",
  boxSizing: "border-box",
};

const rowOn: CSSProperties = {
  ...row,
  border: "1px solid var(--danger-border)",
  background: "var(--danger-bg)",
};

const checkOff: CSSProperties = {
  width: 22,
  height: 22,
  borderRadius: 6,
  border: "2px solid var(--border-strong)",
  display: "grid",
  placeItems: "center",
  flexShrink: 0,
  fontSize: 13,
  fontWeight: 800,
  color: "transparent",
};

const checkOn: CSSProperties = {
  ...checkOff,
  border: "2px solid var(--danger-text)",
  background: "var(--danger-text)",
  color: "#fff",
};

const thumb: CSSProperties = {
  width: 34,
  height: 34,
  borderRadius: 6,
  objectFit: "cover",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  flexShrink: 0,
};

const thumbOff: CSSProperties = { opacity: 0.5, filter: "grayscale(1)" };

const thumbEmpty: CSSProperties = {
  ...thumb,
  display: "grid",
  placeItems: "center",
  color: "var(--text-faint)",
  fontSize: 14,
  fontWeight: 700,
};

const rowNome: CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const rowNomeOff: CSSProperties = {
  textDecoration: "line-through",
  color: "var(--text-muted)",
};

const tamChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--bg-input)",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
  flexShrink: 0,
};

const qtdChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontWeight: 700,
  color: "var(--text-secondary)",
  flexShrink: 0,
};

const loteChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--success-bg)",
  color: "var(--success-text)",
  border: "1px solid var(--success-border)",
  flexShrink: 0,
};

const pedChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  color: "var(--text-muted)",
  flexShrink: 0,
};

const orfaosWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, paddingTop: 6 };

const orfaosRow: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6 };

const orfaoChip: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "3px 6px 3px 10px",
  background: "var(--info-bg)",
  border: "1px solid var(--info-border)",
  borderRadius: 999,
  color: "var(--info-text)",
  fontSize: 12,
  fontWeight: 600,
};

const orfaoRemove: CSSProperties = {
  background: "transparent",
  border: 0,
  color: "inherit",
  fontSize: 14,
  fontWeight: 800,
  cursor: "pointer",
  lineHeight: 1,
  padding: "0 2px",
};

const manualRow: CSSProperties = { display: "flex", gap: 8 };

const manualInput: CSSProperties = {
  flex: 1,
  padding: "8px 12px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 9,
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
};

const addBtn: CSSProperties = {
  padding: "8px 14px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 9,
  color: "var(--text)",
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
};

const acoesRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, marginTop: 2 };

const rodapeInfo: CSSProperties = { fontSize: 12, color: "var(--text-secondary)" };

const limparBtn: CSSProperties = {
  padding: "9px 12px",
  background: "transparent",
  border: "1px dashed var(--border-strong)",
  borderRadius: 9,
  color: "var(--text-muted)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const cancelarBtn: CSSProperties = {
  padding: "9px 14px",
  background: "transparent",
  border: "1px solid var(--border-strong)",
  borderRadius: 9,
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const aplicarBtn: CSSProperties = {
  padding: "9px 18px",
  background: "var(--success-dot)",
  border: "1px solid var(--success-dot)",
  borderRadius: 9,
  color: "#04150c",
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

// ---- Filtro Mistos (âmbar) ----

const abaMistosOn: CSSProperties = {
  ...abaOff,
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  boxShadow: "inset 0 0 0 1px var(--warning-border)",
};

const quadroMistos: CSSProperties = {
  padding: "10px 14px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: 10,
  color: "var(--text)",
  fontSize: 13,
  lineHeight: 1.5,
};

const quadroNum: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 28,
  fontWeight: 700,
  color: "var(--warning-text)",
  margin: "0 6px",
  verticalAlign: "middle",
};

const quadroDestaque: CSSProperties = { color: "var(--warning-text)", fontWeight: 800 };

const rowMistosOn: CSSProperties = {
  ...row,
  border: "1px solid var(--warning-border)",
  background: "var(--warning-bg)",
};

const checkMistosOn: CSSProperties = {
  ...checkOff,
  border: "2px solid var(--warning-dot)",
  background: "var(--warning-dot)",
  color: "#1a1405",
};

const thumbMistos: CSSProperties = { ...thumb, width: 42, height: 42 };

const mistosNomeCol: CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  gap: 3,
};

const mistosNome: CSSProperties = {
  fontSize: 13,
  fontWeight: 800,
  color: "var(--text)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const mistosSmall: CSSProperties = { fontSize: 11, color: "var(--text-muted)" };

const gradeRow: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 5, marginTop: 3 };

const gradeChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  padding: "1px 8px",
  borderRadius: 6,
  background: "var(--bg-input)",
  border: "1px solid var(--border-strong)",
  color: "var(--text)",
};

const gradeChipZero: CSSProperties = {
  ...gradeChip,
  opacity: 0.35,
  border: "1px dashed var(--border-strong)",
};

const pegarChip: CSSProperties = {
  ...gradeChip,
  border: "1px solid var(--warning-border)",
  color: "var(--warning-text)",
};

const sozinhoCol: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  flexShrink: 0,
  minWidth: 78,
};

const sozinhoNum: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 24,
  fontWeight: 700,
  color: "var(--text-secondary)",
  lineHeight: 1.1,
};

const sozinhoNumOn: CSSProperties = { ...sozinhoNum, color: "var(--warning-text)" };

const reservadosBox: CSSProperties = {
  padding: "6px 12px",
  color: "var(--text-faint)",
  fontSize: 12,
  opacity: 0.8,
};

const statusMistosBox: CSSProperties = {
  padding: "8px 12px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 9,
  color: "var(--text-secondary)",
  fontSize: 12,
};

const imprimirMistosBtn: CSSProperties = {
  boxShadow: "0 0 0 1px var(--warning-border)",
  padding: "9px 14px",
  background: "transparent",
  border: "1px solid var(--warning-border)",
  borderRadius: 9,
  color: "var(--warning-text)",
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

const imprimirMistosBtnOff: CSSProperties = { ...imprimirMistosBtn, opacity: 0.6, cursor: "wait" };

// ---- Exclusão do galpão ----

const globalRow: CSSProperties = { display: "flex", alignItems: "center", gap: 12 };
const blackBox: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "8px 10px",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
};
const blackLista: CSSProperties = { maxHeight: 180, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 };
const blackLinha: CSSProperties = { display: "flex", gap: 10, alignItems: "baseline", fontSize: 12 };

const globalSw: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 10,
  padding: "6px 10px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 9,
  color: "var(--text)",
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

const swTrack: CSSProperties = { position: "relative", width: 34, height: 20, borderRadius: 999, flexShrink: 0 };
const swTrackOn: CSSProperties = { ...swTrack, background: "var(--danger-text)" };
const swTrackOff: CSSProperties = { ...swTrack, background: "var(--border-strong)" };
const swKnob: CSSProperties = { position: "absolute", top: 2, width: 16, height: 16, borderRadius: "50%" };
const swKnobOn: CSSProperties = { ...swKnob, right: 2, background: "#fff" };
const swKnobOff: CSSProperties = { ...swKnob, left: 2, background: "var(--text-muted)" };

const escolhaBox: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 8,
  padding: "8px 12px",
  border: "1px solid var(--danger-border)",
  borderRadius: 8,
  background: "var(--danger-bg)",
};
const tamSelOff: CSSProperties = {
  padding: "4px 10px",
  borderRadius: 999,
  border: "1px solid var(--border-strong)",
  background: "var(--bg-input)",
  color: "var(--text-secondary)",
  cursor: "pointer",
};
const tamSelOn: CSSProperties = {
  ...tamSelOff,
  border: "1px solid var(--danger-border)",
  background: "var(--danger-text)",
  color: "#fff",
  fontWeight: 700,
};
const galpaoItem: CSSProperties = { display: "flex", alignItems: "center", gap: 8, fontSize: 13 };

const nivelBancadaChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--bg-input)",
  color: "var(--warning-text, var(--text))",
  border: "1px solid var(--warning-border, var(--border-strong))",
  flexShrink: 0,
};

const nivelFabricaChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  flexShrink: 0,
};

const galpaoChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  flexShrink: 0,
};

const localChip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--bg-input)",
  color: "var(--text-secondary)",
  border: "1px solid var(--border-strong)",
  flexShrink: 0,
};
// Ação secundária e discreta: a folha de consulta (não reserva).
const consultaBtn: CSSProperties = { ...limparBtn, border: "1px solid var(--border-strong)" };
const consultaBtnOff: CSSProperties = { ...consultaBtn, opacity: 0.6, cursor: "wait" };
