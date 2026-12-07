// Wrappers da separacao-api (fila de separação). Os tipos espelham
// @berzerk/contracts (o app é repo separado, então duplicamos os shapes).

import { ApiError, apiRequest } from "../lib/api";
import { TAMANHOS_MISTOS } from "../lib/mistos";
import { registrarIdentidadeDoMe } from "../lib/operador";
import { getSessaoRostoSync } from "../lib/sessaoRosto";

export type OrderStatus =
  | "received"
  | "processing"
  | "invoiced"
  | "ready"
  | "separating"
  /** EM ESPERA por ruptura: a operadora marcou itens faltantes e o pedido saiu da fila. */
  | "on_hold"
  | "awaiting_pickup"
  | "shipped"
  | "cancelled";

export type SeparationMode = "normal" | "total";
export type OrderChannel = "shopify" | "yampi" | "manual" | "tiny";

/**
 * Canal da fila de separação (nexus 19/10): `ecommerce` é a fila de sempre;
 * `mercado_livre` é a aba dos pedidos de expedição manual, atrás da trava
 * `separacao_fila_mercado_livre_ativa` (desligada = 409
 * `fila_mercado_livre_desligada`, ver `filaMercadoLivreDesligada`). O client
 * SEMPRE envia o campo na fila (inclusive `ecommerce`): a API usa o valor
 * explícito pra separar a posse da operadora entre as abas.
 */
export type CanalSeparacao = "ecommerce" | "mercado_livre";

/** Campo `canal` do body (default `ecommerce`). */
function canalBody(canal?: CanalSeparacao): { canal: CanalSeparacao } {
  return { canal: canal ?? "ecommerce" };
}

/** Valor de `canal` na query (sempre presente na fila). */
function canalQuery(canal?: CanalSeparacao): CanalSeparacao {
  return canal ?? "ecommerce";
}

/** 409 `fila_mercado_livre_desligada` (trava desligada no Nexus). */
export function filaMercadoLivreDesligada(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 409 || !e.body || typeof e.body !== "object") return false;
  return (e.body as Record<string, unknown>).error === "fila_mercado_livre_desligada";
}

export type OrderItem = {
  id: string;
  ean: string | null;
  sku: string | null;
  nome: string | null;
  /** Nome do PRODUTO sem o tamanho (nexus novo). Ausente: o app deriva do nome. */
  produto?: string | null;
  tamanho: string | null;
  quantidade: number;
  /** URL da imagem do produto (catálogo do nexus, via Shopify). null = sem match. */
  imagemUrl: string | null;
  /** Slot "Surpresa": SKUs (já normalizados) das peças reais curadas que
   *  preenchem este item (`surpresa_mappings` do nexus). Ausente = item comum. */
  surpresaPermitidos?: string[];
};

export type Order = {
  id: string;
  tinyOrderId: string | null;
  numero: string | null;
  channel: OrderChannel | null;
  status: OrderStatus;
  predominantSize: string | null;
  separationMode: SeparationMode;
  claimedBy: string | null;
  claimedAt: string | null;
  separatedBy: string | null;
  separatedAt: string | null;
  rfidTags: string[] | null;
  items: OrderItem[];
  createdAt: string;
  updatedAt: string;
  /** Campos enriquecidos (nexus mais novo). Opcionais: API antiga não manda. */
  clienteNome?: string | null;
  dataEmissao?: string | null;
  prioritario?: boolean;
  /** Canal do pedido (nexus 19/10). Ausente = e-commerce (API antiga). */
  canal?: CanalSeparacao;
  /** Quando ELA abriu o card pra conferir (`POST /separacao/:id/iniciar`).
   *  null/ausente = o servidor ainda pode realocar este pedido pra outra
   *  estação quando a fila acabar — ver `iniciarSeparacao`. */
  iniciadoEm?: string | null;
  /**
   * Quando a LISTA de picking deste pedido foi impressa. Com carimbo, o pedido
   * fica preso na mesa dela: o janitor não devolve e o rebalanceamento não
   * realoca — a coleta dos mistos leva o dia. Ausente = nexus antigo.
   */
  listaEm?: string | null;
  /** Pedido único (1 peça ou peça + order bump). Ausente = nexus antigo ou rota que não traz a coluna. */
  unico?: boolean;
  /** A lista é de um dia ANTERIOR — o app oferece Retomar/Devolver. */
  listaDeOutroDia?: boolean;
  /** Id de `separacao_listas` gerado na última impressão que carimbou este
   *  pedido. `null`/ausente = pedido preso sem lista associada (nexus antigo,
   *  ou `marcarListaImpressa` que não devolveu `listaId`). */
  listaId?: string | null;
  /**
   * Avisos best-effort do `complete` (NEXUS_EXPEDICAO.md §8) — NÃO bloqueiam a
   * conclusão, é aviso antecipado pra tela de conferência. Aditivo/opcional:
   * nexus antigo não manda o campo. Ausente/vazio = nenhum aviso pendente.
   */
  avisos?: Aviso[];
  /**
   * ENTREGA EM MÃOS (15/10): pedido de influencer que a Luana entrega
   * pessoalmente. Nunca entra na fila automática nem sai pela expedição: é
   * separado por quem clicar nele na aba "Entrega em mãos", e o `complete`
   * já o encerra como `shipped` (sem etiqueta J&T, sem WhatsApp). Ausente =
   * nexus antigo = false.
   */
  entregaEmMaos?: boolean;
};

/** Ver `Order.avisos` — hoje só existe o de AWB já coletado (§8); a união
 *  deixa aberto pro nexus mandar outros tipos sem quebrar o client. */
export type AwbJaColetadoAviso = {
  tipo: "awb_ja_coletado";
  awb: string;
  primeiroScanEm: string;
  ultimoEvento: string | null;
};

export type Aviso = AwbJaColetadoAviso;

/** Primeiro aviso de AWB já coletado do pedido, se houver (pura — sem I/O). */
export function avisoAwbColetado(order: Order | null | undefined): AwbJaColetadoAviso | null {
  return order?.avisos?.find((a): a is AwbJaColetadoAviso => a.tipo === "awb_ja_coletado") ?? null;
}

export type ClaimResponse = { order: Order | null };

/**
 * De onde saiu a resolução EPC → peça. `itag` = nuvem da iTAG (a verdade da
 * etiqueta impressa; só ela vale pra corrigir o inventário do nexus); `nexus`
 * = `/separacao/epc-lookup` (cópia do inventário, que pode estar com o tamanho
 * trocado — 14/09/2026); `sgtin` = decodificação local (não distingue grade).
 */
export type FonteResolucao = "itag" | "itag_espelho" | "nexus" | "sgtin";

/** Fonte que é a VERDADE da etiqueta impressa: a nuvem da iTAG consultada
 *  daqui (`itag`) ou o espelho dela no nexus (`itag_espelho`, 26/10 — o
 *  `/separacao/epc-lookup` passou a resolver por `itag_produtos` antes do
 *  inventário). As duas entram no cache persistente e não levam o aviso
 *  "pode estar errada"; `nexus` (inventário) e `sgtin` são provisórias. */
export function fonteConfiavel(f: FonteResolucao | null | undefined): boolean {
  return f === "itag" || f === "itag_espelho";
}

export type EpcLookupItem = {
  epc: string;
  ean13: string;
  sku: string | null;
  size: string | null;
  batchCode: string | null;
  /** Nome do produto (nuvem iTAG, ou `nome` da etiqueta iTAG via nexus). */
  name?: string | null;
  fonte?: FonteResolucao;
};

export type Me = {
  actorId: string;
  email: string | null;
  permissions: string[];
  /** Minutos de inatividade até derrubar a sessão — o MENOR limite entre os
   *  papéis do ator (Admin → Configurações → "Sessão por papel" no nexus,
   *  PR #79). null/ausente = sem limite. Quem mede a inatividade é o app —
   *  ver `lib/idleSession.ts`. */
  sessaoInatividadeMinutos?: number | null;
  /**
   * Trava `separacao_liberacao_supervisor_ativa` do nexus (Configurações →
   * Separação): `false` deixa a operadora concluir com peças faltando SEM o PIN
   * do supervisor (a conclusão vira auditoria sem supervisor do lado de lá).
   * AUSENTE = `true`: nexus anterior a 27/08 não conhece o campo e lá a
   * exigência é incondicional — assumir o contrário afrouxaria uma trava por
   * causa da versão do servidor.
   */
  liberacaoSupervisorAtiva?: boolean;
  /**
   * Setting global `expedicao_embalagem_segundos` (Nexus → Configurações →
   * Expedição, inteiro 1–30, padrão 5): duração da barra verde de embalagem da
   * mesa. Ausente/null (nexus antigo) = 5.
   */
  expedicaoEmbalagemSegundos?: number | null;
  /**
   * Impressão manual do tamanho inteiro na aba Únicos (Nexus 12/11): liberada pro
   * cadastro do usuário. Ausente (nexus antigo) = escondida.
   */
  unicosImpressaoManual?: boolean;
  /**
   * Presente quando a sessão é por rosto (`bzr_…`): tipo do dispositivo, até quando a elevação a
   * administrador vale (`elevadaAte`, ISO) e a origem (rosto ou liberação de supervisor).
   */
  sessaoRosto?: {
    tipoDispositivo: "coletor" | "bancada";
    elevadaAte: string | null;
    origem: "rosto" | "liberacao";
  };
};

export type QueueCounts = {
  /** Pedidos puros (grade normal) por tamanho. */
  sizes: Record<string, number>;
  /** Total de mistos (soma do mixedBySize). */
  mixed: number;
  /** Mistos por tamanho predominante — aba "Mistos" de cada fila. */
  mixedBySize: Record<string, number>;
  /**
   * Conta da fila até os faturados do Tiny, do universo inteiro da conta no período
   * (independe da aba de canal). Só vem com `dateFrom`/`dateTo`; ausente (nexus antigo
   * ou sem data) = nada muda.
   */
  balanco?: BalancoFilas;
};

export type BalancoFilas = {
  periodo: { de: string; ate: string } | null;
  naFila: number;
  naFilaDetalhe?: { puros: number; mistos: number; unicos: number; outros: number };
  semEtiqueta: number;
  faturadoNaoLiberado: number;
  emSeparacao: number;
  emEspera: number;
  aguardandoEmbalar: number;
  mercadoLivre: number;
  entregaEmMaos: number;
  duplicatas: number;
  /** Soma de todas as parcelas. */
  abertos: number;
  /** Faturados no Tiny; `null` = sem medição agora. */
  tiny: { total: number; medidoEm: string } | null;
};

/** Entrada da fila (resumo pro card da sidebar; itens completos só no claim). */
export type QueueListItem = {
  /** Posição na fila (1-based). */
  position: number;
  id: string;
  numero: string | null;
  clienteNome: string | null;
  dataEmissao: string | null;
  prioritario: boolean;
  predominantSize: string | null;
  separationMode: SeparationMode;
  /** Soma das quantidades dos itens do pedido. */
  itemCount: number;
  /** Até 4 URLs de imagem de itens (thumbnails do card). */
  imagens: string[];
  createdAt: string;
};

/**
 * Filtros opcionais da fila (espelham o picking do posvenda): janela de data
 * de emissão (YYYY-MM-DD) e Filtro Adição/Exclusão por nome de produto. Valem
 * no claim E na listagem — o "próximo" respeita o que a operadora está vendo.
 * Nexus antigo simplesmente ignora os campos extras (zod strip) — degrada
 * pra fila sem filtro, sem erro.
 */
export type QueueFilters = {
  dateFrom?: string;
  dateTo?: string;
  includeProducts?: string[];
  excludeProducts?: string[];
  /**
   * Filtro Mistos (só `mode: "total"`): PRODUTOS (nome sem o tamanho, ver
   * `src/lib/mistos.ts`) que ficam nesta separação em todos os tamanhos. Só
   * passa o misto cujas peças de OUTRO tamanho são todas desses produtos, em
   * PP–G3 (`mistosTamanhos` vai junto no body). Contrato em NEXUS_FILTRO_MISTOS.md.
   */
  mistosProdutos?: string[];
  /**
   * Só únicos (14/11, mutirão): só pedido de UMA peça (ou peça + order bump). Com a fila
   * Únicos ligada, são os que o gestor devolveu à separação. Nexus ≥ 0.10.32.
   */
  soUnicos?: boolean;
  /**
   * Filtro BLACK: o servidor tira da fila os pedidos que marcou
   * como vendidos além do estoque real. Só vai quando a estação ligou e o
   * servidor respondeu `ativo`. Não entra em `excludeProducts`.
   */
  black?: boolean;
};

/** Filtros → campos do body do claim (arrays vão como estão). */
function filtersBody(f?: QueueFilters): Record<string, unknown> {
  if (!f) return {};
  const out: Record<string, unknown> = {};
  if (f.dateFrom) out.dateFrom = f.dateFrom;
  if (f.dateTo) out.dateTo = f.dateTo;
  if (f.includeProducts?.length) out.includeProducts = f.includeProducts;
  if (f.excludeProducts?.length) out.excludeProducts = f.excludeProducts;
  if (f.soUnicos) out.soUnicos = true;
  if (f.black) out.black = true;
  if (f.mistosProdutos?.length) {
    out.mistosProdutos = f.mistosProdutos;
    // Sempre junto de `mistosProdutos`: sem ele o nexus segue em P–XG.
    out.mistosTamanhos = [...TAMANHOS_MISTOS];
  }
  return out;
}

/**
 * Contagem das filas. Aceita os MESMOS filtros da listagem: sem eles o tile
 * dizia "637 pedidos" e a fila filtrada entregava 55. Nexus antigo ignora os
 * campos extras (zod strip) e devolve a fila inteira, como antes.
 */
export function getQueueCounts(filters?: QueueFilters, canal?: CanalSeparacao): Promise<QueueCounts> {
  return apiRequest<QueueCounts>("/separacao/queues", {
    query: {
      canal: canalQuery(canal),
      dateFrom: filters?.dateFrom || undefined,
      dateTo: filters?.dateTo || undefined,
      includeProducts: filters?.includeProducts?.length
        ? filters.includeProducts.join(",")
        : undefined,
      excludeProducts: filters?.excludeProducts?.length
        ? filters.excludeProducts.join(",")
        : undefined,
      soUnicos: filters?.soUnicos ? "true" : undefined,
      black: filters?.black ? "1" : undefined,
    },
  });
}

export function getMe(): Promise<Me> {
  const tokenDaRequest = getSessaoRostoSync()?.token;
  return apiRequest<Me>("/separacao/me").then((me) => {
    // Sessão por rosto: o `actorId` daqui é o dono dos claims (ver `lib/operador.ts`).
    registrarIdentidadeDoMe(me, tokenDaRequest);
    return me;
  });
}

/** Claim de UM pedido — desde a 0.9.0 só o caminho degradado do lote. */
export function claimNext(sizes: string[], filters?: QueueFilters, canal?: CanalSeparacao): Promise<ClaimResponse> {
  return apiRequest<ClaimResponse>("/separacao/claim", {
    method: "POST",
    body: { sizes, ...filtersBody(filters), ...canalBody(canal) },
  });
}

/** Claim de UM misto — desde a 0.9.0 só o caminho degradado do lote. */
export function claimNextMixed(
  sizes?: string[],
  filters?: QueueFilters,
  canal?: CanalSeparacao,
): Promise<ClaimResponse> {
  return apiRequest<ClaimResponse>("/separacao/claim-mixed", {
    method: "POST",
    body: { ...(sizes && sizes.length > 0 ? { sizes } : {}), ...filtersBody(filters), ...canalBody(canal) },
  });
}

// ---------------------------------------------------------------------------
// Produtos da fila (Filtro Inteligente — checkbox por produto, como o posvenda)
// ---------------------------------------------------------------------------

export type QueueProduct = {
  /** Nome do item como aparece nos pedidos — é o termo usado nos filtros. */
  nome: string;
  /** Nome do PRODUTO sem o tamanho (nexus novo, NEXUS_FILTRO_MISTOS.md). Ausente: o app deriva do nome. */
  produto?: string | null;
  tamanho: string | null;
  ean: string | null;
  imagemUrl: string | null;
  quantidade: number;
  pedidos: number;
  /** Pedidos que o contêm — base do "X pedidos serão ocultados". */
  orderIds: string[];
};

/**
 * Totais da fila consultada (cabeçalho do Picking Geral). Opcional: nexus
 * antigo devolve só `products` e o app recalcula pela lista.
 */
export type QueueProductsResumo = { pedidos: number; itens: number; produtos: number };

export type ProdutoReservado = {
  termo: string;
  operadora: { sub: string; nome: string | null };
};

export type QueueProductsResponse = {
  /** Filtro Mistos: produtos em uso por outra operadora (Nexus ≥ 05/11; opcional). */
  reservados?: ProdutoReservado[];
  /** Termos reservados pela própria operadora (opcional). */
  meusReservados?: string[];
  products: QueueProduct[];
  resumo?: QueueProductsResumo;
};

/** Produtos distintos da fila consultada (404 = nexus antigo → degradar). */
export function getQueueProducts(params: {
  mode: SeparationMode;
  size?: string;
  /** BUCKET da fila (XG cobre XXG/G1/G2/G3, P cobre PP) — é o que o lote usa. */
  sizes?: string[];
  dateFrom?: string;
  dateTo?: string;
  filters?: QueueFilters;
  canal?: CanalSeparacao;
}): Promise<QueueProductsResponse> {
  const f = params.filters;
  return comModo(params.mode, (mode) =>
    apiRequest<QueueProductsResponse>("/separacao/queue-products", {
      query: {
        mode,
        canal: canalQuery(params.canal),
        // `size` continua indo pra nexus antigo entender o recorte; `sizes`
        // (plural) é o que o nexus novo usa, e vence quando os dois chegam.
        size: params.size,
        sizes: params.sizes?.length ? params.sizes.join(",") : undefined,
        dateFrom: params.dateFrom || undefined,
        dateTo: params.dateTo || undefined,
        includeProducts: f?.includeProducts?.length ? f.includeProducts.join(",") : undefined,
        excludeProducts: f?.excludeProducts?.length ? f.excludeProducts.join(",") : undefined,
        soUnicos: f?.soUnicos ? "true" : undefined,
        black: f?.black ? "1" : undefined,
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Datas de emissão da fila (seletor "Data" do posvenda) + LOTE da operadora
// ---------------------------------------------------------------------------

/**
 * O contrato dos endpoints novos (lote/datas) foi escrito com
 * `mode=normal|mixed`; o resto da separação usa o `separationModeSchema` do
 * nexus, que é `normal|total`. Enquanto os dois nomes convivem no cutover,
 * mandamos o nome canônico e, se o servidor recusar o VALOR (400/422 do zod),
 * repetimos uma vez com `mixed`. Cai fora sozinho quando o nexus fechar o nome.
 */
function comModo<T>(mode: SeparationMode, chamar: (m: string) => Promise<T>): Promise<T> {
  return chamar(mode).catch((e: unknown) => {
    const recusaDeValor = e instanceof ApiError && (e.status === 400 || e.status === 422);
    if (mode === "total" && recusaDeValor) return chamar("mixed");
    throw e;
  });
}

export type QueueDate = {
  /** YYYY-MM-DD (emissão, America/Sao_Paulo). */
  date: string;
  count: number;
};

export type QueueDatesResponse = {
  dates: QueueDate[];
  /** Pedidos da fila inteira (o "Todos (637)" do seletor). */
  total: number;
  /** Pedidos sem data de emissão — não cabem em nenhuma linha do seletor. */
  semData: number;
};

/**
 * Datas de emissão presentes na fila, com contagem por dia — é o dropdown
 * "Data" do posvenda. Escolher uma data vira `dateFrom = dateTo` nos demais
 * endpoints. 404 = nexus antigo (o seletor some, a fila segue completa).
 */
export function getQueueDates(params: {
  mode: SeparationMode;
  size?: string;
  /** BUCKET da fila — mesma semântica do lote. */
  sizes?: string[];
  filters?: QueueFilters;
  canal?: CanalSeparacao;
}): Promise<QueueDatesResponse> {
  const f = params.filters;
  return comModo(params.mode, (mode) =>
    apiRequest<QueueDatesResponse>("/separacao/queue-dates", {
      query: {
        mode,
        canal: canalQuery(params.canal),
        size: params.size,
        sizes: params.sizes?.length ? params.sizes.join(",") : undefined,
        includeProducts: f?.includeProducts?.length ? f.includeProducts.join(",") : undefined,
        excludeProducts: f?.excludeProducts?.length ? f.excludeProducts.join(",") : undefined,
        soUnicos: f?.soUnicos ? "true" : undefined,
        black: f?.black ? "1" : undefined,
      },
    }),
  );
}

/** Lote da operadora + quantos ainda estão na fila sem dono. */
export type LoteResponse = {
  orders: Order[];
  /** Ausente no modo degradado (nexus sem `/separacao/lote`). */
  fila?: { restantes: number };
  /**
   * Ids de TODO pedido SEM `listaEm` no lote dela depois da chamada (nexus
   * 15/10): a "lista em montagem", o que entrou agora mais o que já estava
   * sem lista. Com `novaLista` é exatamente o recorte que vira a folha nova.
   * Ausente = nexus anterior; nunca assumir que veio.
   */
  novos?: string[];
  /**
   * Resposta PARCIAL (nexus com `conhecidos`): `orders` traz só os pedidos novos
   * ou que mudaram e `ids` é a lista COMPLETA e ORDENADA do lote. Ausente =
   * nexus antigo (resposta completa, `orders` é o lote inteiro); nunca assumir
   * que veio. Quem mescla é `mesclarLote` (`lib/loteParcial.ts`).
   */
  ids?: string[];
  parcial?: boolean;
};

/**
 * Puxa/repõe o LOTE da operadora: IDEMPOTENTE — devolve TODOS os pedidos em
 * aberto dela nessa fila e completa o que faltar até o alvo. Chamar ao entrar
 * na fila, depois de cada complete/release e no `queue.changed`.
 *
 * **Quem decide o tamanho é o SERVIDOR** desde a 0.9.3: a configuração
 * `separacao_lote_tamanho` (Configurações do Nexus → Separação), que é POR
 * MODO — 10 nos puros, 50 nos mistos. O app não manda mais `quantidade`:
 * mandar seria um teto a mais (o `10` fixo das 0.9.0–0.9.3 travava o lote de
 * mistos em 10) e a coordenação perderia o controle do número sem publicar uma
 * versão nova do desktop.
 *
 * A resposta é o RETRATO ATUAL do lote dela nessa fila, e pode vir MENOR do
 * que o que ela tinha: quando a fila esgota, o servidor redistribui os pedidos
 * NÃO INICIADOS entre quem está separando (ver `iniciarSeparacao`). Por isso a
 * tela substitui a sidebar inteira pela resposta, nunca faz merge.
 */
export function claimLote(params: {
  mode: SeparationMode;
  sizes: string[];
  filters?: QueueFilters;
  /**
   * NOVA LISTA de mistos (15/10): só vale em `mode: "total"`. O alvo do lote
   * passa a contar SÓ os pedidos sem `listaEm` (a lista em montagem), então o
   * servidor puxa até o alvo de pedidos NOVOS mesmo com a lista anterior
   * ainda na mesa, e devolve os ids deles em `novos`. 409
   * `limite_listas_abertas` quando ela já tem o máximo de listas impressas em
   * aberto. Nexus antigo ignora o campo: volta sem `novos` e sem pedido novo.
   */
  novaLista?: boolean;
  /**
   * Teto de pedidos do lote (06/11, Nicole via Roger: 200 era grande demais),
   * só nos mistos. O nexus usa `min(quantidade, config)` — a configuração dele
   * continua sendo o máximo. Sem o campo, vale a configuração. Nexus antigo
   * ignora.
   */
  quantidade?: number;
  /** Canal da fila (só enviado quando `mercado_livre`). */
  canal?: CanalSeparacao;
  /**
   * Pedidos que o app já tem em memória (`id` + `updatedAt`): o nexus responde
   * PARCIAL, só com o que é novo ou mudou (mais `ids`/`parcial`). Só vai no
   * body quando não vazio; nexus antigo ignora e responde o lote inteiro.
   */
  conhecidos?: { id: string; v: string }[];
}): Promise<LoteResponse> {
  return comModo(params.mode, (mode) =>
    apiRequest<LoteResponse>("/separacao/lote", {
      method: "POST",
      body: {
        // Sem `quantidade`: o alvo é a configuração do nexus, por modo. Com
        // ela (só mistos) vai como TETO opcional.
        mode,
        sizes: params.sizes,
        // Com Filtro Mistos o nexus ignora `quantidade` (puxa tudo que casa): não manda.
        ...(params.quantidade !== undefined && !params.filters?.mistosProdutos?.length
          ? { quantidade: params.quantidade }
          : {}),
        ...filtersBody(params.filters),
        ...(params.novaLista ? { novaLista: true } : {}),
        ...(params.conhecidos?.length ? { conhecidos: params.conhecidos } : {}),
        ...canalBody(params.canal),
      },
    }),
  ).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return loteDegradado(params);
    throw e;
  });
}

/** Corpo do 409 `limite_listas_abertas` do `claimLote` com `novaLista` (null se é outro erro). */
export function limiteListasAbertas(e: unknown): { message: string; listasAbertas: number | null; limite: number | null } | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== "object") return null;
  const b = e.body as Record<string, unknown>;
  if (b.error !== "limite_listas_abertas") return null;
  const listasAbertas = typeof b.listasAbertas === "number" ? b.listasAbertas : null;
  const limite = typeof b.limite === "number" ? b.limite : null;
  const message =
    listasAbertas !== null && limite !== null
      ? `Você já tem ${listasAbertas} ${listasAbertas === 1 ? "lista" : "listas"} em aberto (limite ${limite}). Conclua uma lista ou chame o supervisor para devolver uma antes de tirar outra.`
      : typeof b.message === "string" && b.message.trim()
        ? b.message
        : "Você já tem o máximo de listas impressas em aberto. Conclua uma lista ou chame o supervisor para devolver uma antes de tirar outra.";
  return { message, listasAbertas, limite };
}

/** Corpo do 409 `mistos_produto_reservado` do `lote`/`claim-mixed` (produto do Filtro Mistos já é de outra operadora; null se é outro erro). */
export function mistosProdutoReservado(e: unknown): { termo: string | null; operadora: string | null } | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== "object") return null;
  const b = e.body as Record<string, unknown>;
  if (b.error !== "mistos_produto_reservado") return null;
  const op = b.operadora && typeof b.operadora === "object" ? (b.operadora as Record<string, unknown>) : null;
  return {
    termo: typeof b.termo === "string" ? b.termo : null,
    operadora: op && typeof op.nome === "string" && op.nome.trim() ? op.nome : null,
  };
}

/**
 * Nexus AINDA sem `/separacao/lote` (app atualizou antes da API): cai no claim
 * de um pedido só. A operadora continua separando — lote de um, sem "faltam X"
 * — em vez de olhar pra uma tela de erro. O app se atualiza sozinho em todas
 * as estações, então as duas ordens de deploy têm que funcionar.
 */
async function loteDegradado(params: {
  mode: SeparationMode;
  sizes: string[];
  filters?: QueueFilters;
  canal?: CanalSeparacao;
}): Promise<LoteResponse> {
  const { order } =
    params.mode === "total"
      ? await claimNextMixed(params.sizes, params.filters, params.canal)
      : await claimNext(params.sizes, params.filters, params.canal);
  return { orders: order ? [order] : [] };
}

/**
 * Marca no servidor que ELA ABRIU o pedido pra conferir
 * (`orders.iniciado_em`). É o que trava a redistribuição: quando a fila acaba
 * e outra estação entra, o servidor só pode tirar dela os pedidos que ainda
 * NÃO foram iniciados — as peças de um pedido iniciado já estão na bancada.
 *
 * Idempotente no servidor (o primeiro carimbo vale) e best-effort aqui: falha
 * de rede não pode travar a conferência, e a tela repete a chamada quando o
 * pedido volta pra mesa. 404 = nexus anterior a 26/08 (sem a rota) — o app
 * segue funcionando, só sem a proteção.
 */
export function iniciarSeparacao(orderId: string): Promise<{ id: string; iniciadoEm: string } | null> {
  return apiRequest<{ id: string; iniciadoEm: string }>(`/separacao/${orderId}/iniciar`, {
    method: "POST",
    body: {},
  }).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
}

/**
 * Todos os pedidos em aberto da operadora, de qualquer fila — usado ao abrir o
 * módulo pra oferecer "retomar" (troca de estação, app fechado no meio).
 */
export function getMeusPedidos(): Promise<{ orders: Order[] }> {
  return apiRequest<{ orders: Order[] }>("/separacao/meus-pedidos");
}

// ---------------------------------------------------------------------------
// Entrega em mãos (15/10) — pedidos marcados no Nexus que a Luana entrega
// pessoalmente. Ficam fora da fila automática; a mesa pega um pelo clique.
// ---------------------------------------------------------------------------

/** Qualquer status do pedido: marcado antes de faturar aparece na lista
 *  (`invoiced`, `received`, `processing`, `on_hold`…) esperando o Tiny. Só
 *  `ready` tem o botão "Separar". `string` de propósito: o nexus pode mandar
 *  status que este app ainda não conhece. */
export type EntregaEmMaosStatus = OrderStatus | (string & {});

export type EntregaEmMaosPedido = {
  orderId: string;
  numero: string | null;
  clienteNome: string | null;
  yampiOrderNumber: string | null;
  status: EntregaEmMaosStatus;
  itens: { nome: string | null; tamanho: string | null; quantidade: number }[];
  totalPecas: number;
  /** `sub` de quem está separando (status `separating`). */
  claimedBy: string | null;
  claimedPorNome: string | null;
  separadoEm: string | null;
  separadoPorNome: string | null;
  marcadoEm: string;
  marcadoPorNome: string | null;
};

export type EntregaEmMaosResponse = {
  /** Marcados em aberto (ready/separating) + os concluídos de HOJE, por `marcadoEm`. */
  pedidos: EntregaEmMaosPedido[];
  /** Números marcados que ainda não entraram do Tiny (o app só mostra a contagem). */
  pendentes?: unknown[];
};

/**
 * Lista da aba "Entrega em mãos". `null` = nexus sem a rota (404): a tela
 * esconde a seção, mesmo padrão do widget da gaiola na expedição.
 */
export function getEntregaEmMaos(): Promise<EntregaEmMaosResponse | null> {
  return apiRequest<EntregaEmMaosResponse>("/separacao/entrega-em-maos").catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
}

/**
 * Panorama da Separação ("onde estão os pedidos"): contrato em
 * `NEXUS_PANORAMA.md`. Uma chamada cobre os dois canais e todas as filas.
 */
export type PanoramaOperadora = {
  /** `sub` do Cognito (compara com o da sessão pra marcar "Você"). */
  sub: string;
  nome: string | null;
  pedidos: number;
  pecas: number;
  /** Quantos desses pedidos estão presos em lista impressa. */
  naLista: number;
  /** Menor `claimedAt` (ISO) entre esses pedidos. */
  desde: string | null;
  /** Números dos pedidos, ordem de claim, no máximo 60. */
  numeros: string[];
};

export type PanoramaFila = {
  canal: CanalSeparacao;
  modo: "puro" | "mistos";
  /** Tamanho predominante CRU; `null` = sem tamanho reconhecido. */
  tamanho: string | null;
  aguardando: number;
  operadoras: PanoramaOperadora[];
};

export type PanoramaResponse = {
  geradoEm: string;
  filas: PanoramaFila[];
};

/** `GET /separacao/panorama`. `null` = nexus sem a rota (404): a tela não mostra o painel. */
export function getPanorama(): Promise<PanoramaResponse | null> {
  return apiRequest<PanoramaResponse>("/separacao/panorama").catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
}

/**
 * Pega UM pedido específico pra mesa da conta logada (`POST /separacao/claim-order`).
 * É o único jeito de pegar um pedido de entrega em mãos: o `/lote` nunca o
 * puxa. O pedido fica `separating` com ela e passa a vir no `meus-pedidos`;
 * no `/lote` só vem se a mesa estiver no mesmo modo/tamanho dele, por isso a
 * tela usa o `order` desta resposta direto. 409 `pedido_indisponivel` quando
 * outra estação levou (ver `pedidoIndisponivel`).
 */
export function claimOrder(orderId: string, canal?: CanalSeparacao): Promise<ClaimResponse> {
  return apiRequest<ClaimResponse>("/separacao/claim-order", {
    method: "POST",
    // Só vai com canal explícito: `separarEmMaos` (entrega em mãos) não envia.
    body: { orderId, ...(canal ? { canal } : {}) },
  });
}

/** Corpo do 409 `pedido_indisponivel` do `claimOrder` (null se é outro erro). */
export function pedidoIndisponivel(e: unknown): { message: string; status: string | null; motivo: string | null } | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== "object") return null;
  const b = e.body as Record<string, unknown>;
  if (b.error !== "pedido_indisponivel") return null;
  return {
    message:
      typeof b.message === "string" && b.message.trim()
        ? b.message
        : "Esse pedido não está mais disponível: outra mesa pegou ou ele saiu da lista.",
    status: typeof b.status === "string" ? b.status : null,
    motivo: typeof b.motivo === "string" ? b.motivo : null,
  };
}

/**
 * Devolve pedidos do lote pra fila. Sem `orderIds` = todos os em aberto — é o
 * que roda ao sair da fila (voltar ao menu, trocar de fila, logout).
 */
/**
 * Devolve pedidos da mesa pra fila. Pedido com LISTA IMPRESSA só volta se
 * `incluirLista: true` (ação explícita da operadora) — a API ignora os
 * outros (nexus #218): logout, bloqueio e "sair da fila" mandam os ids e a
 * lista fica presa com quem imprimiu, até a virada do dia.
 */
export function devolverLote(
  orderIds?: string[],
  opts?: {
    incluirLista?: boolean;
    /**
     * Lista impressa antes da virada do dia: quem não é supervisor só solta
     * com a chave dele (mesmo `liberacao` do complete — PIN validado no
     * nexus, que responde 409 `lista_impressa` sem ela).
     */
    liberacao?: LiberacaoSupervisor;
  },
): Promise<{ devolvidos: number }> {
  return apiRequest<{ devolvidos: number }>("/separacao/lote/devolver", {
    method: "POST",
    body: {
      ...(orderIds && orderIds.length > 0 ? { orderIds } : {}),
      ...(opts?.incluirLista ? { incluirLista: true } : {}),
      ...(opts?.liberacao ? { liberacao: opts.liberacao } : {}),
    },
  }).catch(async (e: unknown) => {
    // Degradação (nexus sem o endpoint): devolve um a um os ids que o caller
    // conhece. Sem ids não há o que fazer aqui — o janitor recupera.
    if (!(e instanceof ApiError) || e.status !== 404) throw e;
    if (!orderIds || orderIds.length === 0) return { devolvidos: 0 };
    const rs = await Promise.allSettled(orderIds.map((id) => releaseSeparacao(id)));
    return { devolvidos: rs.filter((r) => r.status === "fulfilled").length };
  });
}

export type MotivoMantidoEmFalta = "iniciado" | "sem_peca_em_falta" | "nao_e_seu" | "ocupado";

export type DevolverEmFaltaResposta = {
  devolvidos: number;
  ids: string[];
  mantidos: { id: string; motivo: MotivoMantidoEmFalta }[];
};

/**
 * Devolve pra fila os pedidos do lote com peça em falta no galpão (sem PIN).
 * O nexus confere cada um e só devolve o que não foi iniciado. 404 da rota →
 * `null` (nexus sem a rota: a mesa esconde o botão).
 */
export async function devolverEmFalta(orderIds: string[]): Promise<DevolverEmFaltaResposta | null> {
  try {
    const r = await apiRequest<Partial<DevolverEmFaltaResposta>>("/separacao/lote/devolver-em-falta", {
      method: "POST",
      body: { orderIds: orderIds.slice(0, 500) },
    });
    return {
      devolvidos: typeof r.devolvidos === "number" ? r.devolvidos : (r.ids?.length ?? 0),
      ids: Array.isArray(r.ids) ? r.ids : [],
      mantidos: Array.isArray(r.mantidos) ? r.mantidos : [],
    };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * LISTA IMPRESSA: avisa o nexus que a folha de picking destes pedidos saiu na
 * impressora. A partir daí eles ficam PRESOS na mesa da operadora — o janitor
 * de 15 min não devolve e o rebalanceamento não realoca —, porque a coleta dos
 * mistos leva o dia e a lista já está circulando no galpão.
 *
 * `escopo`/`filtros`/`secoes` são ADITIVOS (02/09, incidente da lista sem
 * volta): viram o snapshot em `separacao_listas`, pro pedido que sumir da mesa
 * antes de embalar poder voltar pela lista impressa (`services/listas.ts`).
 * Sem eles (ou em nexus antigo) o carimbo continua funcionando — só não fica
 * lista pra recuperar depois.
 *
 * Best-effort: nexus antigo (404) simplesmente não tem o carimbo, e o pior caso
 * é o comportamento de antes. Nunca vira erro na cara de quem já imprimiu.
 */
export function marcarListaImpressa(params: {
  orderIds: string[];
  /** O recorte que a operadora estava vendo ao imprimir. */
  escopo?: "lote" | "secao";
  /** Filtros ativos no app no momento da impressão. */
  filtros?: unknown;
  /** Documento agregado como impresso (picking geral), sem o base64 do PDF. */
  secoes?: unknown;
}): Promise<{ presos: number; listaId: string | null }> {
  if (params.orderIds.length === 0) return Promise.resolve({ presos: 0, listaId: null });
  return apiRequest<{ presos: number; listaId: string | null }>("/separacao/lote/lista", {
    method: "POST",
    body: params,
  }).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return { presos: 0, listaId: null };
    throw e;
  });
}

// ---------------------------------------------------------------------------
// Rupturas — "Itens faltantes" (o botão do posvenda legado)
// ---------------------------------------------------------------------------

/** Um item que faltou na prateleira, com a quantidade que faltou. */
export type ItemFaltante = {
  orderItemId: string;
  quantidade: number;
};

export type CriarRupturaResponse = {
  /** `true` quando o pedido saiu da fila (virou `on_hold` e soltou o claim). */
  pedidoEmEspera?: boolean;
  pedidoStatus?: OrderStatus;
  webhookStatus?: number | string;
};

/**
 * Marca itens FALTANTES de um pedido — o "ITENS FALTANTES" do pós-venda
 * legado. O servidor registra a ruptura, TIRA o pedido da fila (`on_hold`),
 * solta o claim e avisa o cliente pelo webhook do chat; o app repõe o lote em
 * seguida. Quem resolve é a supervisão, na tela de Rupturas do Nexus.
 */
export function criarRuptura(params: {
  orderId: string;
  itens: ItemFaltante[];
  observacao?: string;
}): Promise<CriarRupturaResponse> {
  return apiRequest<CriarRupturaResponse>("/separacao/rupturas", {
    method: "POST",
    body: {
      orderId: params.orderId,
      itens: params.itens.map((i) => ({ orderItemId: i.orderItemId, quantidade: i.quantidade })),
      ...(params.observacao?.trim() ? { observacao: params.observacao.trim() } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Histórico da operadora (paridade com o "Histórico" do posvenda)
// ---------------------------------------------------------------------------

export type HistoryOrder = {
  id: string;
  numero: string | null;
  clienteNome: string | null;
  dataEmissao: string | null;
  separatedAt: string;
  prioritario: boolean;
  predominantSize: string | null;
  separationMode: SeparationMode;
  channel: OrderChannel | null;
  status: OrderStatus;
  itemCount: number;
  rfidTags: string[];
  items: OrderItem[];
};

export type HistoryResponse = {
  items: HistoryOrder[];
  total: number;
  /** Totais do período filtrado INTEIRO (não só da página). */
  totals: { pedidos: number; itens: number; tags: number };
};

/** Pedidos separados PELO ATOR logado (busca + período sobre `separated_at`). */
export function getHistory(params: {
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}): Promise<HistoryResponse> {
  return apiRequest<HistoryResponse>("/separacao/history", {
    query: {
      q: params.q || undefined,
      dateFrom: params.dateFrom || undefined,
      dateTo: params.dateTo || undefined,
      limit: params.limit?.toString(),
      offset: params.offset?.toString(),
    },
  });
}

/** Item que faltou no RFID quando o supervisor liberou (auditoria). */
export type LiberacaoFaltante = {
  itemId: string;
  nome: string | null;
  tamanho: string | null;
  faltam: number;
};

/** Credencial de liberação de supervisor (validada server-side no nexus). */
export type LiberacaoSupervisor = {
  supervisorId: string;
  pin: string;
  motivo: string;
  faltantes: LiberacaoFaltante[];
};

export type SupervisorInfo = { id: string; nome: string; temPin: boolean };

/** Resolução EPC→peça que o APP fez (nuvem iTAG → nexus → SGTIN), enviada no
 *  complete. O nexus resolve só pelo `rfid_epc_inventory` dele; quando o EPC
 *  não está na réplica (peça surpresa recém-etiquetada, sync atrasado) ele não
 *  enxerga a leitura e recusa com `liberacao_necessaria` mesmo com a peça certa
 *  na mesa (go-live XG, 21/08/2026). Com isto o servidor tem como usar a
 *  resolução do app de fallback (e alimentar o inventário). Campo extra é
 *  ignorado por nexus antigo (zod não-strict). */
export type LeituraResolvida = {
  epc: string;
  ean13: string;
  sku: string | null;
  size: string | null;
  name: string | null;
  /** Ver `FonteResolucao` — o nexus só corrige o inventário com `itag`/`itag_espelho`. */
  fonte?: FonteResolucao;
};

/** `EpcLookupItem` → `LeituraResolvida` (o que vai no complete/ship). */
export function leituraDe(epc: string, l: EpcLookupItem): LeituraResolvida {
  return { epc, ean13: l.ean13, sku: l.sku, size: l.size, name: l.name ?? null, fonte: l.fonte };
}

export function completeSeparacao(
  orderId: string,
  rfidTags: string[],
  liberacao?: LiberacaoSupervisor,
  leituras?: LeituraResolvida[],
): Promise<Order> {
  return apiRequest<Order>(`/separacao/${orderId}/complete`, {
    method: "POST",
    body: {
      rfidTags,
      ...(liberacao ? { liberacao } : {}),
      ...(leituras && leituras.length > 0 ? { leituras } : {}),
    },
  });
}

/** Supervisores disponíveis pro fluxo de liberação (picker da estação). */
export function getSupervisores(): Promise<{ supervisores: SupervisorInfo[] }> {
  return apiRequest<{ supervisores: SupervisorInfo[] }>("/separacao/supervisores");
}

/** Define/troca o PIN do supervisor — server-side, vale em toda estação na hora. */
export function alterarPinSupervisor(req: {
  supervisorId: string;
  pinAtual?: string;
  pinNovo: string;
}): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>("/separacao/supervisor-pin", { method: "POST", body: req });
}

/** Motivo pra soltar UM pedido de lista impressa sem PIN (nexus 05/11). */
export type MotivoSoltar = "falta_peca" | "outro";
export type ReleaseBody = { motivo: MotivoSoltar; observacao?: string };
/** Resposta do release: os campos novos só vêm de Nexus com suporte. */
export type ReleaseResponse = Order & {
  soltoDaLista?: boolean;
  listaEm?: string | null;
  restantesNaLista?: number;
};

export function releaseSeparacao(orderId: string, body?: ReleaseBody): Promise<ReleaseResponse> {
  return apiRequest<ReleaseResponse>(`/separacao/${orderId}/release`, { method: "POST", body: body ?? {} });
}

/** GET com query string: acima de ~100 EPCs (25 chars cada) a URL passa dos
 *  limites do API Gateway e volta 4xx genérico — chunka e junta. */
const EPC_LOOKUP_CHUNK = 100;
export async function epcLookup(epcs: string[]): Promise<{ items: EpcLookupItem[] }> {
  const items: EpcLookupItem[] = [];
  for (let i = 0; i < epcs.length; i += EPC_LOOKUP_CHUNK) {
    const chunk = epcs.slice(i, i + EPC_LOOKUP_CHUNK);
    const r = await apiRequest<{
      items: Array<Omit<EpcLookupItem, "fonte"> & { nome?: string | null; fonte?: "itag_espelho" | "inventario" }>;
    }>("/separacao/epc-lookup", { query: { epcs: chunk.join(",") } });
    // O nexus manda o nome como `nome` — até 0.9.38 o app lia `name` e a peça
    // resolvida por aqui aparecia sem nome na mesa. `fonte` (nexus ≥ 26/10):
    // `itag_espelho` é a etiqueta impressa; ausente/`inventario` é o cache
    // ruidoso de sempre (`nexus`).
    for (const it of r.items) {
      items.push({
        ...it,
        name: it.name ?? it.nome ?? null,
        fonte: it.fonte === "itag_espelho" ? "itag_espelho" : "nexus",
      });
    }
  }
  return { items };
}

/** Permissão exigida pra operar a fila (o ator dev com `*` passa). */
export function canOperateSeparacao(me: Me): boolean {
  return me.permissions.includes("*") || me.permissions.includes("separacao:operate");
}
