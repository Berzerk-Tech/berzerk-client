import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type SVGProps,
} from "react";
import { BackButton } from "./BackButton";
import { AmbientBackground } from "./AmbientBackground";
import { OperatorChip } from "./OperatorChip";
import { useRfid } from "../contexts/RfidContext";
import { beepError, beepOk } from "../lib/beep";
import { LARGURA_PICKING, imagemLeve, miniaturaLeve } from "../lib/imagens";
import { listPrinters, printEngineStatus, printPdfBase64 } from "../lib/printer";
import { gerarRomaneioPdf } from "../lib/romaneioPdf";
import { getRomaneioPrinter, setRomaneioPrinter } from "../services/printerConfig";
import { useDialogo } from "../lib/useDialogo";
import {
  documentoDoPedido,
  imprimirDocumentoDoPedido,
  rotuloDocumento,
} from "../lib/reimpressao";
import {
  CANAIS_EXPEDICAO,
  getCanalExpedicao,
  pedidoDoCanal,
  rotuloCanal,
  setCanalExpedicao,
  type CanalExpedicao,
} from "../lib/canalExpedicao";
import { ExpedicaoHistoryModal } from "./ExpedicaoHistoryModal";
import { ModoFilaTabs } from "./expedicao/ModoFilaTabs";
import { UnicosFila } from "./expedicao/UnicosFila";
import { UnicosGrupos } from "./expedicao/UnicosGrupos";
import {
  UNICOS_MAX_TAGS,
  erroSepararUnico,
  getGrupoEscolhido,
  getModoFila,
  matchDoSeparar,
  replayJaExpedido,
  unicosRotaAusente,
  chaveEstampa,
  setGrupoEscolhido,
  setModoFila,
  PERIODO_VAZIO,
  periodoEfetivo,
  type GrupoEscolhido,
  type ModoFila,
  type PeriodoUnicos,
} from "../lib/unicosExpedicao";
import { SupervisorModal } from "./SupervisorModal";
import { CandidatosTag } from "./expedicao/CandidatosTag";
import {
  classificarErroTrocaTag,
  decidirSemMatch,
  candidatosParaFaltante,
  trocaAutomaticaDeUnico,
  mensagemTrocaTag,
  prepararCandidatos,
  restantesAposTroca,
} from "../lib/candidatosTag";
import {
  EXP_ERR,
  awbJaColetadoDetails,
  epcMatch,
  expedicaoErrorCode,
  fecharGaiola,
  gaiolaCheiaDetails,
  getDocumentos,
  getGaiola,
  getManifest,
  isEndpointMissing,
  markLabelPrinted,
  motivoRecusa,
  mensagemEtiquetaMlObrigatoria,
  shipErrorMessage,
  separarUnico,
  UNICOS_ERR,
  shipOrder,
  trocarTagDoPedido,
  type AwbJaColetadoDetails,
  type CandidatoPedido,
  type CandidatoTag,
  type Documentos,
  type EpcMatch,
  type ExpedicaoOrder,
  type GaiolaCheiaDetails,
  type GaiolaDoShip,
  type GaiolaStatus,
  type JaExpedido,
  type Manifest,
} from "../services/expedicao";
import {
  getExpedicaoMode,
  isExpedicaoSimulacao,
  isModoTeste,
  type ExpedicaoMode,
} from "../services/expedicaoMode";
import { conferir, type Conferencia } from "../lib/conferenciaExpedicao";
import { fmtDataHora } from "../lib/datas";
import { ApiError } from "../lib/api";
import { SeloVariante } from "./SeloVariante";
import {
  CODIGOS_DEFINITIVOS,
  classificarCodigoShip,
  destravarGaiola,
  loadShipRetry,
  proximoJobDaFila,
  rotuloPedido,
  saveShipRetry,
  type ShipRetryJob,
  type ShipTentativa,
} from "../lib/shipRetry";
import {
  getMe,
  leituraDe,
  type EpcLookupItem,
  type LeituraResolvida,
  type LiberacaoSupervisor,
  type OrderItem,
} from "../services/orders";
import { descricaoMesaDesconectada } from "../lib/leitorNativo";

type Props = { onBack: () => void };

// ============================================================
// Fluxo físico da mesa (UX rica com feedback contínuo, estilo posvenda):
//   1. LER       — leitura das peças; o app identifica o pedido
//   2. IMPRIMIR  — etiqueta J&T + DANFE saem sozinhas (dispara a mesa)
//   3. EMBALAR   — operador coloca o pedido no saco
//   4. FECHAR    — botão vermelho da máquina fecha + despacha
//
// MODO TESTE  — roda tudo, mas NÃO chama o ship (zero efeito no sistema).
// MODO OFICIAL— ao fechar, chama o ship (marca shipped + Tiny).
// ============================================================

type Step = "ler" | "imprimir" | "embalar" | "fechar";

type ReadEntry = { epc: string; desc: string; ts: number };
type SessionEntry = { order: ExpedicaoOrder; at: Date; modo: ExpedicaoMode };

type Flow =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "choose"; matches: EpcMatch[]; candidatos?: CandidatoTag[]; exigePin?: boolean }
  /** Peça lida fora de qualquer pedido: escolher em qual pedido usá-la (troca de tag). */
  | { kind: "candidatos"; candidatos: CandidatoTag[]; exigePin: boolean; posicao: number; total: number; faltante?: { match: EpcMatch; alheias: Set<string> } }
  | { kind: "identified"; order: ExpedicaoOrder }
  | { kind: "printing"; order: ExpedicaoOrder }
  | { kind: "packing"; order: ExpedicaoOrder; lidas: string[]; override?: string }
  | { kind: "done"; order: ExpedicaoOrder; modo: ExpedicaoMode; enfileirado: boolean }
  | {
      kind: "error";
      code: string;
      message: string;
      order?: ExpedicaoOrder;
      /** Só no `ja_expedido`: o pedido lá atrás, pra oferecer a reimpressão. */
      jaExpedido?: JaExpedido;
      /** Modo Únicos: oferece o botão "Trocar estampa" (peça de outra fila). */
      trocarFila?: boolean;
      /** Order bump: peças lidas/total e o item que falta. */
      progresso?: string;
      orderBump?: { produtoNome: string; imagemUrl: string | null; tamanho?: string | null };
      /** Order bump na 1ª leitura: falta a outra tag, sem susto (sem OPA vermelho nem beep). */
      aguardando?: boolean;
    };

// Tempo da barra de embalagem: setting GLOBAL do Nexus (`/me →
// expedicaoEmbalagemSegundos`, 06/11/2026 — Leonardo: global, não por estação
// nem editável pela operadora). Padrão 5 s (nexus antigo / API fora).
const EMBALAGEM_MS_PADRAO = 5000;
/** Relê a config de vez em quando — mudança no Nexus vale sem reabrir a mesa. */
const EMBALAGEM_REFRESH_MS = 5 * 60_000;
function embalagemMsDoMe(seg: unknown): number {
  return typeof seg === "number" && Number.isFinite(seg) && seg >= 1 && seg <= 30
    ? seg * 1000
    : EMBALAGEM_MS_PADRAO;
}

/** Rótulo do item do bump no painel OPA: depende do erro (lido × esperado × faltando). */
function rotuloBumpDoErro(code: string, ob: { produtoNome: string; tamanho?: string | null }): string {
  const item = [ob.produtoNome, ob.tamanho].filter(Boolean).join(" · ");
  if (code === UNICOS_ERR.SO_ORDER_BUMP_LIDO) return `Lido: ${item}`;
  if (code === UNICOS_ERR.BUMP_TAMANHO_ERRADO) return `O pedido leva: ${item}`;
  return `Falta: ${item}`;
}
const RESOLVE_DEBOUNCE_MS = 250;
// Peça de Único sem pedido (17/12): a mesa usa a peça no pedido sugerido sozinha depois
// deste tempo com a MESMA peça, e só ela, no leitor. Qualquer mudança na mesa cancela e a
// tela de candidatos segue manual (pacote de misto termina de aparecer bem antes disso).
const AUTO_TROCA_UNICO_MS = 1500;
// Peças na mesa sem pedido resolvido (separação atrasada, rede, etc.): tenta de
// novo sozinho — o operador não tem mouse/teclado, "Nova leitura" é exceção.
const RESOLVE_RETRY_MS = 4000;
// As 2 primeiras tentativas depois de um match vazio são rápidas: na mesa o
// epc-match responde em 20–230 ms, então a demora que a operadora sentia (06/11)
// era esperar 4 s pra re-perguntar enquanto o leitor ainda juntava as tags do
// pacote. Só do 3º retry em diante volta pro ritmo normal (pedido que ainda não
// chegou ao nexus não precisa de martelo).
const RESOLVE_RETRY_CURTO_MS = 1200;
const RESOLVE_RETRIES_CURTOS = 2;
// Sem rastreio da J&T: tenta a cada RESOLVE_RETRY_MS até este teto (~1 min) e
// então avisa que o pedido está SEM etiqueta no sistema — antes girava pra
// sempre em silêncio (23/09: 57 pedidos do lote de 16/09 sem etiqueta do n8n,
// operadora presa sem saber que não ia chegar). O retry segue em background,
// mais espaçado, e imprime sozinho se o AWB aparecer.
const RASTREIO_TENTATIVAS_ATE_AVISO = 15;
const RASTREIO_RETRY_BG_MS = 15000;
// `documentos` com 429 (limiter do Tiny, incidente 06/11/2026: pedidos ML): era
// erro terminal e a mesa parava. Agora tenta de novo sozinho a cada
// DOCUMENTOS_RETRY_MS, até DOCUMENTOS_TENTATIVAS_MAX falhas seguidas.
const DOCUMENTOS_RETRY_MS = 5000;
const DOCUMENTOS_TENTATIVAS_MAX = 6;
const BUFFER_WARN = 12;

/**
 * Depois que o pacote saiu da mesa o ship TEM que passar — um pedido embalado
 * e não expedido vira pedido "não enviado" no Tiny e cliente sem aviso.
 * A classificação por código (conferência/definitivo/awb_coletado/aguardar) é
 * pura — ver `classificarCodigoShip` (`lib/shipRetry.ts`). Aqui só o que
 * precisa de I/O: sem código (rede) e o retry especial de `JT_LABEL_REQUIRED`.
 */
async function expedirEmbalado(job: ShipRetryJob, segundaVez = false): Promise<ShipTentativa> {
  try {
    const dto = await shipOrder(job.orderId, job.lidas, job.override ? { motivo: job.override } : undefined, job.leituras);
    // `gaiola` só vem no ship pela mesa com nexus ≥ 15/10 — a fonte mais fresca do contador.
    return { ok: true, gaiola: dto?.gaiola };
  } catch (e) {
    const code = expedicaoErrorCode(e);
    if (!code) return { ok: false, tipo: "rede", code: null };
    if (code === EXP_ERR.JT_LABEL_REQUIRED && job.numero && job.conta && !segundaVez && job.canal !== "mercado_livre") {
      try {
        await markLabelPrinted(job.numero, job.conta);
      } catch {
        return { ok: false, tipo: "aguardar", code };
      }
      return expedirEmbalado(job, true);
    }
    return classificarCodigoShip(code, awbJaColetadoDetails(e), gaiolaCheiaDetails(e), motivoRecusa(e)?.message ?? mensagemEtiquetaMlObrigatoria(e));
  }
}

/** Texto da recusa definitiva: `message` do servidor quando veio com `motivo`, senão o padrão. */
function recusaMsg(r: { code: string | null; mensagem?: string }): string {
  return r.mensagem ?? shipErrorMessage(r.code ?? "");
}

/** Texto da barra vermelha de AWB já coletado — prefere o `message` do servidor
 *  (já vem pronto em pt-BR); monta um fallback com o que tiver (`awb`/`primeiroScanEm`
 *  podem faltar — quem trava o job é a flag `bloqueadoPorAwb`, não este detalhe). */
function awbColetadoMsg(j: AwbJaColetadoDetails | undefined): string {
  if (j?.message) return j.message;
  const quando = fmtDataHora(j?.primeiroScanEm);
  return `Esse AWB${j?.awb ? ` (${j.awb})` : ""} já foi coletado pela J&T${quando ? ` em ${quando}` : ""}. Pacote duplicado. Chame o supervisor.`;
}
/**
 * Uma peça é considerada "na mesa" enquanto foi lida nos últimos PRESENCE_TTL ms.
 * Passou disso sem ser relida (o leitor limpa o buffer periodicamente), ela sai
 * do conjunto — é assim que a remoção reflete sem desarmar/piscar o leitor.
 */
const PRESENCE_TTL = 3400;
/**
 * Tolerância cresce com a lotação da mesa: com dezenas de tags o leitor demora
 * mais pra reler cada uma (colisão de inventário) e, com o TTL fixo, tags do
 * pedido sumiam e voltavam a cada ciclo — a tela alternava "FALTAM PEÇAS" ↔
 * "PRONTO" sem ninguém tocar na mesa (vídeo 04/09, pedido #865205 em cima de
 * uma pilha de outro pedido). Até 8 tags é o TTL de sempre; cada tag a mais
 * soma 250 ms, teto de 10 s.
 */
const PRESENCE_TTL_POR_TAG_EXTRA = 250;
const PRESENCE_TTL_MAX = 10000;
function presenceTtl(tagsNaMesa: number): number {
  return Math.min(PRESENCE_TTL_MAX, PRESENCE_TTL + Math.max(0, tagsNaMesa - 8) * PRESENCE_TTL_POR_TAG_EXTRA);
}

/**
 * EPCs que OUTRO pedido `awaiting_pickup` da mesa reivindica. Não podem contar
 * no pedido escolhido — senão um slot "Surpresa" engoliria a peça do vizinho.
 */
function alheiasDe(matches: EpcMatch[], escolhido: EpcMatch): Set<string> {
  const out = new Set<string>();
  for (const outro of matches) {
    if (outro.order.id === escolhido.order.id) continue;
    for (const t of outro.order.rfidTags ?? []) out.add(t.trim().toUpperCase());
  }
  return out;
}

function jaExpedidoMsg(js: JaExpedido[]): string {
  const j = js[0];
  const quando = j?.shippedAt
    ? new Date(j.shippedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : null;
  const quem = j?.shippedByEmail ?? j?.shippedBy ?? null;
  const det = [quando && `em ${quando}`, quem && `por ${quem}`].filter(Boolean).join(" ");
  return `O pedido #${j?.numero ?? ""} já foi expedido${det ? ` ${det}` : ""}. Tire essas peças da mesa — ou reimprima o documento, se ele não saiu.`;
}

function statusOfStep(flow: Flow, step: Step): "active" | "done" | "pending" {
  const order: Record<Step, number> = { ler: 0, imprimir: 1, embalar: 2, fechar: 3 };
  const cur: Partial<Record<Flow["kind"], Step>> = {
    idle: "ler",
    reading: "ler",
    choose: "ler",
    identified: "ler",
    printing: "imprimir",
    packing: "embalar",
    done: "fechar",
  };
  const c = cur[flow.kind];
  if (!c) return "pending";
  if (c === step) return "active";
  return order[c] > order[step] ? "done" : "pending";
}

export function Expedicao({ onBack }: Props) {
  const rfid = useRfid();
  const [modo] = useState<ExpedicaoMode>(() => getExpedicaoMode());
  // Canal da mesa (J&T / Mercado Livre): só pedido do canal escolhido é aceito.
  const [canal, setCanal] = useState<CanalExpedicao>(() => getCanalExpedicao());
  const canalRef = useRef<CanalExpedicao>(canal);
  canalRef.current = canal;
  // Modo Únicos (27/10): só no e-commerce. Mercado Livre sempre em Pedidos.
  // Modo teste (padrão) não grava no servidor, e o `separar` grava (claim + complete):
  // Únicos só no oficial (na simulação o `separar` é mock, então vale).
  const unicosSoOficial = isModoTeste() && !isExpedicaoSimulacao();
  const unicosSoOficialRef = useRef(unicosSoOficial);
  unicosSoOficialRef.current = unicosSoOficial;
  const [modoFila, setModoFilaState] = useState<ModoFila>(() =>
    getCanalExpedicao() === "ecommerce" && !(isModoTeste() && !isExpedicaoSimulacao()) ? getModoFila() : "pedidos",
  );
  const modoFilaRef = useRef<ModoFila>(modoFila);
  modoFilaRef.current = modoFila;
  const [grupoUnicos, setGrupoUnicos] = useState<GrupoEscolhido | null>(() => getGrupoEscolhido());
  const grupoRef = useRef<GrupoEscolhido | null>(grupoUnicos);
  grupoRef.current = grupoUnicos;
  // Estampa a reabrir no painel de tamanhos quando a fila do tamanho acaba.
  const [estampaInicialUnicos, setEstampaInicialUnicos] = useState<string | null>(null);
  // Filtro por dia de emissão (Victor, 06/11/2026): vive aqui pra sobreviver a grade ↔ lateral.
  const [periodoUnicos, setPeriodoUnicos] = useState<PeriodoUnicos>(PERIODO_VAZIO);
  // Servidor aplica `de`/`ate`? (resposta de getUnicos com `periodo`). Sem suporte só vale um dia.
  const [periodoSuportado, setPeriodoSuportado] = useState<boolean | null>(null);
  // Referência estável: os filhos usam o objeto em deps de efeito (GET + intervalo de 30 s).
  const periodoDe = periodoUnicos.de;
  const periodoAte = periodoUnicos.ate;
  const periodoEfetivoUnicos = useMemo(
    () => periodoEfetivo({ de: periodoDe, ate: periodoAte }, periodoSuportado),
    [periodoDe, periodoAte, periodoSuportado],
  );
  const periodoUnicosRef = useRef<PeriodoUnicos>(periodoEfetivoUnicos);
  periodoUnicosRef.current = periodoEfetivoUnicos;
  const [unicosIndisponivel, setUnicosIndisponivel] = useState(false);
  // Order bump (Únicos): o pedido tinha item de bump lido junto com a peça principal.
  // O limite de EPCs (UNICOS_MAX_TAGS) já comporta principal + bump; o servidor decide
  // o que é cada um e responde `varias_pecas` / `order_bump_necessario`.
  const [bumpDoPedido, setBumpDoPedido] = useState<{ orderId: string; nome: string } | null>(null);
  // Soma 1 a cada ciclo concluído: a lista do grupo refaz a contagem.
  const [versaoUnicos, setVersaoUnicos] = useState(0);
  const [pedidoSelecionadoUnicos, setPedidoSelecionadoUnicos] = useState<string | null>(null);
  const pedidoSelecionadoRef = useRef<string | null>(null);
  pedidoSelecionadoRef.current = pedidoSelecionadoUnicos;
  const simulacao = isExpedicaoSimulacao();
  const [flow, setFlow] = useState<Flow>({ kind: "idle" });
  const flowRef = useRef<Flow>(flow);
  flowRef.current = flow;

  const [scan, setScan] = useState("");
  const [bufferSize, setBufferSize] = useState(0);
  const [packingProgress, setPackingProgress] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Conferência da mesa (peças lidas × grade × tags da separação) — ver
  // `lib/conferenciaExpedicao.ts`. É o que a grade e o painel mostram.
  const [conf, setConf] = useState<Conferencia | null>(null);
  const confRef = useRef<Conferencia | null>(null);
  confRef.current = conf;
  const [readLog, setReadLog] = useState<ReadEntry[]>([]);
  const [session, setSession] = useState<SessionEntry[]>([]);
  const [overrideOpen, setOverrideOpen] = useState(false);
  // Espelho do modal pro loop de leitura (que roda fora do render): enquanto a
  // operadora escreve a justificativa, a mesa fica CONGELADA — o leitor oscila
  // (tag some/volta) e cada oscilação re-identificava o pedido, apitando de
  // novo a cada segundo e, se a tag sumisse, fechava o modal no meio da frase.
  const overrideOpenRef = useRef(false);
  // Troca de tag (candidatos): chamada em voo e pedido aguardando o PIN do supervisor.
  const [trocandoTag, setTrocandoTag] = useState(false);
  const trocandoTagRef = useRef(false);
  trocandoTagRef.current = trocandoTag;
  const [pinTroca, setPinTroca] = useState<{ candidato: CandidatoTag; pedido: CandidatoPedido } | null>(null);
  // Peças cujo "candidatos" a operadora cancelou: não reabrem a tela enquanto estiverem na mesa.
  const ignorarCandidatosRef = useRef<Set<string>>(new Set());
  const pinTrocaRef = useRef<typeof pinTroca>(null);
  pinTrocaRef.current = pinTroca;
  overrideOpenRef.current = overrideOpen;
  // Timer ÚNICO do retry de "rastreio ausente" — sem ref, cada entrada no ramo
  // criava uma cadeia de 4 s independente (rajada no /documentos e risco de
  // duas etiquetas).
  const rastreioTimer = useRef<number | null>(null);
  /** Tentativas seguidas de imprimir sem rastreio, por pedido (ver RASTREIO_*). */
  const rastreioTentativasRef = useRef<{ orderId: string; n: number } | null>(null);
  /** Falhas 429 seguidas do `documentos`, por pedido (ver DOCUMENTOS_*). O retry reusa `rastreioTimer`. */
  /** Duração da barra de embalagem em ms (do /me; lida ao começar cada ciclo). */
  const embalagemMsRef = useRef(EMBALAGEM_MS_PADRAO);
  useEffect(() => {
    let alive = true;
    const carregar = () =>
      getMe()
        .then((me) => {
          if (alive) embalagemMsRef.current = embalagemMsDoMe(me.expedicaoEmbalagemSegundos);
        })
        .catch(() => {
          /* API indisponível: mantém o último valor conhecido */
        });
    void carregar();
    const t = setInterval(carregar, EMBALAGEM_REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const docsTentativasRef = useRef<{ orderId: string; n: number } | null>(null);
  // Guard de reentrada do fechamento do ciclo (timer da embalagem × "Próximo pedido").
  const concluindoRef = useRef(false);
  const [engineWarn, setEngineWarn] = useState<string | null>(null);
  const [reprintingId, setReprintingId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Automação (power-user): bipar → imprimir sozinho quando o pedido completa.
  const [autoPrint, setAutoPrint] = useState(true);
  const autoPrintRef = useRef(true);
  autoPrintRef.current = autoPrint;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const mesaRef = useRef<Set<string>>(new Set());
  const processedRef = useRef<Set<string>>(new Set());
  // Presença: EPC → timestamp da última leitura (TTL define quem está "na mesa").
  const presentRef = useRef<Map<string, number>>(new Map());
  const descCacheRef = useRef<Map<string, string>>(new Map());
  const lastPresentSigRef = useRef<string>("");
  const lastSigRef = useRef<string>("");
  // Geração da resolução em curso: cada `doResolve` incrementa e resultados
  // de chamadas antigas (mesa mudou no meio do epc-match/lookup) são
  // descartados — sem isso, respostas fora de ordem faziam a tela alternar
  // entre estados (pedido grande, 37 tags oscilando: "tela branca voltando").
  const resolveGenRef = useRef(0);
  // Assinatura do último conjunto que FALHOU no match — os retries desse mesmo
  // conjunto são silenciosos (sem beep/aviso repetido).
  const lastFailSigRef = useRef<string>("");
  // Quantas vezes o MESMO conjunto já falhou em seguida (decide o ritmo do retry).
  const failTentativasRef = useRef(0);
  // EPCs que geraram a tela "já foi expedido → Reimprimir". Enquanto só eles
  // estiverem na mesa (ou a mesa esvaziar), a tela FICA — antes ela sumia em
  // até 4 s, no retry ou quando o pacote saía do campo do leitor, e a
  // operadora não alcançava o botão (06/11). Sai com Reimprimir, "Nova
  // leitura" ou uma tag diferente na mesa.
  const jaExpedidoEpcsRef = useRef<Set<string>>(new Set());
  // A última falha do Únicos foi definitiva (não adianta repetir o POST pro mesmo conjunto da mesa).
  const unicoFalhaDefinitivaRef = useRef(false);
  const resolveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Troca de tag sem toque do Único (`AUTO_TROCA_UNICO_MS`); a função é lida por ref porque nasce depois do `doResolve`.
  const autoTrocaTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const usarPecaRef = useRef<((c: CandidatoTag, p: CandidatoPedido) => Promise<void>) | null>(null);
  // Uma tentativa automática por peça enquanto ela está na mesa (recusa do Nexus não vira laço de bipe).
  const autoTentadasRef = useRef<Set<string>>(new Set());
  const cancelarAutoTroca = useCallback(() => {
    if (autoTrocaTimer.current) clearTimeout(autoTrocaTimer.current);
    autoTrocaTimer.current = null;
  }, []);
  // Desmontou: o retry agendado não pode disparar depois.
  useEffect(
    () => () => {
      if (resolveTimer.current) clearTimeout(resolveTimer.current);
      if (autoTrocaTimer.current) clearTimeout(autoTrocaTimer.current);
    },
    [],
  );
  const modoRef = useRef<ExpedicaoMode>(modo);
  modoRef.current = modo;

  useEffect(() => {
    if (simulacao) return;
    void printEngineStatus()
      .then((s) => {
        if (!s.ok) setEngineWarn(s.message ?? "Motor de impressão indisponível.");
      })
      .catch(() => {});
  }, []);

  const showNotice = useCallback((msg: string | null, ms = 6000) => {
    setNotice(msg);
    if (msg) window.setTimeout(() => setNotice((n) => (n === msg ? null : n)), ms);
  }, []);

  // O modal de justificativa só renderiza em "identified"; se o flow sair daí
  // por baixo (falha de rede, mesa esvaziou) ele desmonta sem `onCancel` e o
  // congelamento da leitura ficaria ligado pra sempre — a mesa parava, calada.
  useEffect(() => {
    if (flow.kind !== "identified" && overrideOpen) {
      setOverrideOpen(false);
      overrideOpenRef.current = false;
    }
  }, [flow.kind, overrideOpen]);
  useEffect(
    () => () => {
      if (rastreioTimer.current) window.clearTimeout(rastreioTimer.current);
    },
    [],
  );

  // ---- limpa tudo pra um novo ciclo / repetição ----
  // Zera o que já foi processado/visto — as peças fisicamente na mesa voltam a
  // contar no próximo poll de presença (sem rearmar o leitor).
  const reiniciar = useCallback(() => {
    if (resolveTimer.current) clearTimeout(resolveTimer.current);
    if (rastreioTimer.current) window.clearTimeout(rastreioTimer.current);
    mesaRef.current = new Set();
    processedRef.current = new Set();
    presentRef.current = new Map();
    lastPresentSigRef.current = "";
    lastSigRef.current = "";
    lastFailSigRef.current = "";
    failTentativasRef.current = 0;
    jaExpedidoEpcsRef.current = new Set();
    setConf(null);
    setReadLog([]);
    setBufferSize(0);
    setOverrideOpen(false);
    setPinTroca(null);
    ignorarCandidatosRef.current = new Set();
    setFlow({ kind: "idle" });
  }, []);

  // ---- resolução do pedido a partir do conjunto atual da mesa ----
  /** Impressão/embalagem/conclusão em curso: nenhum resultado de leitura pode mexer na tela. */
  const mesaOcupada = () => {
    const k = flowRef.current.kind;
    return k === "printing" || k === "packing" || k === "done";
  };

  /** Troca o canal da mesa e relê a mesa (o pedido na tela pode ser do outro canal). */
  const trocarCanal = useCallback(
    (novo: CanalExpedicao) => {
      if (novo === canalRef.current) return;
      if (mesaOcupada()) {
        showNotice("Termine o pedido na mesa antes de trocar o canal.");
        return;
      }
      setCanalExpedicao(novo);
      setCanal(novo);
      if (novo !== "ecommerce" && modoFilaRef.current !== "pedidos") {
        setModoFila("pedidos");
        setModoFilaState("pedidos");
      }
      // A escolha da fila Únicos não sobrevive à troca: outra mesa pode levar o pedido enquanto isso.
      pedidoSelecionadoRef.current = null;
      setPedidoSelecionadoUnicos(null);
      reiniciar();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reiniciar, showNotice],
  );

  /** Pedidos | Únicos: mesmo reset da mesa que a troca de canal. */
  const trocarModoFila = useCallback(
    (novo: ModoFila) => {
      if (novo === modoFilaRef.current) return;
      if (novo === "unicos" && unicosSoOficialRef.current) {
        showNotice("Únicos só no modo oficial.");
        return;
      }
      if (mesaOcupada()) {
        showNotice("Termine o pedido na mesa antes de trocar o modo.");
        return;
      }
      setModoFila(novo);
      setModoFilaState(novo);
      pedidoSelecionadoRef.current = null;
      setPedidoSelecionadoUnicos(null);
      reiniciar();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reiniciar, showNotice],
  );

  const unicosAtivo = modoFila === "unicos" && canal === "ecommerce";

  const escolherGrupo = useCallback(
    (g: GrupoEscolhido | null) => {
      if (mesaOcupada()) {
        showNotice("Termine o pedido na mesa antes de trocar a fila.");
        return;
      }
      if (g) setEstampaInicialUnicos(null);
      setGrupoEscolhido(g);
      setGrupoUnicos(g);
      grupoRef.current = g;
      setPedidoSelecionadoUnicos(null);
      pedidoSelecionadoRef.current = null;
      reiniciar();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reiniciar, showNotice],
  );

  /** Únicos: volta pro painel de tamanhos da estampa atual. */
  const voltarParaTamanhos = useCallback(() => {
    const g = grupoRef.current;
    if (mesaOcupada()) {
      showNotice("Termine o pedido na mesa antes de trocar a fila.");
      return;
    }
    if (g) setEstampaInicialUnicos(chaveEstampa(g.estampa, g.cor));
    escolherGrupo(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [escolherGrupo, showNotice]);

  /** Únicos: volta pra grade de estampas (zera a estampa inicial, senão reabre o painel errado). */
  const trocarEstampa = useCallback(() => {
    if (mesaOcupada()) {
      showNotice("Termine o pedido na mesa antes de trocar a fila.");
      return;
    }
    setEstampaInicialUnicos(null);
    escolherGrupo(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [escolherGrupo, showNotice]);

  const unicosSemApi = useCallback(() => {
    setUnicosIndisponivel(true);
    setModoFila("pedidos");
    setModoFilaState("pedidos");
    showNotice("Atualize a API: a fila de únicos ainda não existe no servidor.", 10000);
  }, [showNotice]);

  const doResolve = useCallback(async () => {
    // Modal de justificativa aberto: não re-identifica nem muda de estado.
    // A mesa é re-lida quando o modal fecha (cancelar → `doResolve`; forçar →
    // vai pra impressão, que já ignora o leitor).
    if (overrideOpenRef.current) return;
    const epcs = Array.from(mesaRef.current).filter((e) => !processedRef.current.has(e));
    let f0 = flowRef.current;
    // Candidatos: se a peça exibida saiu da mesa e não há troca/PIN em curso, sai sozinho e reavalia.
    if (f0.kind === "candidatos" && !trocandoTagRef.current && pinTrocaRef.current === null && !mesaRef.current.has(f0.candidatos[0].epc)) {
      setFlow({ kind: "idle" });
      flowRef.current = { kind: "idle" };
      f0 = flowRef.current;
    }
    const k = f0.kind;
    const segurandoJaExpedido = f0.kind === "error" && f0.code === "ja_expedido";
    // Conjunto vazio: se estava mostrando pedido/escolha/erro, volta pra PRONTO.
    // Exceção: "já foi expedido" fica na tela até a operadora reimprimir/fechar.
    if (epcs.length === 0) {
      const trocaEmCurso = k === "candidatos" && (trocandoTagRef.current || pinTrocaRef.current !== null);
      if (!segurandoJaExpedido && !trocaEmCurso && (k === "reading" || k === "choose" || k === "candidatos" || k === "identified" || k === "error")) setFlow({ kind: "idle" });
      lastSigRef.current = "";
      lastFailSigRef.current = "";
      failTentativasRef.current = 0;
      autoTentadasRef.current.clear();
      return;
    }
    // Só o pacote já expedido na mesa (oscilando no leitor): não re-pergunta,
    // não pisca. Tag nova na mesa segue o fluxo normal e substitui a tela.
    if (segurandoJaExpedido && epcs.every((e) => jaExpedidoEpcsRef.current.has(e))) return;
    // Não interrompe impressão/embalagem/conclusão.
    if (k === "printing" || k === "packing" || k === "done") return;
    // Tela de candidatos aberta: não troca a lista sob o dedo da operadora. Só
    // sai por escolha, Cancelar ou mesa vazia (como o `ja_expedido`).
    if (k === "candidatos") return;

    // Mesmo conjunto que acabou de falhar → retry automático SILENCIOSO (sem
    // piscar a tela nem repetir beep/aviso). Assim que o pedido ficar pronto no
    // nexus (ou a rede voltar), identifica sozinho — sem "Nova leitura".
    const sigNow = epcs.slice().sort().join(",");
    const retrying = sigNow === lastFailSigRef.current;
    if (!retrying) failTentativasRef.current = 0;
    const gen = ++resolveGenRef.current;
    // Pedido já identificado na tela: re-resolve POR BAIXO, sem voltar pra
    // "LENDO". Antes, cada tag que oscilava no leitor derrubava a grade das
    // peças pro hero de leitura e trazia de volta meio segundo depois —
    // num pedido de 30+ peças isso era contínuo (relato 04/09: "tela branca
    // do nada e voltando").
    if (!retrying && k !== "identified") setFlow({ kind: "reading" });
    const scheduleRetry = () => {
      lastFailSigRef.current = sigNow;
      const n = ++failTentativasRef.current;
      // Únicos (order bump esperando a 2ª peça) mantém o ritmo de sempre: o
      // retry curto apressaria o beep de "falta a outra tag".
      const curto = n <= RESOLVE_RETRIES_CURTOS && modoFilaRef.current !== "unicos";
      if (resolveTimer.current) clearTimeout(resolveTimer.current);
      resolveTimer.current = setTimeout(() => void doResolve(), curto ? RESOLVE_RETRY_CURTO_MS : RESOLVE_RETRY_MS);
    };
    try {
      // Modo Únicos: o servidor escolhe o pedido pela peça bipada (não há epc-match).
      if (modoFilaRef.current === "unicos" && canalRef.current === "ecommerce") {
        await resolverUnico(epcs, gen, retrying, scheduleRetry, sigNow);
        return;
      }
      const { matches, unmatchedEpcs, jaExpedidos, candidatos, trocaTagExigePin } = await epcMatch(epcs);
      if (gen !== resolveGenRef.current) return; // mesa mudou no meio — resultado velho
      if (mesaOcupada()) return; // impressão/embalagem começou enquanto o epc-match voava
      const preparados = prepararCandidatos(candidatos, {
        ignorar: ignorarCandidatosRef.current,
        pedidoDoCanal: (o) => pedidoDoCanal(o, canalRef.current),
      });
      if (matches.length === 0) {
        if (!retrying) beepError();
        if (jaExpedidos.length > 0) {
          // Estado definitivo no servidor: sem retry. A tela segura (ver
          // `jaExpedidoEpcsRef`) até Reimprimir / Nova leitura / tag diferente.
          jaExpedidoEpcsRef.current = new Set(epcs);
          lastFailSigRef.current = sigNow;
          setFlow({
            kind: "error",
            code: "ja_expedido",
            message: jaExpedidoMsg(jaExpedidos),
            jaExpedido: jaExpedidos[0],
          });
          return;
        }
        const decisao = decidirSemMatch({
          jaExpedidos,
          candidatos: preparados,
          trocaTagExigePin,
        });
        if (decisao.tipo === "candidatos") {
          // Estado definitivo até a operadora decidir: sem retry automático.
          lastFailSigRef.current = sigNow;
          setFlow({ kind: "candidatos", candidatos: decisao.candidatos, exigePin: decisao.exigePin, posicao: 1, total: decisao.candidatos.length });
          // Único sem ambiguidade: usa a peça sozinha se a mesa ficar parada (qualquer mudança cancela).
          cancelarAutoTroca();
          const auto = trocaAutomaticaDeUnico(decisao.candidatos, epcs, decisao.exigePin);
          if (auto && !autoTentadasRef.current.has(auto.candidato.epc)) {
            autoTrocaTimer.current = setTimeout(() => {
              autoTrocaTimer.current = null;
              const f = flowRef.current;
              const naMesa = Array.from(mesaRef.current).filter((e) => !processedRef.current.has(e));
              if (f.kind !== "candidatos" || f.faltante || f.candidatos[0]?.epc !== auto.candidato.epc) return;
              if (trocandoTagRef.current || pinTrocaRef.current !== null) return;
              if (!trocaAutomaticaDeUnico(f.candidatos, naMesa, f.exigePin)) return;
              autoTentadasRef.current.add(auto.candidato.epc);
              void usarPecaRef.current?.(auto.candidato, auto.pedido);
            }, AUTO_TROCA_UNICO_MS);
          }
          return;
        }
        if (!retrying)
          showNotice(
            unmatchedEpcs.length > 0
              ? `Peça(s) sem pedido pronto na mesa (${unmatchedEpcs.length}). Aguardando aparecer no sistema…`
              : "Nenhum pedido encontrado pra essas tags. Aguardando aparecer no sistema…",
          );
        setFlow({ kind: "idle" });
        scheduleRetry();
        return;
      }
      lastFailSigRef.current = "";
      if (matches.length > 1) {
        beepError();
        setFlow({ kind: "choose", matches, candidatos: preparados, exigePin: trocaTagExigePin === true });
        return;
      }
      const m = matches[0];
      if (!pedidoDoCanal(m.order, canalRef.current)) {
        if (!retrying) beepError();
        setFlow(erroCanal(m.order, canalRef.current));
        scheduleRetry();
        return;
      }
      // Pedido com peça faltando e peça lida fora de pedido que é candidata a ELE:
      // oferece a troca antes de seguir (Cancelar volta ao "faltam peças").
      const cf = candidatosParaFaltante(preparados, m);
      if (cf.length > 0) {
        beepError();
        setFlow({ kind: "candidatos", candidatos: cf, exigePin: trocaTagExigePin === true, posicao: 1, total: cf.length, faltante: { match: m, alheias: alheiasDe(matches, m) } });
        return;
      }
      // Apita só quando o pedido MUDA (ou é o primeiro); re-identificar o
      // mesmo pedido a cada tag lida virava apito contínuo.
      const f = flowRef.current;
      const mesmoPedido = f.kind === "identified" && f.order.id === m.order.id;
      if (!mesmoPedido) beepOk();
      if (jaExpedidos.length > 0 && !mesmoPedido) {
        showNotice(`⚠ Tem peça de pedido já expedido na mesa (#${jaExpedidos[0].numero ?? ""}). Confira.`);
      }
      // `unmatchedEpcs` NÃO é mais sinônimo de "peça alheia": num pedido
      // separado no legado as peças dos slots "Surpresa" não estão em
      // `rfid_tags` e caem aqui, mas são deste pedido. Quem decide é a
      // conferência (`conf.fora`), lá embaixo.
      await identifica(m, alheiasDe(matches, m), gen);
    } catch (e) {
      if (gen !== resolveGenRef.current) return; // resolução mais nova já assumiu a tela
      handleResolveError(e);
      scheduleRetry();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNotice]);

  const handleResolveError = useCallback((e: unknown) => {
    if (isEndpointMissing(e)) {
      setFlow({
        kind: "error",
        code: "nexus_pendente",
        message: "O servidor de expedição não respondeu (endpoint /expedicao/epc-match). Verifique a conexão com o nexus.",
      });
      return;
    }
    const code = expedicaoErrorCode(e);
    // 409 com `motivo` (entrega em mãos, Mercado Livre): o pedido NÃO sai pela
    // expedição — mostra o que o servidor disse, não "falha de conexão".
    const recusa = motivoRecusa(e);
    setFlow({
      kind: "error",
      code: code ?? "falha_match",
      message:
        recusa?.message ??
        (code === "missing_permission"
          ? "Seu usuário não tem a permissão de Expedição (expedicao:operate). Peça o papel de expedidor no admin do nexus."
          : "Falha ao consultar o servidor de expedição. Verifique a conexão e tente de novo."),
    });
  }, []);

  // ---- identifica um match: conferência da mesa + trava de completude ----
  // A conferência olha a MESA INTEIRA, não só `tagsLidas` (a interseção com
  // `rfid_tags`): pedido separado no legado tem menos tags gravadas do que
  // peças, e as peças de fora da lista precisam contar pros slots "Surpresa".
  const identifica = useCallback(
    async (m: EpcMatch, alheias: Set<string>, gen?: number) => {
      const order = m.order;
      if (!pedidoDoCanal(order, canalRef.current)) {
        beepError();
        setFlow(erroCanal(order, canalRef.current));
        return;
      }
      const naMesa = Array.from(mesaRef.current);
      let resolved = new Map<string, EpcLookupItem>();
      try {
        resolved = await rfid.resolveEpcs(naMesa);
      } catch {
        /* sem lookup a conferência cai nas tags da separação */
      }
      if (gen !== undefined && gen !== resolveGenRef.current) return; // resolução mais nova em curso
      if (mesaOcupada()) return;
      const c = conferir({ items: order.items, naMesa, rfidTags: order.rfidTags, resolved, alheias });
      setConf(c);
      setFlow({ kind: "identified", order });
      if (c.fora.length > 0) {
        showNotice(`⚠ ${c.fora.length} peça(s) na mesa não são deste pedido — tire da mesa antes de fechar.`);
      }
      // Completo + automação ligada → imprime sozinho. Senão espera o operador.
      if (c.completo && autoPrintRef.current) {
        void iniciarImpressao(order, c.contadas);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rfid, showNotice],
  );

  // ---- Modo Únicos: bipou a peça → o servidor separa o próximo pedido dela ----
  // O `order` devolvido entra no fluxo de sempre como um match de 1 peça
  // (identifica → imprime → embala → ship). O servidor é idempotente por EPC.
  const resolverUnico = useCallback(
    async (epcs: string[], gen: number, retrying: boolean, scheduleRetry: () => void, sigNow: string) => {
      const g = grupoRef.current;
      if (!g || unicosSoOficialRef.current) {
        setFlow({ kind: "idle" });
        return;
      }
      // Já recusou esse mesmo conjunto de forma definitiva: mantém o erro na tela, sem novo POST nem bipe.
      if (retrying && unicoFalhaDefinitivaRef.current) return;
      // Pedido já na tela e a mesa só oscilou (nenhuma peça nova): re-confere por baixo, sem ir ao servidor.
      const atual = flowRef.current;
      if (atual.kind === "identified") {
        const tags = new Set((atual.order.rfidTags ?? []).map((t) => t.toUpperCase()));
        if (epcs.length > 0 && epcs.every((t) => tags.has(t.toUpperCase()))) {
          await identifica(matchDoSeparar(atual.order, epcs), new Set(), gen);
          return;
        }
      }
      const falha = (e: ReturnType<typeof erroSepararUnico>, tentarDeNovo: boolean) => {
        const faltaTag = e.code === UNICOS_ERR.ORDER_BUMP_NECESSARIO || e.code === UNICOS_ERR.SO_ORDER_BUMP_LIDO;
        const antes = flowRef.current;
        const aguardando = faltaTag && !retrying;
        if (faltaTag) {
          // 1ª tentativa: calmo. Retry com o mesmo erro: avisa UMA vez.
          if (retrying && antes.kind === "error" && antes.aguardando) beepError();
        } else if (!retrying) beepError();
        setFlow({ kind: "error", code: e.code, message: e.message, trocarFila: e.trocarFila, progresso: e.progresso, orderBump: e.orderBump, aguardando });
        unicoFalhaDefinitivaRef.current = !tentarDeNovo;
        lastFailSigRef.current = sigNow;
        if (tentarDeNovo) scheduleRetry();
      };
      if (epcs.length > UNICOS_MAX_TAGS) {
        falha({ code: "varias_pecas", message: "Deixe só uma peça na mesa.", definitivo: true }, false);
        return;
      }
      const leituras = await leiturasRef.current(epcs);
      if (gen !== resolveGenRef.current || mesaOcupada()) return;
      let r;
      try {
        // `dia`: a fila que a operadora VÊ é a do dia filtrado; o servidor tem que puxar dali.
        r = await separarUnico({ rfidTags: epcs, estampa: g.estampa, tamanho: g.tamanho, cor: g.cor, leituras, orderId: pedidoSelecionadoRef.current ?? undefined, periodo: periodoUnicosRef.current });
      } catch (e) {
        if (gen !== resolveGenRef.current || mesaOcupada()) return;
        const er = erroSepararUnico(e, g);
        if (unicosRotaAusente(e)) unicosSemApi();
        if (er.code === UNICOS_ERR.PEDIDO_ESCOLHIDO_INDISPONIVEL) {
          const tinhaEscolha = pedidoSelecionadoRef.current !== null;
          pedidoSelecionadoRef.current = null;
          setPedidoSelecionadoUnicos(null);
          setVersaoUnicos((v) => v + 1);
          // A próxima tentativa já vai sem `orderId` (o servidor puxa o próximo da
          // fila): repete NA HORA, em silêncio, em vez de OPA + beep + 4 s de espera.
          if (tinhaEscolha && !retrying) {
            await resolverUnico(epcs, gen, true, scheduleRetry, sigNow);
            return;
          }
        }
        falha(er, !er.definitivo);
        return;
      }
      if (gen !== resolveGenRef.current || mesaOcupada()) return;
      lastFailSigRef.current = "";
      if (replayJaExpedido(r)) {
        // Já saiu: não reimprime. Tira a peça do radar pra não repetir o aviso.
        for (const e of epcs) processedRef.current.add(e.toUpperCase());
        jaExpedidoEpcsRef.current = new Set(epcs.map((e) => e.toUpperCase()));
        beepError();
        setFlow({ kind: "error", code: "ja_expedido", message: `Pedido #${r.order.numero ?? ""} já foi expedido.` });
        return;
      }
      const f = flowRef.current;
      if (!(f.kind === "identified" && f.order.id === r.order.id)) beepOk();
      setBumpDoPedido(r.orderBump?.produtoNome ? { orderId: r.order.id, nome: r.orderBump.produtoNome } : null);
      await identifica(matchDoSeparar(r.order, epcs), new Set(), gen);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unicosSemApi],
  );

  // ---- impressão (J&T → DANFE) → embalagem ----
  const iniciarImpressao = useCallback(
    async (order: ExpedicaoOrder, lidas: string[], override?: string) => {
      setOverrideOpen(false);
      // Invalida qualquer resolve/identifica em voo: a etiqueta vai sair, e um
      // resultado atrasado re-identificando o pedido imprimiria de novo (saco a mais).
      resolveGenRef.current++;
      const oficial = modoRef.current === "oficial";
      // UM documento por pedido, pelo canal: e-commerce → etiqueta J&T;
      // Mercado Livre → "danfe" = etiqueta do Mercado Envios buscada no Tiny
      // pela API (26/10); só sem ela sai a DANFE simplificada.
      const documento = documentoDoPedido(order);
      const rotulo = rotuloDocumento(documento);
      setFlow({ kind: "printing", order });
      let docs: Documentos;
      try {
        docs = await getDocumentos(order.id);
      } catch (e) {
        if (isEndpointMissing(e)) {
          if (oficial) {
            setFlow({ kind: "error", code: "documentos_indisponivel", message: "Servidor de documentos indisponível (etiqueta/DANFE). Não é possível expedir.", order });
            return;
          }
          showNotice("Documentos indisponíveis — seguindo em modo teste sem imprimir.");
          setFlow({ kind: "packing", order, lidas, override });
          return;
        }
        if (e instanceof ApiError && e.status === 429) {
          const prev = docsTentativasRef.current;
          const n = prev && prev.orderId === order.id ? prev.n + 1 : 1;
          docsTentativasRef.current = { orderId: order.id, n };
          if (n >= DOCUMENTOS_TENTATIVAS_MAX) {
            setFlow({
              kind: "error",
              code: "documentos_falha",
              message: "O Tiny está limitando as chamadas e os documentos do pedido não vieram. Bipe de novo em instantes ou avise o supervisor.",
              order,
            });
            return;
          }
          setFlow({
            kind: "error",
            code: "documentos_tiny_limitado",
            message: "O Tiny está limitando as chamadas — tentando de novo sozinho…",
            order,
          });
          if (rastreioTimer.current) window.clearTimeout(rastreioTimer.current);
          rastreioTimer.current = window.setTimeout(() => {
            rastreioTimer.current = null;
            const f = flowRef.current;
            if (f.kind === "error" && f.code === "documentos_tiny_limitado" && f.order?.id === order.id) {
              void iniciarImpressao(order, confRef.current?.contadas ?? lidas, override);
            }
          }, DOCUMENTOS_RETRY_MS);
          return;
        }
        setFlow({ kind: "error", code: "documentos_falha", message: "Falha ao buscar os documentos do pedido.", order });
        return;
      }
      docsTentativasRef.current = null;

      // UMA página: NUNCA etiqueta E DANFE — a máquina de embalagem solta um
      // saco por etiqueta impressa, então a segunda página vira um saco a mais
      // no chão (era o bug de produção: a mesa mandava os dois jobs pra mesma
      // térmica).
      // Etiqueta J&T sem rastreio: o ship é recusado (TRACKING_REQUIRED), então
      // não imprime — a trava tem que pegar ANTES do saco sair da máquina.
      // Tenta de novo sozinho; a etiqueta costuma voltar com o AWB em minutos.
      // Pedido ML não tem rastreio J&T (sai sem etiqueta): não passa por aqui.
      if (oficial && documento === "etiqueta" && !docs.trackingNumber) {
        const prev = rastreioTentativasRef.current;
        const n = prev && prev.orderId === order.id ? prev.n + 1 : 1;
        rastreioTentativasRef.current = { orderId: order.id, n };
        const esgotou = n >= RASTREIO_TENTATIVAS_ATE_AVISO;
        setFlow(
          esgotou
            ? {
                kind: "error",
                code: "sem_etiqueta",
                message:
                  "Este pedido está SEM etiqueta J&T no sistema. Separe o pacote e avise o supervisor. A etiqueta não é impressa sem o rastreio.",
                order,
              }
            : {
                kind: "error",
                code: "rastreio_ausente",
                message: `O pedido #${order.numero ?? ""} ainda não tem o rastreio da J&T — a etiqueta não é impressa sem ele. Tentando de novo sozinho…`,
                order,
              },
        );
        if (rastreioTimer.current) window.clearTimeout(rastreioTimer.current);
        rastreioTimer.current = window.setTimeout(
          () => {
            rastreioTimer.current = null;
            const f = flowRef.current;
            if (
              f.kind === "error" &&
              (f.code === "rastreio_ausente" || f.code === "sem_etiqueta") &&
              f.order?.id === order.id
            ) {
              // `lidas` da conferência ATUAL: a operadora pode ter completado o pedido enquanto esperava.
              void iniciarImpressao(order, confRef.current?.contadas ?? lidas, override);
            }
          },
          esgotou ? RASTREIO_RETRY_BG_MS : RESOLVE_RETRY_MS,
        );
        return;
      }
      rastreioTentativasRef.current = null;

      const r = await imprimirDocumentoDoPedido(order, "mesa", docs, () =>
        showNotice("Buscando etiqueta do Mercado Livre no Tiny…", 30000),
      );

      if (documento === "danfe") showNotice(null); // some o "Buscando etiqueta…"
      if (!r.ok) {
        // No oficial o documento é pré-requisito: sem papel, não expede.
        if (oficial) {
          setFlow({
            kind: "error",
            code:
              r.codigo === "etiqueta_ml_indisponivel"
                ? "etiqueta_ml_indisponivel"
                : documento === "etiqueta"
                  ? "etiqueta_ausente"
                  : "danfe_ausente",
            message:
              r.codigo === "etiqueta_ml_indisponivel"
                ? r.mensagem
                : `${r.mensagem} Verifique a impressora — o pedido não avança sem a ${rotulo}.`,
            order,
          });
          return;
        }
        showNotice(`${r.mensagem} Seguindo em teste.`);
        setFlow({ kind: "packing", order, lidas, override });
        return;
      }

      if (r.aviso) showNotice(r.aviso, 10000);

      // `printed_at` da etiqueta é o carimbo de embalagem que o `ship` exige —
      // só existe pra conta JT (FM não tem linha em `jt_shipping_labels`).
      if (oficial && documento === "etiqueta" && order.numero) {
        try {
          await markLabelPrinted(order.numero, order.tinyAccount);
        } catch {
          /* o ship reaperta o carimbo ao devolver JT_LABEL_REQUIRED (ver expedirEmbalado) */
        }
      }

      setFlow({ kind: "packing", order, lidas, override });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showNotice],
  );

  /**
   * Reimpressão — da sidebar da sessão, do histórico do dia ou da tela "já foi
   * expedido". Mesma escolha por conta da mesa (UM documento, UMA página) e
   * sem tocar no status: reimprimir não é transição de negócio.
   */
  const reprint = useCallback(
    async (order: { id: string; numero: string | null; canal?: CanalExpedicao }, origem: "historico" | "ja_expedido") => {
      setReprintingId(order.id);
      const r = await imprimirDocumentoDoPedido(order, origem);
      setReprintingId(null);
      showNotice(r.mensagem);
      if (origem === "ja_expedido") {
        // A operadora agiu: o pacote já expedido sai de cena (não re-identifica
        // enquanto estiver na mesa) e a mesa volta pra PRONTO.
        for (const e of jaExpedidoEpcsRef.current) processedRef.current.add(e);
        jaExpedidoEpcsRef.current = new Set();
        lastSigRef.current = "";
        lastFailSigRef.current = "";
        setFlow((cur) => (cur.kind === "error" && cur.code === "ja_expedido" ? { kind: "idle" } : cur));
      }
    },
    [showNotice],
  );

  // ---- timer da embalagem → conclui o ciclo ----
  useEffect(() => {
    if (flow.kind !== "packing") {
      setPackingProgress(0);
      return;
    }
    const start = Date.now();
    const packingMs = embalagemMsRef.current;
    const id = setInterval(() => {
      const ratio = Math.min(1, (Date.now() - start) / packingMs);
      setPackingProgress(ratio);
      if (ratio >= 1) {
        clearInterval(id);
        void concluirCiclo();
      }
    }, 80);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.kind]);

  /**
   * Resolução EPC→peça das tags contadas, pela nuvem iTAG (cache do
   * RfidContext — sem ida à rede na prática). Vai no `ship` como `leituras`,
   * igual ao `complete` da separação: é a MESMA fonte que a mesa usou pra
   * conferir, então servidor e mesa passam a concordar sobre o que foi lido.
   */
  const leiturasDaMesa = useCallback(
    async (tags: string[]): Promise<LeituraResolvida[]> => {
      try {
        const map = await rfid.resolveEpcs(tags);
        return tags.flatMap((t) => {
          const epc = t.toUpperCase();
          const l = map.get(epc);
          return l ? [leituraDe(epc, l)] : [];
        });
      } catch {
        return [];
      }
    },
    [rfid],
  );
  // Ref pro loop da fila: `rfid` (value do RfidContext) muda a cada render do
  // provider, e o efeito da fila não pode ser reiniciado por isso.
  const leiturasRef = useRef(leiturasDaMesa);
  leiturasRef.current = leiturasDaMesa;

  // ---- GAIOLA da embalagem (15/10) ----
  // Contador vem do SERVIDOR (`GET /expedicao/gaiola` ao montar e a cada 30 s;
  // a resposta de cada ship é a fonte mais fresca). Nexus anterior responde
  // 404: o widget some e NADA aqui bloqueia o ship. No teto o ship leva 409
  // `gaiola_cheia` e o job fica preso na fila até alguém fechar a gaiola.
  const [gaiola, setGaiola] = useState<GaiolaStatus | null>(null);
  const gaiolaRef = useRef<GaiolaStatus | null>(null);
  gaiolaRef.current = gaiola;
  const [gaiolaDisponivel, setGaiolaDisponivel] = useState(true);
  /** Modal do 409 `gaiola_cheia`: o job recusado e a mensagem do servidor. */
  const [gaiolaCheia, setGaiolaCheia] = useState<{ job: ShipRetryJob; detalhes: GaiolaCheiaDetails | null } | null>(null);
  const gaiolaCheiaRef = useRef<typeof gaiolaCheia>(null);
  gaiolaCheiaRef.current = gaiolaCheia;
  const [fechandoGaiola, setFechandoGaiola] = useState(false);
  const fechandoGaiolaRef = useRef(false);
  /** Sobe a cada 409 `gaiola_cheia`: um poll que saiu ANTES do 409 não pode destravar a fila com estado velho. */
  const seq409Ref = useRef(0);
  /** Romaneio pra imprimir (recém-fechado ou reimpressão). */
  const [romaneio, setRomaneio] = useState<{ manifest: Manifest; gaiolaNumero: number | null } | null>(null);
  const { confirmar, avisar, dialogo } = useDialogo();

  /** Atualiza o widget com o `gaiola` que veio no DTO do ship (contagem já inclui o pedido). */
  const aplicarGaiolaDoShip = useCallback((g: GaiolaDoShip | null | undefined) => {
    if (!g) return;
    setGaiola((prev) => ({
      aberta: {
        id: g.id,
        numero: g.numero,
        abertaEm: prev?.aberta?.id === g.id ? prev.aberta.abertaEm : new Date().toISOString(),
        fechadaEm: null,
        contagem: g.contagem,
        romaneioId: null,
      },
      limite: g.limite,
      travada: g.limite > 0 && g.contagem >= g.limite,
      ultimaFechada: prev?.ultimaFechada ?? null,
    }));
    setGaiolaDisponivel(true);
  }, []);
  /** Marca o widget como no teto depois de um 409 (sem esperar o próximo poll). */
  const marcarGaiolaCheia = useCallback((d: GaiolaCheiaDetails | null) => {
    seq409Ref.current += 1;
    setGaiola((prev) => {
      if (!prev) return prev;
      const aberta = prev.aberta && d?.contagem != null ? { ...prev.aberta, contagem: d.contagem } : prev.aberta;
      return { ...prev, aberta, travada: true, limite: d?.limite ?? prev.limite };
    });
  }, []);

  const concluirCiclo = useCallback(async () => {
    const f = flowRef.current;
    if (f.kind !== "packing") return;
    if (concluindoRef.current) return; // timer da embalagem chegou em cima do "Próximo pedido"
    concluindoRef.current = true;
    const { order, lidas, override } = f;
    // Só as peças CONTADAS deste pedido saem de cena. Marcar a mesa inteira
    // escondia a tag do pedido vizinho pro resto da sessão — ele nunca mais
    // completava (FALTAM PEÇAS + pecas_insuficientes num pedido inteiro).
    for (const e of lidas) processedRef.current.add(e.toUpperCase());
    // Únicos: a tag gravada no pedido também sai de cena. Peça parada na mesa
    // depois do ship não pode disparar `separar` de novo (viraria "já expedido").
    if (modoFilaRef.current === "unicos") for (const t of order.rfidTags ?? []) processedRef.current.add(t.toUpperCase());

    const registra = (enfileirado: boolean) => {
      concluindoRef.current = false;
      // O pedido escolhido acabou de sair: a próxima peça não pode ir com o id dele.
      if (pedidoSelecionadoRef.current === order.id) {
        pedidoSelecionadoRef.current = null;
        setPedidoSelecionadoUnicos(null);
      }
      setVersaoUnicos((v) => v + 1);
      setSession((s) => [{ order, at: new Date(), modo: modoRef.current }, ...s].slice(0, 12));
      setFlow({ kind: "done", order, modo: modoRef.current, enfileirado });
      window.setTimeout(() => {
        setConf(null);
        // Reabre a presença: as peças ainda na mesa reaparecem, mas as do pedido
        // despachado já estão em processedRef (não re-identificam).
        lastPresentSigRef.current = "";
        lastSigRef.current = "";
        setFlow((cur) => (cur.kind === "done" ? { kind: "idle" } : cur));
      }, 1500);
    };

    if (modoRef.current === "teste") {
      registra(false);
      return;
    }

    const job: ShipRetryJob = {
      orderId: order.id,
      numero: order.numero,
      lidas,
      override,
      conta: order.tinyAccount,
      canal: order.canal,
      leituras: await leiturasDaMesa(lidas),
    };
    const r = await expedirEmbalado(job);
    if (r.ok) {
      aplicarGaiolaDoShip(r.gaiola);
      registra(false);
      return;
    }
    const num = rotuloPedido(order.numero);
    switch (r.tipo) {
      case "gaiola_cheia":
        // Nada foi gravado no servidor. O job fica na fila TRAVADO (não
        // reenvia a cada 15 s, só bateria no mesmo 409) e o modal oferece
        // fechar a gaiola — ao fechar, a fila destrava e reaperta na hora.
        enqueueRetry({ ...job, bloqueadoPorGaiola: true });
        marcarGaiolaCheia(r.gaiolaCheia ?? null);
        setGaiolaCheia({ job: { ...job, bloqueadoPorGaiola: true }, detalhes: r.gaiolaCheia ?? null });
        break;
      case "rede":
        enqueueRetry(job);
        showNotice(`Sem confirmar a expedição de ${num} (rede). Enfileirado pra reenvio — a mesa segue.`);
        break;
      case "aguardar":
        enqueueRetry(job);
        showNotice(`Expedição de ${num} ainda não passou: ${shipErrorMessage(r.code ?? "")} Vai tentar de novo sozinho.`);
        break;
      case "conferencia":
        enqueueRetry({ ...job, precisaMotivo: true });
        setLiberacao({ ...job, precisaMotivo: true });
        break;
      case "definitivo":
        showNotice(`Expedição de ${num} recusada: ${recusaMsg(r)} Confira no Nexus.`, 15000);
        break;
      case "awb_coletado":
        // Nunca reenviar sozinho — fica na fila e mostra a barra vermelha
        // persistente com "Liberar com PIN" (ver `pendentesAwbColetado`). É a
        // FLAG que trava (ver `lib/shipRetry.ts`); os detalhes são só pra mensagem.
        enqueueRetry({ ...job, bloqueadoPorAwb: true, awbColetado: r.awbColetado });
        break;
    }
    registra(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNotice, aplicarGaiolaDoShip, marcarGaiolaCheia]);

  // ---- fila de retry do ship ----
  // Sobrevive a fechar/reabrir o app (localStorage) — ver `lib/shipRetry.ts`.
  const retryQueue = useRef<ShipRetryJob[]>(loadShipRetry());
  // Só pra re-renderizar a barra de pendências quando a fila muda (a fila vive no ref).
  const [, setQueueVersion] = useState(0);
  const setQueue = useCallback((jobs: ShipRetryJob[]) => {
    retryQueue.current = jobs;
    saveShipRetry(jobs);
    setQueueVersion((v) => v + 1);
  }, []);
  const enqueueRetry = useCallback(
    (job: ShipRetryJob) => setQueue([...retryQueue.current.filter((j) => j.orderId !== job.orderId), job]),
    [setQueue],
  );
  // Pedido embalado que o servidor recusou por conferência: modal de motivo (humano).
  const [liberacao, setLiberacao] = useState<ShipRetryJob | null>(null);
  const liberacaoRef = useRef<ShipRetryJob | null>(null);
  liberacaoRef.current = liberacao;
  // Pedido embalado cujo AWB já foi coletado pela J&T (§8): fica preso na fila
  // até um supervisor liberar com PIN — ver `confirmarLiberacaoAwb`.
  const [liberacaoAwb, setLiberacaoAwb] = useState<ShipRetryJob | null>(null);
  const liberacaoAwbRef = useRef<ShipRetryJob | null>(null);
  liberacaoAwbRef.current = liberacaoAwb;
  const pendentesAwbColetado = retryQueue.current.filter((j) => j.bloqueadoPorAwb);
  const pendentesGaiola = retryQueue.current.filter((j) => j.bloqueadoPorGaiola && !j.bloqueadoPorAwb);
  const pendentesDeMotivo = retryQueue.current.filter((j) => j.precisaMotivo && !j.bloqueadoPorAwb && !j.bloqueadoPorGaiola);
  const pendentesAguardando = retryQueue.current.filter((j) => !j.precisaMotivo && !j.bloqueadoPorAwb && !j.bloqueadoPorGaiola);
  // Foco no campo de bipagem — NUNCA com um modal aberto: o efeito do filho
  // (foco no modal) roda antes deste, e o input roubava as teclas 1–6/Enter.
  useEffect(() => {
    if (overrideOpen || liberacao || liberacaoAwb || gaiolaCheia || romaneio) return;
    if (flow.kind === "idle" || flow.kind === "identified" || flow.kind === "packing" || flow.kind === "done") {
      inputRef.current?.focus();
    }
  }, [flow.kind, overrideOpen, liberacao, liberacaoAwb, gaiolaCheia, romaneio]);
  /**
   * Reenvia o `ship` com a liberação de supervisor (PIN validado server-side)
   * depois de um `awb_ja_coletado`. Chama `shipOrder` DIRETO (não passa por
   * `expedirEmbalado`) pra deixar o 422 de PIN (nao_supervisor/pin_nao_definido/
   * pin_invalido) subir intacto pro `SupervisorModal` mostrar — mesmo padrão
   * de `devolverListaConfirm`/`supervisorConfirm` na Separação: `onConfirm`
   * LANÇA em erro, o modal exibe. Exceção: recusa DEFINITIVA (`invalid_status`/
   * `order_not_found` — alguém mexeu no pedido no Nexus) não fica presa
   * esperando um PIN que nunca vai resolver — tira da fila e avisa, como o
   * resto da fila faz.
   */
  const confirmarLiberacaoAwb = useCallback(
    async (liberacaoSupervisor: LiberacaoSupervisor) => {
      const job = liberacaoAwb;
      if (!job) return;
      if (modoRef.current !== "oficial") {
        throw new Error("Modo teste: nada é expedido. Volte pro modo oficial pra liberar este pedido.");
      }
      const num = rotuloPedido(job.numero);
      try {
        const dto = await shipOrder(job.orderId, job.lidas, job.override ? { motivo: job.override } : undefined, job.leituras, {
          supervisorId: liberacaoSupervisor.supervisorId,
          pin: liberacaoSupervisor.pin,
          motivo: liberacaoSupervisor.motivo,
        });
        aplicarGaiolaDoShip(dto?.gaiola);
      } catch (e) {
        const code = expedicaoErrorCode(e);
        if (code === EXP_ERR.GAIOLA_CHEIA) {
          // O PIN não fica guardado: fecha a gaiola pelo botão do topo e libera de novo.
          marcarGaiolaCheia(gaiolaCheiaDetails(e));
          throw new Error(`${gaiolaCheiaDetails(e)?.message ?? "A gaiola está cheia."} Feche a gaiola (botão no topo) e libere de novo.`);
        }
        if (code && CODIGOS_DEFINITIVOS.has(code)) {
          setQueue(retryQueue.current.filter((j) => j.orderId !== job.orderId));
          setLiberacaoAwb(null);
          showNotice(`Expedição de ${num} recusada: ${motivoRecusa(e)?.message ?? shipErrorMessage(code)} Confira no Nexus.`, 15000);
          return;
        }
        throw e; // PIN (422) e outros: o modal mostra e a pessoa tenta de novo.
      }
      setQueue(retryQueue.current.filter((j) => j.orderId !== job.orderId));
      setLiberacaoAwb(null);
      showNotice(`Expedição de ${num} liberada com PIN.`);
    },
    [liberacaoAwb, setQueue, showNotice, aplicarGaiolaDoShip, marcarGaiolaCheia],
  );
  const confirmarLiberacao = useCallback(
    async (motivo: string) => {
      const job = liberacao;
      if (!job) return;
      if (modoRef.current !== "oficial") {
        setLiberacao(null);
        showNotice("Modo teste: nada é expedido. Volte pro modo oficial pra liberar este pedido.");
        return;
      }
      setLiberacao(null);
      const comMotivo: ShipRetryJob = { ...job, override: motivo, precisaMotivo: false };
      const num = rotuloPedido(job.numero);
      const r = await expedirEmbalado(comMotivo);
      if (r.ok) {
        setQueue(retryQueue.current.filter((j) => j.orderId !== job.orderId));
        aplicarGaiolaDoShip(r.gaiola);
        showNotice(`Expedição de ${num} confirmada com liberação: ${motivo}.`);
        return;
      }
      if (r.tipo === "gaiola_cheia") {
        const preso: ShipRetryJob = { ...comMotivo, precisaMotivo: false, bloqueadoPorGaiola: true };
        enqueueRetry(preso);
        marcarGaiolaCheia(r.gaiolaCheia ?? null);
        setGaiolaCheia({ job: preso, detalhes: r.gaiolaCheia ?? null });
        return;
      }
      if (r.tipo === "definitivo") {
        setQueue(retryQueue.current.filter((j) => j.orderId !== job.orderId));
        showNotice(`Expedição de ${num} recusada: ${recusaMsg(r)} Confira no Nexus.`, 15000);
        return;
      }
      if (r.tipo === "awb_coletado") {
        // Mesmo tratamento do switch de `concluirCiclo`: NUNCA reenviar sozinho
        // (senão volta pro loop de 15s) — fica preso até liberar com PIN. A
        // barra vermelha aparece sozinha (ver `pendentesAwbColetado`), sem
        // abrir modal nenhum aqui.
        enqueueRetry({ ...comMotivo, precisaMotivo: false, bloqueadoPorAwb: true, awbColetado: r.awbColetado });
        showNotice(`Expedição de ${num} recusada: ${awbColetadoMsg(r.awbColetado)}`, 15000);
        return;
      }
      // rede/aguardar/conferência de novo: guarda o motivo e deixa a fila reapertar.
      enqueueRetry({ ...comMotivo, precisaMotivo: r.tipo === "conferencia" });
      showNotice(`Expedição de ${num} ainda não passou (${shipErrorMessage(r.code ?? "")}). Vai tentar de novo sozinho.`);
    },
    [liberacao, setQueue, enqueueRetry, showNotice, aplicarGaiolaDoShip, marcarGaiolaCheia],
  );
  const retryBusyRef = useRef(false);
  /**
   * Uma rodada do reenvio automático: pega o próximo job elegível e tenta.
   * Chamada pelo loop de 15 s e, na hora, logo depois de fechar a gaiola (o
   * pedido que levou o 409 é o primeiro da fila destravada).
   */
  const reapertarProximo = useCallback((): Promise<"nenhum" | "ocupado" | "ok" | "falhou"> => {
      if (retryQueue.current.length === 0 || modoRef.current !== "oficial") return Promise.resolve("nenhum");
      if (retryBusyRef.current) return Promise.resolve("ocupado"); // não empilha requests se a rede está lenta
      retryBusyRef.current = true;
      // Quem precisa de motivo humano não é reapertado às cegas — exceto UMA
      // vez com `leituras` preenchidas, se ainda não tinha: pedido que caiu no
      // modal só porque o servidor não achou o EPC na réplica passa sozinho.
      const temLeituras = (j: ShipRetryJob) => (j.leituras?.length ?? 0) > 0;
      // Job com o modal de motivo (ou de PIN) aberto é da pessoa, não do loop.
      const emLiberacao = liberacaoRef.current?.orderId ?? liberacaoAwbRef.current?.orderId;
      const job = proximoJobDaFila(retryQueue.current, emLiberacao);
      if (!job) {
        retryBusyRef.current = false;
        return Promise.resolve("nenhum");
      }
      const rotulo = rotuloPedido(job.numero);
      // Sem leituras (nuvem iTAG fora na hora): tenta resolver de novo agora.
      const tentativa = temLeituras(job)
        ? Promise.resolve(job)
        : leiturasRef.current(job.lidas).then((leituras) => ({ ...job, leituras }));
      return tentativa
        .then((j) => expedirEmbalado(j).then((r) => [j, r] as const))
        .then(([j, r]): "ok" | "falhou" => {
          // Reconcilia por orderId: se o supervisor liberou pelo modal nesse
          // meio tempo, o job já saiu da fila e não pode voltar.
          if (!retryQueue.current.some((x) => x.orderId === job.orderId)) return "ok";
          const semEle = retryQueue.current.filter((x) => x.orderId !== job.orderId);
          if (r.ok) {
            setQueue(semEle);
            aplicarGaiolaDoShip(r.gaiola);
            showNotice(`Expedição de ${rotulo} foi confirmada.`);
          } else if (r.tipo === "gaiola_cheia") {
            // Trava este e, se ninguém está olhando o modal, mostra-o.
            setQueue([...semEle, { ...j, bloqueadoPorGaiola: true }]);
            marcarGaiolaCheia(r.gaiolaCheia ?? null);
            if (!gaiolaCheiaRef.current) setGaiolaCheia({ job: { ...j, bloqueadoPorGaiola: true }, detalhes: r.gaiolaCheia ?? null });
          } else if (r.tipo === "definitivo") {
            setQueue(semEle);
            showNotice(`Expedição de ${rotulo} recusada: ${recusaMsg(r)} Confira no Nexus.`, 15000);
          } else if (r.tipo === "conferencia") {
            // Só marca "já reapertei" se de fato foi com leituras; sem elas
            // (nuvem fora) fica elegível de novo quando ela voltar.
            setQueue([...semEle, { ...j, precisaMotivo: true, reapertadoComLeituras: j.reapertadoComLeituras || temLeituras(j) }]);
          } else if (r.tipo === "awb_coletado") {
            // Só devia acontecer se um job ainda não bloqueado (rede/aguardar)
            // voltar a bater nesse 409 num reenvio — a partir daqui a FLAG some
            // da seleção automática (`proximoJobDaFila`) e vira barra vermelha,
            // como o caso comum.
            setQueue([...semEle, { ...j, bloqueadoPorAwb: true, awbColetado: r.awbColetado }]);
          } else {
            setQueue([...semEle, j]);
          }
          return r.ok ? "ok" : "falhou";
        })
        .catch((): "falhou" => "falhou")
        .finally(() => {
          retryBusyRef.current = false;
        });
  }, [showNotice, setQueue, aplicarGaiolaDoShip, marcarGaiolaCheia]);
  /** Depois de fechar a gaiola: expede em sequência tudo que estava preso, sem esperar o loop de 15 s. */
  const drenarFila = useCallback(async () => {
    for (let i = 0; i < 100; i++) {
      const r = await reapertarProximo();
      if (r !== "ok") break;
      if (!retryQueue.current.some((j) => !j.bloqueadoPorAwb && !j.bloqueadoPorGaiola && !j.precisaMotivo)) break;
    }
  }, [reapertarProximo]);
  useEffect(() => {
    // Bloqueado por AWB ou por gaiola cheia não "reenvia sozinho" — não entra
    // na contagem do aviso de mount.
    const pendentes = retryQueue.current.filter((j) => !j.bloqueadoPorAwb && !j.bloqueadoPorGaiola).length;
    if (pendentes > 0) {
      showNotice(`${pendentes} expedição(ões) pendente(s) de sessão anterior — reenviando em segundo plano.`);
    }
    const id = setInterval(() => void reapertarProximo(), 15000);
    return () => clearInterval(id);
  }, [showNotice, reapertarProximo]);

  /** Contador da gaiola: ao montar e a cada 30 s. 404 = nexus anterior, widget some. */
  const carregarGaiola = useCallback(async () => {
    const seqNoInicio = seq409Ref.current;
    try {
      const st = await getGaiola();
      if (seq409Ref.current !== seqNoInicio) return; // resposta de antes do 409: estado velho
      setGaiola(st);
      setGaiolaDisponivel(true);
      // Alguém fechou a gaiola em outra mesa (ou o teto foi desligado): solta a fila.
      if (!st.travada && retryQueue.current.some((j) => j.bloqueadoPorGaiola)) {
        setQueue(destravarGaiola(retryQueue.current));
        setGaiolaCheia(null);
      }
    } catch (e) {
      if (isEndpointMissing(e)) {
        // Nexus sem a gaiola (rollback/rollout pela metade): o widget some e
        // nada pode ficar preso por ela — o ship volta ao fluxo normal.
        setGaiolaDisponivel(false);
        if (retryQueue.current.some((j) => j.bloqueadoPorGaiola)) {
          setQueue(destravarGaiola(retryQueue.current));
          setGaiolaCheia(null);
        }
      }
      // Outros erros (rede): mantém o último estado conhecido.
    }
  }, [setQueue]);
  useEffect(() => {
    void carregarGaiola();
    const id = setInterval(() => void carregarGaiola(), 30000);
    return () => clearInterval(id);
  }, [carregarGaiola]);

  /**
   * Fecha a gaiola aberta: congela o romaneio dela no servidor, abre a
   * impressão, destrava a fila presa por `gaiola_cheia` e reaperta o ship na
   * hora. `semConfirmar` quando a pessoa já confirmou no modal do 409.
   */
  const fecharGaiolaAgora = useCallback(
    async (opts?: { semConfirmar?: boolean }) => {
      if (fechandoGaiolaRef.current) return;
      const st = gaiolaRef.current;
      const d = gaiolaCheiaRef.current?.detalhes;
      const numero = st?.aberta?.numero ?? d?.gaiolaNumero ?? null;
      const contagem = st?.aberta?.contagem ?? d?.contagem ?? null;
      if (!opts?.semConfirmar) {
        const ok = await confirmar({
          titulo: `Fechar a gaiola${numero != null ? ` ${numero}` : ""}${contagem != null ? ` com ${contagem} pedidos` : ""}?`,
          mensagem: "O romaneio dela é impresso agora. A próxima gaiola abre sozinha no próximo pedido expedido.",
          confirmarLabel: "Fechar gaiola",
        });
        if (!ok) return;
        if (fechandoGaiolaRef.current) return; // o modal do 409 disparou enquanto o diálogo estava aberto
      }
      fechandoGaiolaRef.current = true;
      setFechandoGaiola(true);
      try {
        // O `fechar` NÃO leva id: fecha a que estiver aberta AGORA. Com 3 ou 4
        // mesas levando o mesmo 409, a segunda a apertar Enter fecharia a
        // gaiola NOVA (com 1 pedido). Reconfere antes: se a gaiola que a
        // pessoa viu já não é a aberta, alguém fechou — só destrava e segue.
        const agora = await getGaiola().catch(() => null);
        if (agora && (!agora.aberta || (numero != null && agora.aberta.numero !== numero) || (opts?.semConfirmar && !agora.travada))) {
          setGaiola(agora);
          setGaiolaCheia(null);
          setQueue(destravarGaiola(retryQueue.current));
          showNotice(
            numero != null && agora.aberta && agora.aberta.numero !== numero
              ? `A gaiola ${numero} já foi fechada em outra mesa. A aberta agora é a ${agora.aberta.numero}.`
              : `A gaiola${numero != null ? ` ${numero}` : ""} já foi fechada. Seguindo com a próxima.`,
            10000,
          );
          void drenarFila();
          return;
        }
        const { gaiola: fechada, romaneio: manifest } = await fecharGaiola();
        setGaiola((prev) => ({ aberta: null, limite: prev?.limite ?? 0, travada: false, ultimaFechada: fechada }));
        setGaiolaCheia(null);
        setQueue(destravarGaiola(retryQueue.current));
        setRomaneio({ manifest, gaiolaNumero: fechada.numero });
        showNotice(`Gaiola ${fechada.numero} fechada com ${fechada.contagem} pedidos. A próxima abre no próximo pedido.`, 10000);
        void drenarFila();
      } catch (e) {
        const code = expedicaoErrorCode(e);
        if (code === EXP_ERR.GAIOLA_VAZIA) {
          await avisar({ titulo: "Nada pra fechar", mensagem: "Não há gaiola aberta com pedidos. Ela nasce no próximo pedido expedido." });
          await carregarGaiola();
          return;
        }
        await avisar({ titulo: "Não deu pra fechar a gaiola", mensagem: e instanceof Error ? e.message : String(e) });
      } finally {
        fechandoGaiolaRef.current = false;
        setFechandoGaiola(false);
      }
    },
    [confirmar, avisar, setQueue, showNotice, drenarFila, carregarGaiola],
  );
  const reimprimirRomaneio = useCallback(async () => {
    const ultima = gaiolaRef.current?.ultimaFechada;
    if (!ultima?.romaneioId) {
      await avisar({ titulo: "Sem romaneio", mensagem: "Nenhuma gaiola foi fechada ainda." });
      return;
    }
    try {
      const manifest = await getManifest(ultima.romaneioId);
      setRomaneio({ manifest, gaiolaNumero: ultima.numero });
    } catch (e) {
      await avisar({ titulo: "Não deu pra buscar o romaneio", mensagem: e instanceof Error ? e.message : String(e) });
    }
  }, [avisar]);

  // ---- PRESENÇA: recebe o conjunto ATUAL na mesa a cada poll ----
  // Reflete a mesa o tempo todo (Leitura ao vivo sempre mostra o que está lá),
  // e tirar/pôr peça reflete na hora (via TTL). Congela durante processamento.
  const onPresenceRef = useRef<(cur: string[]) => void>(() => {});
  onPresenceRef.current = (cur: string[]) => {
    const now = Date.now();
    for (const raw of cur) {
      const e = raw.trim().toUpperCase();
      if (e) presentRef.current.set(e, now);
    }
    const k = flowRef.current.kind;
    // Durante impressão/embalagem/conclusão, congela o conjunto (não deixa a
    // presença do próximo pedido "vazar" pro ciclo atual).
    if (k === "printing" || k === "packing" || k === "done") return;

    // Poda por TTL (peça que não é relida "sai" da mesa) — TTL cresce com a lotação.
    const ttl = presenceTtl(presentRef.current.size);
    for (const [e, ts] of presentRef.current) {
      if (now - ts > ttl) presentRef.current.delete(e);
    }
    const present = Array.from(presentRef.current.keys());
    for (const e of ignorarCandidatosRef.current) if (!presentRef.current.has(e)) ignorarCandidatosRef.current.delete(e);
    const presentSig = present.slice().sort().join(",");
    if (presentSig === lastPresentSigRef.current) return; // nada mudou
    lastPresentSigRef.current = presentSig;

    // Leitura ao vivo = conjunto atual (com descrição do produto).
    setReadLog(present.map((e) => ({ epc: e, desc: descCacheRef.current.get(e) ?? "", ts: presentRef.current.get(e) ?? now })));
    setBufferSize(present.length);
    const missing = present.filter((e) => !descCacheRef.current.has(e));
    if (missing.length > 0) {
      void rfid
        .resolveEpcs(missing)
        .then((map) => {
          let any = false;
          for (const e of missing) {
            const look = map.get(e);
            const d = look ? [look.name, look.size, look.ean13].filter(Boolean).join(" · ") : "";
            if (d) {
              if (descCacheRef.current.size > 5000) descCacheRef.current.clear();
              descCacheRef.current.set(e, d);
              any = true;
            }
          }
          if (any) setReadLog((prev) => prev.map((x) => (x.desc ? x : { ...x, desc: descCacheRef.current.get(x.epc) ?? "" })));
        })
        .catch(() => {});
    }

    // Conjunto que alimenta a identificação (tira o que já foi despachado).
    const mesa = present.filter((e) => !processedRef.current.has(e));
    const sig = mesa.slice().sort().join(",");
    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig;
      mesaRef.current = new Set(mesa);
      cancelarAutoTroca();
      if (resolveTimer.current) clearTimeout(resolveTimer.current);
      resolveTimer.current = setTimeout(() => void doResolve(), RESOLVE_DEBOUNCE_MS);
    }
  };

  const startPresenceSession = rfid.startPresenceSession;
  useEffect(() => {
    const stop = startPresenceSession((cur) => onPresenceRef.current(cur));
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startPresenceSession]);

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    const e = scan.trim().toUpperCase();
    setScan("");
    if (!e) return;
    // Digitação manual: injeta como peça "presente" agora.
    onPresenceRef.current([e]);
  };

  // ---- Candidatos (peça lida fora de qualquer pedido): usar a peça num pedido ----
  /**
   * Cancelar: volta ao PRONTO. As peças que tinham candidato não reabrem a tela
   * enquanto estiverem na mesa (mas seguem valendo pra match real) e a mesa
   * atual é reavaliada, pra não perder peça trocada durante a tela.
   */
  const cancelarCandidatos = () => {
    cancelarAutoTroca();
    const f = flowRef.current;
    if (f.kind === "candidatos") for (const c of f.candidatos) ignorarCandidatosRef.current.add(c.epc.toUpperCase());
    setPinTroca(null);
    lastFailSigRef.current = "";
    lastSigRef.current = "";
    failTentativasRef.current = 0;
    if (f.kind === "candidatos" && f.faltante) {
      // Pedido já identificado: volta ao estado normal de "faltam peças".
      const { match, alheias } = f.faltante;
      const gen = ++resolveGenRef.current;
      setFlow({ kind: "reading" });
      flowRef.current = { kind: "reading" };
      void identifica(match, alheias, gen).catch(handleResolveError);
      return;
    }
    setFlow({ kind: "idle" });
    flowRef.current = { kind: "idle" };
    void doResolve();
  };

  /**
   * Troca a tag do pedido escolhido. Sucesso: com outra peça na mesa que tem o
   * MESMO pedido entre os candidatos, continua na tela pra ela ("2 de N"); senão
   * segue como um match único normal. Com `liberacao` (PIN) os erros de PIN
   * SOBEM pro `SupervisorModal` mostrar.
   */
  const usarPecaNoPedido = async (candidato: CandidatoTag, pedido: CandidatoPedido, liberacao?: LiberacaoSupervisor) => {
    const f = flowRef.current;
    if (f.kind !== "candidatos") {
      setPinTroca(null);
      return;
    }
    if (trocandoTagRef.current) return;
    cancelarAutoTroca();
    if (!liberacao && f.exigePin) {
      setPinTroca({ candidato, pedido });
      return;
    }
    setTrocandoTag(true);
    trocandoTagRef.current = true;
    try {
      const { match } = await trocarTagDoPedido(pedido.order.id, {
        epcLido: candidato.epc,
        epcAtual: pedido.epcAtual,
        ...(liberacao ? { liberacao: { supervisorId: liberacao.supervisorId, pin: liberacao.pin, motivo: liberacao.motivo } } : {}),
      });
      setPinTroca(null);
      if (!pedidoDoCanal(match.order, canalRef.current)) {
        beepError();
        setFlow(erroCanal(match.order, canalRef.current));
        return;
      }
      beepOk();
      lastFailSigRef.current = "";
      // Outras peças ainda na mesa que também são candidatas a ESTE pedido.
      const restantes = restantesAposTroca(
        f.candidatos.filter((c) => c.epc !== candidato.epc),
        pedido.order.id,
        mesaRef.current,
        match.order.rfidTags ?? [],
      );
      if (restantes.length > 0) {
        const prox: Flow = { kind: "candidatos", candidatos: restantes, exigePin: f.exigePin, posicao: f.posicao + 1, total: f.total, ...(f.faltante ? { faltante: f.faltante } : {}) };
        setFlow(prox);
        flowRef.current = prox;
        return;
      }
      // Mesa esvaziou enquanto a troca voava: nada a identificar.
      if (mesaRef.current.size === 0) {
        setFlow({ kind: "idle" });
        flowRef.current = { kind: "idle" };
        return;
      }
      if (f.faltante) {
        // Troca num pedido que já estava identificado: re-resolve a mesa inteira.
        lastSigRef.current = "";
        setFlow({ kind: "reading" });
        flowRef.current = { kind: "reading" };
        void doResolve();
        return;
      }
      const gen = ++resolveGenRef.current;
      setFlow({ kind: "reading" });
      flowRef.current = { kind: "reading" };
      await identifica(match, new Set<string>(), gen);
    } catch (e) {
      const ApiBody = e instanceof ApiError ? e.body : null;
      const erro = classificarErroTrocaTag(ApiBody);
      if (erro.tipo === "exige_pin" && !liberacao) {
        setPinTroca({ candidato, pedido });
        return;
      }
      if (erro.tipo === "recusada") {
        // O Nexus mudou por baixo: avisa e relê a mesa (refaz o epc-match).
        beepError();
        setPinTroca(null);
        showNotice(mensagemTrocaTag(erro.motivo), 9000);
        lastFailSigRef.current = "";
        failTentativasRef.current = 0;
        setFlow({ kind: "reading" });
        flowRef.current = { kind: "reading" };
        void doResolve();
        return;
      }
      if (liberacao) throw e; // PIN inválido etc.: o modal mostra e a pessoa tenta de novo.
      beepError();
      showNotice(e instanceof Error ? e.message : "Não foi possível usar esta peça neste pedido.", 9000);
    } finally {
      trocandoTagRef.current = false;
      setTrocandoTag(false);
    }
  };
  usarPecaRef.current = usarPecaNoPedido;

  const escolher = (m: EpcMatch) => {
    const f = flowRef.current;
    const alheias = f.kind === "choose" ? alheiasDe(f.matches, m) : new Set<string>();
    const cf = f.kind === "choose" ? candidatosParaFaltante(f.candidatos, m) : [];
    if (cf.length > 0) {
      setFlow({ kind: "candidatos", candidatos: cf, exigePin: f.kind === "choose" && f.exigePin === true, posicao: 1, total: cf.length, faltante: { match: m, alheias } });
      return;
    }
    setFlow({ kind: "reading" });
    const gen = ++resolveGenRef.current;
    void identifica(m, alheias, gen).catch(handleResolveError);
  };

  const confirmarOverride = (motivo: string) => {
    const f = flowRef.current;
    if (f.kind !== "identified") return;
    setOverrideOpen(false);
    void iniciarImpressao(f.order, confRef.current?.contadas ?? [], motivo);
  };

  const imprimirManual = () => {
    const f = flowRef.current;
    if (f.kind !== "identified") return;
    void iniciarImpressao(f.order, confRef.current?.contadas ?? []);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        reiniciar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reiniciar]);

  return (
    <div style={page}>
      <AmbientBackground variant="flat" />

      <header style={subHeader}>
        <div style={hLeft}>
          <BackButton onClick={onBack} />
          <OperatorChip />
          <CanalTabs canal={canal} onChange={trocarCanal} />
          {canal === "ecommerce" && (
            <ModoFilaTabs modo={modoFila} onChange={trocarModoFila} unicosIndisponivel={unicosIndisponivel} unicosSoOficial={unicosSoOficial} />
          )}
        </div>
        <h2 style={title}>Expedição</h2>
        <div style={hRight}>
          {gaiolaDisponivel && (
            <GaiolaWidget
              status={gaiola}
              fechando={fechandoGaiola}
              onFechar={() => void fecharGaiolaAgora()}
              onReimprimir={() => void reimprimirRomaneio()}
            />
          )}
          <button style={historicoBtn} onClick={() => setHistoryOpen(true)} title="O que a mesa expediu hoje — e reimpressão">
            🕐 Histórico
          </button>
          <AutoToggle on={autoPrint} onToggle={() => setAutoPrint((v) => !v)} />
          <ModoBadge modo={modo} />
          <MesaChip connected={rfid.connected} host={rfid.host} onReconnect={() => void rfid.reconnect()} />
        </div>
      </header>

      {modo === "teste" && (
        <div style={testeBanner}>
          MODO TESTE — o fluxo roda inteiro, mas <strong>nada é expedido no sistema</strong>. Pode refazer à vontade.
        </div>
      )}
      {simulacao && <div style={mockBanner}>SIMULAÇÃO — pedidos fictícios (sem servidor). Desligue em Configurações → Expedição pra usar dados reais.</div>}
      {!rfid.connected && (
        <div style={warnBanner}>
          {descricaoMesaDesconectada(rfid.host, rfid.lastError)}. A leitura volta sozinha ao reconectar.{" "}
          <button style={inlineBtn} onClick={() => void rfid.reconnect()}>tentar agora</button>
        </div>
      )}
      {engineWarn && <div style={warnBanner}>Impressão: {engineWarn}</div>}
      {bufferSize > BUFFER_WARN && (
        <div style={warnBanner}>Muitas tags na mesa ({bufferSize}). Se tiver peça de outro pedido, tire e aperte <strong>R</strong>.</div>
      )}
      {notice && <div style={noticeBanner}>ℹ {notice}</div>}
      {pendentesAwbColetado.length > 0 && !liberacaoAwb && (
        <div style={pendBarAwb}>
          {pendentesAwbColetado.length > 1 && (
            <span style={pendBarAwbTitulo}>
              ⛔ {pendentesAwbColetado.length} pedidos com AWB já coletado pela J&T — pacote duplicado. Chame o
              supervisor.
            </span>
          )}
          {pendentesAwbColetado.map((j) => (
            <div key={j.orderId} style={pendBarAwbRow}>
              <span>
                {pendentesAwbColetado.length === 1 ? "⛔ " : ""}
                {rotuloPedido(j.numero)} — {awbColetadoMsg(j.awbColetado)}
              </span>
              <button type="button" style={pendBtn} onClick={() => setLiberacaoAwb(j)}>
                Liberar com PIN
              </button>
            </div>
          ))}
        </div>
      )}
      {pendentesGaiola.length > 0 && !gaiolaCheia && (
        <div style={pendBar}>
          <span>
            ⛔{" "}
            {pendentesGaiola.length === 1
              ? `Pedido ${rotuloPedido(pendentesGaiola[0].numero)} embalado, esperando a gaiola fechar`
              : `${pendentesGaiola.length} pedidos embalados esperando a gaiola fechar`}
            {" "}— a gaiola está no teto. Eles são expedidos sozinhos assim que ela fechar.
          </span>
          <button type="button" style={pendBtn} onClick={() => void fecharGaiolaAgora()} disabled={fechandoGaiola}>
            Fechar gaiola
          </button>
        </div>
      )}
      {pendentesDeMotivo.length > 0 && !liberacao && (
        <div style={pendBar}>
          <span>
            ⚠{" "}
            {pendentesDeMotivo.length === 1
              ? `Pedido #${pendentesDeMotivo[0].numero ?? ""} foi embalado mas o servidor apontou peça faltando`
              : `${pendentesDeMotivo.length} pedidos embalados com peça faltando segundo o servidor`}
            {" "}— só expede com motivo (trava de supervisor ligada).
          </span>
          <button type="button" style={pendBtn} onClick={() => setLiberacao(pendentesDeMotivo[0])}>
            Informar motivo
          </button>
        </div>
      )}
      {pendentesAguardando.length > 0 && (
        <div style={pendBarSoft}>
          ⏳ {pendentesAguardando.length === 1
            ? `Envio do pedido #${pendentesAguardando[0].numero ?? ""} pendente`
            : `${pendentesAguardando.length} envios pendentes`}
          {" "}— reenviando sozinho a cada 15 s (rede ou rastreio). O pacote pode seguir.
        </div>
      )}
      {liberacao && (
        <OverrideModal
          faltam={0}
          intro={`O pedido #${liberacao.numero ?? ""} já foi embalado, mas o servidor apontou peça faltando e a trava de supervisor está ligada. Informe o motivo pra expedir:`}
          onCancel={() => setLiberacao(null)}
          onConfirm={(motivo) => void confirmarLiberacao(motivo)}
        />
      )}
      {liberacaoAwb && (
        <SupervisorModal
          faltantes={[]}
          contexto={{
            titulo: `AWB já coletado pela J&T — pedido ${rotuloPedido(liberacaoAwb.numero)}`,
            descricao: `${awbColetadoMsg(liberacaoAwb.awbColetado)} Confirme com o supervisor antes de liberar — o pacote pode ser duplicado de verdade.`,
            motivosRapidos: [
              "Pacote original extraviado, confirmado com o cliente",
              "Pacote original devolvido/cancelado",
              "Coleta anterior registrada por engano",
            ],
            botao: "Liberar com PIN",
          }}
          onCancel={() => setLiberacaoAwb(null)}
          onConfirm={confirmarLiberacaoAwb}
        />
      )}

      {pinTroca && (
        <SupervisorModal
          faltantes={[]}
          contexto={{
            titulo: `Usar peça no pedido ${rotuloPedido(pinTroca.pedido.order.numero)}`,
            descricao: "A peça lida não era deste pedido. Confirme com o supervisor antes de trocar a tag do pedido.",
            motivosRapidos: ["Peça vizinha lida no lugar da certa", "Etiqueta da peça trocada na separação"],
            botao: "Trocar com PIN",
          }}
          onCancel={() => setPinTroca(null)}
          onConfirm={(lib) => usarPecaNoPedido(pinTroca.candidato, pinTroca.pedido, lib)}
        />
      )}

      <StepIndicator flow={flow} />

      <div style={layoutRow}>
        {unicosAtivo && grupoUnicos ? (
          <aside style={unicosLateral}>
            <UnicosFila
              grupo={grupoUnicos}
              versao={versaoUnicos}
              selecionadoId={pedidoSelecionadoUnicos}
              ocultarIds={session.map((s) => s.order.id)}
              periodo={periodoEfetivoUnicos}
              onSelecionar={(id) => {
                pedidoSelecionadoRef.current = id;
                setPedidoSelecionadoUnicos(id);
              }}
              onVoltar={voltarParaTamanhos}
              onTrocar={trocarEstampa}
              trocarDesabilitado={flow.kind === "printing" || flow.kind === "packing" || flow.kind === "done"}
              mesaLivre={!(flow.kind === "printing" || flow.kind === "packing" || flow.kind === "done")}
              onEsgotou={() => {
                if (mesaOcupada()) return;
                setEstampaInicialUnicos(chaveEstampa(grupoUnicos.estampa, grupoUnicos.cor));
                escolherGrupo(null);
              }}
            />
          </aside>
        ) : (
          !unicosAtivo && <LiveReadPanel readLog={readLog} conf={conf} connected={rfid.connected} />
        )}

        <main style={stage}>
          {unicosAtivo && !grupoUnicos ? (
            <UnicosGrupos onEscolher={escolherGrupo} onIndisponivel={unicosSemApi} estampaInicial={estampaInicialUnicos} periodo={periodoUnicos} onPeriodo={setPeriodoUnicos} suportado={periodoSuportado} onSuporte={setPeriodoSuportado} />
          ) : (
          <StageCenter
            flow={flow}
            conf={conf}
            packingProgress={packingProgress}
            autoPrint={autoPrint}
            onChoose={escolher}
            trocandoTag={trocandoTag}
            onUsarPeca={(c, p) => void usarPecaNoPedido(c, p)}
            onCancelarCandidatos={cancelarCandidatos}
            onForce={() => setOverrideOpen(true)}
            onPrint={imprimirManual}
            onSeal={() => void concluirCiclo()}
            onRestart={reiniciar}
            reprintingId={reprintingId}
            onReprint={(o) => void reprint(o, "ja_expedido")}
            canalMesa={canal}
            unicosGrupo={unicosAtivo ? grupoUnicos : null}
            itensGrandes={unicosAtivo}
            orderBumpNome={modoFila === "unicos" && flow.kind !== "idle" && flow.kind !== "reading" && flow.kind !== "choose" && flow.kind !== "candidatos" && flow.kind !== "error" && bumpDoPedido?.orderId === flow.order.id ? bumpDoPedido.nome : null}
            onTrocarFila={unicosAtivo ? trocarEstampa : () => escolherGrupo(null)}
          />
          )}
        </main>

        {unicosAtivo ? (
          <aside style={histPanel}>
            <LiveReadPanel embutido readLog={readLog} conf={conf} connected={rfid.connected} />
            <HistorySidebar embutido session={session} reprintingId={reprintingId} onReprint={(o) => void reprint(o, "historico")} />
          </aside>
        ) : (
          <HistorySidebar session={session} reprintingId={reprintingId} onReprint={(o) => void reprint(o, "historico")} />
        )}
      </div>

      <footer style={footer}>
        <form onSubmit={handleSubmit} style={scanForm}>
          <span style={scanIconBox}><ScanIcon /></span>
          <input
            ref={inputRef}
            autoFocus
            value={scan}
            onChange={(e) => setScan(e.target.value)}
            placeholder="Aguardando bipada — ou digite o EPC e tecle Enter"
            style={scanInput}
            className="berzerk-scan-input"
          />
          <button type="button" onClick={reiniciar} style={restartBtn} title="Nova leitura (R)">↺ Nova leitura</button>
        </form>
      </footer>

      {overrideOpen && flow.kind === "identified" && (
        <OverrideModal
          faltam={Math.max(conf ? conf.total - conf.lidas : 0, conf?.faltantes.length ?? 0)}
          onCancel={() => {
            setOverrideOpen(false);
            overrideOpenRef.current = false;
            // Reprocessa o que mudou na mesa enquanto o modal segurava a leitura.
            if (resolveTimer.current) clearTimeout(resolveTimer.current);
            resolveTimer.current = setTimeout(() => void doResolve(), RESOLVE_DEBOUNCE_MS);
          }}
          onConfirm={confirmarOverride}
        />
      )}

      {historyOpen && <ExpedicaoHistoryModal onClose={() => setHistoryOpen(false)} />}
      {gaiolaCheia && (
        <GaiolaCheiaModal
          detalhes={gaiolaCheia.detalhes}
          numeroPedido={rotuloPedido(gaiolaCheia.job.numero)}
          fechando={fechandoGaiola}
          onFechar={() => void fecharGaiolaAgora({ semConfirmar: true })}
          onCancel={() => setGaiolaCheia(null)}
        />
      )}
      {romaneio && (
        <RomaneioModal manifest={romaneio.manifest} gaiolaNumero={romaneio.gaiolaNumero} onClose={() => setRomaneio(null)} />
      )}
      {dialogo}
    </div>
  );
}

// ============================================================
// Centro — estado do pedido (painel verde + grade de peças)
// ============================================================
function StageCenter({
  flow,
  conf,
  packingProgress,
  autoPrint,
  onChoose,
  trocandoTag,
  onUsarPeca,
  onCancelarCandidatos,
  onForce,
  onPrint,
  onSeal,
  onRestart,
  reprintingId,
  onReprint,
  canalMesa,
  unicosGrupo,
  orderBumpNome,
  onTrocarFila,
  itensGrandes,
}: {
  flow: Flow;
  conf: Conferencia | null;
  packingProgress: number;
  autoPrint: boolean;
  canalMesa: CanalExpedicao;
  /** Modo Únicos com fila escolhida (muda o texto do PRONTO). */
  unicosGrupo: GrupoEscolhido | null;
  /** Modo Únicos: nome do item de order bump lido junto com a peça (null = pedido sem bump). */
  orderBumpNome: string | null;
  onTrocarFila: () => void;
  /** Modo Únicos: pedido em cards grandes. */
  itensGrandes?: boolean;
  onChoose: (m: EpcMatch) => void;
  trocandoTag: boolean;
  onUsarPeca: (c: CandidatoTag, p: CandidatoPedido) => void;
  onCancelarCandidatos: () => void;
  onForce: () => void;
  onPrint: () => void;
  onSeal: () => void;
  onRestart: () => void;
  reprintingId: string | null;
  onReprint: (o: { id: string; numero: string | null; canal?: CanalExpedicao }) => void;
}) {
  if (flow.kind === "idle") {
    return (
      <div style={centerBlock}>
        <div style={{ ...heroDot, background: "var(--success-dot)" }} />
        <h1 style={heroDisplay}>PRONTO</h1>
        <p style={heroHint}>
          {unicosGrupo ? "Bipe a próxima peça desta fila na mesa" : `Coloque o próximo pedido ${rotuloCanal(canalMesa)} na mesa`}
        </p>
      </div>
    );
  }
  if (flow.kind === "reading") {
    return (
      <div style={centerBlock}>
        <div style={{ ...heroDot, background: "var(--info-text)", animation: "berzerk-pulse-dot 1.2s ease-in-out infinite" }} />
        <h1 style={{ ...heroDisplay, fontSize: 72, color: "var(--info-text)" }}>LENDO</h1>
        <p style={heroHint}>Identificando o pedido pelas peças…</p>
      </div>
    );
  }
  if (flow.kind === "candidatos") {
    const c = flow.candidatos[0];
    return (
      <CandidatosTag
        candidato={c}
        posicao={flow.posicao}
        total={flow.total}
        modo={flow.faltante ? "faltante" : "sem_pedido"}
        ocupado={trocandoTag}
        onEscolher={(p) => onUsarPeca(c, p)}
        onCancelar={onCancelarCandidatos}
      />
    );
  }
  if (flow.kind === "choose") {
    return (
      <div style={centerBlock}>
        <h1 style={{ ...heroDisplay, fontSize: 44, color: "var(--warning-text)" }}>QUAL PEDIDO?</h1>
        <p style={heroHint}>As tags bateram com mais de um pedido — escolha:</p>
        <div style={chooseRow}>
          {flow.matches.map((m) => (
            <button key={m.order.id} onClick={() => onChoose(m)} style={chooseCard}>
              <code style={{ fontSize: 18, fontWeight: 700 }}>#{m.order.numero ?? m.order.id.slice(0, 8)}</code>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{m.order.clienteNome ?? ""}</span>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{m.tagsMatched}/{m.tagsTotal} tags</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (flow.kind === "error") {
    // "Já foi expedido" deixou de ser beco sem saída: se a impressora travou e
    // o papel não saiu, o embalador reimprime daqui mesmo — sem mandar o
    // pedido de volta pra separação, e sem mudar status nenhum.
    const ja = flow.jaExpedido;
    const doc = ja ? documentoDoPedido(ja) : null;
    // Estado terminal "sem etiqueta": número do pedido em destaque pra
    // operadora separar o pacote e avisar o supervisor sem precisar reler.
    const semEtiqueta = flow.code === "sem_etiqueta";
    return (
      <div style={{ ...centerBlock, padding: "0 24px" }}>
        <div style={flow.aguardando ? heroDot : { ...heroDot, background: "var(--danger-text)" }} />
        <h1 style={{ ...heroDisplay, fontSize: 56, color: flow.aguardando ? "var(--text)" : "var(--danger-text)" }}>
          {semEtiqueta ? "SEM ETIQUETA" : flow.aguardando ? (flow.code === UNICOS_ERR.SO_ORDER_BUMP_LIDO ? "FALTA A PEÇA" : "FALTA O BUMP") : "OPA"}
        </h1>
        {semEtiqueta && flow.order && (
          <div style={{ ...heroDisplay, fontSize: 72, lineHeight: 1.1 }}>#{flow.order.numero ?? "?"}</div>
        )}
        {flow.progresso && (
          <div style={{ ...heroDisplay, fontSize: 56, lineHeight: 1.05 }}>{flow.progresso} peças lidas</div>
        )}
        {flow.orderBump && (
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            {miniaturaLeve(flow.orderBump.imagemUrl) && (
              <img src={miniaturaLeve(flow.orderBump.imagemUrl) ?? undefined} alt="" style={{ width: 96, height: 96, borderRadius: 10, objectFit: "cover" }} />
            )}
            <span style={{ fontSize: 20, fontWeight: 800 }}>{rotuloBumpDoErro(flow.code, flow.orderBump)}</span>
          </div>
        )}
        <p style={{ ...heroHint, fontSize: 16, maxWidth: 560, color: "var(--text)" }}>{flow.message}</p>
        <div style={erroAcoesRow}>
          {ja && doc && (
            <button
              style={reimprimirGrandeBtn}
              disabled={reprintingId === ja.orderId}
              onClick={() =>
                onReprint({ id: ja.orderId, numero: ja.numero, canal: ja.canal })
              }
            >
              {reprintingId === ja.orderId
                ? "Reimprimindo…"
                : ja?.canal === "mercado_livre" ? "↻ Reimprimir documento" : `↻ Reimprimir ${doc === "etiqueta" ? "etiqueta" : "DANFE"}`}
            </button>
          )}
          {flow.trocarFila && !flow.aguardando && <button style={redBtn} onClick={onTrocarFila}>Trocar estampa</button>}
          <button style={flow.trocarFila && !flow.aguardando ? ghostBtn : redBtn} onClick={onRestart}>Nova leitura</button>
        </div>
      </div>
    );
  }

  // identified / printing / packing / done — painel verde + grade
  // (idle/reading/choose/error já retornaram acima, então flow tem `order`).
  const order = flow.order;
  // Progresso = PEÇAS (grade do pedido), não tags gravadas: pedido separado no
  // legado tem menos `rfid_tags` do que peças. Ver `conferenciaExpedicao.ts`.
  const total = conf?.total ?? order.items.reduce((a, it) => a + it.quantidade, 0);
  const lidasN = flow.kind === "identified" ? (conf?.lidas ?? 0) : total;
  const completo = flow.kind === "identified" ? (conf?.completo ?? false) : true;
  const faltam = Math.max(total - lidasN, conf?.faltantes.length ?? 0);
  const doneTeste = flow.kind === "done" && flow.modo === "teste";

  return (
    <div style={orderWrap}>
      <OrderPanel
        order={order}
        lidasN={lidasN}
        total={total}
        tone={flow.kind === "done" ? (doneTeste ? "warning" : "success") : completo ? "success" : "warning"}
        headline={
          flow.kind === "done"
            ? doneTeste ? "✓ CONFERIDO (teste)" : "✓ ENVIADO"
            : flow.kind === "printing"
              ? "IMPRIMINDO"
              : completo ? "PEDIDO IDENTIFICADO" : "FALTAM PEÇAS"
        }
      />

      {orderBumpNome && (
        <div style={bumpLinha}>
          <strong>Order bump:</strong> {orderBumpNome}
        </div>
      )}

      {flow.kind === "identified" && conf?.trocaEquivalente && (
        <div style={trocaAviso}>
          <strong>Peça trocada na embalagem.</strong> As {total} peças da grade conferem, mas{" "}
          {conf.faltantes.length === 1 ? "a tag" : `${conf.faltantes.length} tags`} que a separação bipou{" "}
          {conf.faltantes.length === 1 ? "não está" : "não estão"} na mesa (
          <code style={trocaEpc}>{conf.faltantes.map((t) => `…${t.slice(-6)}`).join(", ")}</code>
          ). Vai com o que está na mesa; fica registrado.
        </div>
      )}

      <div style={itemsScroll} className="thin-scroll">
        <ItemsGrid items={order.items} progress={conf?.porItem ?? new Map()} grande={itensGrandes} />
      </div>

      {flow.kind === "identified" && (
        <div style={actionsRow}>
          <button style={ghostBtn} onClick={onRestart}>Cancelar (R)</button>
          {!completo && <button style={forceBtn} onClick={onForce}>Forçar impressão (faltam {faltam} peça{faltam === 1 ? "" : "s"})</button>}
          {completo && !autoPrint && <button style={redBtn} onClick={onPrint}>Imprimir e embalar</button>}
          {completo && autoPrint && <span style={autoHint}>Automação ligada — imprimindo…</span>}
        </div>
      )}

      {flow.kind === "packing" && (
        <div style={packingBarWrap}>
          <div style={packingBar}><div style={{ ...packingFill, width: `${packingProgress * 100}%` }} /></div>
          <div style={actionsRow}>
            <button style={ghostBtn} onClick={onRestart}>Cancelar</button>
            <button style={redBtn} onClick={onSeal}>Próximo pedido</button>
          </div>
        </div>
      )}
    </div>
  );
}

const bumpLinha: CSSProperties = { padding: "4px 12px", borderRadius: 8, background: "var(--bg-input)", border: "1px solid var(--border)", fontSize: 13, color: "var(--text-secondary)" };

function OrderPanel({
  order,
  lidasN,
  total,
  tone,
  headline,
}: {
  order: ExpedicaoOrder;
  lidasN: number;
  total: number;
  tone: "success" | "warning";
  headline: string;
}) {
  const accent = tone === "success" ? "var(--success-text)" : "var(--warning-text)";
  const bg = tone === "success" ? "var(--success-bg)" : "var(--warning-bg)";
  const border = tone === "success" ? "var(--success-border)" : "var(--warning-border)";
  return (
    <div style={{ ...orderPanel, background: bg, borderColor: border }}>
      <div style={orderPanelTop}>
        <span style={{ ...orderKicker, color: accent }}>― {headline} ―</span>
        <span style={orderAccount}>{order.tinyAccount}</span>
      </div>
      {order.canal === "mercado_livre" && (
        <>
          <div style={seloMercadoLivre}>MERCADO LIVRE</div>
          <div style={etiquetaMlLinha}>Imprime a etiqueta do Mercado Envios (buscada no Tiny) · se o Tiny não devolver, sai a DANFE</div>
        </>
      )}
      <div style={orderPanelMain}>
        <div style={orderCol}>
          <span style={orderLabel}>Pedido</span>
          <code style={{ ...orderNumero, color: accent }}>#{order.numero ?? order.tinyOrderId ?? order.id.slice(0, 8)}</code>
        </div>
        <div style={orderMeta}>
          {order.clienteNome && <Meta label="Cliente" value={order.clienteNome} />}
          {nomeSeparador(order) && <Meta label="Separado por" value={nomeSeparador(order)!} />}
          {order.trackingNumber && <Meta label="Rastreio" value={order.trackingNumber} mono />}
        </div>
        <div style={orderProgress}>
          <div style={tagsBar}>
            <div style={{ ...tagsFill, width: `${total ? (lidasN / total) * 100 : 0}%`, background: accent }} />
          </div>
          <span style={{ ...tagsLabel, color: accent }}>{lidasN}/{total} peças</span>
        </div>
      </div>
    </div>
  );
}

// Selo grande: a etiqueta do Mercado Livre é outra e vai pra outro lugar.
const etiquetaMlLinha: CSSProperties = { fontSize: 15, fontWeight: 700, color: "var(--text)" };

const seloMercadoLivre: CSSProperties = {
  alignSelf: "flex-start",
  padding: "8px 18px",
  fontSize: 24,
  fontWeight: 800,
  letterSpacing: 2,
  color: "var(--info-text)",
  background: "var(--info-bg)",
  border: "2px solid var(--info-text)",
  borderRadius: 8,
};

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={metaCol}>
      <span style={metaLabel}>{label}</span>
      <span style={{ ...metaValue, fontFamily: mono ? "var(--font-mono)" : "inherit" }}>{value}</span>
    </div>
  );
}

// ============================================================
// "Separado por": o nexus manda o nome em `separatedByNome`; `separatedBy`
// hoje é o id do ator (UUID) — não mostra id cru pra operadora.
function nomeSeparador(order: ExpedicaoOrder): string | null {
  const nome = order.separatedByNome?.trim();
  if (nome) return nome;
  const raw = order.separatedBy?.trim();
  if (!raw) return null;
  return UUID_RE.test(raw) ? null : raw;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Grade de peças (imagem + selinho verde) — o coração da UX
// ============================================================
function ItemsGrid({ items, progress, grande }: { items: OrderItem[]; progress: Map<string, number>; grande?: boolean }) {
  if (items.length === 0) return <div style={heroHint}>Pedido sem itens cadastrados.</div>;
  return (
    <div style={grande ? itemsGridGrande : itemsGrid}>
      {items.map((it) => (
        <ItemCard key={it.id} item={it} count={progress.get(it.id) ?? 0} />
      ))}
    </div>
  );
}

function ItemCard({ item, count }: { item: OrderItem; count: number }) {
  const ok = count >= item.quantidade;
  // Só foto que o CDN entrega pequena; foto do Tiny full-res derrubava o webview.
  const foto = imagemLeve(item.imagemUrl, LARGURA_PICKING);
  return (
    <div style={{ ...itemCard, ...(ok ? itemCardDone : null) }}>
      <div style={itemImgWrap}>
        {foto ? (
          <img
            src={foto}
            alt=""
            style={itemImg}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div style={itemImgEmpty}><IconShirt style={{ width: 30, height: 30 }} /></div>
        )}
        {item.quantidade > 1 && <span style={qtyBadge}>x{item.quantidade}</span>}
        <span style={{ ...checkRing, ...(ok ? checkRingOn : null) }}>{ok ? "✓" : ""}</span>
        <SeloVariante nome={item.nome} tamanho="medio" style={{ position: "absolute", left: 6, bottom: 6 }} />
      </div>
      <div style={itemBody}>
        <div style={itemNameRow}>
          <SeloVariante nome={item.nome} tamanho="grande" />
          <span style={itemName}>{item.nome ?? item.sku ?? item.ean ?? "Item"}</span>
        </div>
        <div style={itemFooter}>
          <span style={itemEan}>{item.ean ?? item.sku ?? "—"}</span>
          <span style={{ ...itemCount, color: ok ? "var(--success-text)" : "var(--text)" }}>
            {Math.min(count, item.quantidade)}/{item.quantidade}
          </span>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Leitura ao vivo (esquerda) — transparência do sistema
// ============================================================
function LiveReadPanel({ readLog, conf, connected, embutido }: { readLog: ReadEntry[]; conf: Conferencia | null; connected: boolean; embutido?: boolean }) {
  // ✓ = peça que a conferência contou pra ESTE pedido (tag da separação ou peça
  // real cobrindo um slot "Surpresa"); ! = peça que não é deste pedido.
  const contadas = conf ? new Set(conf.contadas) : null;
  return (
    <aside style={embutido ? painelMetade : livePanel}>
      <div style={liveHeader}>
        <span style={{ ...liveDot, background: connected ? "var(--success-dot)" : "var(--danger-text)", animation: connected ? "berzerk-pulse-dot 1.4s ease-in-out infinite" : "none" }} />
        <span style={liveTitle}>Leitura ao vivo</span>
        {readLog.length > 0 && <span style={liveCount}>{readLog.length}</span>}
      </div>
      <div style={liveList} className="thin-scroll">
        {readLog.length === 0 ? (
          <span style={liveEmpty}>Aproxime as peças — cada tag lida aparece aqui.</span>
        ) : (
          readLog.map((e) => {
            const status = contadas ? (contadas.has(e.epc) ? "ok" : "fora") : "lendo";
            return (
              <div key={`${e.epc}-${e.ts}`} style={liveRow}>
                <span style={{ ...liveRowIcon, color: status === "ok" ? "var(--success-text)" : status === "fora" ? "var(--warning-text)" : "var(--text-muted)" }}>
                  {status === "ok" ? "✓" : status === "fora" ? "!" : "•"}
                </span>
                <div style={liveRowBody}>
                  <span style={liveRowDesc}>{e.desc || "resolvendo…"}</span>
                  <code style={liveRowEpc}>{e.epc}</code>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

// ============================================================
// Histórico (direita) — miniaturas + Reimprimir
// ============================================================
function HistorySidebar({ session, reprintingId, onReprint, embutido }: { session: SessionEntry[]; reprintingId: string | null; onReprint: (o: ExpedicaoOrder) => void; embutido?: boolean }) {
  return (
    <aside style={embutido ? { ...painelMetade, borderTop: "1px solid var(--border)" } : histPanel}>
      <div style={histHeader}>
        <span style={histTitle}>Histórico</span>
        <span style={histSub}>sessão</span>
      </div>
      <div style={histList} className="thin-scroll">
        {session.length === 0 ? (
          <span style={liveEmpty}>Os pedidos despachados nesta sessão aparecem aqui.</span>
        ) : (
          session.map((s, i) => (
            <div key={`${s.order.id}-${i}`} style={histCard}>
              <div style={histCardTop}>
                <code style={histNumero}>#{s.order.numero ?? s.order.id.slice(0, 8)}</code>
                <span style={{ ...histDot, background: s.modo === "teste" ? "var(--warning-text)" : "var(--success-dot)" }} title={s.modo === "teste" ? "teste" : "expedido"} />
              </div>
              {s.order.clienteNome && <span style={histCliente}>{s.order.clienteNome}</span>}
              <HistItens items={s.order.items} />
              <button style={reprintBtn} disabled={reprintingId === s.order.id} onClick={() => onReprint(s.order)}>
                {reprintingId === s.order.id ? "Reimprimindo…" : "↻ Reimprimir"}
              </button>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

/** Quantas miniaturas cabem na linha do card antes do "+N" (regra do legado). */
const HIST_THUMBS_VISIVEIS = 3;

/**
 * Peças do pedido no card do histórico: até 3 miniaturas e um "+N" que abre o
 * resto (o legado tinha esse botão e a mesa usa pra conferir o que foi no
 * pacote). Aberto, lista TODAS as peças, com nome/tamanho e quantidade, inclusive
 * as sem foto — que no modo compacto não aparecem.
 */
function HistItens({ items }: { items: OrderItem[] }) {
  const [aberto, setAberto] = useState(false);
  const count = items.reduce((a, it) => a + it.quantidade, 0);
  // Foto do Tiny full-res não conta: não é renderizada (ver `imagemLeve`).
  const comFoto = items.filter((it) => !!miniaturaLeve(it.imagemUrl));
  const ocultos = items.length - Math.min(comFoto.length, HIST_THUMBS_VISIVEIS);

  if (aberto) {
    return (
      <div style={histItensLista}>
        {items.map((it) => (
          <div key={it.id} style={histItemRow}>
            {miniaturaLeve(it.imagemUrl) ? (
              <img src={miniaturaLeve(it.imagemUrl) ?? undefined} alt="" style={histThumb} loading="lazy" decoding="async" />
            ) : (
              <span style={{ ...histThumb, ...histThumbPlaceholder }}>—</span>
            )}
            <span style={histItemNome}>
              {it.nome ?? it.sku ?? it.ean ?? "Peça"}
              {it.tamanho ? ` · ${it.tamanho}` : ""}
            </span>
            {it.quantidade > 1 && <code style={histItemQtd}>×{it.quantidade}</code>}
          </div>
        ))}
        <button type="button" style={histMaisBtn} onClick={() => setAberto(false)}>
          − Recolher
        </button>
      </div>
    );
  }

  // A linha inteira abre a lista com nomes — a mesa pediu isso pra TODO pedido,
  // não só pros que têm "+N" (antes, pedido de 1–3 peças não tinha como abrir).
  return (
    <div
      role="button"
      tabIndex={0}
      style={histThumbsClicavel}
      title={`Ver ${items.length === 1 ? "a peça" : `as ${items.length} peças`} com nome`}
      onClick={() => setAberto(true)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setAberto(true); } }}
    >
      {comFoto.slice(0, HIST_THUMBS_VISIVEIS).map((it) => (
        <img key={it.id} src={miniaturaLeve(it.imagemUrl) ?? undefined} alt="" style={histThumb} loading="lazy" decoding="async" />
      ))}
      {ocultos > 0 && <span style={histMaisTile}>+{ocultos}</span>}
      {comFoto.length === 0 && ocultos === 0 && (
        <span style={histThumbEmpty}>{count} {count === 1 ? "item" : "itens"}</span>
      )}
    </div>
  );
}

// ============================================================
// Header widgets
// ============================================================
function AutoToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      style={{ ...autoToggle, background: on ? "var(--info-bg)" : "var(--bg-card)", borderColor: on ? "var(--info-border)" : "var(--border)", color: on ? "var(--info-text)" : "var(--text-muted)" }}
      title="Bipar e imprimir automaticamente quando o pedido completa"
    >
      <span style={{ ...autoSwitch, background: on ? "var(--info-text)" : "var(--text-faint)", justifyContent: on ? "flex-end" : "flex-start" }}>
        <span style={autoKnob} />
      </span>
      Auto
    </button>
  );
}

/** Pedido do outro canal na mesa: não identifica, não imprime, não embala. */
function erroCanal(order: ExpedicaoOrder, canalMesa: CanalExpedicao): Flow {
  const doPedido = rotuloCanal(order.canal);
  return {
    kind: "error",
    code: "canal_errado",
    message: `O pedido #${order.numero ?? ""} é ${doPedido}, e a mesa está no canal ${rotuloCanal(canalMesa)}. Troque pra aba ${doPedido} no topo da tela ou leve o pacote pra mesa certa.`,
    order,
  };
}

function CanalTabs({ canal, onChange }: { canal: CanalExpedicao; onChange: (c: CanalExpedicao) => void }) {
  return (
    <div style={canalTabs} role="tablist" aria-label="Canal da mesa">
      {CANAIS_EXPEDICAO.map((c) => (
        <button
          key={c.id}
          type="button"
          role="tab"
          aria-selected={canal === c.id}
          style={canal === c.id ? canalTabOn : canalTab}
          onClick={() => onChange(c.id)}
          title={c.id === "mercado_livre" ? "Pedidos do Mercado Livre: sai a DANFE, etiqueta no Tiny / Mercado Livre" : "Pedidos do e-commerce: sai a etiqueta J&T"}
        >
          {c.rotulo}
        </button>
      ))}
    </div>
  );
}

function ModoBadge({ modo }: { modo: ExpedicaoMode }) {
  const oficial = modo === "oficial";
  return (
    <span
      style={{ ...modoBadge, cursor: "default", background: oficial ? "var(--danger-bg, #fee2e2)" : "var(--warning-bg)", borderColor: oficial ? "var(--danger-border, #fca5a5)" : "var(--warning-border)", color: oficial ? "var(--danger-text, #b91c1c)" : "var(--warning-text)" }}
      title="Modo definido em Configurações → Expedição"
    >
      <span style={{ ...modoDot, background: oficial ? "var(--danger-text, #b91c1c)" : "var(--warning-text)" }} />
      {oficial ? "OFICIAL" : "TESTE"}
    </span>
  );
}

function MesaChip({ connected, host, onReconnect }: { connected: boolean; host: string; onReconnect: () => void }) {
  return (
    <button style={mesaChip} onClick={onReconnect} title={host}>
      <span style={{ ...mesaDot, background: connected ? "var(--success-dot)" : "var(--danger-text)" }} />
      <span style={mesaText}>{connected ? "Mesa conectada" : "Mesa offline"}</span>
    </button>
  );
}

function StepIndicator({ flow }: { flow: Flow }) {
  const steps: Array<{ id: Step; label: string }> = [
    { id: "ler", label: "Ler" },
    { id: "imprimir", label: "Imprimir" },
    { id: "embalar", label: "Embalar" },
    { id: "fechar", label: "Fechar" },
  ];
  return (
    <div style={stepperWrap}>
      {steps.map((step, i) => {
        const status = statusOfStep(flow, step.id);
        return (
          <div key={step.id} style={stepCell}>
            <div style={stepRow}>
              <span style={{ ...stepDot, ...(status === "active" ? stepDotActive : {}), ...(status === "done" ? stepDotDone : {}) }}>
                {status === "done" ? "✓" : String(i + 1)}
              </span>
              <span style={{ ...stepLabel, color: status === "pending" ? "var(--text-faint)" : "var(--text)", fontWeight: status === "active" ? 700 : 500 }}>{step.label}</span>
            </div>
            {i < steps.length - 1 && <span style={{ ...stepBar, background: status === "done" ? "var(--text)" : "var(--border)" }} />}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Motivos prontos pra forçar a impressão. A mesa não tem tempo (nem gente
 * confortável) pra digitar: escolhe com um clique ou com a tecla do número.
 * "Outro" abre o texto livre. O texto vai como está pro `override.motivo` do
 * nexus (mín. 3 caracteres lá).
 */
const MOTIVOS_OVERRIDE = [
  "Supervisor liberou",
  "Peça sem tag",
  "Tag não lê",
  "Conferido na mão",
  "Peça em falta, cliente avisado",
] as const;
const MOTIVO_MIN = 3;

function OverrideModal({
  faltam,
  intro,
  onCancel,
  onConfirm,
}: {
  faltam: number;
  intro?: string;
  onCancel: () => void;
  onConfirm: (motivo: string) => void;
}) {
  const [escolhido, setEscolhido] = useState<number | null>(null);
  const [outro, setOutro] = useState(false);
  const [texto, setTexto] = useState("");
  const motivo = outro ? texto.trim() : escolhido !== null ? MOTIVOS_OVERRIDE[escolhido] : "";
  const pronto = motivo.length >= MOTIVO_MIN;
  const confirmar = () => pronto && onConfirm(motivo);
  // Tira o foco do campo de bipagem: senão o número digitado cai lá dentro e o
  // Enter dispara o form da bipada junto com a confirmação.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    cardRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCancel();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT") return; // campo de bipagem com foco: não interpreta
      const noTexto = tag === "TEXTAREA";
      if (e.key === "Enter" && !noTexto) {
        e.preventDefault();
        confirmar();
        return;
      }
      if (noTexto) return;
      const n = Number(e.key);
      if (n >= 1 && n <= MOTIVOS_OVERRIDE.length) {
        e.preventDefault();
        setOutro(false);
        setEscolhido(n - 1);
      } else if (n === MOTIVOS_OVERRIDE.length + 1) {
        setEscolhido(null);
        setOutro(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCancel, motivo, pronto]);

  return (
    <div style={modalOverlay} onClick={onCancel}>
      <div ref={cardRef} tabIndex={-1} style={{ ...modalCard, outline: "none" }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0, fontSize: 18 }}>Forçar impressão</h3>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>
          {intro ?? `Faltam ${faltam} peça${faltam === 1 ? "" : "s"} pra completar o pedido. Fica registrado quem forçou e por quê. Escolha o motivo:`}
        </p>
        <div style={motivoGrid}>
          {MOTIVOS_OVERRIDE.map((m, i) => {
            const on = !outro && escolhido === i;
            return (
              <button
                key={m}
                type="button"
                style={{ ...motivoBtn, ...(on ? motivoBtnOn : null) }}
                onClick={() => {
                  setOutro(false);
                  setEscolhido(i);
                }}
              >
                <span style={motivoNum}>{i + 1}</span>
                {m}
              </button>
            );
          })}
          <button
            type="button"
            style={{ ...motivoBtn, ...(outro ? motivoBtnOn : null) }}
            onClick={() => {
              setEscolhido(null);
              setOutro(true);
            }}
          >
            <span style={motivoNum}>{MOTIVOS_OVERRIDE.length + 1}</span>
            Outro motivo…
          </button>
        </div>
        {outro && (
          <textarea autoFocus value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva o motivo" style={modalTextarea} />
        )}
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button style={ghostBtn} onClick={onCancel}>Cancelar</button>
          <button style={{ ...redBtn, opacity: pronto ? 1 : 0.5 }} disabled={!pronto} onClick={confirmar}>
            Forçar e imprimir
          </button>
        </div>
      </div>
    </div>
  );
}

/** "Gaiola 12 · 287/300" com barra; âmbar a partir de 90 %, vermelho no teto. */
function GaiolaWidget({
  status,
  fechando,
  onFechar,
  onReimprimir,
}: {
  status: GaiolaStatus | null;
  fechando: boolean;
  onFechar: () => void;
  onReimprimir: () => void;
}) {
  if (!status) return null;
  const aberta = status.aberta;
  const limite = status.limite;
  const contagem = aberta?.contagem ?? 0;
  const ratio = limite > 0 ? Math.min(1, contagem / limite) : 0;
  const noTeto = status.travada || (limite > 0 && contagem >= limite);
  const cor = noTeto ? "#dc2626" : ratio >= 0.9 ? "#f59e0b" : "#3b82f6";
  const titulo = aberta
    ? `Gaiola ${aberta.numero} · ${limite > 0 ? `${contagem}/${limite}` : contagem}`
    : "Gaiola fechada";
  const dica = aberta
    ? limite > 0
      ? `Pedidos expedidos nesta gaiola. Teto: ${limite}.`
      : "Pedidos expedidos nesta gaiola (sem teto configurado)."
    : "A próxima gaiola abre no próximo pedido expedido.";
  return (
    <div style={{ ...gaiolaWrap, ...(noTeto ? gaiolaWrapCheia : null) }} title={dica}>
      <span style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
        <span style={{ whiteSpace: "nowrap", color: noTeto ? "#dc2626" : undefined }}>
          📦 {titulo}
          {noTeto ? " · CHEIA" : ""}
        </span>
        {aberta && limite > 0 && (
          <span style={gaiolaBar}>
            <span style={{ display: "block", height: "100%", width: `${ratio * 100}%`, background: cor, transition: "width .3s" }} />
          </span>
        )}
        {!aberta && <span style={{ fontSize: 10, fontWeight: 600, color: "var(--text-muted)" }}>abre no próximo pedido</span>}
      </span>
      {aberta && (
        <button type="button" style={{ ...gaiolaBtn, ...(noTeto ? gaiolaBtnCheia : null) }} onClick={onFechar} disabled={fechando} title="Fecha a gaiola e imprime o romaneio dela">
          {fechando ? "Fechando…" : "Fechar gaiola"}
        </button>
      )}
      {status.ultimaFechada?.romaneioId && (
        <button type="button" style={gaiolaBtn} onClick={onReimprimir} title={`Reimprimir o romaneio da gaiola ${status.ultimaFechada.numero}`}>
          🖨 Romaneio {status.ultimaFechada.numero}
        </button>
      )}
    </div>
  );
}

/**
 * O leitor de código de barras digita o código e manda Enter no fim. Com um
 * modal aberto, esse Enter não pode "confirmar": só vale um Enter solto, sem
 * caractere imprimível nos últimos 300 ms.
 */
function useEnterSemLeitor(): (e: KeyboardEvent) => boolean {
  const ultimoCharRef = useRef(0);
  return useCallback((e: KeyboardEvent) => {
    if (e.key.length === 1) {
      ultimoCharRef.current = Date.now();
      return false;
    }
    return e.key === "Enter" && Date.now() - ultimoCharRef.current > 300;
  }, []);
}

/** 409 `gaiola_cheia` no ship: Enter fecha a gaiola (e reaperta o ship), Esc deixa o pedido esperando na fila. */
function GaiolaCheiaModal({
  detalhes,
  numeroPedido,
  fechando,
  onFechar,
  onCancel,
}: {
  detalhes: GaiolaCheiaDetails | null;
  numeroPedido: string;
  fechando: boolean;
  onFechar: () => void;
  onCancel: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const enterSolto = useEnterSemLeitor();
  useEffect(() => {
    cardRef.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCancel();
        return;
      }
      if (enterSolto(e) && !fechando) {
        e.preventDefault();
        onFechar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, onFechar, fechando, enterSolto]);
  const numero = detalhes?.gaiolaNumero;
  return (
    <div style={modalOverlay} onClick={onCancel}>
      <div ref={cardRef} tabIndex={-1} style={{ ...modalCard, outline: "none" }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0, fontSize: 18 }}>⛔ Gaiola{numero != null ? ` ${numero}` : ""} cheia</h3>
        <p style={{ fontSize: 14, margin: 0 }}>
          {detalhes?.message ?? "A gaiola está no teto configurado."}
          {detalhes?.contagem != null && detalhes.limite != null ? ` (${detalhes.contagem}/${detalhes.limite})` : ""}
        </p>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>
          O pedido {numeroPedido} já foi embalado e fica na fila. Ao fechar a gaiola, o romaneio é impresso e ele é expedido sozinho na gaiola seguinte.
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button style={ghostBtn} onClick={onCancel} disabled={fechando}>Cancelar (Esc)</button>
          <button style={{ ...redBtn, opacity: fechando ? 0.6 : 1 }} disabled={fechando} onClick={onFechar}>
            {fechando ? "Fechando…" : "Fechar gaiola (Enter)"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Impressão do romaneio da gaiola (A4, uma linha por pedido). A impressora é
 * escolhida aqui e fica guardada por estação (`getRomaneioPrinter`); NUNCA a
 * térmica de etiquetas por padrão — cada página lá é um saco a mais na
 * embalagem. Com impressora já guardada, imprime sozinho ao abrir.
 */
function RomaneioModal({ manifest, gaiolaNumero, onClose }: { manifest: Manifest; gaiolaNumero: number | null; onClose: () => void }) {
  const [printers, setPrinters] = useState<string[] | null>(null);
  const [printer, setPrinter] = useState<string>(() => getRomaneioPrinter() ?? "");
  const [status, setStatus] = useState<string | null>(null);
  const [imprimindo, setImprimindo] = useState(false);
  /** Já saiu uma cópia: Enter passa a FECHAR, não reimprimir (romaneio tem 7+ páginas). */
  const [impresso, setImpresso] = useState(false);
  const imprimindoRef = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const enterSolto = useEnterSemLeitor();
  const titulo = gaiolaNumero != null ? `Romaneio J&T · Gaiola ${gaiolaNumero}` : "Romaneio J&T";

  const imprimir = useCallback(async () => {
    if (imprimindoRef.current) return;
    imprimindoRef.current = true;
    setImprimindo(true);
    setStatus("Enviando pra impressora…");
    try {
      setRomaneioPrinter(printer || null);
      const base64 = gerarRomaneioPdf({ gaiolaNumero, romaneio: manifest });
      const out = await printPdfBase64(base64, { printer: printer || null, jobName: titulo });
      if (out.ok) setImpresso(true);
      setStatus(out.ok ? `Enviado pra ${out.printer ?? "impressora padrão"}. Enter fecha.` : `Falha ao imprimir: ${out.message ?? "motivo desconhecido"}`);
    } catch (e) {
      setStatus(`Falha ao imprimir: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      imprimindoRef.current = false;
      setImprimindo(false);
    }
  }, [printer, gaiolaNumero, manifest, titulo]);

  useEffect(() => {
    cardRef.current?.focus();
    listPrinters()
      .then((p) => setPrinters(p))
      .catch(() => setPrinters([]));
    // Estação já configurada: sai sozinho, zero mouse.
    if (getRomaneioPrinter()) void imprimir();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (enterSolto(e) && (e.target as HTMLElement | null)?.tagName !== "SELECT") {
        e.preventDefault();
        if (impresso) onClose();
        else void imprimir();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, imprimir, impresso, enterSolto]);

  return (
    <div style={modalOverlay} onClick={onClose}>
      <div ref={cardRef} tabIndex={-1} style={{ ...modalCard, outline: "none" }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0, fontSize: 18 }}>🖨 {titulo}</h3>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>
          Romaneio nº {manifest.manifestNumber ?? ""} · {manifest.orderCount} pedidos
          {manifest.closedAt ? ` · fechado ${fmtDataHora(manifest.closedAt)}` : ""}
          {manifest.closedByName ? ` por ${manifest.closedByName}` : ""}
        </p>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
          Impressora do romaneio (A4). Não use a térmica de etiquetas.
          <select value={printer} onChange={(e) => setPrinter(e.target.value)} style={romaneioSelect} disabled={imprimindo}>
            <option value="">Padrão do Windows</option>
            {(printers ?? []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            {printer && printers && !printers.includes(printer) && <option value={printer}>{printer}</option>}
          </select>
        </label>
        {status && <p style={{ fontSize: 13, margin: 0 }}>{status}</p>}
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button style={ghostBtn} onClick={onClose}>Fechar (Esc)</button>
          <button style={{ ...redBtn, background: "#2563eb", opacity: imprimindo ? 0.6 : 1 }} disabled={imprimindo} onClick={() => void imprimir()}>
            {imprimindo ? "Imprimindo…" : impresso ? "Imprimir outra cópia" : "Imprimir (Enter)"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ScanIcon() {
  return (
    <svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="6" width="2" height="12" /><rect x="7" y="6" width="1" height="12" /><rect x="10" y="6" width="3" height="12" /><rect x="15" y="6" width="1" height="12" /><rect x="18" y="6" width="2" height="12" />
    </svg>
  );
}
function IconShirt(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z" />
    </svg>
  );
}

// ============================================================
// Keyframes
// ============================================================
if (typeof document !== "undefined" && !document.getElementById("berzerk-exp-styles")) {
  const s = document.createElement("style");
  s.id = "berzerk-exp-styles";
  s.textContent = `
    @keyframes berzerk-pulse-dot { 0%,100%{transform:scale(1);opacity:1} 50%{transform:scale(1.5);opacity:.6} }
    .berzerk-scan-input:focus { outline:none; border-color:var(--text)!important; background:var(--bg-elevated)!important; }
  `;
  document.head.appendChild(s);
}

// ============================================================
// Styles
// ============================================================
const page: CSSProperties = { height: "100vh", background: "var(--bg)", color: "var(--text)", display: "flex", flexDirection: "column", position: "relative", overflow: "hidden" };
const subHeader: CSSProperties = { position: "relative", display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 18, padding: "14px 28px", borderBottom: "1px solid var(--border)", background: "var(--bg)" };
const hLeft: CSSProperties = { gridColumn: "1", justifySelf: "start", display: "flex", alignItems: "center", gap: 12 };
const hRight: CSSProperties = { gridColumn: "3", justifySelf: "end", display: "flex", alignItems: "center", gap: 10 };
const title: CSSProperties = { margin: 0, fontSize: 17, fontWeight: 600, color: "var(--text)", gridColumn: "2" };

const testeBanner: CSSProperties = { padding: "7px 28px", background: "var(--warning-bg)", color: "var(--warning-text)", fontSize: 12.5, textAlign: "center", borderBottom: "1px solid var(--warning-border)" };
const mockBanner: CSSProperties = { padding: "6px 28px", background: "var(--info-bg)", color: "var(--info-text)", fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase", textAlign: "center" };
const warnBanner: CSSProperties = { padding: "7px 28px", background: "var(--danger-bg, var(--warning-bg))", color: "var(--danger-text, var(--warning-text))", fontSize: 13, textAlign: "center" };
const noticeBanner: CSSProperties = { padding: "7px 28px", background: "var(--info-bg)", color: "var(--info-text)", fontSize: 13, textAlign: "center" };
const inlineBtn: CSSProperties = { background: "transparent", border: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", fontSize: 13, fontWeight: 700 };

const autoToggle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 12px 6px 8px", border: "1px solid", borderRadius: 999, cursor: "pointer", fontSize: 12, fontWeight: 700, letterSpacing: 0.5 };
const autoSwitch: CSSProperties = { width: 30, height: 18, borderRadius: 999, padding: 2, display: "flex", alignItems: "center", transition: "background 140ms" };
const autoKnob: CSSProperties = { width: 14, height: 14, borderRadius: "50%", background: "white" };
const canalTabs: CSSProperties = { display: "inline-flex", gap: 4, padding: 4, background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12 };
const canalTab: CSSProperties = { padding: "7px 16px", background: "transparent", border: 0, borderRadius: 9, color: "var(--text-secondary)", fontSize: 13, fontWeight: 700, cursor: "pointer", transition: "background 140ms, color 140ms" };
const canalTabOn: CSSProperties = { ...canalTab, background: "var(--bg-input)", color: "var(--text)", boxShadow: "inset 0 0 0 1px var(--border-strong)" };
const modoBadge: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 7, padding: "7px 12px", border: "1px solid", borderRadius: 999, fontSize: 12, fontWeight: 800, letterSpacing: 1 };
const modoDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%" };
const mesaChip: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 8, padding: "7px 12px", background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 999, cursor: "pointer", color: "var(--text-secondary)" };
const mesaDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%" };
const mesaText: CSSProperties = { fontSize: 12, fontWeight: 600 };

const stepperWrap: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", padding: "16px 40px", borderBottom: "1px solid var(--border)" };
const stepCell: CSSProperties = { display: "flex", alignItems: "center", flex: "0 0 auto" };
const stepRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10 };
const stepDot: CSSProperties = { width: 26, height: 26, borderRadius: "50%", background: "var(--bg-card)", border: "1px solid var(--border)", color: "var(--text-muted)", display: "grid", placeItems: "center", fontSize: 12, fontFamily: "var(--font-mono)", fontWeight: 700, transition: "all 200ms" };
const stepDotActive: CSSProperties = { background: "var(--text)", color: "var(--accent-text)", borderColor: "var(--text)", transform: "scale(1.1)" };
const stepDotDone: CSSProperties = { background: "var(--success-dot)", color: "white", borderColor: "var(--success-dot)" };
const stepLabel: CSSProperties = { fontSize: 11.5, letterSpacing: 1.5, textTransform: "uppercase" };
const stepBar: CSSProperties = { width: 54, height: 1, margin: "0 14px" };

const layoutRow: CSSProperties = { position: "relative", flex: 1, minHeight: 0, display: "flex" };
const stage: CSSProperties = { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", padding: "20px 24px", overflow: "hidden" };

const centerBlock: CSSProperties = { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, textAlign: "center" };
const heroDot: CSSProperties = { width: 14, height: 14, borderRadius: "50%" };
const heroDisplay: CSSProperties = { margin: 0, fontFamily: "var(--font-display)", fontSize: 88, fontWeight: 400, letterSpacing: 2, lineHeight: 1, color: "var(--text)" };
const heroHint: CSSProperties = { margin: 0, fontSize: 14, color: "var(--text-secondary)" };

const chooseRow: CSSProperties = { display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center", marginTop: 8 };
const chooseCard: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: "16px 22px", background: "var(--bg-card)", border: "1px solid var(--border-strong)", borderRadius: 12, cursor: "pointer", color: "var(--text)", minWidth: 160 };

const orderWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 14, flex: 1, minHeight: 0 };
const orderPanel: CSSProperties = { border: "2px solid", borderRadius: 16, padding: "14px 20px", display: "flex", flexDirection: "column", gap: 10 };
const orderPanelTop: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between" };
const orderKicker: CSSProperties = { fontSize: 11, letterSpacing: 3, textTransform: "uppercase", fontWeight: 800 };
const orderAccount: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, color: "var(--text-muted)", border: "1px solid var(--border)", borderRadius: 6, padding: "2px 8px", background: "var(--bg)" };
const orderPanelMain: CSSProperties = { display: "flex", alignItems: "center", gap: 24, flexWrap: "wrap" };
const orderCol: CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
const orderLabel: CSSProperties = { fontSize: 10, letterSpacing: 2, textTransform: "uppercase", color: "var(--text-muted)", fontWeight: 700 };
const orderNumero: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 30, fontWeight: 700, lineHeight: 1 };
const orderMeta: CSSProperties = { display: "flex", gap: 22, flexWrap: "wrap", flex: 1 };
const metaCol: CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
const metaLabel: CSSProperties = { fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase", color: "var(--text-muted)", fontWeight: 700 };
const metaValue: CSSProperties = { fontSize: 14, fontWeight: 600, color: "var(--text)" };
const orderProgress: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, marginLeft: "auto" };
const tagsBar: CSSProperties = { width: 160, height: 6, background: "rgba(0,0,0,.15)", borderRadius: 999, overflow: "hidden" };
const tagsFill: CSSProperties = { height: "100%", transition: "width 200ms" };
const tagsLabel: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700 };

const itemsScroll: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden" };
const itemsGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12, paddingBottom: 4 };
const itemsGridGrande: CSSProperties = { ...itemsGrid, gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" };
const unicosLateral: CSSProperties = { width: 340, flexShrink: 0, borderRight: "1px solid var(--border)", background: "var(--bg-elevated)", display: "flex", flexDirection: "column", minHeight: 0, padding: 10 };
const painelMetade: CSSProperties = { flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" };
const itemCard: CSSProperties = { display: "flex", flexDirection: "column", background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden", transition: "border-color 160ms" };
const itemCardDone: CSSProperties = { borderColor: "var(--success-border)" };
const itemImgWrap: CSSProperties = { position: "relative", aspectRatio: "1 / 1", background: "var(--bg-input)", display: "grid", placeItems: "center" };
const itemImg: CSSProperties = { width: "100%", height: "100%", objectFit: "cover" };
const itemImgEmpty: CSSProperties = { color: "var(--text-faint)" };
const qtyBadge: CSSProperties = { position: "absolute", top: 6, left: 6, background: "var(--text)", color: "var(--accent-text)", fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, padding: "1px 7px", borderRadius: 999 };
const checkRing: CSSProperties = { position: "absolute", top: 6, right: 6, width: 24, height: 24, borderRadius: "50%", border: "2px solid var(--border-strong)", background: "var(--bg)", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 800, color: "white" };
const checkRingOn: CSSProperties = { background: "var(--success-dot)", borderColor: "var(--success-dot)" };
const itemBody: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px" };
const itemName: CSSProperties = { fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.25, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" };
const itemNameRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, minWidth: 0 };
const itemFooter: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 };
const itemEan: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const itemCount: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 700, flexShrink: 0 };

const actionsRow: CSSProperties = { display: "flex", gap: 12, alignItems: "center", justifyContent: "center" };
const autoHint: CSSProperties = { fontSize: 13, color: "var(--info-text)", fontWeight: 600 };
const trocaAviso: CSSProperties = { fontSize: 13, lineHeight: 1.4, color: "var(--warning-text)", background: "var(--warning-bg)", border: "1px solid var(--warning-border)", borderRadius: 8, padding: "8px 12px" };
const trocaEpc: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12 };
const packingBarWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 12, alignItems: "center" };
const packingBar: CSSProperties = { width: "60%", height: 4, background: "rgba(0,0,0,.18)", borderRadius: 999, overflow: "hidden" };
const packingFill: CSSProperties = { height: "100%", background: "var(--warning-text)", transition: "width 80ms linear" };

const redBtn: CSSProperties = { padding: "13px 26px", fontSize: 14, fontWeight: 700, border: 0, borderRadius: 10, background: "#dc2626", color: "white", cursor: "pointer", textTransform: "uppercase", letterSpacing: 1 };
const ghostBtn: CSSProperties = { padding: "12px 18px", fontSize: 13, fontWeight: 600, border: "1px solid var(--border)", borderRadius: 10, background: "transparent", color: "var(--text-secondary)", cursor: "pointer", textTransform: "uppercase", letterSpacing: 1 };
const forceBtn: CSSProperties = { padding: "12px 20px", background: "transparent", color: "var(--warning-text)", border: "1px solid var(--warning-border)", borderRadius: 10, cursor: "pointer", fontSize: 13, fontWeight: 700 };
const erroAcoesRow: CSSProperties = { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "center" };
const reimprimirGrandeBtn: CSSProperties = { padding: "13px 26px", fontSize: 14, fontWeight: 700, border: "1px solid var(--border-strong)", borderRadius: 10, background: "var(--bg-input)", color: "var(--text)", cursor: "pointer", textTransform: "uppercase", letterSpacing: 1 };
const historicoBtn: CSSProperties = { padding: "8px 14px", fontSize: 12, fontWeight: 700, border: "1px solid var(--border)", borderRadius: 999, background: "var(--bg-card)", color: "var(--text-secondary)", cursor: "pointer" };

// --- Live read panel ---
const livePanel: CSSProperties = { width: 288, flexShrink: 0, borderRight: "1px solid var(--border)", background: "var(--bg-elevated)", display: "flex", flexDirection: "column", minHeight: 0 };
const liveHeader: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "14px 16px", borderBottom: "1px solid var(--border)" };
const liveDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%" };
const liveTitle: CSSProperties = { fontSize: 13, fontWeight: 700, color: "var(--text)", flex: 1 };
const liveCount: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-muted)" };
const liveList: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, padding: 12 };
const liveEmpty: CSSProperties = { fontSize: 12, color: "var(--text-muted)", padding: "8px 4px", lineHeight: 1.5 };
const liveRow: CSSProperties = { display: "flex", gap: 8, padding: "8px 10px", background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 8 };
const liveRowIcon: CSSProperties = { fontSize: 13, fontWeight: 800, lineHeight: 1.4, flexShrink: 0 };
const liveRowBody: CSSProperties = { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 };
const liveRowDesc: CSSProperties = { fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const liveRowEpc: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

// --- History sidebar ---
const histPanel: CSSProperties = { width: 300, flexShrink: 0, borderLeft: "1px solid var(--border)", background: "var(--bg-elevated)", display: "flex", flexDirection: "column", minHeight: 0 };
const histHeader: CSSProperties = { display: "flex", alignItems: "baseline", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid var(--border)" };
const histTitle: CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--text)" };
const histSub: CSSProperties = { fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 1 };
const histList: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, padding: 12 };
const histCard: CSSProperties = { display: "flex", flexDirection: "column", gap: 8, padding: 10, background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12 };
const histCardTop: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between" };
const histNumero: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 14, fontWeight: 700, color: "var(--text)" };
const histDot: CSSProperties = { width: 8, height: 8, borderRadius: "50%" };
const histCliente: CSSProperties = { fontSize: 12, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const histThumbs: CSSProperties = { display: "flex", gap: 6 };
const histThumbsClicavel: CSSProperties = { ...histThumbs, alignItems: "center", cursor: "pointer" };
const histThumb: CSSProperties = { width: 42, height: 42, borderRadius: 6, objectFit: "cover", background: "var(--bg-input)", border: "1px solid var(--border)" };
const histThumbEmpty: CSSProperties = { fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" };
const histThumbPlaceholder: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", color: "var(--text-faint)", fontSize: 12, flexShrink: 0 };
const histMaisTile: CSSProperties = { ...histThumb, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--text-secondary)", cursor: "pointer", padding: 0 };
const histItensLista: CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };
const histItemRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, minWidth: 0 };
const histItemNome: CSSProperties = { flex: 1, minWidth: 0, fontSize: 11, color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const histItemQtd: CSSProperties = { fontSize: 11, color: "var(--text)", fontFamily: "var(--font-mono)", flexShrink: 0 };
const histMaisBtn: CSSProperties = { alignSelf: "flex-start", padding: "4px 8px", fontSize: 11, border: "1px solid var(--border)", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer" };
const reprintBtn: CSSProperties = { padding: "7px 10px", fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", border: "1px solid var(--border)", borderRadius: 8, background: "transparent", color: "var(--text-secondary)", cursor: "pointer" };

const footer: CSSProperties = { position: "relative", display: "flex", flexDirection: "column", gap: 10, padding: "14px 28px 18px", borderTop: "1px solid var(--border)", background: "var(--bg)" };
const scanForm: CSSProperties = { display: "flex", alignItems: "center", gap: 14 };
const scanIconBox: CSSProperties = { display: "grid", placeItems: "center", width: 50, height: 50, borderRadius: 12, background: "var(--bg-card)", border: "1px solid var(--border)", color: "var(--text)", flexShrink: 0 };
const scanInput: CSSProperties = { flex: 1, padding: "14px 18px", fontSize: 16, fontFamily: "var(--font-mono)", background: "var(--bg-input)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 10, boxSizing: "border-box" };
const restartBtn: CSSProperties = { padding: "13px 16px", fontSize: 13, fontWeight: 700, border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-card)", color: "var(--text-secondary)", cursor: "pointer", flexShrink: 0 };

const gaiolaWrap: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "5px 8px 5px 12px", border: "1px solid var(--border)", borderRadius: 999, background: "var(--bg-card)", fontSize: 12, fontWeight: 700, color: "var(--text-secondary)" };
const gaiolaWrapCheia: CSSProperties = { borderColor: "#dc2626", background: "var(--danger-bg)" };
const gaiolaBar: CSSProperties = { display: "block", width: 72, height: 5, borderRadius: 999, background: "var(--bg-input)", overflow: "hidden" };
const gaiolaBtn: CSSProperties = { padding: "5px 10px", fontSize: 11, fontWeight: 700, border: "1px solid var(--border)", borderRadius: 999, background: "var(--bg-input)", color: "var(--text)", cursor: "pointer", whiteSpace: "nowrap" };
const gaiolaBtnCheia: CSSProperties = { background: "#dc2626", borderColor: "#dc2626", color: "white" };
const romaneioSelect: CSSProperties = { padding: "10px 12px", background: "var(--bg-input)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", fontSize: 14, fontFamily: "inherit" };
const modalOverlay: CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", display: "grid", placeItems: "center", zIndex: 50, padding: 24 };
const modalCard: CSSProperties = { display: "flex", flexDirection: "column", gap: 14, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 16, padding: 24, width: 460, maxWidth: "100%" };
const modalTextarea: CSSProperties = { minHeight: 80, padding: "10px 12px", background: "var(--bg-input)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", fontSize: 14, resize: "vertical", fontFamily: "inherit" };
const pendBar: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 14px", background: "var(--danger-bg)", border: "1px solid var(--danger-border)", color: "var(--danger-text)", fontSize: 13, fontWeight: 600 };
const pendBarSoft: CSSProperties = { padding: "8px 14px", background: "var(--info-bg)", border: "1px solid var(--info-border)", color: "var(--info-text)", fontSize: 12, fontWeight: 600 };
const pendBtn: CSSProperties = { padding: "8px 14px", fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5, border: 0, borderRadius: 8, background: "#dc2626", color: "white", cursor: "pointer", flexShrink: 0 };
/** Barra de AWB já coletado (§8) — lista, não só o primeiro: pode haver mais de um pedido preso. */
const pendBarAwb: CSSProperties = { display: "flex", flexDirection: "column", gap: 8, padding: "10px 14px", background: "var(--danger-bg)", border: "1px solid var(--danger-border)", color: "var(--danger-text)", fontSize: 13, fontWeight: 600 };
const pendBarAwbTitulo: CSSProperties = { fontWeight: 700 };
const pendBarAwbRow: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };
const motivoGrid: CSSProperties = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 };
const motivoBtn: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "14px 12px", fontSize: 15, fontWeight: 600, textAlign: "left", border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-input)", color: "var(--text)", cursor: "pointer", lineHeight: 1.2 };
const motivoBtnOn: CSSProperties = { borderColor: "var(--info-text)", background: "var(--info-bg)", color: "var(--info-text)" };
const motivoNum: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 24, height: 24, borderRadius: 6, border: "1px solid var(--border)", fontFamily: "var(--font-mono)", fontSize: 12, flexShrink: 0, color: "var(--text-muted)" };
