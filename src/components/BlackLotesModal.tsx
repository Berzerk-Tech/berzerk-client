// "Ver lotes" do filtro BLACK: por categoria da loja (Oversized - Kit,
// Oversized Essentials, RUX…), cada produto com quanto o BLACK tira por
// tamanho e os lotes que subiram no site e ainda não tiveram recebimento
// confirmado: número, onde está (status + oficina), peças por tamanho e quando
// subiu. Só leitura. Dados de `services/black.ts` (mesmo cache do filtro).

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { carregarBlack, type EstadoBlack } from "../services/black";
import type { ProdutoBlack } from "../lib/black";
import { compararTamanhos } from "../lib/tamanhos";
import { miniatura } from "../lib/imagens";

type Props = { onClose: () => void };

const dataCurta = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });

const fmt = (n: number) => n.toLocaleString("pt-BR");

function gradeTexto(g: Record<string, number>): string {
  return Object.keys(g)
    .sort(compararTamanhos)
    .filter((t) => g[t] > 0)
    .map((t) => `${t} ${fmt(g[t])}`)
    .join(" · ");
}

export function BlackLotesModal({ onClose }: Props) {
  const [estado, setEstado] = useState<EstadoBlack | null>(null);
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    void carregarBlack().then((e) => {
      if (vivo) setEstado(e);
    });
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", esc);
    return () => {
      vivo = false;
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);

  const grupos = useMemo(() => {
    if (estado?.tipo !== "ok") return [];
    const q = busca.trim().toLowerCase();
    const por = new Map<string, ProdutoBlack[]>();
    for (const p of estado.resumo.produtos) {
      if (q && !p.produto.toLowerCase().includes(q) && !p.lotes.some((l) => l.codigo.includes(q))) continue;
      const lista = por.get(p.categoria) ?? [];
      lista.push(p);
      por.set(p.categoria, lista);
    }
    return [...por.entries()]
      .map(([categoria, produtos]) => ({
        categoria,
        produtos,
        remover: produtos.reduce((s, p) => s + p.remover, 0),
        lotes: produtos.reduce((s, p) => s + p.lotes.length, 0),
        pecas: produtos.reduce((s, p) => s + p.lotes.reduce((t, l) => t + l.total, 0), 0),
      }))
      .sort((a, b) => b.remover - a.remover);
  }, [estado, busca]);

  const totais = useMemo(() => {
    if (estado?.tipo !== "ok") return null;
    const ps = estado.resumo.produtos;
    const codigos = new Set(ps.flatMap((p) => p.lotes.map((l) => l.codigo)));
    return {
      remover: estado.resumo.totalRemover,
      lotes: codigos.size,
      pecas: ps.reduce((s, p) => s + p.lotes.reduce((t, l) => t + l.total, 0), 0),
    };
  }, [estado]);

  return (
    <div style={overlay} onClick={onClose}>
      <div style={box} onClick={(e) => e.stopPropagation()}>
        <div style={headerRow}>
          <h2 style={titulo}>BLACK · lotes que subiram no site</h2>
          <div style={{ flex: 1 }} />
          <button style={fecharBtn} onClick={onClose} title="Fechar (Esc)">
            ×
          </button>
        </div>
        {totais && (
          <p style={hint}>
            {fmt(totais.lotes)} lotes ainda sem recebimento confirmado, {fmt(totais.pecas)} peças. O BLACK tira{" "}
            <strong>{fmt(totais.remover)}</strong> peças vendidas além do estoque real. Lote recebido sai daqui sozinho.
          </p>
        )}
        <input
          style={buscaInput}
          placeholder="Buscar produto ou nº do lote…"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          autoFocus
        />
        <div style={lista}>
          {estado === null && <p style={hint}>Carregando…</p>}
          {estado?.tipo === "sem_permissao" && <p style={hint}>Sem permissão pra ler o estoque da loja.</p>}
          {estado?.tipo === "erro" && <p style={hint}>Não carregou: {estado.mensagem}</p>}
          {grupos.map((g) => (
            <section key={g.categoria} style={grupo}>
              <div style={grupoHead}>
                <strong>{g.categoria}</strong>
                <span style={muted}>
                  {g.produtos.length} produtos · {g.lotes} lotes · {fmt(g.pecas)} peças
                </span>
                <div style={{ flex: 1 }} />
                <strong style={tira}>−{fmt(g.remover)}</strong>
              </div>
              {g.produtos.map((p) => {
                const chave = `${g.categoria}|${p.produto}`;
                const open = aberto === chave;
                return (
                  <div key={chave} style={produtoBox}>
                    <button style={produtoRow} onClick={() => setAberto(open ? null : chave)}>
                      {p.imagemUrl ? <img src={miniatura(p.imagemUrl) ?? undefined} alt="" style={foto} /> : <span style={foto} />}
                      <span style={{ flex: 1, textAlign: "left" }}>
                        <span style={{ display: "block", fontWeight: 600 }}>{p.produto}</span>
                        <span style={muted}>
                          {p.lotes.length} {p.lotes.length === 1 ? "lote" : "lotes"}
                          {p.remover > 0 ? ` · tira ${gradeTexto(p.removerPorTamanho)}` : " · estoque real cobre as vendas"}
                        </span>
                      </span>
                      <strong style={p.remover > 0 ? tira : muted}>{p.remover > 0 ? `−${fmt(p.remover)}` : "0"}</strong>
                      <span style={muted}>{open ? "▾" : "▸"}</span>
                    </button>
                    {open && (
                      <table style={tabela}>
                        <thead>
                          <tr>
                            <th style={th}>Lote</th>
                            <th style={th}>Onde está</th>
                            <th style={th}>Peças</th>
                            <th style={th}>Por tamanho</th>
                            <th style={th}>Subiu</th>
                          </tr>
                        </thead>
                        <tbody>
                          {p.lotes.map((l) => (
                            <tr key={l.codigo}>
                              <td style={td}>
                                <strong>{l.codigo}</strong>
                              </td>
                              <td style={td}>
                                {l.status}
                                {l.oficina ? ` · ${l.oficina}` : ""}
                                {l.parado ? <span style={parado}> parado</span> : null}
                              </td>
                              <td style={td}>{fmt(l.total)}</td>
                              <td style={td}>{gradeTexto(l.porTamanho)}</td>
                              <td style={td}>{dataCurta(l.subiuEm)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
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
  width: 860,
  maxWidth: "96vw",
  height: "min(800px, 92vh)",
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
const titulo: CSSProperties = { margin: 0, fontSize: 18 };
const fecharBtn: CSSProperties = {
  background: "transparent",
  border: 0,
  fontSize: 24,
  cursor: "pointer",
  color: "var(--text-secondary)",
};
const hint: CSSProperties = { margin: 0, fontSize: 13, color: "var(--text-secondary)" };
const muted: CSSProperties = { fontSize: 12, color: "var(--text-muted)" };
const buscaInput: CSSProperties = {
  padding: "8px 12px",
  borderRadius: 10,
  border: "1px solid var(--border-strong)",
  background: "transparent",
  color: "inherit",
  fontSize: 14,
};
const lista: CSSProperties = { flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 14 };
const grupo: CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };
const grupoHead: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  gap: 10,
  padding: "6px 2px",
  borderBottom: "1px solid var(--border-strong)",
};
const tira: CSSProperties = { color: "var(--danger-text)", fontVariantNumeric: "tabular-nums" };
const produtoBox: CSSProperties = { display: "flex", flexDirection: "column" };
const produtoRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "6px 4px",
  background: "transparent",
  border: 0,
  color: "inherit",
  cursor: "pointer",
  fontSize: 13,
};
const foto: CSSProperties = { width: 34, height: 34, borderRadius: 6, objectFit: "cover", background: "var(--border-strong)" };
const tabela: CSSProperties = { width: "calc(100% - 48px)", borderCollapse: "collapse", fontSize: 12, margin: "2px 0 8px 48px" };
const th: CSSProperties = { textAlign: "left", padding: "4px 8px", color: "var(--text-muted)", fontWeight: 600 };
const td: CSSProperties = { padding: "4px 8px", borderTop: "1px solid var(--border-strong)" };
const parado: CSSProperties = { color: "var(--danger-text)", fontWeight: 600 };
