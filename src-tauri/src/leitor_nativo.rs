// Leitor nativo da mesa RFID (Cykeo CKD1L): o Client fala direto com a mesa,
// por USB HID ou serial, sem iTAG Monitor nem conector no meio.
//
// Entra quando o "host do iTAG Monitor" configurado na estação é:
//   nativo                 → USB HID (acha a mesa sozinho)
//   nativo:COM5            → serial nessa porta, 115200
//   nativo:COM5:57600      → serial com outra velocidade
// A serial NÃO é varrida sozinha de propósito: mandar bytes pra toda porta COM
// acorda impressora térmica que estiver numa delas.
//
// A mesa Acura HexaPad-10 (módulo ThingMagic, serial USB CDC) é outro driver,
// no mesmo estado público e na mesma thread (`hexapad.rs`):
//   nativo:hexapad         → acha a porta USB serial sozinho
//   nativo:hexapad:COM5    → porta explícita (Linux: nativo:hexapad:/dev/ttyACM0)
// A tela não precisa saber qual mesa é: `usar`, `comando`, `tags`, etc. servem
// às duas.
//
// Desenho: UMA thread é dona do aparelho. Os comandos do front só mudam o
// estado DESEJADO (ler ou não, limpar, potência) e a thread converge pra ele.
// Com isso nenhum comando fica preso esperando a mesa, e a thread vigia a
// saúde o tempo todo, inclusive durante a leitura: cabo solto ou mesa travada
// vira "desconectada" na tela em vez de "conectada e não lê".

mod hexapad;

use crate::gx_protocolo as gx;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

const USB_VID: u16 = 0x03EB;
const USB_PID: u16 = 0x2421;
const BAUD_PADRAO: u32 = 115_200;

/// Silêncio durante a leitura (mesa vazia não manda nada) até conferir se a
/// mesa ainda responde.
const SILENCIO_ATE_CONFERIR: Duration = Duration::from_secs(8);
/// Com a leitura parada, de quanto em quanto tempo confere a mesa.
const INTERVALO_SAUDE: Duration = Duration::from_secs(5);
const ESPERA_RECONEXAO: Duration = Duration::from_secs(2);
const ESPERA_NOVO_INICIO: Duration = Duration::from_secs(2);
/// O "fim de inventário" do nosso próprio "parar" pode chegar atrasado, já
/// depois de reiniciar; nesse intervalo ele é ignorado.
const CARENCIA_FIM_INVENTARIO: Duration = Duration::from_millis(600);

const MSG_MESA_ACORDANDO: &str = "a mesa não respondeu. Se acabou de ligar, espere 1 ou 2 minutos.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Alvo {
    Hid,
    Serial { porta: String, baud: u32 },
    /// Acura HexaPad-10 (protocolo ThingMagic). `porta: None` = acha sozinho.
    Hexapad { porta: Option<String> },
}

/// `Some` quando o host configurado pede o leitor nativo.
pub fn alvo_do_host(host: &str) -> Option<Alvo> {
    let h = host.trim();
    let prefixo = h.get(..6)?;
    if !prefixo.eq_ignore_ascii_case("nativo") {
        return None;
    }
    let resto = h[6..].trim();
    if resto.is_empty() {
        return Some(Alvo::Hid);
    }
    let resto = resto.strip_prefix(':')?.trim();
    if resto.is_empty() || resto.eq_ignore_ascii_case("usb") || resto.eq_ignore_ascii_case("hid") {
        return Some(Alvo::Hid);
    }
    if resto.eq_ignore_ascii_case("hexapad") {
        return Some(Alvo::Hexapad { porta: None });
    }
    if let Some(prefixo) = resto.get(..8) {
        if prefixo.eq_ignore_ascii_case("hexapad:") {
            let porta = resto[8..].trim();
            return Some(Alvo::Hexapad {
                porta: (!porta.is_empty()).then(|| porta.to_string()),
            });
        }
    }
    // Tela com "porta serial" escolhida e nenhuma porta ainda: serial sem porta (erro claro ao conectar).
    if resto.eq_ignore_ascii_case("serial") {
        return Some(Alvo::Serial {
            porta: String::new(),
            baud: BAUD_PADRAO,
        });
    }
    if let Some((porta, baud)) = resto.rsplit_once(':') {
        if let Ok(b) = baud.trim().parse::<u32>() {
            if !porta.trim().is_empty() {
                return Some(Alvo::Serial {
                    porta: porta.trim().to_string(),
                    baud: b,
                });
            }
        }
    }
    Some(Alvo::Serial {
        porta: resto.to_string(),
        baud: BAUD_PADRAO,
    })
}

// ---------------------------------------------------------------- transporte

trait Transporte: Send {
    fn escrever(&mut self, dados: &[u8]) -> Result<(), String>;
    /// Lê o que houver em até `ms`. `Ok(0)` = nada chegou.
    fn ler(&mut self, buf: &mut [u8], ms: u64) -> Result<usize, String>;
}

struct Hid {
    dev: hidapi::HidDevice,
}

impl Transporte for Hid {
    fn escrever(&mut self, dados: &[u8]) -> Result<(), String> {
        // Relatório sem número: o 1º byte é o id (0) e o resto são os dados. O
        // hidapi completa com zeros até o tamanho do relatório da mesa.
        for pedaco in dados.chunks(63) {
            let mut rel = Vec::with_capacity(pedaco.len() + 1);
            rel.push(0u8);
            rel.extend_from_slice(pedaco);
            self.dev.write(&rel).map_err(|e| format!("USB: {e}"))?;
        }
        Ok(())
    }
    fn ler(&mut self, buf: &mut [u8], ms: u64) -> Result<usize, String> {
        self.dev
            .read_timeout(buf, ms as i32)
            .map_err(|e| format!("USB: {e}"))
    }
}

struct Serial {
    porta: Box<dyn serialport::SerialPort>,
}

impl Transporte for Serial {
    fn escrever(&mut self, dados: &[u8]) -> Result<(), String> {
        use std::io::Write;
        self.porta
            .write_all(dados)
            .map_err(|e| format!("serial: {e}"))?;
        self.porta.flush().map_err(|e| format!("serial: {e}"))
    }
    fn ler(&mut self, buf: &mut [u8], ms: u64) -> Result<usize, String> {
        use std::io::Read;
        let _ = self.porta.set_timeout(Duration::from_millis(ms.max(1)));
        match self.porta.read(buf) {
            Ok(n) => Ok(n),
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => Ok(0),
            Err(e) => Err(format!("serial: {e}")),
        }
    }
}

// ------------------------------------------------------------ estado público

struct Publico {
    alvo: Option<Alvo>,
    quer_ler: bool,
    reiniciar: bool,
    potencia_pedida: Option<(u8, mpsc::Sender<Result<u8, String>>)>,
    conectado: bool,
    transporte: String,
    lendo: bool,
    tags: Vec<String>,
    vistos: HashSet<String>,
    leituras: u64,
    potencia: Option<u8>,
    faixa: Option<(u8, u8)>,
    erro: Option<String>,
    /// A mesa está conectada mas não ligou a leitura pedida (recusou ou não respondeu).
    falha_inicio: Option<String>,
    /// Modelo da mesa quando o driver sabe dizer (HexaPad + porta).
    modelo: Option<String>,
    /// Aviso do driver pra tela (ex.: HexaPad saiu do modo teclado).
    aviso: Option<String>,
    /// Potência que o operador escolheu na HexaPad, pra reaplicar ao reconectar.
    potencia_hexapad: Option<u8>,
}

fn estado() -> MutexGuard<'static, Publico> {
    static E: OnceLock<Mutex<Publico>> = OnceLock::new();
    E.get_or_init(|| {
        Mutex::new(Publico {
            alvo: None,
            quer_ler: false,
            reiniciar: false,
            potencia_pedida: None,
            conectado: false,
            transporte: String::new(),
            lendo: false,
            tags: Vec::new(),
            vistos: HashSet::new(),
            leituras: 0,
            potencia: None,
            faixa: None,
            erro: None,
            falha_inicio: None,
            modelo: None,
            aviso: None,
            potencia_hexapad: None,
        })
    })
    .lock()
    .unwrap_or_else(|e| e.into_inner())
}

fn limpar_tags(p: &mut Publico) {
    p.tags.clear();
    p.vistos.clear();
    p.leituras = 0;
}

// --------------------------------------------------------------------- thread

/// O que a thread precisa de uma mesa conectada, seja Gx (Cykeo) ou HexaPad.
trait Mesa: Send {
    fn alvo(&self) -> &Alvo;
    /// Descrição do modelo pro status (`None` = o driver não diz).
    fn modelo(&self) -> Option<String> {
        None
    }
    /// Aviso pro operador mostrado no status (ex.: mesa trocada de modo).
    fn aviso(&self) -> Option<String> {
        None
    }
    /// Um passo de convergência pro estado desejado.
    fn passo(
        &mut self,
        quer_ler: bool,
        reiniciar: bool,
        pot: Option<(u8, mpsc::Sender<Result<u8, String>>)>,
    ) -> Result<(), String>;
    /// Solta a mesa (trocou de alvo ou voltou pro iTAG Monitor).
    fn liberar(&mut self);
}

impl Mesa for Conexao {
    fn alvo(&self) -> &Alvo {
        &self.alvo
    }
    fn passo(
        &mut self,
        quer_ler: bool,
        reiniciar: bool,
        pot: Option<(u8, mpsc::Sender<Result<u8, String>>)>,
    ) -> Result<(), String> {
        passo(self, quer_ler, reiniciar, pot)
    }
    fn liberar(&mut self) {
        if self.lendo {
            let _ = self.parar();
        }
    }
}

struct Conexao {
    t: Box<dyn Transporte>,
    ex: gx::Extrator,
    alvo: Alvo,
    lendo: bool,
    ultimo_sinal: Instant,
    ultima_saude: Instant,
    inicio_em: Instant,
    proximo_inicio: Instant,
}

impl Conexao {
    fn nova(t: Box<dyn Transporte>, alvo: Alvo) -> Self {
        let agora = Instant::now();
        Conexao {
            t,
            ex: gx::Extrator::novo(),
            alvo,
            lendo: false,
            ultimo_sinal: agora,
            ultima_saude: agora,
            inicio_em: agora,
            proximo_inicio: agora,
        }
    }

    /// Notificações da mesa (etiqueta lida, fim de inventário).
    fn tratar(&mut self, q: &gx::Quadro) {
        self.ultimo_sinal = Instant::now();
        if q.tipo != 0 || !q.notificacao() || q.categoria() != gx::CAT_BASE {
            return;
        }
        if q.mid == gx::NOTIF_EPC {
            if let Some(epc) = gx::epc_da_notificacao(&q.dados) {
                let mut p = estado();
                p.leituras += 1;
                if p.vistos.insert(epc.clone()) {
                    p.tags.push(epc);
                }
            }
        } else if q.mid == gx::NOTIF_FIM_INVENTARIO
            && self.lendo
            && self.inicio_em.elapsed() > CARENCIA_FIM_INVENTARIO
        {
            // A mesa parou sozinha (falha de hardware, comando de fora): o
            // próximo passo reinicia.
            self.lendo = false;
        }
    }

    fn bombear(&mut self, ms: u64) -> Result<Vec<gx::Quadro>, String> {
        let mut buf = [0u8; 1024];
        let n = self.t.ler(&mut buf, ms)?;
        if n == 0 {
            return Ok(Vec::new());
        }
        Ok(self.ex.alimentar(&buf[..n]))
    }

    /// Manda um comando e espera a resposta dele; o que chegar no meio
    /// (etiquetas) é tratado normalmente. `Ok(None)` = sem resposta no prazo.
    fn transacao(
        &mut self,
        quadro: &[u8],
        mid: u8,
        prazo: Duration,
    ) -> Result<Option<Vec<u8>>, String> {
        self.t.escrever(quadro)?;
        let limite = Instant::now() + prazo;
        loop {
            let falta = limite.saturating_duration_since(Instant::now());
            if falta.is_zero() {
                return Ok(None);
            }
            let mut resposta = None;
            for q in self.bombear(falta.as_millis().min(50) as u64)? {
                if resposta.is_none() && q.responde(gx::CAT_BASE, mid) {
                    self.ultimo_sinal = Instant::now();
                    resposta = Some(q.dados.clone());
                } else {
                    self.tratar(&q);
                }
            }
            if resposta.is_some() {
                return Ok(resposta);
            }
        }
    }

    /// Para a leitura. Sem resposta em duas tentativas = mesa fora.
    fn parar(&mut self) -> Result<(), String> {
        for _ in 0..2 {
            if self
                .transacao(&gx::cmd_parar(), gx::MID_PARAR, Duration::from_millis(1500))?
                .is_some()
            {
                self.lendo = false;
                return Ok(());
            }
        }
        Err("a mesa parou de responder".to_string())
    }

    /// Liga a leitura contínua. `Ok(Err(motivo))` = a mesa respondeu que não, ou
    /// não respondeu ainda (acontece por 1–2 min depois de ligar); tenta de novo
    /// adiante sem derrubar a conexão.
    fn iniciar(&mut self) -> Result<Result<(), String>, String> {
        let mut motivo = MSG_MESA_ACORDANDO.to_string();
        for tentativa in 0..3 {
            let r = self.transacao(
                &gx::cmd_inventario_continuo(),
                gx::MID_INVENTARIO_EPC,
                Duration::from_millis(2500),
            )?;
            if r.as_deref() == Some(&[0u8][..]) {
                self.lendo = true;
                self.inicio_em = Instant::now();
                self.ultimo_sinal = self.inicio_em;
                return Ok(Ok(()));
            }
            if let Some(d) = &r {
                motivo = format!(
                    "a mesa recusou a leitura (código {})",
                    d.first().copied().unwrap_or(255)
                );
            }
            if tentativa < 2 {
                // Recusou: provavelmente já estava lendo de uma sessão antiga.
                let _ =
                    self.transacao(&gx::cmd_parar(), gx::MID_PARAR, Duration::from_millis(1000))?;
                std::thread::sleep(Duration::from_millis(300));
            }
        }
        Ok(Err(motivo))
    }

    fn ler_potencia(&mut self, prazo: Duration) -> Result<Option<u8>, String> {
        Ok(self
            .transacao(&gx::cmd_ler_potencia(), gx::MID_LER_POTENCIA, prazo)?
            .and_then(|d| gx::potencia_da_resposta(&d)))
    }

    fn definir_potencia(&mut self, dbm: u8) -> Result<Result<u8, String>, String> {
        let r = self.transacao(
            &gx::cmd_definir_potencia(dbm),
            gx::MID_DEFINIR_POTENCIA,
            Duration::from_millis(2500),
        )?;
        Ok(match r.as_deref() {
            Some([0]) => Ok(dbm),
            Some([2]) => Err("a mesa não aceita essa potência".to_string()),
            Some([3]) => Err("a mesa não conseguiu guardar a potência".to_string()),
            Some(_) => Err("a mesa recusou a potência".to_string()),
            None => Err("a mesa não respondeu ao ajuste de potência".to_string()),
        })
    }
}

/// Abre o aparelho e confirma que é a mesa.
fn conectar(alvo: &Alvo) -> Result<(Box<dyn Mesa>, String), String> {
    match alvo {
        Alvo::Hexapad { porta } => {
            hexapad::conectar(alvo, porta.as_deref()).map(|(c, n)| (Box::new(c) as Box<dyn Mesa>, n))
        }
        _ => conectar_gx(alvo).map(|(c, n)| (Box::new(c) as Box<dyn Mesa>, n)),
    }
}

/// Mesa Cykeo: confirma que é ela (responde a "ler potência").
fn conectar_gx(alvo: &Alvo) -> Result<(Conexao, String), String> {
    match alvo {
        Alvo::Hexapad { .. } => Err("alvo HexaPad no caminho da mesa Gx".to_string()),
        Alvo::Hid => {
            let api = hidapi::HidApi::new().map_err(|e| format!("USB indisponível: {e}"))?;
            let mut achou = false;
            let mut nao_abriu: Option<String> = None;
            for info in api.device_list() {
                if info.vendor_id() != USB_VID || info.product_id() != USB_PID {
                    continue;
                }
                // A mesa também se apresenta como teclado; essa interface não
                // fala o protocolo.
                let caminho = info.path().to_string_lossy().to_lowercase();
                if caminho.ends_with("\\kbd") || (info.usage_page() == 0x01 && info.usage() == 0x06)
                {
                    continue;
                }
                achou = true;
                let dev = match info.open_device(&api) {
                    Ok(d) => d,
                    Err(e) => {
                        nao_abriu = Some(e.to_string());
                        continue;
                    }
                };
                let mut c = Conexao::nova(Box::new(Hid { dev }), alvo.clone());
                if sondar(&mut c).unwrap_or(false) {
                    return Ok((c, "USB".to_string()));
                }
            }
            Err(if let Some(e) = nao_abriu {
                format!("não abriu a mesa na USB. Outro programa está usando (iTAG Monitor ou conector)? Feche e tente de novo. ({e})")
            } else if achou {
                MSG_MESA_ACORDANDO.to_string()
            } else {
                "mesa RFID não encontrada na USB".to_string()
            })
        }
        Alvo::Serial { porta, baud } => {
            if porta.is_empty() {
                return Err("escolha a porta serial da mesa em Configurações".to_string());
            }
            let p = serialport::new(porta.as_str(), *baud)
                .timeout(Duration::from_millis(50))
                .open()
                .map_err(|e| format!("não abriu a porta {porta}: {e}"))?;
            let mut c = Conexao::nova(Box::new(Serial { porta: p }), alvo.clone());
            if sondar(&mut c).unwrap_or(false) {
                Ok((c, porta.clone()))
            } else {
                Err(format!("{porta}: {MSG_MESA_ACORDANDO}"))
            }
        }
    }
}

fn sondar(c: &mut Conexao) -> Result<bool, String> {
    // Se o Client anterior morreu lendo, a mesa ainda está em inventário e
    // recusa o resto: para primeiro, sem exigir resposta.
    let _ = c.transacao(&gx::cmd_parar(), gx::MID_PARAR, Duration::from_millis(600))?;
    let Some(pot) = c.ler_potencia(Duration::from_millis(1500))? else {
        return Ok(false);
    };
    let faixa = c
        .transacao(
            &gx::cmd_capacidades(),
            gx::MID_CAPACIDADES,
            Duration::from_millis(1500),
        )?
        .and_then(|d| gx::faixa_de_potencia(&d));
    let mut p = estado();
    p.potencia = Some(pot);
    p.faixa = faixa;
    Ok(true)
}

fn passo(
    c: &mut Conexao,
    quer_ler: bool,
    reiniciar: bool,
    pot: Option<(u8, mpsc::Sender<Result<u8, String>>)>,
) -> Result<(), String> {
    if let Some((dbm, tx)) = pot {
        if c.lendo {
            c.parar()?;
        }
        let r = c.definir_potencia(dbm)?;
        if let Ok(v) = r {
            estado().potencia = Some(v);
        }
        let _ = tx.send(r);
    }
    if reiniciar && c.lendo {
        c.parar()?;
        limpar_tags(&mut estado());
    }
    if !quer_ler && c.lendo {
        c.parar()?;
    }
    if quer_ler && !c.lendo && Instant::now() >= c.proximo_inicio {
        match c.iniciar()? {
            Ok(()) => {
                let mut p = estado();
                p.erro = None;
                p.falha_inicio = None;
            }
            Err(motivo) => {
                c.proximo_inicio = Instant::now() + ESPERA_NOVO_INICIO;
                let msg = format!("leitura não iniciou: {motivo}");
                let mut p = estado();
                p.erro = Some(msg.clone());
                p.falha_inicio = Some(msg);
            }
        }
    }
    {
        let mut p = estado();
        p.lendo = c.lendo;
        if !quer_ler {
            p.falha_inicio = None;
        }
    }

    for q in c.bombear(if c.lendo { 50 } else { 120 })? {
        c.tratar(&q);
    }

    if c.lendo {
        if c.ultimo_sinal.elapsed() > SILENCIO_ATE_CONFERIR {
            // Mesa vazia fica calada, mesa travada também. "Parar" tira a
            // dúvida: respondeu, o próximo passo religa a leitura; não
            // respondeu, cai a conexão e reconecta.
            c.parar()?;
        }
    } else if c.ultima_saude.elapsed() > INTERVALO_SAUDE {
        c.ultima_saude = Instant::now();
        match c.ler_potencia(Duration::from_millis(1500))? {
            Some(v) => estado().potencia = Some(v),
            None => return Err("a mesa parou de responder".to_string()),
        }
    }
    Ok(())
}

fn trabalhar() {
    let mut conexao: Option<Box<dyn Mesa>> = None;
    let mut proxima_tentativa = Instant::now();
    loop {
        let (alvo, quer_ler, reiniciar, pot) = {
            let mut p = estado();
            let r = std::mem::take(&mut p.reiniciar);
            (p.alvo.clone(), p.quer_ler, r, p.potencia_pedida.take())
        };

        // Trocou de alvo (ou voltou pro iTAG Monitor): solta o aparelho.
        if conexao
            .as_ref()
            .is_some_and(|c| Some(c.alvo()) != alvo.as_ref())
        {
            if let Some(mut c) = conexao.take() {
                c.liberar();
            }
            let mut p = estado();
            p.conectado = false;
            p.lendo = false;
            p.transporte.clear();
            p.modelo = None;
            p.aviso = None;
        }

        let Some(alvo) = alvo else {
            if let Some((_, tx)) = pot {
                let _ = tx.send(Err("leitor nativo desligado".to_string()));
            }
            std::thread::sleep(Duration::from_millis(200));
            continue;
        };

        if conexao.is_none() && Instant::now() >= proxima_tentativa {
            match conectar(&alvo) {
                Ok((c, nome)) => {
                    let modelo = c.modelo();
                    let aviso = c.aviso();
                    conexao = Some(c);
                    let mut p = estado();
                    p.conectado = true;
                    p.transporte = nome;
                    p.modelo = modelo;
                    p.aviso = aviso;
                    p.erro = None;
                }
                Err(e) => {
                    proxima_tentativa = Instant::now() + ESPERA_RECONEXAO;
                    estado().erro = Some(e);
                }
            }
        }

        let Some(c) = conexao.as_mut() else {
            if let Some((_, tx)) = pot {
                let _ = tx.send(Err("mesa desconectada".to_string()));
            }
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };

        if let Err(e) = c.passo(quer_ler, reiniciar, pot) {
            conexao = None;
            proxima_tentativa = Instant::now() + Duration::from_millis(500);
            let mut p = estado();
            p.conectado = false;
            p.lendo = false;
            p.falha_inicio = None;
            p.transporte.clear();
            p.modelo = None;
            p.aviso = None;
            p.erro = Some(e);
        }
    }
}

fn garantir_thread() {
    static INICIADA: OnceLock<()> = OnceLock::new();
    INICIADA.get_or_init(|| {
        std::thread::Builder::new()
            .name("leitor-nativo".to_string())
            .spawn(trabalhar)
            .expect("não subiu a thread do leitor nativo");
    });
}

// ------------------------------------------------------- API pro itag_client

/// Liga o leitor nativo nesse alvo (idempotente).
pub fn usar(alvo: Alvo) {
    {
        let mut p = estado();
        if p.alvo.as_ref() != Some(&alvo) {
            p.alvo = Some(alvo);
            p.erro = None;
        }
    }
    garantir_thread();
}

/// Solta a mesa pra outro programa (estação voltou pro iTAG Monitor).
pub fn liberar() {
    let mut p = estado();
    if p.alvo.is_some() {
        p.alvo = None;
        p.quer_ler = false;
    }
}

/// Espera a mesa conectar por até `ms`. `Ok` = nome do transporte.
pub fn esperar_conexao(ms: u64) -> Result<String, String> {
    let limite = Instant::now() + Duration::from_millis(ms);
    loop {
        {
            let p = estado();
            if p.conectado {
                return Ok(p.transporte.clone());
            }
            if Instant::now() >= limite {
                return Err(p
                    .erro
                    .clone()
                    .unwrap_or_else(|| "conectando à mesa…".to_string()));
            }
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// Os mesmos comandos do iTAG Monitor (`iniciar`, `parar`, `limparLeitura`,
/// com ou sem o sufixo "Leitura").
pub fn comando(cmd: &str) -> Result<(), String> {
    let c = cmd.trim().to_ascii_lowercase();
    if c.starts_with("iniciar") {
        estado().quer_ler = true;
        // O desejo ficou gravado: se a mesa ainda não conectou, a leitura começa
        // sozinha quando conectar. Não devolve erro: a tela monta a sessão e é o
        // poll (`tags`) que mostra "desconectada" até lá; com erro aqui a sessão
        // nem começava e a tela ficava presa mesmo depois de a mesa acordar.
        let _ = esperar_conexao(1500);
        Ok(())
    } else if c.starts_with("parar") {
        estado().quer_ler = false;
        Ok(())
    } else if c.starts_with("limpar") {
        let mut p = estado();
        limpar_tags(&mut p);
        // Na HexaPad as peças que continuam na mesa só voltam com a leitura
        // contínua reiniciada (parar, limpar, iniciar); a Gx segue como sempre.
        if matches!(p.alvo, Some(Alvo::Hexapad { .. })) {
            p.reiniciar = true;
        }
        Ok(())
    } else {
        Err(format!("comando desconhecido: {cmd}"))
    }
}

pub fn reinventario() -> Result<(), String> {
    {
        let mut p = estado();
        limpar_tags(&mut p);
        p.reiniciar = true;
        p.quer_ler = true;
    }
    let _ = esperar_conexao(1500);
    Ok(())
}

/// EPCs acumulados, na ordem em que apareceram. Erro quando a mesa caiu, pra
/// tela mostrar "desconectada" em vez de uma lista parada.
pub fn tags() -> Result<Vec<String>, String> {
    let p = estado();
    if !p.conectado {
        return Err(p
            .erro
            .clone()
            .unwrap_or_else(|| "mesa desconectada".to_string()));
    }
    // Conectada mas sem ligar a leitura pedida: é erro pra tela, não lista vazia.
    if p.quer_ler {
        if let Some(f) = &p.falha_inicio {
            return Err(f.clone());
        }
    }
    Ok(p.tags.clone())
}

// ------------------------------------------------------------------ comandos

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusLeitor {
    pub ativo: bool,
    pub conectado: bool,
    pub transporte: String,
    pub lendo: bool,
    pub etiquetas: usize,
    pub leituras: u64,
    pub potencia: Option<u8>,
    pub potencia_min: Option<u8>,
    pub potencia_max: Option<u8>,
    pub erro: Option<String>,
    /// Modelo da mesa quando o driver sabe dizer (ex.: "HexaPad COM5").
    pub modelo: Option<String>,
    /// Aviso do driver pra tela (ex.: "a HexaPad saiu do modo teclado").
    pub aviso: Option<String>,
}

#[tauri::command]
pub fn leitor_nativo_status() -> StatusLeitor {
    let p = estado();
    StatusLeitor {
        ativo: p.alvo.is_some(),
        conectado: p.conectado,
        transporte: p.transporte.clone(),
        lendo: p.lendo,
        etiquetas: p.tags.len(),
        leituras: p.leituras,
        potencia: p.potencia,
        potencia_min: p.faixa.map(|f| f.0),
        potencia_max: p.faixa.map(|f| f.1),
        erro: p.erro.clone(),
        modelo: p.modelo.clone(),
        aviso: p.aviso.clone(),
    }
}

/// HexaPad: satura em 15 dBm (acima disso precisa de fonte extra). Gx: igual.
fn limitar_potencia(alvo: Option<&Alvo>, dbm: u8) -> u8 {
    if matches!(alvo, Some(Alvo::Hexapad { .. })) {
        dbm.min(hexapad::POTENCIA_MAX_DBM)
    } else {
        dbm
    }
}

/// Ajusta a potência da antena (dBm). A mesa guarda o valor.
#[tauri::command]
pub async fn leitor_nativo_definir_potencia(dbm: u8) -> Result<u8, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let rx = {
            let mut p = estado();
            if p.alvo.is_none() {
                return Err("leitor nativo desligado".to_string());
            }
            // HexaPad: teto de 15 dBm (acima disso precisa de fonte extra);
            // pedido maior satura em vez de falhar. A Gx não muda.
            let dbm = limitar_potencia(p.alvo.as_ref(), dbm);
            if let Some((min, max)) = p.faixa {
                if dbm < min || dbm > max {
                    return Err(format!(
                        "potência fora da faixa da mesa ({min} a {max} dBm)"
                    ));
                }
            }
            let (tx, rx) = mpsc::channel();
            p.potencia_pedida = Some((dbm, tx));
            rx
        };
        rx.recv_timeout(Duration::from_secs(10))
            .unwrap_or_else(|_| Err("a mesa não respondeu ao ajuste de potência".to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Os testes mexem no estado global: quem o toca pega esta trava.
#[cfg(test)]
pub(crate) fn trava_de_teste() -> MutexGuard<'static, ()> {
    static T: Mutex<()> = Mutex::new(());
    T.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_nativo_usb() {
        assert_eq!(alvo_do_host("nativo"), Some(Alvo::Hid));
        assert_eq!(alvo_do_host("  Nativo "), Some(Alvo::Hid));
        assert_eq!(alvo_do_host("nativo:usb"), Some(Alvo::Hid));
    }

    #[test]
    fn host_nativo_serial() {
        assert_eq!(
            alvo_do_host("nativo:COM5"),
            Some(Alvo::Serial {
                porta: "COM5".into(),
                baud: 115_200
            })
        );
        assert_eq!(
            alvo_do_host("nativo:COM5:57600"),
            Some(Alvo::Serial {
                porta: "COM5".into(),
                baud: 57_600
            })
        );
        assert_eq!(
            alvo_do_host("nativo:/dev/ttyUSB0"),
            Some(Alvo::Serial {
                porta: "/dev/ttyUSB0".into(),
                baud: 115_200
            })
        );
    }

    #[test]
    fn host_nativo_hexapad() {
        assert_eq!(
            alvo_do_host("nativo:hexapad"),
            Some(Alvo::Hexapad { porta: None })
        );
        assert_eq!(
            alvo_do_host(" Nativo:HexaPad "),
            Some(Alvo::Hexapad { porta: None })
        );
        assert_eq!(
            alvo_do_host("nativo:hexapad:"),
            Some(Alvo::Hexapad { porta: None })
        );
        assert_eq!(
            alvo_do_host("nativo:hexapad:COM5"),
            Some(Alvo::Hexapad {
                porta: Some("COM5".into())
            })
        );
        assert_eq!(
            alvo_do_host("nativo:HEXAPAD:/dev/ttyACM0"),
            Some(Alvo::Hexapad {
                porta: Some("/dev/ttyACM0".into())
            })
        );
        // Os atuais seguem iguais.
        assert_eq!(alvo_do_host("nativo"), Some(Alvo::Hid));
        assert_eq!(
            alvo_do_host("nativo:COM5"),
            Some(Alvo::Serial {
                porta: "COM5".into(),
                baud: 115_200
            })
        );
        assert_eq!(
            alvo_do_host("nativo:hexapadx"),
            Some(Alvo::Serial {
                porta: "hexapadx".into(),
                baud: 115_200
            })
        );
    }

    #[test]
    fn potencia_da_hexapad_satura_em_15_e_a_gx_nao_muda() {
        let hexa = Alvo::Hexapad { porta: None };
        assert_eq!(limitar_potencia(Some(&hexa), 27), 15);
        assert_eq!(limitar_potencia(Some(&hexa), 15), 15);
        assert_eq!(limitar_potencia(Some(&hexa), 10), 10);
        assert_eq!(limitar_potencia(Some(&Alvo::Hid), 27), 27);
        assert_eq!(limitar_potencia(None, 27), 27);
    }

    #[test]
    fn host_do_monitor_nao_e_nativo() {
        assert_eq!(alvo_do_host("http://localhost:9093"), None);
        assert_eq!(alvo_do_host(""), None);
        assert_eq!(alvo_do_host("nativox"), None);
        assert_eq!(alvo_do_host("aççç"), None); // fronteira de caractere no 6º byte não derruba
        assert_eq!(
            alvo_do_host("nativo:serial"),
            Some(Alvo::Serial {
                porta: String::new(),
                baud: 115_200
            })
        );
    }

    /// Mesa de mentira: responde aos comandos como a de verdade e despeja
    /// etiquetas enquanto está em inventário.
    struct MesaFalsa {
        saida: Vec<u8>,
        lendo: bool,
        muda: bool,
        epcs: Vec<[u8; 12]>,
    }

    impl MesaFalsa {
        fn notif(epc: &[u8]) -> Vec<u8> {
            let mut d = vec![0x00, epc.len() as u8];
            d.extend_from_slice(epc);
            d.extend_from_slice(&[0x30, 0x00, 0x01]);
            let mut q = gx::montar(gx::CAT_BASE, gx::NOTIF_EPC, &d);
            q[3] |= 0x10;
            let n = q.len();
            let crc = gx::crc16(&q[1..n - 2]);
            q[n - 2..].copy_from_slice(&crc.to_be_bytes());
            q
        }
    }

    impl Transporte for MesaFalsa {
        fn escrever(&mut self, dados: &[u8]) -> Result<(), String> {
            if self.muda {
                return Ok(());
            }
            for q in gx::Extrator::novo().alimentar(dados) {
                let resp: Vec<u8> = match q.mid {
                    gx::MID_PARAR => {
                        self.lendo = false;
                        vec![0]
                    }
                    gx::MID_INVENTARIO_EPC => {
                        if self.lendo {
                            vec![6]
                        } else {
                            self.lendo = true;
                            vec![0]
                        }
                    }
                    gx::MID_LER_POTENCIA => vec![1, 25],
                    gx::MID_DEFINIR_POTENCIA => vec![0],
                    gx::MID_CAPACIDADES => vec![0, 33, 1, 0, 1, 3, 0, 1, 0],
                    _ => continue,
                };
                self.saida
                    .extend_from_slice(&gx::montar(gx::CAT_BASE, q.mid, &resp));
            }
            Ok(())
        }
        fn ler(&mut self, buf: &mut [u8], _ms: u64) -> Result<usize, String> {
            if self.lendo && !self.muda {
                for e in &self.epcs {
                    self.saida.extend_from_slice(&Self::notif(e));
                }
            }
            let n = self.saida.len().min(buf.len()).min(37); // pedaços tortos
            buf[..n].copy_from_slice(&self.saida[..n]);
            self.saida.drain(..n);
            Ok(n)
        }
    }

    fn mesa(epcs: Vec<[u8; 12]>, lendo: bool) -> Conexao {
        Conexao::nova(
            Box::new(MesaFalsa {
                saida: Vec::new(),
                lendo,
                muda: false,
                epcs,
            }),
            Alvo::Hid,
        )
    }

    // Os testes abaixo mexem no estado global: um só, em sequência.
    #[test]
    fn ciclo_completo_contra_mesa_falsa() {
        let _g = trava_de_teste();
        // Mesa largada em inventário por uma sessão anterior: a sonda para,
        // lê potência e faixa.
        let mut c = mesa(vec![[0xA1; 12], [0xB2; 12]], true);
        assert!(sondar(&mut c).unwrap());
        assert_eq!(estado().potencia, Some(25));
        assert_eq!(estado().faixa, Some((1, 33)));

        // Ler: liga e acumula sem repetir.
        limpar_tags(&mut estado());
        for _ in 0..20 {
            passo(&mut c, true, false, None).unwrap();
        }
        assert!(c.lendo);
        {
            let p = estado();
            assert_eq!(p.tags, vec!["A1".repeat(12), "B2".repeat(12)]);
            assert!(p.leituras > 2);
        }

        // Reinventário: para, limpa e volta a ler as que continuam na mesa.
        passo(&mut c, true, true, None).unwrap();
        for _ in 0..10 {
            passo(&mut c, true, false, None).unwrap();
        }
        assert_eq!(estado().tags.len(), 2);

        // Potência no meio da leitura: para, ajusta, religa.
        let (tx, rx) = mpsc::channel();
        passo(&mut c, true, false, Some((20, tx))).unwrap();
        assert_eq!(rx.try_recv().unwrap(), Ok(20));
        assert!(c.lendo);

        // Parar.
        passo(&mut c, false, false, None).unwrap();
        assert!(!c.lendo);

        // Mesa travou durante a leitura: o silêncio vira erro (reconexão) em
        // vez de "conectada e não lê".
        passo(&mut c, true, false, None).unwrap();
        assert!(c.lendo);
        c.t = Box::new(MesaFalsa {
            saida: Vec::new(),
            lendo: true,
            muda: true,
            epcs: vec![],
        });
        c.ultimo_sinal = Instant::now() - SILENCIO_ATE_CONFERIR - Duration::from_secs(1);
        assert!(passo(&mut c, true, false, None).is_err());
    }
}
