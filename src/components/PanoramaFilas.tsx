// Panorama da Separação: "onde estão os pedidos". Dois componentes sobre o
// mesmo desenho — o organograma de UMA fila (inline na tela de filas) e a
// visão de TODAS as filas (modal). Dados vindos de `lib/panorama.ts`.
//
// Árvore só com divs e bordas (sem SVG): a linha de filhos NÃO quebra
// (scroll horizontal), senão os conectores mentiriam sobre quem é filho de quem.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getOperadorSub } from "../lib/operador";
import { haQuanto, resumoGeral, type ResumoFila } from "../lib/panorama";
import type { PanoramaOperadora, PanoramaResponse } from "../services/orders";

const LINHA = "2px solid var(--border-strong)";
const MAX_NUMEROS = 60;

function pedidosTxt(n: number): string {
  return n === 1 ? "pedido" : "pedidos";
}

/** Número de peças e rótulos da caixa de uma operadora. */
function CaixaOperadora({
  op,
  voce,
  aberta,
  compacta,
  onToggle,
}: {
  op: PanoramaOperadora;
  voce: boolean;
  aberta: boolean;
  compacta?: boolean;
  onToggle: () => void;
}) {
  const desde = haQuanto(op.desde);
  return (
    <button
      type="button"
      aria-expanded={aberta}
      onClick={onToggle}
      style={{
        ...caixa,
        ...(compacta ? caixaCompacta : null),
        ...(voce ? caixaVoce : null),
        ...(aberta ? { outline: "2px solid var(--text)" } : null),
      }}
    >
      <span style={compacta ? nomeCompacto : nome}>
        {op.nome?.trim() || "Operadora"}
        {voce && <span style={vocePill}>Você</span>}
      </span>
      <span style={compacta ? numCompacto : numGrande}>{op.pedidos}</span>
      <span style={rotuloPedidos}>{pedidosTxt(op.pedidos)}</span>
      <span style={detalhe}>
        {op.pecas} {op.pecas === 1 ? "peça" : "peças"}
      </span>
      {op.naLista > 0 && <span style={detalhe}>{op.naLista} na lista impressa</span>}
      {desde && <span style={detalhe}>{desde}</span>}
    </button>
  );
}

function CaixaNaFila({ n, compacta }: { n: number; compacta?: boolean }) {
  return (
    <div style={{ ...caixa, ...(compacta ? caixaCompacta : null), ...caixaNaFila, cursor: "default" }}>
      <span style={compacta ? nomeCompacto : nome}>Na fila</span>
      <span style={compacta ? numCompacto : numGrande}>{n}</span>
      <span style={rotuloPedidos}>{pedidosTxt(n)}</span>
      <span style={detalhe}>aguardando</span>
    </div>
  );
}

function Numeros({ op }: { op: PanoramaOperadora }) {
  const resto = op.pedidos - Math.min(op.numeros.length, MAX_NUMEROS);
  return (
    <div style={numerosBox}>
      <span style={numerosTitulo}>Pedidos de {op.nome?.trim() || "Operadora"}</span>
      <div style={chips}>
        {op.numeros.slice(0, MAX_NUMEROS).map((n, i) => (
          <span key={`${n}-${i}`} style={chip}>
            #{n}
          </span>
        ))}
        {resto > 0 && <span style={chip}>+{resto}</span>}
      </div>
    </div>
  );
}

/** Filhos da árvore: "Na fila" + operadoras, com os conectores. */
function Filhos({
  resumo,
  meuSub,
  aberta,
  setAberta,
  compacta,
}: {
  resumo: ResumoFila;
  meuSub: string | null;
  aberta: string | null;
  setAberta: (s: string | null) => void;
  compacta?: boolean;
}) {
  const filhos: { key: string; el: ReactNode }[] = [
    { key: "__fila", el: <CaixaNaFila n={resumo.aguardando} compacta={compacta} /> },
    ...resumo.operadoras.map((op) => ({
      key: op.sub,
      el: (
        <CaixaOperadora
          op={op}
          voce={!!meuSub && op.sub === meuSub}
          aberta={aberta === op.sub}
          compacta={compacta}
          onToggle={() => setAberta(aberta === op.sub ? null : op.sub)}
        />
      ),
    })),
  ];
  return (
    <div style={filhosScroll}>
      <div style={compacta ? { ...filhosLinha, margin: 0 } : filhosLinha}>
        {filhos.map((f, i) => (
          <div key={f.key} style={compacta ? { ...filhoCelula, paddingTop: 0 } : filhoCelula}>
            {/* Conectores só na árvore: na linha compacta (visão macro) não há
                nó raiz em cima, e a barra solta parecia defeito. */}
            {/* barra horizontal: metade esquerda e direita, menos nas pontas */}
            {!compacta && i > 0 && <span style={{ ...barraMeia, left: 0 }} />}
            {!compacta && i < filhos.length - 1 && <span style={{ ...barraMeia, right: 0 }} />}
            {!compacta && <span style={toco} />}
            {f.el}
          </div>
        ))}
      </div>
    </div>
  );
}

function Organograma({
  resumo,
  titulo,
  meuSub,
}: {
  resumo: ResumoFila;
  titulo: string;
  meuSub: string | null;
}) {
  const [aberta, setAberta] = useState<string | null>(null);
  const op = resumo.operadoras.find((o) => o.sub === aberta) ?? null;
  return (
    <div style={orgWrap}>
      <div style={raiz}>
        <span style={raizNome}>{titulo}</span>
        <span style={raizTotal}>
          {resumo.total} {pedidosTxt(resumo.total)}
        </span>
      </div>
      <span style={haste} />
      <Filhos resumo={resumo} meuSub={meuSub} aberta={aberta} setAberta={setAberta} />
      {resumo.operadoras.length === 0 && (
        <p style={vazio}>Ninguém separando esta fila agora.</p>
      )}
      {op && <Numeros op={op} />}
    </div>
  );
}

/** Re-renderiza a cada 30 s: sem isso o "atualizado há X" congelava em
 *  "agora" quando a busca parava de responder. */
function useTick(ms = 30_000): void {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

export function PanoramaDaFila({
  resumo,
  titulo,
  atualizadoEm,
  aviso,
  onVerTodas,
}: {
  resumo: ResumoFila;
  titulo: string;
  atualizadoEm: string | null;
  /** Frase curta quando o número do card está filtrado (data, BLACK) e o
   *  painel não: o panorama é sempre a fila inteira. */
  aviso?: string | null;
  onVerTodas: () => void;
}) {
  useTick();
  const meuSub = getOperadorSub();
  const att = haQuanto(atualizadoEm);
  return (
    <section style={painel} aria-label="Onde estão os pedidos">
      <h2 style={painelTitulo}>Onde estão os pedidos</h2>
      <Organograma resumo={resumo} titulo={titulo} meuSub={meuSub} />
      <div style={rodape}>
        <span style={atualizado}>
          {[aviso, att ? `atualizado ${att}` : null].filter(Boolean).join(" · ")}
        </span>
        <button type="button" style={btnSecundario} onClick={onVerTodas}>
          Ver todas as filas
        </button>
      </div>
    </section>
  );
}

function LinhaFila({
  rotulo,
  resumo,
  meuSub,
}: {
  rotulo: string;
  resumo: ResumoFila;
  meuSub: string | null;
}) {
  const [aberta, setAberta] = useState<string | null>(null);
  const op = resumo.operadoras.find((o) => o.sub === aberta) ?? null;
  return (
    <div style={linhaFila}>
      <div style={linhaTopo}>
        <div style={linhaRotulo}>
          <span style={linhaNome}>{rotulo}</span>
          <span style={linhaTotal}>
            {resumo.total} {pedidosTxt(resumo.total)}
          </span>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Filhos resumo={resumo} meuSub={meuSub} aberta={aberta} setAberta={setAberta} compacta />
        </div>
      </div>
      {op && <Numeros op={op} />}
    </div>
  );
}

const NOME_CANAL = { ecommerce: "E-commerce", mercado_livre: "Mercado Livre" } as const;
const NOME_MODO = { puro: "Puro", mistos: "Mistos" } as const;

export function PanoramaGeralModal({
  panorama,
  onClose,
}: {
  panorama: PanoramaResponse;
  onClose: () => void;
}) {
  useTick();
  const meuSub = getOperadorSub();
  const geral = resumoGeral(panorama, meuSub);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const antes = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      // Tab preso no modal: sem isso o foco ia pra tela de trás e um Enter em
      // "Começar a separar" reservava um lote por baixo do overlay.
      if (e.key === "Tab") {
        const sheet = sheetRef.current;
        if (!sheet) return;
        const focaveis = Array.from(sheet.querySelectorAll<HTMLElement>("button:not([disabled])"));
        if (focaveis.length === 0) {
          e.preventDefault();
          return;
        }
        const primeiro = focaveis[0];
        const ultimo = focaveis[focaveis.length - 1];
        const atual = document.activeElement;
        const fora = !sheet.contains(atual) || atual === sheet;
        if (e.shiftKey && (fora || atual === primeiro)) {
          e.preventDefault();
          ultimo.focus();
        } else if (!e.shiftKey && (fora || atual === ultimo)) {
          e.preventDefault();
          primeiro.focus();
        }
      }
    };
    // capture: chega antes dos atalhos globais, como no ConfirmDialog.
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      antes?.focus?.();
    };
  }, []);

  const grupos: { canal: "ecommerce" | "mercado_livre"; modo: "puro" | "mistos" }[] = [];
  for (const it of geral.itens) {
    if (!grupos.some((g) => g.canal === it.canal && g.modo === it.modo)) {
      grupos.push({ canal: it.canal, modo: it.modo });
    }
  }
  const att = haQuanto(panorama.geradoEm);

  return (
    <div style={overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="panorama-geral-titulo"
        tabIndex={-1}
        style={sheet}
      >
        <div style={modalHead}>
          <h2 id="panorama-geral-titulo" style={modalTitulo}>
            Todas as filas
          </h2>
          <button type="button" style={btnSecundario} onClick={onClose}>
            Fechar
          </button>
        </div>

        <div style={totaisRow}>
          <div style={totalBox}>
            <span style={totalNum}>{geral.aguardando}</span>
            <span style={totalRot}>Na fila</span>
          </div>
          <div style={totalBox}>
            <span style={totalNum}>{geral.comOperadoras}</span>
            <span style={totalRot}>Com operadoras</span>
          </div>
          <div style={{ ...totalBox, ...totalBoxDestaque }}>
            <span style={totalNum}>{geral.total}</span>
            <span style={totalRot}>Total</span>
          </div>
          <span style={totalOps}>
            {geral.operadoras} {geral.operadoras === 1 ? "operadora separando" : "operadoras separando"}
          </span>
        </div>

        {geral.itens.length === 0 ? (
          <p style={vazio}>Nenhum pedido nas filas agora.</p>
        ) : (
          grupos.map((g) => (
            <div key={`${g.canal}-${g.modo}`} style={grupo}>
              <h3 style={grupoTitulo}>
                {NOME_CANAL[g.canal]} · {NOME_MODO[g.modo]}
              </h3>
              {geral.itens
                .filter((it) => it.canal === g.canal && it.modo === g.modo)
                .map((it) => (
                  <LinhaFila
                    key={it.queue}
                    rotulo={it.queue === "SEM TAMANHO" ? "Sem tamanho" : it.queue}
                    resumo={it.resumo}
                    meuSub={meuSub}
                  />
                ))}
            </div>
          ))
        )}
        {att && <span style={atualizado}>atualizado {att}</span>}
      </div>
    </div>
  );
}

/* ---------- estilos ---------- */

const painel: CSSProperties = {
  width: "100%",
  maxWidth: 1100,
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  gap: 14,
  padding: "18px 20px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 16,
};

const painelTitulo: CSSProperties = {
  margin: 0,
  fontSize: 20,
  fontWeight: 700,
  color: "var(--text)",
  textAlign: "center",
};

const orgWrap: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "stretch",
  gap: 0,
};

const raiz: CSSProperties = {
  alignSelf: "center",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 2,
  padding: "10px 28px",
  background: "var(--bg-elevated)",
  border: "2px solid var(--text)",
  borderRadius: 12,
};

const raizNome: CSSProperties = { fontSize: 22, fontWeight: 800, color: "var(--text)" };
const raizTotal: CSSProperties = { fontSize: 16, fontWeight: 600, color: "var(--text)" };

const haste: CSSProperties = {
  alignSelf: "center",
  width: 0,
  height: 16,
  borderLeft: LINHA,
};

const filhosScroll: CSSProperties = { overflowX: "auto", paddingBottom: 6 };

const filhosLinha: CSSProperties = {
  display: "flex",
  flexWrap: "nowrap",
  gap: 0,
  width: "max-content",
  margin: "0 auto",
};

const filhoCelula: CSSProperties = {
  position: "relative",
  paddingTop: 16,
  paddingLeft: 6,
  paddingRight: 6,
  display: "flex",
};

const barraMeia: CSSProperties = {
  position: "absolute",
  top: 0,
  width: "50%",
  height: 0,
  borderTop: LINHA,
};

const toco: CSSProperties = {
  position: "absolute",
  top: 0,
  left: "50%",
  height: 16,
  width: 0,
  borderLeft: LINHA,
  transform: "translateX(-1px)",
};

const caixa: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 2,
  width: 170,
  boxSizing: "border-box",
  padding: "12px 10px",
  background: "var(--bg-elevated)",
  border: "2px solid var(--border-strong)",
  borderRadius: 12,
  color: "var(--text)",
  fontFamily: "inherit",
  cursor: "pointer",
  textAlign: "center",
};

const caixaCompacta: CSSProperties = { width: 128, padding: "8px 8px", borderRadius: 10 };

const caixaNaFila: CSSProperties = {
  border: "2px dashed var(--border-strong)",
  background: "transparent",
};

const caixaVoce: CSSProperties = {
  border: "2px solid var(--info-text)",
  background: "var(--info-bg)",
};

const nome: CSSProperties = {
  fontSize: 16,
  fontWeight: 700,
  color: "var(--text)",
  display: "flex",
  alignItems: "center",
  gap: 6,
  flexWrap: "wrap",
  justifyContent: "center",
};
const nomeCompacto: CSSProperties = { ...nome, fontSize: 13 };

const vocePill: CSSProperties = {
  fontSize: 11,
  fontWeight: 800,
  padding: "1px 8px",
  borderRadius: 999,
  background: "var(--info-text)",
  color: "var(--bg)",
};

const numGrande: CSSProperties = { fontSize: 40, fontWeight: 800, lineHeight: 1.05, color: "var(--text)" };
const numCompacto: CSSProperties = { fontSize: 28, fontWeight: 800, lineHeight: 1.05, color: "var(--text)" };
const rotuloPedidos: CSSProperties = { fontSize: 14, fontWeight: 600, color: "var(--text)" };
const detalhe: CSSProperties = { fontSize: 12, color: "var(--text-secondary)" };

const vazio: CSSProperties = {
  margin: "10px 0 0",
  textAlign: "center",
  fontSize: 16,
  fontWeight: 600,
  color: "var(--text)",
};

const numerosBox: CSSProperties = {
  marginTop: 12,
  padding: "12px 14px",
  background: "var(--bg-elevated)",
  border: "1px solid var(--border-strong)",
  borderRadius: 12,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};
const numerosTitulo: CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--text)" };
const chips: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6 };
const chip: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  fontWeight: 600,
  padding: "3px 9px",
  borderRadius: 8,
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  color: "var(--text)",
};

const rodape: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  flexWrap: "wrap",
};
const atualizado: CSSProperties = { fontSize: 12, color: "var(--text-secondary)" };

const btnSecundario: CSSProperties = {
  padding: "10px 18px",
  fontSize: 15,
  fontWeight: 600,
  fontFamily: "inherit",
  background: "transparent",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
  cursor: "pointer",
};

const overlay: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.6)",
  backdropFilter: "blur(2px)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 200,
  padding: 20,
};

const sheet: CSSProperties = {
  width: "min(1400px, 100%)",
  maxHeight: "100%",
  overflowY: "auto",
  boxSizing: "border-box",
  background: "var(--bg-elevated)",
  border: "1px solid var(--border-strong)",
  borderRadius: 16,
  padding: "22px 24px",
  display: "flex",
  flexDirection: "column",
  gap: 18,
  boxShadow: "0 24px 60px rgba(0,0,0,0.45)",
  outline: "none",
};

const modalHead: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 };
const modalTitulo: CSSProperties = { margin: 0, fontSize: 24, fontWeight: 800, color: "var(--text)" };

const totaisRow: CSSProperties = { display: "flex", alignItems: "stretch", gap: 14, flexWrap: "wrap" };
const totalBox: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  minWidth: 150,
  padding: "10px 20px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-strong)",
  borderRadius: 12,
};
const totalBoxDestaque: CSSProperties = { border: "2px solid var(--text)" };
const totalNum: CSSProperties = { fontSize: 44, fontWeight: 800, lineHeight: 1.05, color: "var(--text)" };
const totalRot: CSSProperties = { fontSize: 15, fontWeight: 600, color: "var(--text)" };
const totalOps: CSSProperties = { alignSelf: "center", fontSize: 16, fontWeight: 600, color: "var(--text)" };

const grupo: CSSProperties = { display: "flex", flexDirection: "column", gap: 10 };
const grupoTitulo: CSSProperties = {
  margin: 0,
  fontSize: 18,
  fontWeight: 700,
  color: "var(--text)",
  paddingBottom: 6,
  borderBottom: "1px solid var(--border-strong)",
};

const linhaFila: CSSProperties = {
  padding: "10px 12px",
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
};
const linhaTopo: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 14 };
const linhaRotulo: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  width: 110,
  flexShrink: 0,
  paddingTop: 14,
};
const linhaNome: CSSProperties = { fontSize: 24, fontWeight: 800, color: "var(--text)" };
const linhaTotal: CSSProperties = { fontSize: 14, fontWeight: 600, color: "var(--text)" };
