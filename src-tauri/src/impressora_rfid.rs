// Impressão RFID direta na Printronix T820 (emulação ZGL/ZPL), só como
// FERRAMENTA DE TESTE em Configurações. A Etiquetagem oficial continua pela
// iTAG; nada aqui é chamado por ela.
//
// O ZPL reproduz, byte a byte, o job real que a iTAG manda pra impressora
// (capturado em `impressora_rfid/job-itag-referencia.zpl`): o logo `~DGR`, o
// `^RFW,H` que grava o EPC no chip e o texto. A iTAG imprime pela fila do
// Windows `Printronix Auto ID T820 - PGL`, em RAW (documento "Java Printing").
//
// Superfície fechada: o webview manda só os CAMPOS da etiqueta (nunca bytes ou
// ZPL); o ZPL é montado aqui, e só aqui, antes de enviar.
//
// Destinos de envio:
//   tcp:<host>[:9100]             só a porta 9100; host = nome ou IPv4
//   fila:<nome da impressora>     spooler do Windows, datatype RAW (só Windows)
//   arquivo:<caminho>             só em build de desenvolvimento (debug_assertions)
//
// NÃO testado em hardware.

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// Bloco `~DGR:10.GRF,...` com o logo, igual ao do job da iTAG (termina com as
/// linhas em branco que precedem o `^XA`).
const LOGO_GRF: &str = include_str!("impressora_rfid/logo-10.grf.txt");

/// Limite do texto da descrição (o `^FB400,2` do job quebra em até 2 linhas).
const DESCRICAO_MAX: usize = 80;
const EAN_MAX: usize = 20;

/// Única porta aceita no destino `tcp:` (RAW/JetDirect da impressora).
const PORTA_RAW: u16 = 9100;
const TEMPO_CONEXAO: Duration = Duration::from_secs(3);
const TEMPO_ESCRITA: Duration = Duration::from_secs(5);
const TEMPO_RESPOSTA: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EtiquetaRfid {
    pub descricao: String,
    pub ean: String,
    pub epc_hex: String,
    pub confirmar: bool,
}

/// Tira `^` e `~` (começam comandos ZPL) e caracteres de controle. Acento fica:
/// o job usa `^CI28` (UTF-8). Corta em `max` caracteres.
pub fn limpar_texto(s: &str, max: usize) -> String {
    s.chars()
        .filter(|c| *c != '^' && *c != '~' && !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max)
        .collect::<String>()
        .trim_end()
        .to_string()
}

/// Um job por etiqueta, sem `^PQ`. Com `confirmar`, pede a leitura do chip de
/// volta (`^FN1^RFR,H^FS`) e devolve o EPC lido pelo host (`^HV1,24,EPC=^FS`).
pub fn montar_zpl(e: &EtiquetaRfid) -> Result<String, String> {
    let epc = e.epc_hex.trim().to_ascii_uppercase();
    if epc.len() != 24 || !epc.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "o EPC precisa ter exatamente 24 caracteres hexadecimais (veio {} caracteres)",
            epc.chars().count()
        ));
    }
    let descricao = limpar_texto(&e.descricao, DESCRICAO_MAX);
    if descricao.is_empty() {
        return Err("informe a descrição da etiqueta".to_string());
    }
    let ean = limpar_texto(&e.ean, EAN_MAX);
    if ean.is_empty() {
        return Err("informe o EAN da etiqueta".to_string());
    }
    let confirmacao = if e.confirmar {
        "^FN1^RFR,H^FS\n^HV1,24,EPC=^FS\n"
    } else {
        ""
    };
    Ok(format!(
        "{LOGO_GRF}^XA\n^LH10,15\n^CI28\n\n^RFW,H^FD{epc}^FS\n^FO15,20^XGR:10.GRF^FS\n\n\n\n\
         ^FO135,10^A0N,27^FB400,2,4,L,0^FD{descricao}^FS\n\n\
         ^FO135,73^A0N,27^FDREF: {ean}^FS\n\n\
         ^FO135,105^A0N,27^FD{epc}^FS\n\n\n\n{confirmacao}^XZ"
    ))
}

// ------------------------------------------------------------------ destino

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destino {
    Tcp { host: String, porta: u16 },
    Fila(String),
    #[cfg(debug_assertions)]
    Arquivo(String),
}

pub fn interpretar_destino(destino: &str) -> Result<Destino, String> {
    let d = destino.trim();
    let (tipo, resto) = d
        .split_once(':')
        .ok_or("destino inválido: use tcp:<host>[:porta], fila:<impressora> ou arquivo:<caminho>")?;
    let resto = resto.trim();
    match tipo.trim().to_ascii_lowercase().as_str() {
        "tcp" => {
            if resto.is_empty() {
                return Err("informe o endereço da impressora (tcp:192.168.0.50)".to_string());
            }
            if resto.starts_with('[') || resto.matches(':').count() > 1 {
                return Err("endereço IPv6 não é aceito: use o nome ou o IPv4 da impressora".to_string());
            }
            let (host, porta) = match resto.split_once(':') {
                Some((h, p)) => (h.trim(), Some(p.trim())),
                None => (resto, None),
            };
            if let Some(p) = porta {
                match p.parse::<u16>() {
                    Ok(PORTA_RAW) => {}
                    Ok(outra) => {
                        return Err(format!(
                            "só a porta {PORTA_RAW} é aceita (veio {outra}): use tcp:{host} ou tcp:{host}:{PORTA_RAW}"
                        ))
                    }
                    Err(_) => return Err(format!("porta inválida: {p}")),
                }
            }
            if host.is_empty()
                || !host
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
            {
                return Err("endereço da impressora inválido: use só o nome ou o IPv4".to_string());
            }
            Ok(Destino::Tcp {
                host: host.to_string(),
                porta: PORTA_RAW,
            })
        }
        "fila" => {
            if resto.is_empty() {
                Err("informe o nome da impressora do Windows (fila:Printronix Auto ID T820 - PGL)".to_string())
            } else {
                Ok(Destino::Fila(resto.to_string()))
            }
        }
        #[cfg(debug_assertions)]
        "arquivo" => {
            if resto.is_empty() {
                Err("informe o caminho do arquivo (arquivo:C:\\temp\\etiqueta.zpl)".to_string())
            } else {
                Ok(Destino::Arquivo(resto.to_string()))
            }
        }
        _ => Err("destino não suportado: use tcp:<host> ou fila:<impressora>".to_string()),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvioResultado {
    pub bytes_enviados: usize,
    pub resposta: Option<String>,
    /// O ZPL que foi enviado (a tela mostra).
    pub zpl: String,
}

fn enviar_tcp(host: &str, porta: u16, dados: &[u8], ler_resposta: bool) -> Result<Option<String>, String> {
    let enderecos: Vec<_> = (host, porta)
        .to_socket_addrs()
        .map_err(|e| format!("não achei a impressora \"{host}\": {e}"))?
        .collect();
    let mut ultimo = format!("sem endereço para \"{host}\"");
    let mut fluxo = None;
    for a in &enderecos {
        match TcpStream::connect_timeout(a, TEMPO_CONEXAO) {
            Ok(s) => {
                fluxo = Some(s);
                break;
            }
            Err(e) => ultimo = e.to_string(),
        }
    }
    let mut s = fluxo.ok_or_else(|| {
        format!("não conectou em {host}:{porta} em {} s: {ultimo}", TEMPO_CONEXAO.as_secs())
    })?;
    s.set_write_timeout(Some(TEMPO_ESCRITA)).ok();
    s.write_all(dados)
        .and_then(|_| s.flush())
        .map_err(|e| format!("falhou ao enviar pra {host}:{porta}: {e}"))?;
    if !ler_resposta {
        return Ok(None);
    }
    // A impressora responde o `^HV` (EPC lido do chip). Espera até 3 s; depois
    // do primeiro pedaço, um silêncio curto encerra.
    s.set_read_timeout(Some(Duration::from_millis(400))).ok();
    let limite = Instant::now() + TEMPO_RESPOSTA;
    let mut recebido = Vec::new();
    let mut buf = [0u8; 512];
    while Instant::now() < limite {
        match s.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => recebido.extend_from_slice(&buf[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                if !recebido.is_empty() {
                    break;
                }
            }
            Err(e) => return Err(format!("falhou ao ler a resposta da impressora: {e}")),
        }
    }
    Ok(Some(String::from_utf8_lossy(&recebido).trim().to_string()))
}

/// Spooler do Windows, datatype RAW: os bytes seguem direto pra impressora sem
/// passar pelo driver gráfico. Sem leitura de resposta por este caminho.
#[cfg(windows)]
fn enviar_fila(nome: &str, dados: &[u8]) -> Result<(), String> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW,
        StartPagePrinter, WritePrinter, DOC_INFO_1W, PRINTER_HANDLE,
    };

    fn largo(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let erro_os = || std::io::Error::last_os_error().to_string();

    let nome_w = largo(nome);
    let mut doc_nome = largo("Berzerk Client - etiqueta RFID (teste)");
    let mut tipo = largo("RAW");
    let tamanho = u32::try_from(dados.len()).map_err(|_| "job grande demais".to_string())?;

    // SAFETY: todos os ponteiros apontam pra buffers vivos até o fim da função;
    // o handle só é usado depois de OpenPrinterW devolver sucesso e é fechado em
    // todos os caminhos.
    unsafe {
        let mut h = PRINTER_HANDLE::default();
        if OpenPrinterW(nome_w.as_ptr(), &mut h, null()) == 0 {
            return Err(format!(
                "não abriu a impressora \"{nome}\" (confira o nome da fila): {}",
                erro_os()
            ));
        }
        let info = DOC_INFO_1W {
            pDocName: doc_nome.as_mut_ptr(),
            pOutputFile: null_mut(),
            pDatatype: tipo.as_mut_ptr(),
        };
        if StartDocPrinterW(h, 1, &info) == 0 {
            let e = erro_os();
            ClosePrinter(h);
            return Err(format!("o spooler recusou o documento RAW: {e}"));
        }
        if StartPagePrinter(h) == 0 {
            let e = erro_os();
            EndDocPrinter(h);
            ClosePrinter(h);
            return Err(format!("o spooler recusou a página: {e}"));
        }
        let mut escritos: u32 = 0;
        let ok = WritePrinter(h, dados.as_ptr() as *const c_void, tamanho, &mut escritos);
        let e_escrita = if ok == 0 { Some(erro_os()) } else { None };
        EndPagePrinter(h);
        // É o EndDocPrinter que fecha o job no spooler: se falhar, nada saiu.
        let e_fim = if EndDocPrinter(h) == 0 { Some(erro_os()) } else { None };
        ClosePrinter(h);
        if let Some(e) = e_escrita {
            return Err(format!("falhou ao escrever na fila: {e}"));
        }
        if let Some(e) = e_fim {
            return Err(format!("o spooler não fechou o documento: {e}"));
        }
        if escritos != tamanho {
            return Err(format!(
                "o spooler aceitou só {escritos} de {tamanho} bytes"
            ));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn enviar_fila(_nome: &str, _dados: &[u8]) -> Result<(), String> {
    Err("a fila do Windows (fila:) só funciona no Windows".to_string())
}

pub fn enviar(destino: &str, etiqueta: &EtiquetaRfid) -> Result<EnvioResultado, String> {
    let destino = interpretar_destino(destino)?;
    let zpl = montar_zpl(etiqueta)?;
    let dados = zpl.as_bytes();
    // Com `confirmar` a impressora devolve o EPC lido do chip; só TCP dá pra ouvir.
    let resposta = match destino {
        Destino::Tcp { host, porta } => enviar_tcp(&host, porta, dados, etiqueta.confirmar)?,
        Destino::Fila(nome) => {
            enviar_fila(&nome, dados)?;
            None
        }
        #[cfg(debug_assertions)]
        Destino::Arquivo(caminho) => {
            std::fs::write(&caminho, dados)
                .map_err(|e| format!("não gravou {caminho}: {e}"))?;
            None
        }
    };
    Ok(EnvioResultado {
        bytes_enviados: dados.len(),
        resposta,
        zpl,
    })
}

#[tauri::command]
pub fn impressora_rfid_montar_zpl(etiqueta: EtiquetaRfid) -> Result<String, String> {
    montar_zpl(&etiqueta)
}

#[tauri::command]
pub async fn impressora_rfid_enviar(
    destino: String,
    etiqueta: EtiquetaRfid,
) -> Result<EnvioResultado, String> {
    tauri::async_runtime::spawn_blocking(move || enviar(&destino, &etiqueta))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const REFERENCIA: &str = include_str!("impressora_rfid/job-itag-referencia.zpl");

    fn exemplo(confirmar: bool) -> EtiquetaRfid {
        EtiquetaRfid {
            descricao: "Poliamida Tech Running - preta - Lettering - G".into(),
            ean: "7897439358981".into(),
            epc_hex: "3035E2057C230E800000306C".into(),
            confirmar,
        }
    }

    #[test]
    fn job_igual_ao_da_itag_byte_a_byte() {
        let zpl = montar_zpl(&exemplo(false)).unwrap();
        assert_eq!(zpl.as_bytes(), REFERENCIA.as_bytes());
        assert!(!zpl.contains("^PQ"));
    }

    #[test]
    fn confirmacao_entra_antes_do_xz() {
        let zpl = montar_zpl(&exemplo(true)).unwrap();
        assert!(zpl.ends_with("^FN1^RFR,H^FS\n^HV1,24,EPC=^FS\n^XZ"));
        let sem = montar_zpl(&exemplo(false)).unwrap();
        let (cabeca, _) = sem.split_at(sem.len() - 3);
        assert!(zpl.starts_with(cabeca));
    }

    #[test]
    fn epc_em_minusculo_vira_maiusculo_e_invalido_e_recusado() {
        let mut e = exemplo(false);
        e.epc_hex = " 3035e2057c230e800000306c ".into();
        assert_eq!(montar_zpl(&e).unwrap().as_bytes(), REFERENCIA.as_bytes());
        for ruim in ["", "3035", "3035E2057C230E800000306", "3035E2057C230E800000306CC", "3035E2057C230E800000306G"] {
            let mut e = exemplo(false);
            e.epc_hex = ruim.into();
            assert!(montar_zpl(&e).is_err(), "{ruim}");
        }
    }

    #[test]
    fn texto_nao_injeta_comando_zpl_e_mantem_acento() {
        let mut e = exemplo(false);
        e.descricao = "Calça ^XZ~JA\nLeggíng\t- G".into();
        let zpl = montar_zpl(&e).unwrap();
        assert!(zpl.contains("^FDCalça XZJALeggíng- G^FS"), "{zpl}");
        // Só os comandos do próprio job: nenhum `^`/`~` vindo do texto.
        assert_eq!(zpl.matches("~DGR").count(), 1);
        assert_eq!(zpl.matches("^XZ").count(), 1);
    }

    #[test]
    fn descricao_corta_em_80_caracteres() {
        let mut e = exemplo(false);
        e.descricao = "ã".repeat(200);
        let zpl = montar_zpl(&e).unwrap();
        assert!(zpl.contains(&format!("^FD{}^FS", "ã".repeat(80))));
        assert_eq!(limpar_texto("  abc  ", 80), "abc");
    }

    #[test]
    fn descricao_e_ean_vazios_sao_recusados() {
        let mut e = exemplo(false);
        e.descricao = " ^~ ".into();
        assert!(montar_zpl(&e).is_err());
        let mut e = exemplo(false);
        e.ean = "".into();
        assert!(montar_zpl(&e).is_err());
    }

    #[test]
    fn destinos() {
        assert_eq!(
            interpretar_destino("tcp:192.168.0.50"),
            Ok(Destino::Tcp { host: "192.168.0.50".into(), porta: 9100 })
        );
        assert_eq!(
            interpretar_destino(" TCP:impressora.local:9100 "),
            Ok(Destino::Tcp { host: "impressora.local".into(), porta: 9100 })
        );
        assert_eq!(
            interpretar_destino("fila:Printronix Auto ID T820 - PGL"),
            Ok(Destino::Fila("Printronix Auto ID T820 - PGL".into()))
        );
        for ruim in ["", "192.168.0.50", "tcp:", "tcp:host:abc", "fila:", "usb:x", "arquivo:"] {
            assert!(interpretar_destino(ruim).is_err(), "{ruim}");
        }
    }

    #[test]
    fn tcp_so_na_porta_9100_e_sem_ipv6() {
        let e = interpretar_destino("tcp:10.0.0.5:22").unwrap_err();
        assert!(e.contains("9100"), "{e}");
        assert!(interpretar_destino("tcp:10.0.0.5:0").is_err());
        let e = interpretar_destino("tcp:[::1]:9100").unwrap_err();
        assert!(e.contains("IPv6"), "{e}");
        let e = interpretar_destino("tcp:fe80::1").unwrap_err();
        assert!(e.contains("IPv6"), "{e}");
        assert!(interpretar_destino("tcp:host name").is_err());
        assert!(interpretar_destino("tcp:a/b").is_err());
    }

    #[test]
    #[cfg(debug_assertions)]
    fn arquivo_so_em_desenvolvimento() {
        assert_eq!(
            interpretar_destino("arquivo:C:\\temp\\e.zpl"),
            Ok(Destino::Arquivo("C:\\temp\\e.zpl".into()))
        );
        assert!(interpretar_destino("arquivo:").is_err());
    }

    #[test]
    #[cfg(not(debug_assertions))]
    fn arquivo_em_release_e_nao_suportado() {
        let e = interpretar_destino("arquivo:C:\\temp\\e.zpl").unwrap_err();
        assert!(e.contains("não suportado"), "{e}");
    }

    #[test]
    #[cfg(debug_assertions)]
    fn envio_para_arquivo_monta_o_zpl_no_rust_e_grava() {
        let caminho = std::env::temp_dir().join(format!("berzerk-zpl-{}.zpl", std::process::id()));
        let r = enviar(&format!("arquivo:{}", caminho.display()), &exemplo(false)).unwrap();
        assert_eq!(r.zpl.as_bytes(), REFERENCIA.as_bytes());
        assert_eq!(r.bytes_enviados, r.zpl.len());
        assert_eq!(std::fs::read(&caminho).unwrap(), REFERENCIA.as_bytes());
        let _ = std::fs::remove_file(&caminho);
    }

    #[test]
    fn etiqueta_invalida_nao_chega_a_enviar() {
        let mut e = exemplo(false);
        e.epc_hex = "123".into();
        assert!(enviar("tcp:127.0.0.1", &e).is_err());
    }

    #[test]
    fn envio_tcp_so_le_resposta_com_confirmar() {
        // A porta é fixa em 9100: se estiver livre aqui, o teste roda; senão pula.
        use std::net::TcpListener;
        let Ok(l) = TcpListener::bind("127.0.0.1:9100") else {
            eprintln!("porta 9100 ocupada: teste de TCP pulado");
            return;
        };
        let t = std::thread::spawn(move || {
            let mut respostas = Vec::new();
            for _ in 0..2 {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = vec![0u8; 8192];
                let n = s.read(&mut buf).unwrap();
                respostas.push(n);
                s.write_all(b"EPC=3035E2057C230E800000306C\r\n").unwrap();
            }
            respostas
        });
        let r = enviar("tcp:127.0.0.1:9100", &exemplo(true)).unwrap();
        assert_eq!(r.resposta.as_deref(), Some("EPC=3035E2057C230E800000306C"));
        assert!(r.zpl.contains("^HV1,24,EPC=^FS"));
        let r = enviar("tcp:127.0.0.1", &exemplo(false)).unwrap();
        assert_eq!(r.resposta, None);
        assert!(t.join().unwrap().iter().all(|n| *n > 0));
    }

    #[test]
    #[cfg(not(windows))]
    fn fila_fora_do_windows_da_erro_claro() {
        let e = enviar("fila:qualquer", &exemplo(false)).unwrap_err();
        assert!(e.contains("só funciona no Windows"));
    }
}
