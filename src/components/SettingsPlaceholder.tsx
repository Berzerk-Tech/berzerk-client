import { useEffect, useState, type CSSProperties } from "react";
import { BackButton } from "./BackButton";
import { UpdateChecker } from "./UpdateChecker";
import { GpuSettings } from "./GpuSettings";
import { AmbientBackground } from "./AmbientBackground";
import { getStationId } from "../lib/station";
import {
  getDeviceConfig,
  setPrinter,
  setReader,
  setEtiquetagemDireta,
  PRINTER_MODELS,
  READER_MODES,
  type ThermalPrinter,
  type RfidReader,
} from "../lib/devices";
import {
  clearBuffer,
  pollItagTags,
  startReading,
  stopReading,
  type ConnectionStatus,
} from "../lib/rfid";
import { type EpcLookupItem } from "../services/orders";
import { useRfid } from "../contexts/RfidContext";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { signInWithGoogle } from "../lib/auth";
import { getSessaoSync, onSessaoChange, sair } from "../lib/cognito";
import { encerrarSessaoRosto } from "../lib/authRosto";
import { getSessaoRostoSync, onSessaoRostoChange } from "../lib/sessaoRosto";
import { BancadaCard } from "./rosto/BancadaCard";
import { listSerialPorts, describePort, type SerialPortInfo } from "../lib/usb";
import {
  getIprintConfig,
  setIprintConfig,
  toRustConfig,
  type IprintConfig,
} from "../services/iprintConfig";
import {
  getExpedicaoMode,
  setModoTeste,
  isExpedicaoSimulacao,
  setExpedicaoSimulacao,
} from "../services/expedicaoMode";
import { listPrinters, printEngineStatus, type PrintEngineStatus, type PrintOutcome } from "../lib/printer";
import { getLabelPrinter, setLabelPrinter } from "../services/printerConfig";
import { imprimirTeste } from "../lib/testPrint";
import { invoke } from "@tauri-apps/api/core";
import {
  EPC_RE,
  FILA_PADRAO_T820,
  destinoDaFila,
  enviarEtiqueta,
  filaDoDestino,
  gerarEpcDeTeste,
  lerDestinoSalvo,
  montarZpl,
  salvarDestino,
  textoDoErro,
  type EnvioRfid,
} from "../lib/impressoraRfid";
import {
  tipoDoLeitor,
  portaDoLeitor,
  hostDoLeitor,
  rotuloDoLeitor,
  statusLeitorNativo,
  definirPotenciaLeitor,
  type TipoLeitor,
  type StatusLeitor,
} from "../lib/leitorNativo";

type Props = { onBack: () => void };

export function SettingsPlaceholder({ onBack }: Props) {
  const stationId = getStationId();
  const [config, setConfig] = useState(() => getDeviceConfig());

  const refresh = () => setConfig(getDeviceConfig());

  return (
    <div style={page}>
      <AmbientBackground variant="flat" />

      <header style={subHeader}>
        <div style={subHeaderLeft}>
          <BackButton onClick={onBack} />
        </div>
        <h2 style={title}>Configurações</h2>
        <div style={subHeaderRight} />
      </header>

      <main style={body}>
        <div style={section}>
          <SectionHeader kicker="Sessão" label="Operador" />
          <SessionCard />
          <div style={{ height: 10 }} />
          <BancadaCard />
        </div>

        <div style={section}>
          <SectionHeader kicker="Dispositivos" label="Impressora térmica" />
          <PrinterCard
            printer={config.printer}
            onSave={(p) => { setPrinter(p); refresh(); }}
            onClear={() => { setPrinter(null); refresh(); }}
          />
        </div>

        <div style={section}>
          <SectionHeader kicker="Dispositivos" label="Leitor RFID" />
          <ReaderCard
            reader={config.reader}
            onSave={(r) => { setReader(r); refresh(); }}
          />
        </div>

        <div style={section}>
          <SectionHeader kicker="Dispositivos" label="Impressora RFID direta (teste)" />
          <ImpressoraRfidTesteCard />
        </div>

        <div style={section}>
          <SectionHeader kicker="Operação" label="Expedição" />
          <ExpedicaoCard />
        </div>

        <div style={section}>
          <SectionHeader kicker="Expedição" label="Impressora de documentos" />
          <LabelPrinterCard />
        </div>

        <div style={section}>
          <SectionHeader kicker="Integração" label="iTAG iPrint" />
          <IprintCard />
        </div>

        <div style={section}>
          <SectionHeader kicker="Sistema" label="Atualizações" />
          <UpdateChecker />
        </div>

        <div style={section}>
          <SectionHeader kicker="Sistema" label="Vídeo" />
          <GpuSettings />
        </div>

        <div style={section}>
          <SectionHeader kicker="Identificação" label="Estação" />
          <div style={infoCard}>
            <div style={infoRow}>
              <span style={infoLabel}>ID completo</span>
              <code style={infoValueMono}>{stationId}</code>
            </div>
            <p style={infoHelp}>
              Identificador único deste PC. Gerado no primeiro boot e persistido localmente.
              Trocar invalida o histórico de impressões desta estação.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}

// === Session Card ===

/**
 * Sessão do operador — saiu do header da home (que ficou só com tema/engrenagem):
 * e-mail logado, troca de conta Google (máquina compartilhada) e tela cheia.
 */
function SessionCard() {
  const [email, setEmail] = useState<string | null>(() => getSessaoSync()?.email ?? null);
  // Sessão por rosto: o operador é o nome de cadastro e "Trocar usuário" volta pra tela de login.
  const [nomeRosto, setNomeRosto] = useState<string | null>(() => getSessaoRostoSync()?.usuario.nome ?? null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => onSessaoChange((s) => setEmail(s?.email ?? null)), []);
  useEffect(() => onSessaoRostoChange(() => setNomeRosto(getSessaoRostoSync()?.usuario.nome ?? null)), []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const fs = await getCurrentWindow().isFullscreen();
        if (alive) setIsFullscreen(fs);
      } catch {
        /* não-Tauri */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Encerra a sessão (local + Hosted UI) e reabre o login com
  // prompt=select_account: um clique pra trocar de conta na mesa compartilhada.
  const switchUser = async () => {
    if (getSessaoRostoSync()) {
      await encerrarSessaoRosto();
      return;
    }
    await sair({ encerrarNoNavegador: false });
    await signInWithGoogle();
  };

  const toggleFullscreen = async () => {
    try {
      const win = getCurrentWindow();
      const fs = await win.isFullscreen();
      await win.setFullscreen(!fs);
      setIsFullscreen(!fs);
    } catch {
      /* ignore */
    }
  };

  return (
    <div style={infoCard}>
      <div style={infoRow}>
        <span style={infoLabel}>{nomeRosto !== null ? "Operador (rosto)" : "Conta Google"}</span>
        <code style={infoValueMono}>{nomeRosto !== null ? nomeRosto || "…" : (email ?? "…")}</code>
      </div>
      <div style={cardActions}>
        <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={toggleFullscreen}>
          {isFullscreen ? "Sair de tela cheia" : "Tela cheia"}
        </button>
        <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={switchUser}>
          Trocar usuário
        </button>
      </div>
    </div>
  );
}

// === Printer Card ===

function PrinterCard({
  printer,
  onSave,
  onClear,
}: {
  printer: ThermalPrinter | null;
  onSave: (p: ThermalPrinter) => void;
  onClear: () => void;
}) {
  const [editing, setEditing] = useState(!printer);
  const [draft, setDraft] = useState<ThermalPrinter>(() =>
    printer ?? { name: "", deviceId: "", model: "unknown" },
  );
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  useEffect(() => {
    if (printer) setDraft(printer);
  }, [printer]);

  useEffect(() => {
    if (editing) {
      void rescanPorts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  async function rescanPorts() {
    setScanning(true);
    setScanError(null);
    try {
      const found = await listSerialPorts();
      setPorts(found);
      // Se draft.deviceId ainda vazio e tem só 1 porta, sugere ela
      if (!draft.deviceId && found.length === 1) {
        setDraft((d) => ({
          ...d,
          deviceId: found[0].name,
          name: d.name || found[0].product || found[0].name,
        }));
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  function selectPort(port: SerialPortInfo) {
    setDraft((d) => ({
      ...d,
      deviceId: port.name,
      // Auto-preenche nome se vazio, baseado no product/manufacturer
      name: d.name || port.product || port.manufacturer || port.name,
    }));
  }

  if (!editing && printer) {
    return (
      <div style={configCard}>
        <div style={configRow}>
          <div style={configMeta}>
            <span style={configLabel}>Modelo</span>
            <code style={configValueMono}>
              {PRINTER_MODELS.find((m) => m.value === printer.model)?.label ?? printer.model}
            </code>
          </div>
          <span style={pillReady}>
            <span style={pillDotReady} /> Configurada
          </span>
        </div>
        <div style={configRow}>
          <div style={configMeta}>
            <span style={configLabel}>Nome</span>
            <span style={configValue}>{printer.name}</span>
          </div>
        </div>
        <div style={configRow}>
          <div style={configMeta}>
            <span style={configLabel}>Identificador</span>
            <code style={configValueMono}>{printer.deviceId}</code>
          </div>
        </div>
        <div style={cardActions}>
          <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={() => setEditing(true)}>
            Editar
          </button>
          <button type="button" style={btnDanger} className="berzerk-btn-danger" onClick={onClear}>
            Remover
          </button>
        </div>
      </div>
    );
  }

  const canSave = draft.name.trim() && draft.deviceId.trim();

  return (
    <div style={configCard}>
      <Field
        label="Dispositivo USB"
        hint={`${ports.length} ${ports.length === 1 ? "dispositivo detectado" : "dispositivos detectados"}`}
      >
        <div style={portList}>
          {scanning && ports.length === 0 ? (
            <div style={portEmpty}>Procurando portas seriais…</div>
          ) : ports.length === 0 ? (
            <div style={portEmpty}>
              Nenhum dispositivo serial detectado. Conecte a impressora via USB e
              clique em "Atualizar lista".
            </div>
          ) : (
            ports.map((port) => {
              const selected = draft.deviceId === port.name;
              return (
                <button
                  type="button"
                  key={port.name}
                  onClick={() => selectPort(port)}
                  style={{
                    ...portOption,
                    background: selected ? "var(--bg-card-hover)" : "var(--bg-input)",
                    borderColor: selected ? "var(--border-strong)" : "var(--border)",
                  }}
                  className="berzerk-port-option"
                >
                  <div style={portInfo}>
                    <span style={portName}>{describePort(port)}</span>
                    {port.vid && port.pid && (
                      <span style={portVidPid}>
                        VID:PID {port.vid}:{port.pid}
                        {port.serial_number ? ` · SN ${port.serial_number}` : ""}
                      </span>
                    )}
                  </div>
                  {selected && <span style={portCheck}>✓</span>}
                </button>
              );
            })
          )}
          {scanError && <div style={portError}>{scanError}</div>}
          <button
            type="button"
            onClick={rescanPorts}
            disabled={scanning}
            style={btnGhost}
            className="berzerk-btn-ghost"
          >
            {scanning ? "Procurando…" : "↻ Atualizar lista"}
          </button>
        </div>
      </Field>

      <Field label="Apelido" hint="Como esse dispositivo vai aparecer pra você">
        <input
          style={input}
          className="berzerk-input"
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="Bobina 01 / Esquerda"
        />
      </Field>

      <Field label="Modelo / Protocolo" hint="ESC/POS funciona pra maioria das impressoras térmicas">
        <select
          style={input}
          className="berzerk-input"
          value={draft.model}
          onChange={(e) =>
            setDraft({ ...draft, model: e.target.value as ThermalPrinter["model"] })
          }
        >
          {PRINTER_MODELS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>

      <div style={cardActions}>
        {printer && (
          <button
            type="button"
            style={btnGhost}
            className="berzerk-btn-ghost"
            onClick={() => {
              setDraft(printer);
              setEditing(false);
            }}
          >
            Cancelar
          </button>
        )}
        <button
          type="button"
          style={canSave ? btnPrimary : btnDisabled}
          className={canSave ? "berzerk-btn-primary" : ""}
          disabled={!canSave}
          onClick={() => {
            onSave(draft);
            setEditing(false);
          }}
        >
          Salvar
        </button>
      </div>
    </div>
  );
}

// === Reader Card ===

function ReaderCard({
  reader,
  onSave,
}: {
  reader: RfidReader;
  onSave: (r: RfidReader) => void;
}) {
  const [draft, setDraft] = useState(reader);
  const dirty = JSON.stringify(draft) !== JSON.stringify(reader);
  const tipo = tipoDoLeitor(draft.itagHost);
  // Última URL de monitor do draft, pra não perdê-la ao alternar com o nativo.
  const [urlMonitor, setUrlMonitor] = useState(
    tipoDoLeitor(reader.itagHost) === "monitor" ? reader.itagHost : "",
  );

  // Atualiza o draft quando os defaults externos mudam (Salvar reseta)
  useEffect(() => { setDraft(reader); }, [reader]);

  const trocarTipo = (novo: TipoLeitor) => {
    if (novo === tipo) return;
    if (tipo === "monitor") setUrlMonitor(draft.itagHost);
    const porta =
      novo === "nativo-serial" || novo === "nativo-hexapad" ? portaDoLeitor(reader.itagHost) : null;
    setDraft({ ...draft, itagHost: hostDoLeitor(novo, porta, urlMonitor) });
  };

  return (
    <div style={configCard}>
      <Field label="Modo de conexão" hint="Como o app fala com o leitor RFID">
        <div style={radioGroup}>
          {READER_MODES.map((mode) => (
            <label
              key={mode.value}
              style={{
                ...radioOption,
                opacity: mode.available ? 1 : 0.5,
                cursor: mode.available ? "pointer" : "not-allowed",
              }}
            >
              <input
                type="radio"
                name="reader-mode"
                checked={draft.mode === mode.value}
                disabled={!mode.available}
                onChange={() => setDraft({ ...draft, mode: mode.value })}
                style={radio}
              />
              <span style={radioBody}>
                <span style={radioLabel}>{mode.label}</span>
                <span style={radioDesc}>{mode.description}</span>
              </span>
            </label>
          ))}
        </div>
      </Field>

      {draft.mode === "itag-rest" && (
        <>
          <Field label="Leitor da mesa" hint="Como o Client fala com a mesa RFID">
            <select
              style={input}
              className="berzerk-input"
              value={tipo}
              onChange={(e) => trocarTipo(e.target.value as TipoLeitor)}
            >
              <option value="nativo-usb">Direto pelo Berzerk Client (USB)</option>
              <option value="nativo-serial">Direto pelo Berzerk Client (porta serial)</option>
              <option value="nativo-hexapad">Direto pelo Berzerk Client (mesa Acura HexaPad-10)</option>
              <option value="monitor">iTAG Monitor ou conector (programa à parte)</option>
            </select>
          </Field>

          {tipo === "monitor" && (
            <Field
              label="URL do iTAG Monitor"
              hint="Serviço WCF REST do iTAG Monitor (porta 9093 — 'Serviço WCF REST está Online' na tela do Monitor)"
            >
              <input
                style={input}
                className="berzerk-input"
                value={draft.itagHost}
                onChange={(e) => setDraft({ ...draft, itagHost: e.target.value })}
                placeholder="http://localhost:9093"
                spellCheck={false}
              />
            </Field>
          )}
          {tipo === "nativo-serial" && (
            <PortaSerialField
              porta={portaDoLeitor(draft.itagHost) ?? ""}
              onChange={(p) => setDraft({ ...draft, itagHost: hostDoLeitor("nativo-serial", p) })}
            />
          )}
          {tipo === "nativo-hexapad" && (
            <>
              <PortaSerialField
                porta={portaDoLeitor(draft.itagHost) ?? ""}
                onChange={(p) => setDraft({ ...draft, itagHost: hostDoLeitor("nativo-hexapad", p) })}
                rotuloVazio="Achar sozinha (USB serial)"
                dica="Deixe em 'Achar sozinha' para o Client procurar a HexaPad nas portas USB, ou escolha a porta (ex.: COM5). Host salvo: nativo:hexapad ou nativo:hexapad:COM5."
              />
              <div style={portError}>
                O Client põe a HexaPad em modo transparent ao conectar (ela deixa de digitar como teclado) e
                NÃO devolve o modo sozinho: pra voltar ao teclado, CapsLock 5 vezes com a porta livre, ou
                $off num terminal serial. Sem a porta informada, só acha mesas que se identificam como
                Acura/HexaPad/ThingMagic. Feche qualquer outro programa que use a porta. Potência de 5 a 15
                dBm (acima disso a mesa precisa de alimentação extra). Validado em bancada em 10/12/2026 com uma
                peça; pilha densa ainda não testada.
              </div>
            </>
          )}
          {tipo === "nativo-usb" && (
            <div style={portError}>
              O Client fala direto com a mesa. Feche o iTAG Monitor e o conector nesta máquina: só um
              programa pode usar a mesa por vez.
            </div>
          )}
          {tipo !== "monitor" && (
            <MesaNativaBloco rotulo={rotuloDoLeitor(draft.itagHost)} salvo={!dirty} />
          )}
          {/* O teste usa o leitor SALVO: com outro leitor no rascunho, o ping da tela (leitor salvo) e o
              teste (rascunho) disputariam a mesa. */}
          {tipoDoLeitor(draft.itagHost) !== tipoDoLeitor(reader.itagHost) ? (
            <small>Salve para testar a leitura com este leitor.</small>
          ) : (
            <RestReadTest host={draft.itagHost} />
          )}
        </>
      )}

      {draft.mode === "keyboard-wedge" && (
        <Field
          label="Teste do leitor"
          hint="Clique no campo e encoste uma tag — o EPC deve aparecer digitado"
        >
          <input
            style={input}
            className="berzerk-input"
            placeholder="Encoste uma tag no leitor…"
            spellCheck={false}
          />
        </Field>
      )}

      {dirty && (
        <div style={cardActions}>
          <button
            type="button"
            style={btnGhost}
            className="berzerk-btn-ghost"
            onClick={() => setDraft(reader)}
          >
            Descartar
          </button>
          <button
            type="button"
            style={btnPrimary}
            className="berzerk-btn-primary"
            onClick={() => onSave(draft)}
          >
            Salvar alterações
          </button>
        </div>
      )}
    </div>
  );
}

// === Leitor nativo ===

function PortaSerialField({
  porta,
  onChange,
  rotuloVazio = "Selecione a porta…",
  dica = "Porta COM onde a mesa está ligada (115200)",
}: {
  porta: string;
  onChange: (p: string) => void;
  rotuloVazio?: string;
  dica?: string;
}) {
  const [portas, setPortas] = useState<SerialPortInfo[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const atualizar = async () => {
    setCarregando(true);
    setErro(null);
    try {
      setPortas(await listSerialPorts());
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      setCarregando(false);
    }
  };
  useEffect(() => { void atualizar(); }, []);

  const naLista = portas.some((p) => p.name === porta);
  return (
    <Field label="Porta serial" hint={dica}>
      <div style={{ display: "flex", gap: 8 }}>
        <select
          style={{ ...input, flex: 1 }}
          className="berzerk-input"
          value={porta}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{rotuloVazio}</option>
          {porta && !naLista && <option value={porta}>{porta} (não encontrada)</option>}
          {portas.map((p) => (
            <option key={p.name} value={p.name}>
              {describePort(p)}
            </option>
          ))}
        </select>
        <button
          type="button"
          style={btnGhost}
          className="berzerk-btn-ghost"
          onClick={() => void atualizar()}
          disabled={carregando}
        >
          {carregando ? "Procurando…" : "↻ Atualizar"}
        </button>
      </div>
      {erro && <div style={portError}>{erro}</div>}
    </Field>
  );
}

function MesaNativaBloco({ rotulo, salvo }: { rotulo: string; salvo: boolean }) {
  const [status, setStatus] = useState<StatusLeitor | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const [dbm, setDbm] = useState<number | null>(null);
  const [aplicando, setAplicando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

  useEffect(() => {
    let vivo = true;
    const consultar = async () => {
      try {
        const st = await statusLeitorNativo();
        if (!vivo) return;
        setStatus(st);
        setFalha(null);
        setDbm((atual) => atual ?? st.potencia);
      } catch (e) {
        if (vivo) setFalha(e instanceof Error ? e.message : String(e));
      }
    };
    void consultar();
    const id = window.setInterval(() => void consultar(), 2000);
    return () => {
      vivo = false;
      window.clearInterval(id);
    };
  }, []);

  const aplicar = async () => {
    if (dbm === null) return;
    setAplicando(true);
    setMsg(null);
    try {
      const aplicado = await definirPotenciaLeitor(dbm);
      setDbm(aplicado);
      setMsg({ ok: true, texto: `Potência aplicada: ${aplicado} dBm` });
    } catch (e) {
      setMsg({ ok: false, texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setAplicando(false);
    }
  };

  const pode = salvo && status?.conectado && status.potencia !== null && dbm !== null;
  return (
    <Field label="Mesa" hint={salvo ? undefined : "Salve para aplicar"}>
      <div style={portError}>
        {falha
          ? `Sem resposta do leitor: ${falha}`
          : !status
            ? "Consultando…"
            : !salvo
              ? "Salve para aplicar"
              : status.conectado
                ? `Conectada (${rotulo})${status.lendo ? ` · ${status.etiquetas} etiquetas lidas` : ""}`
                : `Desconectada${status.erro ? `: ${status.erro}` : ""}`}
      </div>
      {status?.aviso && <div style={{ ...portError, marginTop: 8 }}>{status.aviso}</div>}
      {pode && status && dbm !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
          <label style={radioLabel}>Potência: {dbm} dBm</label>
          <input
            type="range"
            min={status.potenciaMin ?? 1}
            max={status.potenciaMax ?? 33}
            step={1}
            value={dbm}
            onChange={(e) => setDbm(Number(e.target.value))}
          />
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              style={btnGhost}
              className="berzerk-btn-ghost"
              disabled={aplicando}
              onClick={() => void aplicar()}
            >
              {aplicando ? "Aplicando…" : "Aplicar"}
            </button>
            <span style={radioDesc}>A mesa guarda a potência.</span>
          </div>
          {msg && <div style={msg.ok ? radioDesc : portError}>{msg.texto}</div>}
        </div>
      )}
    </Field>
  );
}

// === REST Read Test — comanda o WCF REST do iTAG e mostra TUDO que chega ===

/**
 * Sessão de teste de 15s pelo WCF REST (porta 9093): `limparLeitura` + `iniciar`
 * uma vez, poll de `RetornaTag` a cada 700ms, `parar` no fim. Mostra o corpo
 * CRU de cada resposta + cada EPC resolvido pela MESMA cadeia da produção
 * (nexus → decode SGTIN local).
 */
function RestReadTest({ host }: { host: string }) {
  const rfid = useRfid();
  const [listening, setListening] = useState(false);
  const [raw, setRaw] = useState<string[]>([]);
  const [epcs, setEpcs] = useState<string[]>([]);
  const [resolved, setResolved] = useState<Map<string, EpcLookupItem>>(new Map());
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setListening(true);
    setError(null);
    setRaw([]);
    setEpcs([]);
    setResolved(new Map());
    const seen = new Set<string>();
    let stopped = false;

    const ingest = (fresh: string[]) => {
      if (fresh.length === 0) return;
      for (const e of fresh) seen.add(e);
      setEpcs(Array.from(seen));
      void rfid
        .resolveEpcs(fresh)
        .then((m) => setResolved((prev) => new Map([...prev, ...m])))
        .catch(() => {});
    };

    void (async () => {
      try {
        await clearBuffer(host);
        await startReading(host);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setListening(false);
        return;
      }

      const until = Date.now() + 15_000;
      while (!stopped && Date.now() < until) {
        try {
          const poll = await pollItagTags(host);
          // Poll ok: erro de conexão anterior (ex.: porta errada) já não vale.
          setError(null);
          setRaw((prev) => {
            const line = poll.raw_preview.trim() || "(vazio)";
            return prev[prev.length - 1] === line ? prev : [...prev.slice(-19), line];
          });
          ingest(
            poll.tags
              .map((t) => t.trim().toUpperCase())
              .filter((t) => t && !seen.has(t)),
          );
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
        await new Promise((r) => setTimeout(r, 700));
      }

      stopped = true;
      void stopReading(host).catch(() => {});
      setListening(false);
    })();
  };

  return (
    <Field
      label="Teste de leitura (WCF REST)"
      hint="Inicia a leitura por 15s e mostra o que o iTAG devolver — encoste peças na mesa"
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <button
          type="button"
          style={btnGhost}
          className="berzerk-btn-ghost"
          onClick={run}
          disabled={listening}
        >
          {listening ? "Lendo… (encoste as peças)" : "▶ Ler pela mesa por 15s"}
        </button>
        {error && <div style={portError}>{error}</div>}
        {epcs.length > 0 && (
          <div style={mesaReadList}>
            {epcs.map((epc) => {
              const it = resolved.get(epc);
              return (
                <div key={epc} style={mesaReadRow}>
                  <code style={mesaReadEpc}>{epc}</code>
                  <span style={it ? mesaReadOk : mesaReadMiss}>
                    {it
                      ? [it.name, it.size, it.ean13].filter(Boolean).join(" · ") +
                        (it.name || it.size ? "" : " · só EAN (decode local)")
                      : "não resolvido"}
                  </span>
                </div>
              );
            })}
            <span style={mesaReadCount}>
              {epcs.length} {epcs.length === 1 ? "EPC extraído" : "EPCs extraídos"}
            </span>
          </div>
        )}
        {raw.length > 0 && (
          <div style={wsRawBox}>
            {raw.map((m, i) => (
              <code key={i} style={wsRawLine}>
                {m}
              </code>
            ))}
          </div>
        )}
      </div>
    </Field>
  );
}

// === iTAG iPrint Card ===

function IprintCard() {
  const [draft, setDraft] = useState<IprintConfig>(() => getIprintConfig());
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionStatus | null>(null);
  const initial = useState(() => getIprintConfig())[0];
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  async function handleTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const status = await invoke<ConnectionStatus>("itag_iprint_ping", {
        config: toRustConfig(draft),
      });
      setTestResult(status);
    } catch (err) {
      setTestResult({
        ok: false,
        host: draft.baseUrl,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  function save() {
    setIprintConfig(draft);
  }

  return (
    <div style={configCard}>
      <Field label="URL base" hint="Endpoint REST do iTAG (sem barra no final)">
        <input
          style={input}
          className="berzerk-input"
          value={draft.baseUrl}
          onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
          placeholder="http://itag2.itagalert.com.br/itagalert_integracao"
        />
      </Field>

      <Field label="Usuário" hint="Basic auth">
        <input
          style={input}
          className="berzerk-input"
          value={draft.basicUser}
          onChange={(e) => setDraft({ ...draft, basicUser: e.target.value })}
        />
      </Field>

      <Field label="Senha" hint="Basic auth · armazenada localmente">
        <input
          type="password"
          style={input}
          className="berzerk-input"
          value={draft.basicPass}
          onChange={(e) => setDraft({ ...draft, basicPass: e.target.value })}
        />
      </Field>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 22 }}>
        <Field label="Código Empresa" hint="Path /gerarRFID/{empresa}/{filial}">
          <input
            type="number"
            min={0}
            style={input}
            className="berzerk-input"
            value={draft.codigoEmpresa}
            onChange={(e) =>
              setDraft({
                ...draft,
                codigoEmpresa: parseInt(e.target.value, 10) || 0,
              })
            }
          />
        </Field>
        <Field label="Filial" hint="Idem">
          <input
            type="number"
            min={0}
            style={input}
            className="berzerk-input"
            value={draft.filial}
            onChange={(e) =>
              setDraft({ ...draft, filial: parseInt(e.target.value, 10) || 0 })
            }
          />
        </Field>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 22 }}>
        <Field label="Empresa origem" hint="Movimentação">
          <input
            type="number"
            min={0}
            style={input}
            className="berzerk-input"
            value={draft.empresaOrigem}
            onChange={(e) =>
              setDraft({
                ...draft,
                empresaOrigem: parseInt(e.target.value, 10) || 0,
              })
            }
          />
        </Field>
        <Field label="Empresa destino" hint="Movimentação">
          <input
            type="number"
            min={0}
            style={input}
            className="berzerk-input"
            value={draft.empresaDestino}
            onChange={(e) =>
              setDraft({
                ...draft,
                empresaDestino: parseInt(e.target.value, 10) || 0,
              })
            }
          />
        </Field>
        <Field label="Situação destino" hint="Ex.: 4 = estoque">
          <input
            type="number"
            min={0}
            style={input}
            className="berzerk-input"
            value={draft.situacaoDestino}
            onChange={(e) =>
              setDraft({
                ...draft,
                situacaoDestino: parseInt(e.target.value, 10) || 0,
              })
            }
          />
        </Field>
      </div>

      <div style={cardActions}>
        <button
          type="button"
          style={btnGhost}
          className="berzerk-btn-ghost"
          onClick={handleTest}
          disabled={testing}
        >
          {testing ? "Testando…" : "Testar conexão"}
        </button>
        {dirty && (
          <>
            <button
              type="button"
              style={btnGhost}
              className="berzerk-btn-ghost"
              onClick={() => setDraft(initial)}
            >
              Descartar
            </button>
            <button
              type="button"
              style={btnPrimary}
              className="berzerk-btn-primary"
              onClick={save}
            >
              Salvar
            </button>
          </>
        )}
      </div>

      {testResult && (
        <div
          style={{
            ...testBox,
            background: testResult.ok ? "var(--success-bg)" : "var(--danger-bg)",
            color: testResult.ok ? "var(--success-text)" : "var(--danger-text)",
            borderColor: testResult.ok
              ? "var(--success-border)"
              : "var(--danger-border)",
          }}
        >
          <span style={testIcon}>{testResult.ok ? "●" : "○"}</span>
          <div style={testCopy}>
            <strong style={testTitle}>
              {testResult.ok ? "iTAG respondeu" : "Não consegui conectar"}
            </strong>
            {testResult.message && (
              <code style={testDetail}>{testResult.message}</code>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// === Expedição Card (modo teste / simulação) ===

/**
 * Flags de operação da Expedição — DENTRO do app (não no .env). Persistem por
 * estação. Modo teste é a trava de segurança: ligado, a mesa roda o fluxo
 * inteiro mas NÃO expede nada no sistema.
 */
function ExpedicaoCard() {
  const [teste, setTeste] = useState(() => getExpedicaoMode() === "teste");
  const [simulacao, setSimulacao] = useState(() => isExpedicaoSimulacao());

  const onTeste = (on: boolean) => {
    setModoTeste(on);
    setTeste(on);
  };
  const onSimulacao = (on: boolean) => {
    setExpedicaoSimulacao(on);
    setSimulacao(on);
  };

  return (
    <div style={configCard}>
      <ToggleRow
        label="Modo teste"
        hint="Roda o fluxo inteiro (identifica, confere, imprime), mas NÃO marca o pedido como expedido. Nenhum efeito no sistema. Pode refazer à vontade."
        checked={teste}
        onChange={onTeste}
      />

      {!teste && (
        <div style={expWarn}>
          ⚠ MODO OFICIAL — ao fechar o pacote, o pedido é marcado como <strong>expedido</strong> e
          a movimentação é replicada pro Tiny. Use só quando for pra valer.
        </div>
      )}

      <div style={{ height: 1, background: "var(--border)" }} />

      <ToggleRow
        label="Simulação (sem servidor)"
        hint="Usa pedidos fictícios pra treinar/validar a tela quando o servidor de expedição ainda não responde. Deixe desligado pra usar dados reais."
        checked={simulacao}
        onChange={onSimulacao}
      />
    </div>
  );
}

export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div style={toggleRow}>
      <div style={toggleCopy}>
        <span style={toggleLabel}>{label}</span>
        <span style={toggleHint}>{hint}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        style={{
          ...toggleTrack,
          background: checked ? "var(--success-dot)" : "var(--bg-input)",
          borderColor: checked ? "var(--success-dot)" : "var(--border-strong)",
          justifyContent: checked ? "flex-end" : "flex-start",
        }}
      >
        <span style={toggleKnob} />
      </button>
    </div>
  );
}

// === Impressora de documentos (Expedição) — etiqueta J&T + DANFE ===

/**
 * Escolhe a impressora do Windows pra etiqueta/DANFE (SumatraPDF -print-to) e
 * dá um teste isolado — separa "a impressora funciona?" de "o pedido tem
 * etiqueta?". Vazio = impressora padrão do Windows.
 */
function LabelPrinterCard() {
  const [printers, setPrinters] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>(() => getLabelPrinter() ?? "");
  const [engine, setEngine] = useState<PrintEngineStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<PrintOutcome | null>(null);

  const load = () => {
    setLoading(true);
    void Promise.all([listPrinters(), printEngineStatus().catch(() => null)])
      .then(([ps, eng]) => {
        setPrinters(ps);
        setEngine(eng);
      })
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);

  const pick = (name: string) => {
    setSelected(name);
    setLabelPrinter(name || null);
  };

  const test = () => {
    setTesting(true);
    setResult(null);
    void imprimirTeste(selected || null)
      .then(setResult)
      .catch((e) =>
        setResult({ ok: false, printer: selected || null, message: e instanceof Error ? e.message : String(e), engine: "sumatra" }),
      )
      .finally(() => setTesting(false));
  };

  return (
    <div style={configCard}>
      <div
        style={{
          ...testBox,
          background: engine?.ok ? "var(--success-bg)" : "var(--warning-bg)",
          color: engine?.ok ? "var(--success-text)" : "var(--warning-text)",
          borderColor: engine?.ok ? "var(--success-border)" : "var(--warning-border)",
        }}
      >
        <span style={testIcon}>{engine?.ok ? "●" : "○"}</span>
        <div style={testCopy}>
          <strong style={testTitle}>
            {engine === null ? "Verificando motor de impressão…" : engine.ok ? "SumatraPDF encontrado" : "SumatraPDF NÃO encontrado"}
          </strong>
          {engine?.path && <code style={testDetail}>{engine.path}</code>}
          {engine && !engine.ok && engine.message && <code style={testDetail}>{engine.message}</code>}
        </div>
      </div>

      <Field
        label="Impressora"
        hint={`${printers.length} impressora(s) no Windows · a etiqueta/DANFE vai por aqui`}
      >
        <select
          style={input}
          className="berzerk-input"
          value={selected}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="">Padrão do Windows</option>
          {printers.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </Field>

      <div style={cardActions}>
        <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={load} disabled={loading}>
          {loading ? "Atualizando…" : "↻ Atualizar lista"}
        </button>
        <button type="button" style={btnPrimary} className="berzerk-btn-primary" onClick={test} disabled={testing}>
          {testing ? "Imprimindo…" : "Imprimir teste"}
        </button>
      </div>

      {result && (
        <div
          style={{
            ...testBox,
            background: result.ok ? "var(--success-bg)" : "var(--danger-bg)",
            color: result.ok ? "var(--success-text)" : "var(--danger-text)",
            borderColor: result.ok ? "var(--success-border)" : "var(--danger-border)",
          }}
        >
          <span style={testIcon}>{result.ok ? "●" : "○"}</span>
          <div style={testCopy}>
            <strong style={testTitle}>
              {result.ok
                ? `Enviado pra ${result.printer ?? "impressora padrão"}`
                : "Falha na impressão de teste"}
            </strong>
            {result.message && <code style={testDetail}>{result.message}</code>}
          </div>
        </div>
      )}
    </div>
  );
}

// === Impressora RFID direta (teste) ===

function ImpressoraRfidTesteCard() {
  const [printers, setPrinters] = useState<string[]>([]);
  const [destino, setDestino] = useState<string>(() => lerDestinoSalvo());
  const [descricao, setDescricao] = useState("");
  const [ean, setEan] = useState("");
  const [epc, setEpc] = useState("");
  const [confirmar, setConfirmar] = useState(false);
  const [zpl, setZpl] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [envio, setEnvio] = useState<EnvioRfid | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    void listPrinters().then(setPrinters);
  }, []);

  const fila = filaDoDestino(destino);
  const emLista = fila !== null && printers.includes(fila);
  const tcp = /^tcp:/i.test(destino.trim());

  const etiqueta = () => ({
    descricao,
    ean,
    epcHex: epc.trim(),
    confirmar: confirmar && tcp,
  });

  const mudarDestino = (d: string) => {
    setDestino(d);
    salvarDestino(d);
  };

  const gerarEpc = () => {
    setErro(null);
    try {
      setEpc(gerarEpcDeTeste(ean));
    } catch (e) {
      setErro(textoDoErro(e));
    }
  };

  const montar = () => {
    setErro(null);
    setEnvio(null);
    if (!EPC_RE.test(epc.trim())) {
      setErro("O EPC precisa ter exatamente 24 caracteres hexadecimais.");
      return;
    }
    void montarZpl(etiqueta())
      .then(setZpl)
      .catch((e) => setErro(textoDoErro(e)));
  };

  const imprimir = () => {
    setErro(null);
    setEnvio(null);
    if (!destino.trim()) {
      setErro("Escolha o destino da impressora.");
      return;
    }
    if (!EPC_RE.test(epc.trim())) {
      setErro("O EPC precisa ter exatamente 24 caracteres hexadecimais.");
      return;
    }
    setOcupado(true);
    void enviarEtiqueta(destino.trim(), etiqueta())
      .then((r) => {
        setEnvio(r);
        setZpl(r.zpl);
      })
      .catch((e) => setErro(textoDoErro(e)))
      .finally(() => setOcupado(false));
  };

  return (
    <div style={configCard}>
      <EtiquetagemDiretaConfig printers={printers} />
      <div style={portError}>
        Ferramenta de teste: grava o EPC no chip e imprime 1 etiqueta direto na Printronix T820.
        Ela não depende da opção de etiquetagem direta acima.
      </div>

      <Field
        label="Destino"
        hint={`Fila do Windows (a iTAG usa "${FILA_PADRAO_T820}") ou tcp:<ip> (porta 9100)`}
      >
        <select
          style={input}
          className="berzerk-input"
          value={emLista ? (fila ?? "") : ""}
          onChange={(e) => mudarDestino(destinoDaFila(e.target.value))}
        >
          <option value="">Outro destino (digite abaixo)</option>
          {printers.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <input
          style={{ ...input, marginTop: 8 }}
          className="berzerk-input"
          value={destino}
          onChange={(e) => mudarDestino(e.target.value)}
          placeholder={`fila:${FILA_PADRAO_T820}`}
          spellCheck={false}
        />
      </Field>

      <Field label="Descrição" hint="Texto da etiqueta (até 80 caracteres)">
        <input
          style={input}
          className="berzerk-input"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
          placeholder="Poliamida Tech Running - preta - Lettering - G"
          maxLength={80}
        />
      </Field>

      <Field label="EAN" hint="13 dígitos">
        <input
          style={input}
          className="berzerk-input"
          value={ean}
          onChange={(e) => setEan(e.target.value)}
          placeholder="7897439358981"
          inputMode="numeric"
          spellCheck={false}
        />
      </Field>

      <Field label="EPC" hint="24 hex. O de teste usa serial na faixa alta (não colide com os da iTAG)">
        <div style={{ display: "flex", gap: 8 }}>
          <input
            style={{ ...input, flex: 1 }}
            className="berzerk-input"
            value={epc}
            onChange={(e) => setEpc(e.target.value.toUpperCase())}
            placeholder="3035E2057C230E800000306C"
            maxLength={24}
            spellCheck={false}
          />
          <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={gerarEpc}>
            Gerar EPC de teste
          </button>
        </div>
      </Field>

      <label style={radioLabel}>
        <input
          type="checkbox"
          checked={confirmar}
          disabled={!tcp}
          onChange={(e) => setConfirmar(e.target.checked)}
          style={{ marginRight: 8 }}
        />
        Pedir confirmação de leitura (só TCP)
      </label>

      <div style={cardActions}>
        <button type="button" style={btnGhost} className="berzerk-btn-ghost" onClick={montar}>
          Montar ZPL
        </button>
      </div>

      <Field label="ZPL (pré-visualização)" hint="Somente leitura: ao imprimir, o app monta o ZPL de novo a partir dos campos acima">
        <textarea
          style={{ ...input, minHeight: 180, resize: "vertical" }}
          className="berzerk-input"
          value={zpl}
          readOnly
          spellCheck={false}
        />
      </Field>

      <div style={cardActions}>
        <button
          type="button"
          style={btnPrimary}
          className="berzerk-btn-primary"
          onClick={imprimir}
          disabled={ocupado}
        >
          {ocupado ? "Enviando…" : "Imprimir 1 etiqueta"}
        </button>
      </div>

      {envio && (
        <div style={portError}>
          Enviado: {envio.bytesEnviados} bytes.
          {envio.resposta !== null &&
            ` Resposta da impressora: ${envio.resposta || "(vazia)"}`}
        </div>
      )}
      {erro && <div style={{ ...portError, color: "var(--danger-text)" }}>{erro}</div>}
    </div>
  );
}

// Opt-in por PC: a Etiquetagem imprime direto na impressora RFID, com o EPC
// emitido pelo Nexus. Desligada, tudo segue pela iTAG.
function EtiquetagemDiretaConfig({ printers }: { printers: string[] }) {
  const [cfg, setCfg] = useState(() => {
    const c = getDeviceConfig().etiquetagemDireta;
    return { ativo: c.ativo, destino: c.destino || lerDestinoSalvo() };
  });
  const salvar = (next: { ativo: boolean; destino: string }) => {
    setCfg(next);
    setEtiquetagemDireta(next);
  };
  const fila = filaDoDestino(cfg.destino);
  const emLista = fila !== null && printers.includes(fila);
  const semDestino = cfg.ativo && !cfg.destino.trim();

  return (
    <div>
      <label style={radioLabel}>
        <input
          type="checkbox"
          checked={cfg.ativo}
          onChange={(e) => salvar({ ...cfg, ativo: e.target.checked })}
          style={{ marginRight: 8 }}
        />
        Etiquetagem imprime direto por este app (EPC emitido pelo Nexus)
      </label>
      <div style={portError}>
        Com a opção desligada, a etiquetagem segue pela iTAG.
      </div>
      <div style={portError}>
        Pela fila do Windows, a etiqueta conta como enviada quando a fila aceita. Fila pausada ou
        impressora parada: interrompa e confira o que saiu.
      </div>
      <Field label="Destino da etiquetagem direta" hint="Fila do Windows ou tcp:<ip> (porta 9100)">
        <select
          style={input}
          className="berzerk-input"
          value={emLista ? (fila ?? "") : ""}
          onChange={(e) => salvar({ ...cfg, destino: destinoDaFila(e.target.value) })}
        >
          <option value="">Outro destino (digite abaixo)</option>
          {printers.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <input
          style={{ ...input, marginTop: 8 }}
          className="berzerk-input"
          value={cfg.destino}
          onChange={(e) => salvar({ ...cfg, destino: e.target.value })}
          placeholder={`fila:${FILA_PADRAO_T820}`}
          spellCheck={false}
        />
      </Field>
      {semDestino && (
        <div style={{ ...portError, color: "var(--danger-text)" }}>
          Escolha o destino: sem ele a etiquetagem continua pela iTAG.
        </div>
      )}
    </div>
  );
}

// === Helpers ===

function SectionHeader({ kicker, label }: { kicker: string; label: string }) {
  return (
    <div style={sectionHeader}>
      <span style={sectionKicker}>― {kicker} ―</span>
      <h3 style={sectionLabel}>{label}</h3>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={field}>
      <div style={fieldHead}>
        <span style={fieldLabel}>{label}</span>
        {hint && <span style={fieldHint}>{hint}</span>}
      </div>
      {children}
    </div>
  );
}

// === Hover CSS ===

if (typeof document !== "undefined" && !document.getElementById("berzerk-settings-styles")) {
  const style = document.createElement("style");
  style.id = "berzerk-settings-styles";
  style.textContent = `
    .berzerk-input:focus {
      outline: none;
      border-color: var(--border-focus) !important;
    }
    .berzerk-btn-primary:hover { background: var(--accent-hover) !important; }
    .berzerk-btn-ghost:hover {
      background: var(--bg-card-hover) !important;
      border-color: var(--border-strong) !important;
    }
    .berzerk-btn-danger:hover {
      background: var(--danger-bg) !important;
      color: var(--danger-text) !important;
      border-color: var(--danger-border) !important;
    }
  `;
  document.head.appendChild(style);
}

// === Styles ===

const page: CSSProperties = {
  minHeight: "100vh",
  background: "var(--bg)",
  color: "var(--text)",
  display: "flex",
  flexDirection: "column",
  position: "relative",
  overflow: "hidden",
};

const subHeader: CSSProperties = {
  position: "relative",
  display: "grid",
  gridTemplateColumns: "1fr auto 1fr",
  alignItems: "center",
  gap: 18,
  padding: "20px 40px",
  borderBottom: "1px solid var(--border)",
  background: "var(--bg)",
};

const subHeaderLeft: CSSProperties = { gridColumn: "1", justifySelf: "start" };
const subHeaderRight: CSSProperties = { gridColumn: "3" };

const title: CSSProperties = {
  margin: 0,
  fontSize: 17,
  fontWeight: 600,
  color: "var(--text)",
  letterSpacing: -0.1,
};

const body: CSSProperties = {
  position: "relative",
  flex: 1,
  padding: "40px 32px 80px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 48,
};

const section: CSSProperties = {
  width: "100%",
  maxWidth: 620,
  display: "flex",
  flexDirection: "column",
  gap: 14,
};

const sectionHeader: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const sectionKicker: CSSProperties = {
  fontSize: 10,
  letterSpacing: 3,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const sectionLabel: CSSProperties = {
  margin: 0,
  fontSize: 18,
  fontWeight: 700,
  color: "var(--text)",
  letterSpacing: -0.2,
  lineHeight: 1.2,
};

const configCard: CSSProperties = {
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: 22,
  display: "flex",
  flexDirection: "column",
  gap: 16,
};

const configRow: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 16,
};

const configMeta: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const configLabel: CSSProperties = {
  fontSize: 10,
  letterSpacing: 2,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const configValue: CSSProperties = {
  fontSize: 14,
  color: "var(--text)",
};

const configValueMono: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  color: "var(--text)",
};

const pillReady: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 7,
  padding: "4px 10px",
  background: "var(--success-bg)",
  color: "var(--success-text)",
  border: "1px solid var(--success-border)",
  borderRadius: 999,
  fontSize: 10,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: 1.2,
  alignSelf: "flex-start",
};

const pillDotReady: CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: "50%",
  background: "var(--success-dot)",
};

const field: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const fieldHead: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 10,
};

const fieldLabel: CSSProperties = {
  fontSize: 11,
  letterSpacing: 1.5,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const fieldHint: CSSProperties = {
  fontSize: 11,
  color: "var(--text-faint)",
  fontStyle: "italic",
};

const input: CSSProperties = {
  width: "100%",
  padding: "10px 12px",
  fontSize: 13,
  fontFamily: "var(--font-mono)",
  background: "var(--bg-input)",
  color: "var(--text)",
  // border-strong de propósito: o fundo do input é quase igual ao do card,
  // sem uma borda visível o operador não acha onde digitar.
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  boxSizing: "border-box",
  transition: "border-color 120ms",
};

const portList: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const portEmpty: CSSProperties = {
  padding: "14px 16px",
  background: "var(--bg-input)",
  border: "1px dashed var(--border)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--text-muted)",
  textAlign: "center",
};

const portOption: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "10px 14px",
  border: "1px solid",
  borderRadius: 8,
  cursor: "pointer",
  textAlign: "left",
  fontFamily: "inherit",
  transition: "background 120ms, border-color 120ms",
};

const portInfo: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
};

const portName: CSSProperties = {
  fontSize: 13,
  color: "var(--text)",
  fontWeight: 600,
};

const portVidPid: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--text-muted)",
};

const portCheck: CSSProperties = {
  color: "var(--text)",
  fontSize: 16,
  fontWeight: 700,
};

const portError: CSSProperties = {
  padding: "10px 14px",
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  borderRadius: 8,
  fontSize: 12,
};

const testBox: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 10,
  padding: "10px 14px",
  border: "1px solid",
  borderRadius: 10,
  fontSize: 12,
};

const testIcon: CSSProperties = {
  fontSize: 16,
  lineHeight: 1,
  marginTop: 1,
};

const testCopy: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  flex: 1,
};

const testTitle: CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
};

const testDetail: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  opacity: 0.85,
};

const radioGroup: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const radioOption: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 10,
  padding: "10px 12px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 8,
};

const radio: CSSProperties = {
  marginTop: 3,
  accentColor: "var(--text)",
};

const radioBody: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  flex: 1,
};

const radioLabel: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text)",
};

const radioDesc: CSSProperties = {
  fontSize: 11,
  color: "var(--text-muted)",
};

const cardActions: CSSProperties = {
  display: "flex",
  gap: 10,
  justifyContent: "flex-end",
};

const btnPrimary: CSSProperties = {
  padding: "9px 16px",
  fontSize: 12,
  fontWeight: 700,
  border: 0,
  borderRadius: 8,
  background: "var(--accent)",
  color: "var(--accent-text)",
  cursor: "pointer",
  textTransform: "uppercase",
  letterSpacing: 1,
  transition: "background 120ms",
};

const btnDisabled: CSSProperties = {
  ...btnPrimary,
  background: "var(--bg-input)",
  color: "var(--text-muted)",
  cursor: "not-allowed",
};

const btnGhost: CSSProperties = {
  padding: "9px 14px",
  fontSize: 12,
  fontWeight: 600,
  border: "1px solid var(--border)",
  borderRadius: 8,
  background: "transparent",
  color: "var(--text-secondary)",
  cursor: "pointer",
  textTransform: "uppercase",
  letterSpacing: 1,
  transition: "background 120ms, color 120ms, border-color 120ms",
};

const btnDanger: CSSProperties = {
  ...btnGhost,
  color: "var(--text-muted)",
};


// --- Teste de leitura da mesa ---

const mesaReadList: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  padding: "10px 12px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 8,
};

const mesaReadRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
};

const mesaReadEpc: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  color: "var(--text)",
};

const mesaReadOk: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--success-text)",
};

const mesaReadMiss: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--warning-text)",
};

const mesaReadCount: CSSProperties = {
  fontSize: 11,
  color: "var(--text-muted)",
  paddingTop: 4,
  borderTop: "1px solid var(--border)",
};

const wsRawBox: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  padding: "8px 10px",
  background: "var(--bg)",
  border: "1px dashed var(--border)",
  borderRadius: 8,
  maxHeight: 180,
  overflowY: "auto",
};

const wsRawLine: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  color: "var(--text-muted)",
  wordBreak: "break-all",
};

const toggleRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 18,
};

const toggleCopy: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  flex: 1,
};

const toggleLabel: CSSProperties = {
  fontSize: 14,
  fontWeight: 700,
  color: "var(--text)",
};

const toggleHint: CSSProperties = {
  fontSize: 12,
  color: "var(--text-muted)",
  lineHeight: 1.5,
};

const toggleTrack: CSSProperties = {
  flexShrink: 0,
  width: 46,
  height: 26,
  borderRadius: 999,
  border: "1px solid",
  padding: 2,
  display: "flex",
  alignItems: "center",
  cursor: "pointer",
  transition: "background 140ms, border-color 140ms",
};

const toggleKnob: CSSProperties = {
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: "white",
  boxShadow: "0 1px 2px rgba(0,0,0,.3)",
};

const expWarn: CSSProperties = {
  padding: "10px 12px",
  background: "var(--danger-bg, var(--warning-bg))",
  color: "var(--danger-text, var(--warning-text))",
  border: "1px solid var(--danger-border, var(--warning-border))",
  borderRadius: 8,
  fontSize: 12,
  lineHeight: 1.5,
};

const infoCard: CSSProperties = {
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: 20,
  display: "flex",
  flexDirection: "column",
  gap: 12,
};

const infoRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 14,
  padding: "10px 14px",
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: 8,
};

const infoLabel: CSSProperties = {
  fontSize: 10,
  letterSpacing: 2,
  textTransform: "uppercase",
  color: "var(--text-muted)",
  fontWeight: 700,
};

const infoValueMono: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  color: "var(--text)",
};

const infoHelp: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: "var(--text-secondary)",
  lineHeight: 1.55,
};
