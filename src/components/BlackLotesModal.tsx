// "Ver lotes" do filtro BLACK: cada produto com o excedente por tamanho e os
// lotes que subiram no site e ainda não tiveram recebimento confirmado: número,
// onde está (status + oficina), peças por tamanho e quando subiu. Só leitura.
// Os lotes vêm do Nexus (`GET /separacao/black`, `lotes`); o botão só aparece
// com `podeVerLotes`.

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { carregarBlack, type EstadoBlack } from "../services/black";
import { agruparPorProduto } from "../lib/black";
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

  const imagens = useMemo(() => {
    const m = new Map<string, string | null>();
    if (estado?.tipo === "ok") for (const i of estado.dados.itens) if (i.imagemUrl && !m.get(i.produtoId)) m.set(i.produtoId, i.imagemUrl);
    return m;
  }, [estado]);

  const produtos = useMemo(() => {
    if (estado?.tipo !== "ok") return [];
    const q = busca.trim().toLowerCase();
    return agruparPorProduto(estado.dados.lotes ?? [], estado.dados.itens).filter(
      (p) => !q || p.produto.toLowerCase().includes(q) || p.lotes.some((l) => l.codigo.includes(q)),
    );
  }, [estado, busca]);

  const totais = useMemo(() => {
    if (estado?.tipo !== "ok") return null;
    const lotes = estado.dados.lotes ?? [];
    return {
      excedente: estado.dados.itens.reduce((s, i) => s + i.excedente, 0),
      lotes: new Set(lotes.map((l) => l.codigo)).size,
      pecas: lotes.reduce((s, l) => s + l.total, 0),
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
            <strong>{fmt(totais.excedente)}</strong> peças vendidas além do estoque real. Lote recebido sai daqui sozinho.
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
          {estado?.tipo === "indisponivel" && <p style={hint}>Indisponível neste servidor.</p>}
          {estado?.tipo === "erro" && <p style={hint}>Não carregou: {estado.mensagem}</p>}
          {produtos.map((p) => {
            const open = aberto === p.produtoId;
            const img = imagens.get(p.produtoId) ?? null;
            return (
              <div key={p.produtoId} style={produtoBox}>
                <button style={produtoRow} onClick={() => setAberto(open ? null : p.produtoId)}>
                  {img ? <img src={miniatura(img) ?? undefined} alt="" style={foto} /> : <span style={foto} />}
                  <span style={{ flex: 1, textAlign: "left" }}>
                    <span style={{ display: "block", fontWeight: 600 }}>{p.produto}</span>
                    <span style={muted}>
                      {p.lotes.length} {p.lotes.length === 1 ? "lote" : "lotes"}
                      {p.excedente > 0 ? ` · tira ${gradeTexto(p.excedentePorTamanho)}` : " · estoque real cobre as vendas"}
                    </span>
                  </span>
                  <strong style={p.excedente > 0 ? tira : muted}>{p.excedente > 0 ? `−${fmt(p.excedente)}` : "0"}</strong>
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
                        <tr key={l.loteId}>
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
