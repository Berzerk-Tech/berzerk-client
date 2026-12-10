// Filtro do galpão (12/2026, pedido do Lucas). Só a supervisão abre (curadoria
// da separação ou admin): marca produto × tamanho em falta e, ao aplicar, vale
// pra todas as estações. Duas telas:
// - "O que faltou": uma linha por produto (igual ao Estoque da loja) com
//   P M G GG XG; clicou no tamanho que não tem, ficou vermelho.
// - "Por tamanho": escolhe o tamanho e vê a grade de fotos com quantos pedidos
//   cada peça trava.
// Nada vai pro Nexus até "Aplicar no galpão".
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  adicionarExclusaoGlobal,
  getExclusoesGlobais,
  removerExclusaoGlobal,
  type ExclusoesGlobais,
} from "../services/exclusoesGlobais";
import { getQueueCounts, getQueueProducts, type CanalSeparacao } from "../services/orders";
import { queueFor } from "../lib/filas";
import { chaveMisto, produtoDe } from "../lib/mistos";
import {
  TAMANHOS_GALPAO,
  chavePar,
  paresEmFalta,
  pedidosTravados,
  planejarGalpao,
  presosPorPar,
  produtoDaTela,
  produtoDoTermo,
  tipoDoProduto,
  type TamanhoGalpao,
} from "../lib/filtroGalpao";

type Tela = "faltou" | "tamanho";

type Produto = {
  chave: string;
  nome: string;
  imagem: string | null;
  /** Pedidos LIVRES na fila por tamanho (os presos vêm da lista do galpão). */
  pedidos: Partial<Record<TamanhoGalpao, number>>;
  /** Nome que o Nexus usa pra esse tamanho, quando difere do `nome` (cor depois do tamanho). */
  nexus: Partial<Record<TamanhoGalpao, string>>;
};

type Props = {
  exclusoesIniciais: ExclusoesGlobais | null;
  canal?: CanalSeparacao;
  onSalvando?: (salvando: boolean) => void;
  /** Lista nova do galpão depois de aplicar. */
  onAplicado: (lista: ExclusoesGlobais) => void;
  onAviso?: (msg: string) => void;
  onClose: () => void;
};

const fmt = (n: number) => n.toLocaleString("pt-BR");

export function FiltroGalpaoModal({ exclusoesIniciais, canal, onSalvando, onAplicado, onAviso, onClose }: Props) {
  const [lista, setLista] = useState<ExclusoesGlobais | null>(exclusoesIniciais);
  const [produtos, setProdutos] = useState<Produto[] | null>(null);
  const [livres, setLivres] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tela, setTela] = useState<Tela>("faltou");
  const [tam, setTam] = useState<TamanhoGalpao>("G");
  const [busca, setBusca] = useState("");
  const [soFalta, setSoFalta] = useState(false);
  const [tipo, setTipo] = useState<string | null>(null);
  const [aplicando, setAplicando] = useState(false);

  const termos = useMemo(() => lista?.termos ?? [], [lista]);
  const salvos = useMemo(() => paresEmFalta(termos), [termos]);
  const [marcados, setMarcados] = useState<Set<string>>(() => paresEmFalta(exclusoesIniciais?.termos ?? []));
  const presos = useMemo(() => presosPorPar(termos), [termos]);

  // Lista fresca do galpão (outra estação pode ter mexido) + a fila por tamanho.
  useEffect(() => {
    let vivo = true;
    void getExclusoesGlobais()
      .then((l) => {
        if (!vivo || !l) return;
        setLista(l);
        setMarcados(paresEmFalta(l.termos));
      })
      .catch(() => {
        /* fica a lista que veio da mesa */
      });
    void (async () => {
      try {
        const counts = await getQueueCounts(undefined, canal);
        if (!vivo) return;
        setLivres(
          Object.values(counts.sizes).reduce((a, n) => a + n, 0) + (counts.mixed ?? 0),
        );
        const chaves = Object.keys(counts.sizes).map((k) => k.trim().toUpperCase());
        const porChave = new Map<string, Produto>();
        for (const q of TAMANHOS_GALPAO) {
          const sizes = Array.from(new Set([q, ...chaves.filter((k) => queueFor(k) === q)]));
          const r = await getQueueProducts({ mode: "normal", size: q, sizes, canal });
          if (!vivo) return;
          for (const p of r.products) {
            const doNexus = p.produto?.trim() || produtoDe(p.nome, p.tamanho);
            const nome = produtoDaTela(doNexus, p.tamanho, q);
            const chave = chaveMisto(nome);
            const atual = porChave.get(chave) ?? { chave, nome, imagem: null, pedidos: {}, nexus: {} };
            if (doNexus !== nome) atual.nexus[q] = atual.nexus[q] ?? doNexus;
            atual.imagem = atual.imagem ?? p.imagemUrl;
            atual.pedidos[q] = (atual.pedidos[q] ?? 0) + p.pedidos;
            porChave.set(chave, atual);
          }
        }
        setProdutos([...porChave.values()]);
      } catch (e) {
        if (vivo) setErro(e instanceof Error ? e.message : "Não deu pra carregar a fila.");
      }
    })();
    return () => {
      vivo = false;
    };
  }, [canal]);

  // Produto que está em falta em TODOS os tamanhos some da fila: entra pela lista do galpão.
  const todos = useMemo(() => {
    const m = new Map<string, Produto>((produtos ?? []).map((p) => [p.chave, p]));
    for (const t of termos) {
      const nome = produtoDoTermo(t);
      const chave = chaveMisto(nome);
      if (!m.has(chave)) m.set(chave, { chave, nome, imagem: null, pedidos: {}, nexus: {} });
    }
    return [...m.values()];
  }, [produtos, termos]);
  // chave → nome; e par → nome do Nexus quando o tamanho fica no meio do nome.
  const nomes = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of todos) {
      m.set(p.chave, p.nome);
      for (const [t, n] of Object.entries(p.nexus)) if (n) m.set(chavePar(p.nome, t as TamanhoGalpao), n);
    }
    return m;
  }, [todos]);
  const porChave = useMemo(() => new Map(todos.map((p) => [p.chave, p])), [todos]);
  // Tipos de produto (Oversized, Regata…) pra filtrar a lista, do mais comum pro menos.
  const tipos = useMemo(() => {
    const c = new Map<string, number>();
    for (const p of todos) {
      const t = tipoDoProduto(p.nome);
      c.set(t, (c.get(t) ?? 0) + 1);
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"));
  }, [todos]);

  const pedidosDe = (p: Produto, t: TamanhoGalpao): number => {
    const par = chavePar(p.nome, t);
    return salvos.has(par) ? presos.get(par) ?? 0 : p.pedidos[t] ?? 0;
  };
  const temTamanho = (p: Produto, t: TamanhoGalpao) =>
    (p.pedidos[t] ?? 0) > 0 || salvos.has(chavePar(p.nome, t)) || marcados.has(chavePar(p.nome, t));

  const alternar = (p: Produto, t: TamanhoGalpao) => {
    const par = chavePar(p.nome, t);
    setMarcados((prev) => {
      const novo = new Set(prev);
      if (novo.has(par)) novo.delete(par);
      else novo.add(par);
      return novo;
    });
  };

  const q = busca.trim().toLowerCase();
  const passa = (p: Produto) => (!q || p.nome.toLowerCase().includes(q)) && (!tipo || tipoDoProduto(p.nome) === tipo);
  const emFalta = (p: Produto) => TAMANHOS_GALPAO.some((t) => marcados.has(chavePar(p.nome, t)));
  const linhas = todos
    .filter((p) => passa(p) && (!soFalta || emFalta(p)))
    .sort((a, b) => Number(emFalta(b)) - Number(emFalta(a)) || a.nome.localeCompare(b.nome, "pt-BR"));
  const cards = todos
    .filter((p) => temTamanho(p, tam))
    .filter((p) => passa(p) && (!soFalta || marcados.has(chavePar(p.nome, tam))))
    .sort(
      (a, b) =>
        Number(marcados.has(chavePar(b.nome, tam))) - Number(marcados.has(chavePar(a.nome, tam))) ||
        pedidosDe(b, tam) - pedidosDe(a, tam),
    );

  const plano = useMemo(() => planejarGalpao(termos, marcados, nomes), [termos, marcados, nomes]);
  const mudancas = plano.adicionar.length + plano.remover.length;
  const travados = pedidosTravados(termos);
  // Prévia: como fica o "Pedidos travados" se aplicar o que está marcado agora.
  const pedidosDoPar = (par: string, t: TamanhoGalpao) => {
    const p = porChave.get(par.slice(0, par.lastIndexOf("|")));
    return p ? pedidosDe(p, t) : 0;
  };
  const previstos = Math.max(
    0,
    travados -
      plano.remover.reduce((a, t) => a + (t.pedidosPresos?.total ?? 0), 0) +
      plano.adicionar.reduce((a, x) => a + pedidosDoPar(x.par, x.tamanho), 0),
  );
  const diff = previstos - travados;
  const desligada = lista?.ativa === false;
  const soLeitura = desligada || lista?.podeEditar === false;

  const aplicar = async () => {
    if (mudancas === 0 || aplicando) return;
    setAplicando(true);
    onSalvando?.(true);
    let ultima: ExclusoesGlobais | null = null;
    let falhas = 0;
    try {
      for (const t of plano.remover) {
        try {
          ultima = (await removerExclusaoGlobal(t.id)) ?? ultima;
        } catch {
          falhas++;
        }
      }
      for (const a of plano.adicionar) {
        try {
          ultima = (await adicionarExclusaoGlobal(a.produto, a.tamanho)) ?? ultima;
        } catch {
          falhas++;
        }
      }
      const fresca = (await getExclusoesGlobais().catch(() => null)) ?? ultima;
      if (fresca) onAplicado(fresca);
      if (falhas > 0) onAviso?.(`${falhas} ${falhas === 1 ? "mudança não foi salva" : "mudanças não foram salvas"} no galpão. Abra o filtro de novo pra conferir.`);
      onClose();
    } finally {
      onSalvando?.(false);
      setAplicando(false);
    }
  };

  const contaTam = (t: TamanhoGalpao) => todos.filter((p) => marcados.has(chavePar(p.nome, t))).length;
  const travaTam = (t: TamanhoGalpao) =>
    todos.reduce((a, p) => a + (marcados.has(chavePar(p.nome, t)) ? pedidosDe(p, t) : 0), 0);

  return (
    <div style={overlay} onClick={onClose}>
      <div style={janela} role="dialog" aria-label="Filtro do galpão" onClick={(e) => e.stopPropagation()}>
        <div style={cab}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>Filtro do galpão</h2>
          <span style={selo}>Supervisão</span>
          <div style={abas} role="tablist">
            {(["faltou", "tamanho"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tela === t}
                style={{ ...aba, ...(tela === t ? abaOn : null) }}
                onClick={() => setTela(t)}
              >
                {t === "faltou" ? "O que faltou" : "Por tamanho"}
              </button>
            ))}
          </div>
          <button style={fechar} aria-label="Fechar" onClick={onClose}>
            ×
          </button>
        </div>

        <div style={kpis}>
          <div style={kpi}>
            <small style={kpiRot}>Pedidos no sistema</small>
            <b style={kpiNum}>{livres === null ? "…" : fmt(livres + travados)}</b>
            <span style={kpiSub}>na fila de separação</span>
          </div>
          <div style={{ ...kpi, ...kpiTravado }}>
            <small style={{ ...kpiRot, color: "var(--danger-text)" }}>Pedidos travados</small>
            <b style={{ ...kpiNum, color: "var(--danger-text)" }} data-testid="kpi-travados">
              {fmt(previstos)}
            </b>
            <span style={kpiSub}>
              {diff === 0
                ? "esperando peça em falta"
                : `ao aplicar (${diff > 0 ? "+" : "−"}${fmt(Math.abs(diff))}) · hoje ${fmt(travados)}`}
            </span>
          </div>
          <div style={kpi}>
            <small style={kpiRot}>Peças em falta</small>
            <b style={kpiNum}>{marcados.size}</b>
            <span style={kpiSub}>produto × tamanho</span>
          </div>
        </div>

        {desligada && (
          <div style={aviso}>
            A lista do galpão está desligada no Nexus ("Peças em falta valem pro galpão inteiro"). Ligue lá pra
            marcar daqui.
          </div>
        )}

        {tela === "tamanho" && (
          <div style={tamsRow}>
            {TAMANHOS_GALPAO.map((t) => {
              const n = contaTam(t);
              const trava = travaTam(t);
              return (
                <button key={t} style={{ ...tamBtn, ...(t === tam ? tamOn : null) }} onClick={() => setTam(t)}>
                  <span>{t}</span>
                  <small style={{ fontSize: 11, fontWeight: 800, opacity: trava ? 1 : 0.55, color: trava && t !== tam ? "var(--danger-text)" : undefined }}>
                    {trava ? `trava ${fmt(trava)} ped.` : "nada travado"}
                  </small>
                  {n > 0 && <span style={tamBadge}>{n}</span>}
                </button>
              );
            })}
          </div>
        )}

        <div style={barra}>
          <input
            style={buscaInput}
            placeholder="Buscar produto…"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, whiteSpace: "nowrap" }}>
            <input type="checkbox" checked={soFalta} onChange={(e) => setSoFalta(e.target.checked)} /> Só o que está em
            falta
          </label>
        </div>
        {tipos.length > 1 && (
          <div style={tiposRow}>
            {[null, ...tipos.map(([t]) => t)].map((t) => {
              const n = t === null ? todos.length : tipos.find(([x]) => x === t)?.[1] ?? 0;
              return (
                <button key={t ?? "*"} style={{ ...chip, ...(tipo === t ? chipOn : null) }} onClick={() => setTipo(t)}>
                  {t ?? "Todos"} <span style={{ opacity: 0.6 }}>{n}</span>
                </button>
              );
            })}
          </div>
        )}
        {tela === "faltou" && (
          <div style={dica}>
            Clique no tamanho que <b>não tem</b>: fica vermelho e, ao aplicar, os pedidos com ele saem da fila de todas
            as estações. Clique de novo pra voltar.
          </div>
        )}

        <div style={corpo}>
          {erro && <div style={aviso}>{erro}</div>}
          {!produtos && !erro && <div style={vazio}>Carregando a fila…</div>}
          {produtos && tela === "faltou" &&
            (linhas.length === 0 ? (
              <div style={vazio}>Nenhum produto encontrado.</div>
            ) : (
              linhas.map((p) => {
                const falta = TAMANHOS_GALPAO.filter((t) => marcados.has(chavePar(p.nome, t)));
                const trava = falta.reduce((a, t) => a + pedidosDe(p, t), 0);
                return (
                  <div key={p.chave} style={{ ...linha, ...(falta.length ? linhaFalta : null) }} data-produto={p.nome}>
                    <Foto src={p.imagem} tamanho={60} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 15 }}>{p.nome}</div>
                      <div style={{ fontSize: 12, marginTop: 3, color: falta.length ? "var(--danger-text)" : "var(--text-muted)", fontWeight: falta.length ? 700 : 400 }}>
                        {falta.length ? `${falta.join(", ")} em falta · trava ${trava} pedido${trava === 1 ? "" : "s"}` : "Tudo disponível"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      {TAMANHOS_GALPAO.map((t) => {
                        if (!temTamanho(p, t)) return <span key={t} style={{ ...pt, visibility: "hidden" }} />;
                        const on = marcados.has(chavePar(p.nome, t));
                        const n = pedidosDe(p, t);
                        return (
                          <button
                            key={t}
                            disabled={soLeitura}
                            aria-pressed={on}
                            aria-label={`${p.nome} ${t}${on ? " em falta" : ""}`}
                            style={{ ...pt, ...(on ? ptOn : null) }}
                            onClick={() => alternar(p, t)}
                          >
                            <b style={{ fontSize: 17, fontWeight: 900, textDecoration: on ? "line-through" : undefined }}>{t}</b>
                            <small style={{ fontSize: 10, fontWeight: 700, opacity: 0.8 }}>
                              {n} ped{n === 1 ? "" : "s"}
                            </small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            ))}
          {produtos && tela === "tamanho" &&
            (cards.length === 0 ? (
              <div style={vazio}>{soFalta ? `Nada em falta no ${tam}.` : "Nenhum produto encontrado."}</div>
            ) : (
              <div style={grade}>
                {cards.map((p) => {
                  const on = marcados.has(chavePar(p.nome, tam));
                  const n = pedidosDe(p, tam);
                  return (
                    <div key={p.chave} style={{ ...card, ...(on ? cardFalta : null) }}>
                      <div style={{ position: "relative" }}>
                        <Foto src={p.imagem} tamanho="100%" />
                        {on && <div style={faixa}>EM FALTA · trava {n} pedido{n === 1 ? "" : "s"}</div>}
                      </div>
                      <div style={{ fontWeight: 800, fontSize: 13, lineHeight: 1.2 }}>{p.nome} - {tam}</div>
                      {!on && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{n} pedido{n === 1 ? "" : "s"} na fila</div>}
                      <button
                        disabled={soLeitura}
                        title={on ? "A peça chegou: os pedidos voltam pra fila ao aplicar" : "Acabou essa peça: os pedidos com ela saem da fila ao aplicar"}
                        style={{ ...acaoCard, ...(on ? acaoVoltou : acaoFaltou) }}
                        onClick={() => alternar(p, tam)}
                      >
                        {on ? "Chegou, voltar pra fila" : "Marcar em falta"}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
        </div>

        <div style={rodape}>
          <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            {mudancas ? (
              <>
                <b>{mudancas}</b> mudança{mudancas === 1 ? "" : "s"} pra aplicar · vale pra todas as estações
              </>
            ) : (
              "Nada mudou."
            )}
          </span>
          <span style={{ flex: 1 }} />
          <button style={btnSec} onClick={onClose}>
            Cancelar
          </button>
          <button style={{ ...btnPri, opacity: mudancas && !soLeitura ? 1 : 0.45 }} disabled={!mudancas || soLeitura || aplicando} onClick={() => void aplicar()}>
            {aplicando ? "Aplicando…" : "Aplicar no galpão"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Foto({ src, tamanho }: { src: string | null; tamanho: number | string }) {
  const s: CSSProperties = {
    width: tamanho,
    height: typeof tamanho === "number" ? tamanho : undefined,
    aspectRatio: typeof tamanho === "number" ? undefined : "1 / 1",
    borderRadius: 10,
    objectFit: "cover",
    backgroundColor: "var(--bg-input)",
    flexShrink: 0,
    display: "block",
  };
  return src ? <img src={src} alt="" loading="lazy" style={s} /> : <div style={s} />;
}

const overlay: CSSProperties = { position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 };
const janela: CSSProperties = { width: 1040, maxWidth: "96vw", height: "min(780px, 92vh)", backgroundColor: "var(--bg-elevated)", border: "1px solid var(--border-strong)", borderRadius: 16, display: "flex", flexDirection: "column", overflow: "hidden", color: "var(--text)" };
const cab: CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "18px 22px 12px" };
const selo: CSSProperties = { backgroundColor: "#7c3aed", color: "#fff", fontSize: 11, fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", padding: "4px 10px", borderRadius: 999 };
const abas: CSSProperties = { display: "inline-flex", marginLeft: 14, backgroundColor: "var(--bg-input)", border: "1px solid var(--border)", borderRadius: 11, padding: 3, gap: 2 };
const aba: CSSProperties = { border: 0, backgroundColor: "transparent", padding: "9px 18px", borderRadius: 8, fontWeight: 800, fontSize: 14, color: "var(--text-secondary)", cursor: "pointer" };
const abaOn: CSSProperties = { backgroundColor: "var(--text)", color: "var(--bg-card)" };
const fechar: CSSProperties = { marginLeft: "auto", width: 36, height: 36, borderRadius: 10, border: "1px solid var(--border)", backgroundColor: "var(--bg-card)", fontSize: 20, cursor: "pointer", color: "var(--text)" };
const kpis: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, padding: "0 22px 12px" };
const kpi: CSSProperties = { backgroundColor: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 14, padding: "12px 16px", display: "flex", flexDirection: "column", gap: 2 };
const kpiTravado: CSSProperties = { backgroundColor: "var(--danger-bg)", borderColor: "var(--danger-border)" };
const kpiRot: CSSProperties = { fontSize: 11, fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--text-muted)" };
const kpiNum: CSSProperties = { fontSize: 30, fontWeight: 900, lineHeight: 1.1 };
const kpiSub: CSSProperties = { fontSize: 12, color: "var(--text-muted)" };
const aviso: CSSProperties = { margin: "0 22px 10px", padding: "10px 14px", borderRadius: 10, backgroundColor: "var(--warning-bg)", border: "1px solid var(--warning-border)", color: "var(--warning-text)", fontSize: 13 };
const tamsRow: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10, padding: "0 22px 12px" };
const tamBtn: CSSProperties = { position: "relative", height: 64, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, lineHeight: 1, borderRadius: 14, border: "2px solid var(--border)", backgroundColor: "var(--bg-card)", fontSize: 24, fontWeight: 900, cursor: "pointer", color: "var(--text)" };
const tamOn: CSSProperties = { backgroundColor: "var(--text)", color: "var(--bg-card)", borderColor: "var(--text)" };
const tamBadge: CSSProperties = { position: "absolute", top: -8, right: -8, minWidth: 24, height: 24, padding: "0 6px", borderRadius: 999, backgroundColor: "#dc2626", color: "#fff", fontSize: 12, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" };
const tiposRow: CSSProperties = { display: "flex", gap: 6, padding: "0 22px 8px", overflowX: "auto", flexShrink: 0 };
const chip: CSSProperties = { flexShrink: 0, height: 30, padding: "0 12px", borderRadius: 999, border: "1px solid var(--border)", backgroundColor: "var(--bg-card)", fontSize: 13, fontWeight: 700, cursor: "pointer", color: "var(--text)", whiteSpace: "nowrap" };
const chipOn: CSSProperties = { backgroundColor: "var(--text)", color: "var(--bg-card)", borderColor: "var(--text)" };
const barra: CSSProperties = { display: "flex", alignItems: "center", gap: 14, padding: "0 22px 8px" };
const buscaInput: CSSProperties = { flex: 1, height: 40, borderRadius: 10, border: "1px solid var(--border)", backgroundColor: "var(--bg-input)", padding: "0 12px", fontSize: 14, color: "var(--text)" };
const dica: CSSProperties = { padding: "0 22px 8px", fontSize: 12, color: "var(--text-muted)" };
const corpo: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", padding: "4px 22px 16px", display: "flex", flexDirection: "column", gap: 8 };
const vazio: CSSProperties = { padding: 40, textAlign: "center", color: "var(--text-muted)" };
const linha: CSSProperties = { display: "flex", alignItems: "center", gap: 14, padding: "10px 14px 10px 10px", backgroundColor: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 14, flexShrink: 0 };
const linhaFalta: CSSProperties = { borderColor: "var(--danger-border)", backgroundColor: "var(--danger-bg)" };
const pt: CSSProperties = { width: 62, height: 56, borderRadius: 11, border: "2px solid var(--border)", backgroundColor: "var(--bg-card)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1, cursor: "pointer", color: "var(--text)" };
const ptOn: CSSProperties = { backgroundColor: "#dc2626", borderColor: "#dc2626", color: "#fff" };
const grade: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gridAutoRows: "max-content", gap: 12 };
const card: CSSProperties = { backgroundColor: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 14, padding: 10, display: "flex", flexDirection: "column", gap: 6 };
const cardFalta: CSSProperties = { borderColor: "#dc2626", boxShadow: "0 0 0 1px #dc2626" };
const faixa: CSSProperties = { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: "#dc2626", color: "#fff", fontSize: 11, fontWeight: 800, padding: "5px 8px", borderRadius: "0 0 10px 10px" };
const acaoCard: CSSProperties = { height: 36, borderRadius: 9, fontWeight: 800, fontSize: 13, cursor: "pointer", border: "1px solid var(--border)" };
const acaoFaltou: CSSProperties = { backgroundColor: "var(--bg-card)", color: "#dc2626", borderColor: "#fca5a5" };
const acaoVoltou: CSSProperties = { backgroundColor: "var(--success-bg)", color: "var(--success-text)", borderColor: "var(--success-border)" };
const rodape: CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "12px 22px", borderTop: "1px solid var(--border)", backgroundColor: "var(--bg-card)" };
const btnSec: CSSProperties = { height: 42, padding: "0 18px", borderRadius: 11, border: "1px solid var(--border-strong)", backgroundColor: "var(--bg-card)", fontWeight: 800, cursor: "pointer", color: "var(--text)" };
const btnPri: CSSProperties = { height: 42, padding: "0 20px", borderRadius: 11, border: 0, backgroundColor: "#059669", color: "#fff", fontWeight: 800, cursor: "pointer" };
