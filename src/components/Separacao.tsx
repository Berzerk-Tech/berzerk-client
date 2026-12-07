import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BackButton } from "./BackButton";
import { AmbientBackground } from "./AmbientBackground";
import { BalancoTiny } from "./BalancoTiny";
import { OperatorChip } from "./OperatorChip";
import { SeparacaoRunner } from "./SeparacaoRunner";
import { SupervisorModal } from "./SupervisorModal";
import { EscolhaListaDevolucao } from "./EscolhaListaDevolucao";
import { TODAS_AS_LISTAS, idsDaDevolucao, listasDoLote, resumirListas, textoLinhaDaLista } from "../lib/listasDoLote";
import { SoltarPedidoDialog } from "./SoltarPedidoDialog";
import {
  MSG_SERVIDOR_EXIGE_SUPERVISOR,
  ehListaImpressaSemSuporte,
  podeSoltarSemPin,
  textoPedidoSolto,
} from "../lib/soltar-pedido";
import { useRfid } from "../contexts/RfidContext";
import { ApiError } from "../lib/api";
import { getOperadorSub } from "../lib/operador";
import { QUEUES, SEM_TAMANHO, queueFor, type Queue } from "../lib/filas";
import { subscribeQueueChanged } from "../lib/realtime";
import { useBlackLigado } from "../lib/blackPreferencia";
import { blackAtivoEmCache, carregarBlack, type EstadoBlack } from "../services/black";
import { BlackLotesModal } from "./BlackLotesModal";
import { hojeSP } from "./PickingFiltersModal";
import {
  filtrosDaData,
  normalizarData,
  rotuloDaData,
  somarDias,
  type DataDaSelecao,
} from "../lib/dataDaSelecao";
import { resumoDaFila } from "../lib/panorama";
import { PanoramaDaFila, PanoramaGeralModal } from "./PanoramaFilas";
import {
  claimOrder,
  devolverLote,
  filaMercadoLivreDesligada,
  getEntregaEmMaos,
  getMeusPedidos,
  getPanorama,
  getQueueCounts,
  pedidoIndisponivel,
  releaseSeparacao,
  type ReleaseBody,
  type CanalSeparacao,
  type EntregaEmMaosPedido,
  type EntregaEmMaosResponse,
  type LiberacaoSupervisor,
  type Order,
  type PanoramaResponse,
  type QueueCounts,
} from "../services/orders";
import { descricaoMesaDesconectada } from "../lib/leitorNativo";

type Props = { onBack: () => void };

/** Cada tamanho tem duas abas: Puro (grade normal) e Mistos (grade mista). */
type QueueMode = "puro" | "mistos";

/** Fila escolhida: um tamanho por vez, na aba ativa. */
type Selected = string | null;

/** Intervalo mínimo entre duas recargas da contagem da fila disparadas por evento (ver efeito abaixo). */
const COUNTS_MIN_MS = 10_000;
/** Espera antes de repetir o panorama depois de um 503 (foto ainda não pronta no nexus). */
const PANORAMA_RETRY_503_MS = 5_000;

export function Separacao({ onBack }: Props) {
  const rfid = useRfid();
  const [mode, setMode] = useState<QueueMode>("puro");
  /** Canal da fila: e-commerce (padrão) ou a aba do Mercado Livre. */
  const [canal, setCanal] = useState<CanalSeparacao>("ecommerce");
  /** Trava do Nexus desligada: 409 `fila_mercado_livre_desligada` nas contagens do canal ML. */
  const [mlDesligada, setMlDesligada] = useState(false);
  const [selected, setSelected] = useState<Selected>(null);
  /**
   * Data de emissão escolhida nesta tela (só memória, com o dia SP em que foi
   * escolhida: não atravessa o dia). Conta os tiles e entra na mesa como filtro.
   */
  const [dataEscolhida, setDataEscolhida] = useState<(DataDaSelecao & { em: string }) | null>(null);
  const dataAtiva: DataDaSelecao | null =
    dataEscolhida && dataEscolhida.em === hojeSP() ? normalizarData(dataEscolhida) : null;
  const dataRef = useRef<DataDaSelecao | null>(null);
  dataRef.current = dataAtiva;
  const dataChave = dataAtiva ? `${dataAtiva.de}|${dataAtiva.ate}` : "";
  const escolherData = (d: DataDaSelecao | null) =>
    setDataEscolhida(d ? { ...d, em: hojeSP() } : null);
  const [confirmed, setConfirmed] = useState<{
    size: Queue;
    mode: QueueMode;
    /** Tamanhos REAIS do bucket no momento do confirm (o claim usa esta lista). */
    sizes: string[];
    /** Canal da fila (ausente = e-commerce). */
    canal?: CanalSeparacao;
    /** Entrou por "Retomar" com uma lista de picking já impressa na mão. */
    retomandoLista?: boolean;
    /** Entrou pela aba "Entrega em mãos": o pedido pego pelo clique abre na mesa. */
    pedidoInicial?: Order;
    /** Data de emissão escolhida na seleção: a mesa abre com o filtro de data já ligado. */
    dataInicial?: DataDaSelecao | null;
  } | null>(null);
  /** Espelho síncrono de `confirmed` pra callbacks assíncronos (ver `separarEmMaos`). */
  const confirmedRef = useRef(confirmed);
  confirmedRef.current = confirmed;
  const [counts, setCounts] = useState<QueueCounts | null>(null);
  // Filtro BLACK: o Nexus calcula; a estação só liga/desliga. Ligado (e o servidor
  // `ativo`), a contagem pede `black=1` na MESMA chamada de `/separacao/queues`.
  const [blackOn, setBlackOn] = useBlackLigado();
  const blackOnRef = useRef(blackOn);
  blackOnRef.current = blackOn;
  const [verLotesBlack, setVerLotesBlack] = useState(false);
  const [blackEstado, setBlackEstado] = useState<EstadoBlack | null>(null);
  const podeVerLotes = blackEstado?.tipo === "ok" && blackEstado.dados.podeVerLotes === true;
  const [authError, setAuthError] = useState<string | null>(null);
  /**
   * API fora do ar / rede / 5xx: sem isto a tela mostrava "0 pedidos" e a
   * operadora não distinguia fila vazia de nexus inacessível (visto no dev
   * Linux: CORS barrando o fetch = fila zerada, silenciosa).
   */
  const [redeError, setRedeError] = useState<string | null>(null);
  const recarregarRef = useRef<() => void>(() => {});
  /**
   * Panorama "onde estão os pedidos" (uma chamada cobre os dois canais).
   * `panoramaIndisponivel` = nexus sem a rota (404): nunca mais chama e a tela
   * fica como era, sem painel nem botão.
   */
  const [panorama, setPanorama] = useState<PanoramaResponse | null>(null);
  const [panoramaIndisponivel, setPanoramaIndisponivel] = useState(false);
  const [panoramaGeralOpen, setPanoramaGeralOpen] = useState(false);
  /** Pedidos que já são da operadora (lote de outra sessão/estação). */
  const [emAberto, setEmAberto] = useState<Order[]>([]);
  /** Qual lista o diálogo de devolver leva: a chave de UMA lista ou todas. */
  const [devolverEscolha, setDevolverEscolha] = useState<string>(TODAS_AS_LISTAS);
  const [devolvendo, setDevolvendo] = useState(false);
  // Aviso do banner "em aberto" (pedido de lista não devolve). Hook AQUI, antes
  // do `if (confirmed) return` — na 0.9.33 ficou depois e quebrou a regra dos
  // hooks: tela branca ao entrar na fila de mistos.
  const [avisoLista, setAvisoLista] = useState<string | null>(null);
  /** Modal do PIN pra devolver lista impressa (declarado aqui: há return condicional abaixo). */
  const [devolverListaOpen, setDevolverListaOpen] = useState(false);
  // Pedido da lista que a operadora está soltando (falta peça), sem PIN.
  const [soltando, setSoltando] = useState<Order | null>(null);
  /**
   * Aba "Entrega em mãos" (15/10): pedidos de influencer que a Luana entrega
   * pessoalmente. `null` = nexus sem a rota (404) ou ainda carregando — a
   * seção não aparece. Pegar um é `claimOrder` (o `/lote` nunca os puxa).
   */
  const [entregaEmMaos, setEntregaEmMaos] = useState<EntregaEmMaosResponse | null>(null);
  const [separandoEmMaos, setSeparandoEmMaos] = useState<string | null>(null);
  const [avisoEmMaos, setAvisoEmMaos] = useState<string | null>(null);
  const recarregarEmMaosRef = useRef<() => void>(() => {});

  // Contagem das filas: o WS do nexus empurra `queue.changed` (tiny-sync,
  // claim, complete, release) e cada evento refaz o fetch; o intervalo de 60s
  // é só rede de segurança pro WS cair. Erro de auth/permissão é a API dizendo
  // quem pode operar — mostra, não engole. Falha de rede/5xx também aparece
  // (banner próprio), mas mantém a última contagem boa na tela.
  useEffect(() => {
    let alive = true;
    // Troca de canal: a contagem do outro canal não vale, e o aviso da trava recomeça.
    setCounts(null);
    setMlDesligada(false);
    const load = () => {
      // Data da seleção (se houver, e só do dia em que foi escolhida): sem ela, a chamada é a de sempre.
      // BLACK: o resumo (cache de 60 s) diz se o servidor está `ativo`; a contagem é UMA chamada.
      const antes: Promise<unknown> = blackOnRef.current
        ? carregarBlack().then((e) => {
            if (alive) setBlackEstado(e);
          })
        : Promise.resolve();
      antes
        .then(() => {
          const black = blackOnRef.current && blackAtivoEmCache();
          const base = filtrosDaData(dataRef.current);
          return getQueueCounts(black ? { ...base, black: true } : base, canal);
        })
        .then((c) => {
          if (!alive) return;
          setCounts(c);
          setMlDesligada(false);
          setAuthError(null);
          setRedeError(null);
        })
        .catch((err) => {
          if (!alive) return;
          if (canal === "mercado_livre" && filaMercadoLivreDesligada(err)) {
            setCounts(null);
            setMlDesligada(true);
            setAuthError(null);
            setRedeError(null);
            return;
          }
          if (!(err instanceof ApiError)) {
            setRedeError(
              "Sem resposta da API do Nexus (rede ou servidor fora). As filas abaixo podem estar desatualizadas.",
            );
            return;
          }
          if (err.status === 403) {
            setAuthError(
              "Seu usuário não tem a permissão de Separação (separacao:operate). Peça pra liberar no Nexus (Operadores).",
            );
          } else if (err.status === 401) {
            setAuthError(
              "A API não reconheceu sua sessão. Troque de usuário e entre de novo; se persistir, avise o suporte.",
            );
          } else {
            setRedeError(`A API do Nexus respondeu HTTP ${err.status} ao carregar as filas.`);
          }
        });
    };
    recarregarRef.current = load;
    load();
    // `queue.changed` chega a cada claim/complete/sync de QUALQUER mesa; no
    // lançamento de 01/11 eram 8 mesas recarregando a contagem a cada ~2,5 s
    // (1.944 GET /separacao/queues em 10 min, 2 a 14 s cada) e o banco foi a
    // 100 %. No máximo uma recarga por COUNTS_MIN_MS, com a última pendente
    // garantida (trailing); o refresh manual (`recarregarRef`) segue imediato.
    let ultimaEm = 0;
    let pendente: number | null = null;
    const loadLimitado = () => {
      const falta = COUNTS_MIN_MS - (Date.now() - ultimaEm);
      if (falta <= 0) {
        ultimaEm = Date.now();
        load();
        return;
      }
      if (pendente !== null) return;
      pendente = window.setTimeout(() => {
        pendente = null;
        ultimaEm = Date.now();
        load();
      }, falta);
    };
    const unsubscribe = subscribeQueueChanged(loadLimitado);
    const id = setInterval(loadLimitado, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
      if (pendente !== null) clearTimeout(pendente);
      unsubscribe();
    };
  }, [canal, dataChave]);

  // Panorama: mesma cadência das contagens (throttle com trailing + 60 s), mas
  // independe do canal — uma chamada só. Erro de rede: fica o último panorama.
  // Parado enquanto a mesa está aberta (`emMesa`): ninguém vê o painel e toda
  // estação separando bateria no Nexus a cada `queue.changed`. Ao voltar pra
  // tela de filas o efeito roda de novo e busca na hora.
  const emMesa = confirmed !== null;
  useEffect(() => {
    if (panoramaIndisponivel || emMesa) return;
    let alive = true;
    let morto = false;
    let seq = 0;
    let aplicada = 0;
    const load = () => {
      if (morto) return;
      const minha = ++seq;
      getPanorama()
        .then((p) => {
          if (!alive) return;
          // Resposta velha chegando depois de uma mais nova: descarta.
          if (minha < aplicada) return;
          aplicada = minha;
          if (p === null) {
            morto = true;
            setPanoramaIndisponivel(true);
            setPanorama(null);
            return;
          }
          setPanorama(p);
        })
        .catch((e: unknown) => {
          /* fica o último panorama, sem banner */
          // 503 `panorama_indisponivel`: o nexus ainda não tem a foto no cache
          // (partida a frio). Tenta de novo logo, em vez de esperar o próximo
          // evento ou os 60 s; uma tentativa pendente por vez.
          if (!alive || !(e instanceof ApiError) || e.status !== 503 || retry503 !== null) return;
          retry503 = window.setTimeout(() => {
            retry503 = null;
            load();
          }, PANORAMA_RETRY_503_MS);
        });
    };
    let retry503: number | null = null;
    load();
    let ultimaEm = Date.now();
    let pendente: number | null = null;
    const loadLimitado = () => {
      const falta = COUNTS_MIN_MS - (Date.now() - ultimaEm);
      if (falta <= 0) {
        ultimaEm = Date.now();
        load();
        return;
      }
      if (pendente !== null) return;
      pendente = window.setTimeout(() => {
        pendente = null;
        ultimaEm = Date.now();
        load();
      }, falta);
    };
    const unsubscribe = subscribeQueueChanged(loadLimitado);
    const id = setInterval(loadLimitado, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
      if (retry503 !== null) clearTimeout(retry503);
      if (pendente !== null) clearTimeout(pendente);
      unsubscribe();
    };
  }, [panoramaIndisponivel, emMesa]);

  // Lote em aberto de antes: app fechado no meio do turno, troca de estação,
  // sessão derrubada. Sem isto os pedidos ficariam reservados e invisíveis pra
  // ela e pras outras até o janitor expirar o claim. 404 = nexus antigo.
  useEffect(() => {
    if (confirmed) return;
    let alive = true;
    getMeusPedidos()
      .then((r) => alive && setEmAberto(r.orders))
      .catch(() => {
        /* sem retomada: o fluxo normal segue */
      });
    return () => {
      alive = false;
    };
  }, [confirmed]);

  // Lista da aba "Entrega em mãos": mesma cadência das filas (WS + 60 s).
  // 404 = nexus antigo → `null` → seção escondida. Outros erros não derrubam
  // a tela: a última lista boa fica.
  useEffect(() => {
    if (confirmed) return;
    let alive = true;
    const load = () => {
      getEntregaEmMaos()
        .then((r) => alive && setEntregaEmMaos(r))
        .catch(() => {
          /* fica a última lista */
        });
    };
    recarregarEmMaosRef.current = load;
    load();
    const unsubscribe = subscribeQueueChanged(load);
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
      unsubscribe();
    };
  }, [confirmed]);

  if (confirmed) {
    const isMixed = confirmed.mode === "mistos";
    const emMaos = !!confirmed.pedidoInicial;
    return (
      <SeparacaoRunner
        // Instância nova por sessão: refs lidas na montagem (`pedidoInicial`,
        // `retomandoLista`, filtros) não podem sobreviver a uma troca de fila.
        key={confirmed.pedidoInicial?.id ?? `${confirmed.canal ?? "ecommerce"}-${confirmed.mode}-${confirmed.size}`}
        title={
          emMaos
            ? "Separação — Entrega em mãos"
            : confirmed.canal === "mercado_livre"
              ? `Separação Mercado Livre${isMixed ? " — Mistos" : ""}`
              : isMixed
                ? "Separação — Mistos"
                : "Separação"
        }
        kicker={
          emMaos
            ? "Entrega em mãos"
            : `Fila ${confirmed.size} — ${isMixed ? "Mistos" : "Puro"}${confirmed.canal === "mercado_livre" ? " · Mercado Livre" : ""}`
        }
        emptyHint={
          emMaos
            ? "Nenhum pedido de entrega em mãos na sua mesa. Volte e pegue outro na lista."
            : isMixed
              ? "Nenhum pedido misto pronto nesse tamanho. Tente outra aba ou aguarde a sincronização."
              : "Nenhum pedido pronto nessa fila. Tente outra ou aguarde a sincronização."
        }
        queue={{
          mode: isMixed ? "total" : "normal",
          size: confirmed.size,
          sizes: confirmed.sizes,
          canal: confirmed.canal,
        }}
        retomandoLista={confirmed.retomandoLista}
        pedidoInicial={confirmed.pedidoInicial}
        dataInicial={confirmed.dataInicial}
        onBack={() => setConfirmed(null)}
      />
    );
  }

  const recordFor = (m: QueueMode): Record<string, number> =>
    (m === "mistos" ? counts?.mixedBySize : counts?.sizes) ?? {};

  // Contadores agrupados nas filas (as 5 fixas + "Sem tamanho").
  const bucketed = (m: QueueMode): Record<Queue, number> => {
    const out: Record<Queue, number> = { P: 0, M: 0, G: 0, GG: 0, XG: 0, [SEM_TAMANHO]: 0 };
    for (const [k, v] of Object.entries(recordFor(m))) out[queueFor(k)] += v;
    return out;
  };
  const countFor = (q: Queue, m: QueueMode): number => bucketed(m)[q];
  const totalFor = (m: QueueMode): number =>
    Object.values(bucketed(m)).reduce((acc, n) => acc + n, 0);

  /** Tamanhos reais que caem no bucket (pro claim cobrir XXG/G1/G2/G3 etc.). */
  const sizesForQueue = (q: Queue, m: QueueMode): string[] => {
    const keys = Object.keys(recordFor(m))
      .map((k) => k.trim().toUpperCase())
      .filter((k) => queueFor(k) === q);
    return Array.from(new Set([q, ...keys]));
  };

  const effectiveSelected = selected as Queue | null;
  // O tile "Sem tamanho" só aparece quando existe pedido órfão — do contrário
  // é uma sexta caixa vazia disputando espaço com as 5 bancadas reais.
  const semTamanho = countFor(SEM_TAMANHO, mode);

  /** Fila de onde veio o lote em aberto (pelo 1º pedido) + tamanhos reais. */
  const filaEmAberto = (() => {
    const primeiro = emAberto[0];
    if (!primeiro) return null;
    const m: QueueMode = primeiro.separationMode === "total" ? "mistos" : "puro";
    const q = queueFor(primeiro.predominantSize ?? "") ?? "XG";
    // Junta os tamanhos reais dos pedidos em aberto: o bucket vem dos counts,
    // que podem não listar um tamanho que só existe nos pedidos JÁ reservados
    // (eles saíram da fila e por isso não contam mais).
    const sizes = Array.from(
      new Set([
        ...sizesForQueue(q, m),
        ...emAberto
          .map((o) => (o.predominantSize ?? "").trim().toUpperCase())
          .filter((t) => t.length > 0),
      ]),
    );
    return { size: q, mode: m, sizes, canal: primeiro.canal === "mercado_livre" ? ("mercado_livre" as const) : undefined };
  })();

  /**
   * Pedidos com LISTA de picking impressa. Eles são imunes ao janitor, então
   * uma lista que ficou de ontem só sai daqui se alguém agir — este banner é
   * essa saída (e o motivo de `meus-pedidos` marcar `listaDeOutroDia`).
   */
  const comLista = emAberto.filter((o) => !!o.listaEm);
  const resumoListas = resumirListas(emAberto);
  /**
   * Entrega em mãos em aberto (app fechou no meio): o "Retomar" entra no
   * `meus-pedidos` (`retomandoLista`) com ele aberto — pelo `/lote` da fila
   * do 1º pedido ele não viria (o servidor filtra por modo/tamanho) e ficaria
   * preso com ela, invisível.
   */
  const emMaosEmAberto = emAberto.find((o) => o.entregaEmMaos) ?? null;

  // Banner "em aberto": devolve só o que NÃO tem lista impressa. A lista fica
  // presa com quem imprimiu (04/09: 73 pedidos da Nicole voltaram pra fila por
  // um devolver e outra mesa levou) — pra soltar a lista é de dentro da fila,
  // pelo "Devolver tudo" explícito.
  const listasEmAberto = listasDoLote(emAberto);
  /** Com duas listas em aberto o diálogo abre na Lista 1 (11/11: devolver levava as duas). */
  const abrirDevolverLista = () => {
    setDevolverEscolha(listasEmAberto.length < 2 ? TODAS_AS_LISTAS : listasEmAberto[0].chave);
    setDevolverListaOpen(true);
  };
  const devolverListaConfirm = async (liberacao: LiberacaoSupervisor) => {
    const ids = idsDaDevolucao(emAberto, devolverEscolha);
    await devolverLote(ids, { incluirLista: true, liberacao });
    setDevolverListaOpen(false);
    const foram = new Set(ids);
    const ficam = emAberto.filter((o) => !foram.has(o.id));
    setEmAberto(ficam);
    if (!ficam.some((o) => !!o.listaEm)) setAvisoLista(null);
  };

  /**
   * "Separar" na aba de entrega em mãos: reserva o pedido pra ela
   * (`claimOrder`) e entra na mesa com ELE aberto. `retomandoLista: true`
   * segura o lote no `meus-pedidos`: pegar um avulso não pode puxar a fila
   * automática pra mesa dela. O `order` da resposta vai direto pro runner —
   * o `/lote` filtra por modo/tamanho e podia não devolvê-lo.
   */
  const separarEmMaos = async (p: EntregaEmMaosPedido) => {
    if (separandoEmMaos) return;
    setSeparandoEmMaos(p.orderId);
    setAvisoEmMaos(null);
    try {
      // "Continuar" no pedido que JÁ é dela: sem claim de novo — usa o Order
      // do `meus-pedidos`; se ainda não chegou, o claim-order resolve.
      const meu = p.status === "separating" ? emAberto.find((o) => o.id === p.orderId) : undefined;
      const order = meu ?? (await claimOrder(p.orderId)).order;
      if (!order) {
        setAvisoEmMaos(`O pedido #${p.numero ?? ""} não veio do servidor. Tente de novo.`);
        recarregarEmMaosRef.current();
        return;
      }
      const m: QueueMode = order.separationMode === "total" ? "mistos" : "puro";
      const real = (order.predominantSize ?? "").trim().toUpperCase();
      // Sem tamanho → fila "Sem tamanho", não XG (`queueFor("")` cai em XG).
      const q: Queue = real ? queueFor(real) : SEM_TAMANHO;
      const sizes = Array.from(new Set([q, ...(real ? [real] : [])]));
      // Corrida com "Entrar"/"Retomar" (rede lenta): se a mesa já abriu outra
      // fila, NÃO troca as props do runner no meio — devolve o pedido e avisa.
      // Checa pela REF, nunca por variável setada dentro do updater do
      // setState: o React pode adiar o updater pro render, e a 0.9.51
      // devolvia o pedido logo depois do claim (a mesa abria e "fechava
      // sozinha", relato da Luana 15/10).
      if (confirmedRef.current) {
        if (!meu) await devolverLote([order.id]).catch(() => undefined);
        setAvisoEmMaos("A mesa já abriu outra fila. Volte e clique em Separar de novo.");
        return;
      }
      setConfirmed({ size: q, mode: m, sizes, retomandoLista: true, pedidoInicial: order });
    } catch (e) {
      const ind = pedidoIndisponivel(e);
      const msg = e instanceof Error ? e.message : String(e);
      setAvisoEmMaos(ind ? ind.message : `Não deu pra pegar o pedido: ${msg}`);
      recarregarEmMaosRef.current();
    } finally {
      setSeparandoEmMaos(null);
    }
  };

  // Soltar UM pedido da lista (falta peça) sem PIN, fora do pedido atual da mesa.
  const soltarConfirm = async (body: ReleaseBody) => {
    const alvo = soltando;
    if (!alvo) return;
    try {
      const r = await releaseSeparacao(alvo.id, body);
      const ficam = emAberto.filter((o) => o.id !== alvo.id);
      setEmAberto(ficam);
      setAvisoLista(
        textoPedidoSolto(alvo.numero, {
          restantesNaLista: r.restantesNaLista ?? ficam.filter((o) => !!o.listaEm).length,
        }),
      );
      setSoltando(null);
    } catch (e) {
      if (ehListaImpressaSemSuporte(e)) {
        setSoltando(null);
        setAvisoLista(MSG_SERVIDOR_EXIGE_SUPERVISOR);
        abrirDevolverLista();
        return;
      }
      throw e;
    }
  };

  const devolverEmAberto = async () => {
    if (comLista.length > 0) {
      abrirDevolverLista();
      return;
    }
    setDevolvendo(true);
    try {
      const semLista = emAberto.filter((o) => !o.listaEm);
      if (semLista.length > 0) await devolverLote(semLista.map((o) => o.id));
      const ficam = emAberto.filter((o) => !!o.listaEm);
      setEmAberto(ficam);
      setAvisoLista(
        ficam.length > 0
          ? `${ficam.length} ${ficam.length === 1 ? "pedido é" : "pedidos são"} de lista impressa e ${ficam.length === 1 ? "fica" : "ficam"} com você até o fim do dia — só o supervisor devolve, pelo Nexus.`
          : null,
      );
    } catch {
      /* fica o banner: ela pode retomar e devolver de dentro da fila */
    } finally {
      setDevolvendo(false);
    }
  };

  return (
    <div style={page}>
      <AmbientBackground />
      <header style={topBar}>
        <BackButton onClick={onBack} />
        <div style={titleWrap}>
          <span style={kicker}>― Separação ―</span>
          <h1 style={title}>Escolha a fila</h1>
        </div>
        <OperatorChip />
        <button style={mesaChip} onClick={() => void rfid.reconnect()} title={rfid.host}>
          <span
            style={{
              ...mesaDot,
              background: rfid.connected ? "var(--success-dot)" : "var(--danger-text)",
            }}
          />
          <span style={mesaText}>{rfid.connected ? "Mesa conectada" : "Mesa offline"}</span>
        </button>
      </header>

      {!rfid.connected && (
        <div style={mesaDownBanner}>
          {descricaoMesaDesconectada(rfid.host, rfid.lastError)}. Configure/ligue a mesa antes de começar.{" "}
          <button style={inlineReconnect} onClick={() => void rfid.reconnect()}>
            tentar agora
          </button>
        </div>
      )}

      {authError && <div style={mesaDownBanner}>{authError}</div>}

      {redeError && (
        <div style={mesaDownBanner}>
          {redeError}{" "}
          <button style={inlineReconnect} onClick={() => recarregarRef.current()}>
            tentar agora
          </button>
        </div>
      )}

      {filaEmAberto && (
        <section style={retomarCard} aria-label="Pedidos em aberto">
          <div style={retomarTopo}>
            <div style={retomarTitulo}>
              {comLista.length > 0 ? "Você tem listas em aberto" : "Você tem pedidos em aberto"}
            </div>
            <div style={retomarAcoes}>
              <button
                style={retomarBtn}
                disabled={separandoEmMaos !== null}
                onClick={() =>
                  setConfirmed({
                    ...filaEmAberto,
                    retomandoLista: comLista.length > 0 || !!emMaosEmAberto,
                    pedidoInicial: emMaosEmAberto ?? undefined,
                  })
                }
              >
                Retomar
              </button>
              <button style={retomarSecundarioBtn} onClick={() => void devolverEmAberto()} disabled={devolvendo}>
                {devolvendo ? "devolvendo…" : "devolver pra fila"}
              </button>
            </div>
          </div>
          {comLista.length > 0 ? (
            <ul style={retomarLinhas}>
              {resumoListas.map((r) => (
                <li key={r.chave} style={r.deOutroDia ? retomarLinhaAlerta : retomarLinha}>
                  <span style={retomarLinhaTexto}>
                    {r.deOutroDia && (
                      <span aria-hidden="true" style={retomarAviso}>
                        ⚠
                      </span>
                    )}
                    {textoLinhaDaLista(r)}
                    {r.deOutroDia ? ` · de ${r.dia}` : ""}
                  </span>
                  {r.total !== null && r.feitos !== null && (
                    <span style={retomarBarra} aria-hidden="true">
                      <span style={{ ...retomarBarraFill, width: `${Math.min(100, Math.round((r.feitos / r.total) * 100))}%` }} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div style={retomarLinha}>
              <span style={retomarLinhaTexto}>
                {emAberto.length} {emAberto.length === 1 ? "pedido" : "pedidos"} na fila{" "}
                <strong>
                  {filaEmAberto.size} {filaEmAberto.mode === "mistos" ? "Mistos" : "Puro"}
                  {filaEmAberto.canal === "mercado_livre" ? " · Mercado Livre" : ""}
                </strong>
              </span>
            </div>
          )}
          {avisoLista && <div style={retomarAvisoTexto}>{avisoLista}</div>}
          {comLista.some((o) => podeSoltarSemPin(o, getOperadorSub())) && (
            <ul style={soltarLista}>
              {comLista.map((o) =>
                podeSoltarSemPin(o, getOperadorSub()) ? (
                  <li key={o.id} style={soltarItem}>
                    <span>{o.numero ? `#${o.numero}` : o.id.slice(0, 8)}</span>
                    <button style={devolverBtn} onClick={() => setSoltando(o)}>
                      Soltar (falta peça)
                    </button>
                  </li>
                ) : null,
              )}
            </ul>
          )}
        </section>
      )}

      {soltando && (
        <SoltarPedidoDialog numero={soltando.numero} onConfirm={soltarConfirm} onCancel={() => setSoltando(null)} />
      )}
      {devolverListaOpen && (
        <SupervisorModal
          faltantes={[]}
          contexto={{
            titulo: "Devolver a lista impressa",
            descricao: (() => {
              const n = idsDaDevolucao(emAberto, devolverEscolha).length;
              return `A lista fica com quem imprimiu até o fim do dia. Devolver ${n === 1 ? "o pedido" : `os ${n} pedidos`} pra fila antes disso precisa da chave do supervisor. A folha impressa perde a validade.`;
            })(),
            motivosRapidos: ["Lista impressa sem o filtro", "Troca de mesa / turno", "Peças não vão chegar hoje"],
            botao: devolverEscolha === TODAS_AS_LISTAS ? "Devolver lista" : "Devolver só esta lista",
            extra: (
              <EscolhaListaDevolucao
                listas={listasEmAberto}
                total={emAberto.length}
                valor={devolverEscolha}
                onChange={setDevolverEscolha}
              />
            ),
          }}
          onCancel={() => setDevolverListaOpen(false)}
          onConfirm={devolverListaConfirm}
        />
      )}

      <main style={main}>
        <p style={lead}>
          Você entra em <strong>uma fila por vez</strong>. Cada tamanho tem duas abas —{" "}
          <strong>Puro</strong> (grade única) e <strong>Mistos</strong> (grade mista) — o
          número é quantos pedidos estão prontos agora.
          {panorama && " Clique numa fila pra ver quem está com os pedidos."}
        </p>

        <SeletorDeData
          data={dataAtiva}
          total={counts === null ? null : totalFor("puro") + totalFor("mistos")}
          onChange={escolherData}
        />

        {dataAtiva && counts?.balanco && <BalancoTiny balanco={counts.balanco} />}

        <div style={tabsRow}>
          <div style={modeTabs}>
            {(["ecommerce", "mercado_livre"] as const).map((c) => (
              <button
                key={c}
                onClick={() => {
                  if (c === canal) return;
                  setCanal(c);
                  setSelected(null);
                }}
                style={canal === c ? modeTabOn : modeTab}
              >
                {c === "ecommerce" ? "E-commerce" : "Mercado Livre"}
              </button>
            ))}
          </div>
        </div>

        <div style={tabsRow}>
          <div style={modeTabs}>
            {(["puro", "mistos"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                style={mode === m ? modeTabOn : modeTab}
              >
                {m === "puro" ? "Puro" : "Mistos"}
                <span style={mode === m ? modeTabCountOn : modeTabCount}>
                  {counts === null ? "—" : totalFor(m)}
                </span>
              </button>
            ))}
          </div>
          {counts !== null && (
            <span style={totalHint}>
              {totalFor("puro") + totalFor("mistos")} pedidos no total
            </span>
          )}
          {panorama && (
            <button type="button" style={verTodasLink} onClick={() => setPanoramaGeralOpen(true)}>
              Ver todas as filas
            </button>
          )}
        </div>

        <div style={blackRow}>
          <div style={blackBotoes}>
            <button
              onClick={() => {
                const v = !blackOn;
                setBlackOn(v);
                setCounts(null);
                // Recarrega já com (ou sem) o BLACK.
                setTimeout(() => recarregarRef.current(), 0);
              }}
              style={blackOn ? blackChipOn : blackChip}
              role="switch"
              aria-checked={blackOn}
              title="Esconde os pedidos vendidos além do estoque real (peças subidas no site e ainda não recebidas)"
            >
              <span style={blackOn ? blackPontoOn : blackPonto} aria-hidden="true" />
              BLACK
            </button>
            {blackOn && podeVerLotes && (
              <button style={blackChip} onClick={() => setVerLotesBlack(true)}>
                Ver lotes
              </button>
            )}
          </div>
          {blackOn && blackEstado && (
            <span style={totalHint}>
              {blackEstado.tipo === "indisponivel"
                ? "BLACK indisponível neste servidor"
                : blackEstado.tipo === "erro"
                  ? `BLACK sem dados: ${blackEstado.mensagem}`
                  : !blackEstado.dados.ativo
                    ? "BLACK desligado pela gestão"
                    : `${blackEstado.dados.totais.pedidos.toLocaleString("pt-BR")} pedidos fora pelo BLACK`}
            </span>
          )}
          {verLotesBlack && (
            <BlackLotesModal onClose={() => setVerLotesBlack(false)} />
          )}
        </div>

        {mlDesligada ? (
          <div style={mesaDownBanner}>Fila Mercado Livre ainda não liberada no Nexus</div>
        ) : (
        <>
        <div style={grid}>
          {QUEUES.map((q) => (
            <QueueTile
              key={q}
              label={q}
              count={counts === null ? null : countFor(q, mode)}
              selected={effectiveSelected === q}
              onClick={() => setSelected((p) => (p === q ? null : q))}
            />
          ))}
        </div>

        {semTamanho > 0 && (
          <div style={semTamanhoWrap}>
            <QueueTile
              label="Sem tamanho"
              count={semTamanho}
              selected={effectiveSelected === SEM_TAMANHO}
              onClick={() => setSelected((p) => (p === SEM_TAMANHO ? null : SEM_TAMANHO))}
            />
            <span style={semTamanhoHint}>
              Pedidos cujo tamanho o sistema não reconheceu. Sem esta fila eles nunca sairiam.
            </span>
          </div>
        )}
        </>
        )}

        {panorama && effectiveSelected && !mlDesligada && (
          <PanoramaDaFila
            resumo={resumoDaFila(panorama, canal, mode, effectiveSelected, getOperadorSub())}
            titulo={`${effectiveSelected === SEM_TAMANHO ? "Sem tamanho" : effectiveSelected} · ${mode === "mistos" ? "Mistos" : "Puro"}${canal === "mercado_livre" ? " · Mercado Livre" : ""}`}
            atualizadoEm={panorama.geradoEm}
            aviso={dataAtiva || blackOn ? "Conta a fila inteira, sem os filtros da tela" : null}
            onVerTodas={() => setPanoramaGeralOpen(true)}
          />
        )}

        <button
          onClick={() =>
            effectiveSelected &&
            setConfirmed({
              size: effectiveSelected,
              mode,
              sizes: sizesForQueue(effectiveSelected, mode),
              canal,
              dataInicial: dataAtiva,
            })
          }
          disabled={!effectiveSelected || mlDesligada || separandoEmMaos !== null}
          style={!effectiveSelected || mlDesligada || separandoEmMaos !== null ? startBtnDisabled : startBtn}
        >
          Começar a separar
          {effectiveSelected
            ? ` — ${effectiveSelected} ${mode === "mistos" ? "Mistos" : "Puro"}${canal === "mercado_livre" ? " · Mercado Livre" : ""}`
            : ""}
        </button>

        {entregaEmMaos && (
          <EntregaEmMaosSecao
            dados={entregaEmMaos}
            separando={separandoEmMaos}
            aviso={avisoEmMaos}
            onSeparar={(p) => void separarEmMaos(p)}
          />
        )}
      </main>
      {panorama && panoramaGeralOpen && (
        <PanoramaGeralModal panorama={panorama} onClose={() => setPanoramaGeralOpen(false)} />
      )}
    </div>
  );
}

/**
 * Data de emissão da tela de seleção: dia único ou De/Até (dia de SP), com
 * atalhos. O total ao lado é o número pra conferir com o do Tiny.
 */
function SeletorDeData({
  data,
  total,
  onChange,
}: {
  data: DataDaSelecao | null;
  total: number | null;
  onChange: (d: DataDaSelecao | null) => void;
}) {
  const hoje = hojeSP();
  const ontem = somarDias(hoje, -1);
  const ehDia = (d: string) => data?.de === d && data?.ate === d;
  return (
    <div style={dataBox} data-testid="seletor-data-selecao">
      <div style={dataLinha}>
        <label style={dataLabel}>
          De
          <input
            type="date"
            style={dataInput}
            aria-label="Data de emissão inicial"
            value={data?.de ?? ""}
            max={hoje}
            onChange={(e) => onChange(e.target.value ? { de: e.target.value, ate: data?.ate ?? e.target.value } : data?.ate ? { de: data.ate, ate: data.ate } : null)}
          />
        </label>
        <label style={dataLabel}>
          Até
          <input
            type="date"
            style={dataInput}
            aria-label="Data de emissão final"
            value={data?.ate ?? ""}
            max={hoje}
            onChange={(e) => onChange(e.target.value ? { de: data?.de ?? e.target.value, ate: e.target.value } : data?.de ? { de: data.de, ate: data.de } : null)}
          />
        </label>
        <button style={ehDia(hoje) ? dataAtalhoOn : dataAtalho} onClick={() => onChange({ de: hoje, ate: hoje })}>
          Hoje
        </button>
        <button style={ehDia(ontem) ? dataAtalhoOn : dataAtalho} onClick={() => onChange({ de: ontem, ate: ontem })}>
          Ontem
        </button>
        <button style={!data ? dataAtalhoOn : dataAtalho} onClick={() => onChange(null)}>
          Todas
        </button>
      </div>
      {data && total !== null && (
        <span style={dataTotal}>
          <strong>{total}</strong> {total === 1 ? "pedido" : "pedidos"} de {rotuloDaData(data)}
        </span>
      )}
    </div>
  );
}

/**
 * Seção "Entrega em mãos" da tela de filas: os pedidos marcados no Nexus,
 * fora da fila automática. `ready` tem o botão "Separar"; `separating` de
 * outra pessoa mostra quem está nele; `shipped` (de hoje) mostra quem fez.
 */
function EntregaEmMaosSecao({
  dados,
  separando,
  aviso,
  onSeparar,
}: {
  dados: EntregaEmMaosResponse;
  separando: string | null;
  aviso: string | null;
  onSeparar: (p: EntregaEmMaosPedido) => void;
}) {
  const meuSub = getOperadorSub() ?? null;
  const abertos = dados.pedidos.filter((p) => p.status === "ready" || p.status === "separating").length;
  const aguardando = dados.pedidos.filter((p) => p.status !== "ready" && p.status !== "separating" && p.status !== "shipped").length;
  const pendentes = dados.pendentes?.length ?? 0;
  if (dados.pedidos.length === 0 && pendentes === 0) return null;
  return (
    <section style={emMaosWrap}>
      <div style={emMaosHeader}>
        <span style={emMaosTitulo}>🤝 Entrega em mãos</span>
        <span style={emMaosSub}>
          {abertos === 0 ? "nenhum pedido aberto" : `${abertos} ${abertos === 1 ? "pedido aberto" : "pedidos abertos"}`}
          {aguardando > 0 && ` · ${aguardando} ${aguardando === 1 ? "aguardando faturar" : "aguardando faturar"}`}
          {pendentes > 0 && ` · ${pendentes} ${pendentes === 1 ? "número ainda não entrou" : "números ainda não entraram"} do Tiny`}
        </span>
      </div>
      <p style={emMaosHint}>
        Pedidos que a Luana entrega pessoalmente: fora da fila, sem etiqueta J&T e sem expedição. Quem clicar em
        Separar pega o pedido pra sua mesa.
      </p>
      {aviso && <div style={emMaosAviso}>{aviso}</div>}
      <div style={emMaosLista}>
        {dados.pedidos.map((p) => {
          const done = p.status === "shipped";
          return (
            <div key={p.orderId} style={done ? emMaosRowDone : emMaosRow}>
              <div style={emMaosRowBody}>
                <span style={emMaosNumero}>
                  #{p.numero ?? p.yampiOrderNumber ?? "—"}
                  {p.yampiOrderNumber && p.numero && <span style={emMaosYampi}> · Yampi {p.yampiOrderNumber}</span>}
                </span>
                <span style={emMaosCliente}>
                  {p.clienteNome ?? "sem nome"} · {p.totalPecas} {p.totalPecas === 1 ? "peça" : "peças"}
                </span>
              </div>
              {p.status === "ready" && (
                <button style={emMaosBtn} disabled={separando !== null} onClick={() => onSeparar(p)}>
                  {separando === p.orderId ? "pegando…" : "Separar"}
                </button>
              )}
              {p.status === "separating" && meuSub !== null && p.claimedBy === meuSub && (
                <button style={emMaosBtn} disabled={separando !== null} onClick={() => onSeparar(p)}>
                  {separando === p.orderId ? "abrindo…" : "Continuar"}
                </button>
              )}
              {p.status === "separating" && !(meuSub !== null && p.claimedBy === meuSub) && (
                <span style={emMaosStatus}>separando: {p.claimedPorNome ?? "outra mesa"}</span>
              )}
              {p.status !== "ready" && p.status !== "separating" && !done && (
                <span style={emMaosStatus}>
                  {p.status === "on_hold" ? "em espera (ruptura)" : "aguardando faturar / entrar na fila"}
                </span>
              )}
              {done && (
                <span style={emMaosStatus}>
                  Separado por {p.separadoPorNome ?? "—"}
                  {p.separadoEm ? ` às ${fmtHora(p.separadoEm)}` : ""}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** ISO → `HH:MM` no fuso de SP. */
function fmtHora(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

function QueueTile({
  label,
  count,
  selected,
  onClick,
  wide,
}: {
  label: string;
  /** `null` = contagem ainda não chegou (ou a API não respondeu). */
  count: number | null;
  selected: boolean;
  onClick: () => void;
  wide?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className="berzerk-module-card"
      style={{
        ...(selected ? tileOn : tile),
        ...(wide ? { gridColumn: "span 2" } : null),
      }}
    >
      <span style={{ ...tileLabel, ...(label.length > 4 ? { fontSize: 20 } : null) }}>
        {label}
      </span>
      <span style={count !== null && count > 0 ? countBadge : countBadgeZero}>
        {count === null ? "— pedidos" : `${count} ${count === 1 ? "pedido" : "pedidos"}`}
      </span>
    </button>
  );
}

const page: CSSProperties = {
  minHeight: "100vh",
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

const mesaDownBanner: CSSProperties = {
  padding: "10px 32px",
  background: "var(--danger-bg, var(--warning-bg))",
  color: "var(--danger-text, var(--warning-text))",
  fontSize: 13,
  textAlign: "center",
};

/** Cartão de "listas em aberto": mesmo idioma dos tiles (card, borda, raio 16). */
const retomarCard: CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  gap: 10,
  margin: "16px 32px 0",
  padding: "16px 20px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 16,
  color: "var(--text-secondary)",
  fontSize: 13,
};

const retomarTopo: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  flexWrap: "wrap",
  gap: 10,
};

const retomarTitulo: CSSProperties = { fontSize: 15, fontWeight: 700, color: "var(--text)" };

const retomarAcoes: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };

const retomarLinhas: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const retomarLinha: CSSProperties = { display: "flex", flexDirection: "column", gap: 5 };

/** Lista que atravessou a virada do dia: pede decisão, sem pintar o cartão inteiro. */
const retomarLinhaAlerta: CSSProperties = {
  ...retomarLinha,
  paddingLeft: 10,
  borderLeft: "3px solid var(--warning-border)",
};

const retomarLinhaTexto: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };

const retomarAviso: CSSProperties = { color: "var(--warning-text)", fontWeight: 800 };

const retomarBarra: CSSProperties = {
  display: "block",
  height: 4,
  borderRadius: 999,
  background: "var(--bg-input)",
  overflow: "hidden",
};

const retomarBarraFill: CSSProperties = {
  display: "block",
  height: "100%",
  background: "var(--info-text)",
  borderRadius: 999,
};

const retomarAvisoTexto: CSSProperties = { fontSize: 13, color: "var(--text-secondary)" };

const retomarBtn: CSSProperties = {
  padding: "7px 18px",
  background: "var(--info-text)",
  border: "1px solid var(--info-text)",
  borderRadius: 8,
  color: "var(--bg)",
  fontSize: 13,
  fontWeight: 800,
  cursor: "pointer",
};

const retomarSecundarioBtn: CSSProperties = {
  padding: "7px 14px",
  background: "transparent",
  border: "1px solid var(--border)",
  borderRadius: 8,
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const soltarLista: CSSProperties = {
  listStyle: "none",
  margin: "10px 0 0",
  padding: 0,
  maxHeight: 160,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 6,
};
const soltarItem: CSSProperties = { display: "flex", alignItems: "center", gap: 10, fontSize: 13 };

const devolverBtn: CSSProperties = {
  background: "transparent",
  border: 0,
  color: "inherit",
  textDecoration: "underline",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 600,
};

const emMaosWrap: CSSProperties = {
  marginTop: 28,
  padding: "14px 18px 16px",
  borderRadius: 12,
  border: "1px solid var(--border)",
  background: "var(--bg-card)",
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const emMaosHeader: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  flexWrap: "wrap",
  gap: 8,
};

const emMaosTitulo: CSSProperties = { fontSize: 16, fontWeight: 800 };

const emMaosSub: CSSProperties = { fontSize: 12, color: "var(--text-secondary)" };

const emMaosHint: CSSProperties = { margin: 0, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.4 };

const emMaosAviso: CSSProperties = {
  padding: "6px 10px",
  borderRadius: 8,
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  fontSize: 12,
  fontWeight: 600,
};

const emMaosLista: CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };

const emMaosRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  padding: "8px 12px",
  borderRadius: 10,
  border: "1px solid var(--border)",
  background: "var(--bg)",
};

const emMaosRowDone: CSSProperties = { ...emMaosRow, opacity: 0.6 };

const emMaosRowBody: CSSProperties = { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 };

const emMaosNumero: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 14, fontWeight: 800 };

const emMaosYampi: CSSProperties = { fontWeight: 600, color: "var(--text-secondary)" };

const emMaosCliente: CSSProperties = {
  fontSize: 12,
  color: "var(--text-secondary)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const emMaosBtn: CSSProperties = {
  padding: "6px 16px",
  background: "var(--info-text)",
  border: "1px solid var(--info-text)",
  borderRadius: 8,
  color: "var(--bg)",
  fontSize: 13,
  fontWeight: 800,
  cursor: "pointer",
  flexShrink: 0,
};

const emMaosStatus: CSSProperties = { fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", flexShrink: 0 };

const inlineReconnect: CSSProperties = {
  background: "transparent",
  border: 0,
  color: "inherit",
  textDecoration: "underline",
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 700,
};

const kicker: CSSProperties = {
  fontSize: 10,
  letterSpacing: 3,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const title: CSSProperties = {
  margin: 0,
  fontSize: 20,
  fontWeight: 700,
  letterSpacing: -0.3,
  color: "var(--text)",
};

const main: CSSProperties = {
  position: "relative",
  flex: 1,
  display: "flex",
  flexDirection: "column",
  gap: 28,
  padding: "48px 32px",
  maxWidth: 1100,
  width: "100%",
  margin: "0 auto",
  boxSizing: "border-box",
  alignItems: "center",
  justifyContent: "center",
};

const lead: CSSProperties = {
  margin: 0,
  fontSize: 14,
  color: "var(--text-secondary)",
  lineHeight: 1.5,
  textAlign: "center",
  maxWidth: 640,
};

/** 5 filas, SEMPRE numa linha só (pedido do Victor) — as colunas encolhem
    juntas em tela menor em vez de quebrar. */
/** A sexta fila fica fora da fileira das 5 bancadas, e menor. */
const semTamanhoWrap: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 8,
  width: 260,
};

const semTamanhoHint: CSSProperties = {
  fontSize: 11,
  color: "var(--text-faint)",
  textAlign: "center",
  lineHeight: 1.4,
};

const grid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(5, minmax(0, 210px))",
  gap: 18,
  width: "100%",
  justifyContent: "center",
};

/** Toggle centralizado; total logo abaixo, bem discreto (pedido do Victor/Leo —
    do lado ele brigava com o layout). */
const tabsRow: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 8,
};

const blackRow: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", gap: 6 };
const blackBotoes: CSSProperties = { display: "inline-flex", gap: 6 };
const blackChip: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  background: "transparent",
  color: "var(--text-dim, var(--text))",
  border: "1px solid var(--border, #444)",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};
const blackChipOn: CSSProperties = { ...blackChip, background: "var(--text)", color: "var(--bg-card)", borderColor: "var(--text)" };
const blackPonto: CSSProperties = { width: 7, height: 7, borderRadius: 999, background: "var(--text-muted)" };
const blackPontoOn: CSSProperties = { ...blackPonto, background: "#2ecc71" };
const totalHint: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-faint)",
};

const verTodasLink: CSSProperties = {
  background: "transparent",
  border: "none",
  padding: "4px 8px",
  fontFamily: "inherit",
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text-secondary)",
  textDecoration: "underline",
  cursor: "pointer",
};

const modeTabs: CSSProperties = {
  display: "inline-flex",
  gap: 4,
  padding: 4,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
};

const modeTab: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  padding: "10px 22px",
  background: "transparent",
  border: 0,
  borderRadius: 9,
  color: "var(--text-secondary)",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
  transition: "background 140ms, color 140ms",
};

const modeTabOn: CSSProperties = {
  ...modeTab,
  background: "var(--bg-input)",
  color: "var(--text)",
  boxShadow: "inset 0 0 0 1px var(--border-strong)",
};

const modeTabCount: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--bg-input)",
  color: "var(--text-muted)",
};

const modeTabCountOn: CSSProperties = {
  ...modeTabCount,
  background: "var(--info-bg)",
  color: "var(--info-text)",
};

/** Mesmo look dos cards da home (radius 16, hover com lift via
    .berzerk-module-card) — pedido do Victor: replicar o estilo aqui. */
const tile: CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 14,
  padding: "40px 0 34px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 16,
  color: "var(--text-secondary)",
  cursor: "pointer",
  transition: "background 160ms, border-color 160ms, transform 160ms",
  fontFamily: "inherit",
};

const tileOn: CSSProperties = {
  ...tile,
  background: "var(--info-bg)",
  color: "var(--info-text)",
  border: "1px solid var(--info-border)",
};

const tileLabel: CSSProperties = {
  fontFamily: "var(--font-display)",
  fontSize: 46,
  fontWeight: 400,
  letterSpacing: 1,
  lineHeight: 1,
  color: "var(--text)",
};

const countBadge: CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  padding: "2px 10px",
  borderRadius: 999,
  background: "var(--success-bg)",
  color: "var(--success-text)",
  border: "1px solid var(--success-border)",
};

const countBadgeZero: CSSProperties = {
  ...countBadge,
  background: "var(--bg-elevated)",
  color: "var(--text-muted)",
  border: "1px solid var(--border)",
};

/** Ação principal: verde sólido de alto contraste (galpão tem monitor com brilho baixo). */
const startBtn: CSSProperties = {
  padding: "14px 28px",
  background: "var(--success-dot)",
  color: "#04150c",
  border: "1px solid var(--success-dot)",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 800,
};

const startBtnDisabled: CSSProperties = {
  ...startBtn,
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  color: "var(--text-muted)",
  cursor: "not-allowed",
  fontWeight: 700,
};

const dataBox: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", gap: 6 };
const dataLinha: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" };
const dataLabel: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-faint)" };
const dataInput: CSSProperties = {
  background: "var(--surface-2, transparent)",
  color: "var(--text)",
  border: "1px solid var(--border, #444)",
  borderRadius: 6,
  padding: "4px 8px",
  fontSize: 13,
};
const dataAtalho: CSSProperties = {
  background: "transparent",
  color: "var(--text-dim, var(--text))",
  border: "1px solid var(--border, #444)",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 12,
  cursor: "pointer",
};
const dataAtalhoOn: CSSProperties = { ...dataAtalho, borderColor: "var(--accent, #cba6f7)", color: "var(--accent, #cba6f7)" };
const dataTotal: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-dim, var(--text))" };
