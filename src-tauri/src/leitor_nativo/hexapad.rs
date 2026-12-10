// Driver da mesa Acura HexaPad-10 (módulo ThingMagic) pro leitor nativo.
//
// A HexaPad expõe uma porta serial USB CDC (115200 8N1) e tem dois modos:
//   standalone   console ASCII (terminador `\r`, ecoa e manda `>` de prompt)
//   transparent  protocolo binário ThingMagic (o da Mercury API) <- o que usamos
// Na conexão, se a mesa estiver em standalone, trocamos pra transparent com
// `readmode transparent`. NÃO devolvemos o modo sozinhos: a mesa fica em
// transparent (não digita mais nada como teclado) e o aviso aparece no status.
// A volta ao modo teclado é MANUAL: CapsLock 5 vezes seguidas com a porta
// livre, ou `$off` + Enter num terminal serial.
//
// Host: `nativo:hexapad` (acha a porta sozinho, só entre portas USB que se
// identificam como Acura/HexaPad/ThingMagic) ou `nativo:hexapad:COM5` (porta
// explícita; Linux: `nativo:hexapad:/dev/ttyACM0`).
//
// Validado em bancada em 10/12/2026 (conectou e leu uma peça). Os bytes vêm do
// código do SparkFun e da Mercury API em C (`tm_protocolo.rs`); os tempos
// seguem sem ajuste fino e a pilha densa ainda não foi testada.
//
// Potência: padrão 15 dBm, que é também o TETO por enquanto (5 a 15 dBm). Acima
// de 15 dBm a HexaPad precisa de alimentação extra (fonte externa); sem ela
// reinicia ou derruba a USB no meio da leitura.

use super::{
    estado, limpar_tags, Alvo, Mesa, Serial, Transporte, ESPERA_NOVO_INICIO, INTERVALO_SAUDE,
    SILENCIO_ATE_CONFERIR,
};
use crate::tm_protocolo as tm;
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const BAUD: u32 = 115_200;
/// VID:PID da mesa Cykeo (USB HID/serial Gx): nunca é HexaPad.
const VID_CYKEO: u16 = 0x03EB;
const PID_CYKEO: u16 = 0x2421;
/// VID:PID de HexaPad que qualificam a porta na auto-detecção.
/// 03EB:2000 veio da bancada (10/12/2026): `USB\VID_03EB&PID_2000&MI_00`,
/// "USB Serial Device (COM6)". 03EB é Atmel e o PID pode coincidir com outro
/// dispositivo CDC da Atmel; quem confirma é a sondagem por comando de versão.
pub const VID_PID_CONHECIDOS: &[(u16, u16)] = &[(0x03EB, 0x2000)];
/// Texto (sem diferenciar caixa) que a porta USB precisa ter no fabricante,
/// produto ou serial pra ser candidata quando não há VID:PID conhecido.
const PALAVRAS_DA_MESA: [&str; 3] = ["acura", "hexapad", "thingmagic"];

pub const POTENCIA_PADRAO_DBM: u8 = 15;
pub const POTENCIA_MIN_DBM: u8 = 5;
pub const POTENCIA_MAX_DBM: u8 = 15;

/// Depois de uma varredura sem achar mesa, não varre de novo por este tempo
/// (a varredura escreve texto em toda porta USB serial).
const PAUSA_ENTRE_VARREDURAS: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
pub struct Tempos {
    /// Espera pela resposta do comando de versão (sondagem).
    pub versao: Duration,
    /// Leitura do console ASCII depois de `readmode`.
    pub console: Duration,
    /// Espera depois de trocar o modo por texto.
    pub troca_modo: Duration,
    /// Resposta de um comando comum.
    pub resposta: Duration,
    /// Resposta do iniciar leitura.
    pub inicio: Duration,
    /// Pausa entre uma ação e outra durante a negociação.
    pub pausa: Duration,
}

impl Tempos {
    pub const fn reais() -> Self {
        Tempos {
            versao: Duration::from_millis(400),
            console: Duration::from_millis(600),
            troca_modo: Duration::from_millis(700),
            resposta: Duration::from_millis(1500),
            inicio: Duration::from_millis(2500),
            pausa: Duration::from_millis(300),
        }
    }
    #[cfg(test)]
    pub const fn rapidos() -> Self {
        Tempos {
            versao: Duration::from_millis(30),
            console: Duration::from_millis(30),
            troca_modo: Duration::from_millis(10),
            resposta: Duration::from_millis(60),
            inicio: Duration::from_millis(60),
            pausa: Duration::from_millis(1),
        }
    }
}

// ------------------------------------------------------------ funções puras

/// Lê a resposta do console a `readmode`: devolve o modo standalone em que a
/// mesa estava (`hid`, `serial` ou `hidserial`) ou `None` se o texto não é de
/// um console HexaPad. `hidserial` vence `serial` e `hid`.
pub fn modo_do_console(texto: &str) -> Option<&'static str> {
    let t = texto.to_ascii_lowercase();
    if t.contains("hidserial") {
        Some("hidserial")
    } else if t.contains("serial") {
        Some("serial")
    } else if t.contains("hid") {
        Some("hid")
    } else {
        None
    }
}

/// Porta USB candidata à auto-detecção. Nunca a mesa Cykeo; e só se for um
/// VID:PID conhecido ou se fabricante/produto/serial citam Acura, HexaPad ou
/// ThingMagic. Porta desconhecida NÃO recebe bytes na auto-detecção (pode ser
/// impressora, balança...): quem quiser usá-la informa a porta.
pub fn eh_candidata(
    vid: u16,
    pid: u16,
    fabricante: Option<&str>,
    produto: Option<&str>,
    serie: Option<&str>,
) -> bool {
    if vid == VID_CYKEO && pid == PID_CYKEO {
        return false;
    }
    if VID_PID_CONHECIDOS.contains(&(vid, pid)) {
        return true;
    }
    [fabricante, produto, serie].into_iter().flatten().any(|t| {
        let t = t.to_ascii_lowercase();
        PALAVRAS_DA_MESA.iter().any(|p| t.contains(p))
    })
}

pub fn potencia_valida(dbm: u8) -> bool {
    (POTENCIA_MIN_DBM..=POTENCIA_MAX_DBM).contains(&dbm)
}

// ------------------------------------------------- memória entre conexões

/// Porta em que a mesa foi achada (reconexão rápida) e a última varredura que
/// falhou (pra não repetir a cada 2 s).
struct Memoria {
    porta_achada: Option<String>,
    ultima_varredura: Option<(Instant, String)>,
}

fn memoria() -> MutexGuard<'static, Memoria> {
    static M: Mutex<Memoria> = Mutex::new(Memoria {
        porta_achada: None,
        ultima_varredura: None,
    });
    M.lock().unwrap_or_else(|e| e.into_inner())
}

// -------------------------------------------------------------------- driver

pub struct ConexaoTm {
    t: Box<dyn Transporte>,
    ex: tm::Extrator,
    alvo: Alvo,
    porta: String,
    /// `Some(modo)` quando a mesa estava em standalone e fomos nós que a
    /// pusemos em transparent. Só informativo: NÃO devolvemos o modo sozinhos.
    modo_original: Option<String>,
    lendo: bool,
    ultimo_sinal: Instant,
    ultima_saude: Instant,
    proximo_inicio: Instant,
    tempos: Tempos,
}

fn abrir_serial(porta: &str) -> Result<Box<dyn Transporte>, String> {
    let mut p = serialport::new(porta, BAUD)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("não abriu a porta {porta}: {e}"))?;
    // A HexaPad só fala com DTR ligado.
    let _ = p.write_data_terminal_ready(true);
    Ok(Box::new(Serial { porta: p }))
}

impl ConexaoTm {
    fn nova(t: Box<dyn Transporte>, alvo: Alvo, porta: String, tempos: Tempos) -> Self {
        let agora = Instant::now();
        ConexaoTm {
            t,
            ex: tm::Extrator::novo(),
            alvo,
            porta,
            modo_original: None,
            lendo: false,
            ultimo_sinal: agora,
            ultima_saude: agora,
            proximo_inicio: agora,
            tempos,
        }
    }

    /// Registros que chegam sem pedido (tags da leitura contínua).
    fn tratar(&mut self, r: &tm::Resposta) {
        self.ultimo_sinal = Instant::now();
        if let tm::Leitura::Tag(t) = tm::interpretar_leitura(r) {
            let mut p = estado();
            p.leituras += 1;
            if p.vistos.insert(t.epc.clone()) {
                p.tags.push(t.epc);
            }
        }
    }

    fn bombear(&mut self, ms: u64) -> Result<Vec<tm::Resposta>, String> {
        let mut buf = [0u8; 1024];
        let n = self.t.ler(&mut buf, ms)?;
        if n == 0 {
            return Ok(Vec::new());
        }
        Ok(self.ex.alimentar(&buf[..n]))
    }

    /// Manda um comando e espera a resposta de MESMO opcode (registros de
    /// leitura, opcode 0x22, são tags e vão pro acumulador). `Ok(None)` = sem
    /// resposta no prazo.
    fn transacao(
        &mut self,
        quadro: &[u8],
        opcode: u8,
        prazo: Duration,
    ) -> Result<Option<tm::Resposta>, String> {
        self.t.escrever(quadro)?;
        let limite = Instant::now() + prazo;
        loop {
            let falta = limite.saturating_duration_since(Instant::now());
            if falta.is_zero() {
                return Ok(None);
            }
            let mut resposta = None;
            for r in self.bombear(falta.as_millis().min(50) as u64)? {
                if resposta.is_none()
                    && r.opcode == opcode
                    && r.opcode != tm::OP_REGISTRO_LEITURA
                {
                    self.ultimo_sinal = Instant::now();
                    resposta = Some(r);
                } else {
                    self.tratar(&r);
                }
            }
            if resposta.is_some() {
                return Ok(resposta);
            }
        }
    }

    /// Lê e trata o que estiver chegando por `ms` (depois de parar).
    fn drenar(&mut self, ms: u64) -> Result<(), String> {
        let limite = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < limite {
            for r in self.bombear(20)? {
                self.tratar(&r);
            }
        }
        Ok(())
    }

    /// Lê texto do console por `prazo` (bytes não-ASCII viram lixo ignorado).
    fn ler_texto(&mut self, prazo: Duration) -> Result<String, String> {
        let limite = Instant::now() + prazo;
        let mut bruto = Vec::new();
        let mut buf = [0u8; 256];
        while Instant::now() < limite {
            let n = self.t.ler(&mut buf, 30)?;
            bruto.extend_from_slice(&buf[..n]);
        }
        Ok(String::from_utf8_lossy(&bruto).to_string())
    }

    /// Para a leitura. Sem resposta em duas tentativas = mesa fora. Qualquer
    /// resposta (até a de "não estou lendo") prova que a mesa está viva.
    fn parar(&mut self) -> Result<(), String> {
        let prazo = self.tempos.resposta;
        for _ in 0..2 {
            if self
                .transacao(&tm::cmd_parar_leitura(), tm::OP_MULTI_PROTOCOLO, prazo)?
                .is_some()
            {
                self.lendo = false;
                // O que já estava a caminho (tags, resposta atrasada) é tratado
                // aqui, antes de um novo "iniciar".
                self.drenar(150.min(prazo.as_millis() as u64))?;
                return Ok(());
            }
        }
        Err("a mesa HexaPad parou de responder".to_string())
    }

    /// Liga a leitura contínua. `Ok(Err(motivo))` = a mesa recusou ou não
    /// respondeu; tenta de novo adiante sem derrubar a conexão.
    fn iniciar(&mut self) -> Result<Result<(), String>, String> {
        let mut motivo = "a mesa HexaPad não respondeu ao iniciar a leitura".to_string();
        for tentativa in 0..3 {
            let r = self.transacao(
                &tm::cmd_iniciar_leitura(),
                tm::OP_MULTI_PROTOCOLO,
                self.tempos.inicio,
            )?;
            match r {
                Some(r) if r.ok() => {
                    self.lendo = true;
                    self.ultimo_sinal = Instant::now();
                    return Ok(Ok(()));
                }
                Some(r) => {
                    motivo = format!("a mesa HexaPad recusou a leitura (status 0x{:04X})", r.status);
                }
                None => {}
            }
            if tentativa < 2 {
                // Recusou: provavelmente já estava lendo de uma sessão antiga.
                let _ = self.transacao(
                    &tm::cmd_parar_leitura(),
                    tm::OP_MULTI_PROTOCOLO,
                    self.tempos.resposta,
                )?;
                std::thread::sleep(self.tempos.pausa);
            }
        }
        Ok(Err(motivo))
    }

    fn ler_potencia(&mut self) -> Result<Option<u8>, String> {
        let r = self.transacao(
            &tm::cmd_ler_potencia(),
            tm::OP_GET_POTENCIA_LEITURA,
            self.tempos.resposta,
        )?;
        Ok(r.filter(|r| r.ok()).and_then(|r| tm::potencia_da_resposta(&r.dados)))
    }

    fn definir_potencia(&mut self, dbm: u8) -> Result<Result<u8, String>, String> {
        if !potencia_valida(dbm) {
            return Ok(Err(format!(
                "a HexaPad aceita de {POTENCIA_MIN_DBM} a {POTENCIA_MAX_DBM} dBm"
            )));
        }
        let r = self.transacao(
            &tm::cmd_definir_potencia(dbm),
            tm::OP_SET_POTENCIA_LEITURA,
            self.tempos.resposta,
        )?;
        Ok(match r {
            Some(r) if r.ok() => Ok(dbm),
            Some(r) => Err(format!(
                "a mesa HexaPad recusou a potência (status 0x{:04X})",
                r.status
            )),
            None => Err("a mesa HexaPad não respondeu ao ajuste de potência".to_string()),
        })
    }
}

// ----------------------------------------------------------------- conexão

/// Comando de versão: respondeu com quadro válido = está em transparent.
fn sondar_versao(c: &mut ConexaoTm) -> Result<bool, String> {
    let antes = c.ultimo_sinal;
    if c
        .transacao(&tm::cmd_versao(), tm::OP_VERSAO, c.tempos.versao)?
        .is_some()
    {
        return Ok(true);
    }
    // Chegou quadro mas não a versão: a mesa ficou lendo de uma sessão antiga e
    // só atende o "parar".
    if c.ultimo_sinal > antes {
        let _ = c.transacao(
            &tm::cmd_parar_leitura(),
            tm::OP_MULTI_PROTOCOLO,
            c.tempos.resposta,
        )?;
        c.drenar(150)?;
        return Ok(c
            .transacao(&tm::cmd_versao(), tm::OP_VERSAO, c.tempos.versao)?
            .is_some());
    }
    Ok(false)
}

fn reabrir(c: &mut ConexaoTm) -> Result<(), String> {
    let mut ultimo = String::new();
    for _ in 0..6 {
        std::thread::sleep(c.tempos.troca_modo);
        match abrir_serial(&c.porta) {
            Ok(t) => {
                c.t = t;
                c.ex.limpar();
                return Ok(());
            }
            Err(e) => ultimo = e,
        }
    }
    Err(format!("a porta {} caiu ao trocar o modo da mesa: {ultimo}", c.porta))
}

/// Formas do comando de troca de modo. O manual se contradiz (`readmode
/// transparent` na 8.6 e `transparent readmode` no exemplo do 8.5.4.1), então
/// tenta uma e, se a mesa não passar a falar binário, a outra.
const COMANDOS_TRANSPARENT: [&[u8]; 2] = [b"readmode transparent\r", b"transparent readmode\r"];

/// Garante que a mesa está em transparent, trocando o modo se estiver em
/// standalone. NÃO devolve o modo depois (ver o cabeçalho do arquivo).
fn negociar_modo(c: &mut ConexaoTm) -> Result<(), String> {
    if sondar_versao(c)? {
        return Ok(());
    }

    c.t.escrever(b"\r")?;
    c.t.escrever(b"readmode\r")?;
    let texto = c.ler_texto(c.tempos.console)?;
    let Some(modo) = modo_do_console(&texto) else {
        return Err(format!(
            "a mesa HexaPad não respondeu na porta {}",
            c.porta
        ));
    };
    c.modo_original = Some(modo.to_string());
    eprintln!(
        "[hexapad] {} estava em standalone ({modo}); trocando pra transparent. O modo teclado NÃO volta sozinho: CapsLock 5 vezes com a porta livre, ou `$off` num terminal serial",
        c.porta
    );

    for comando in COMANDOS_TRANSPARENT {
        c.t.escrever(comando)?;
        std::thread::sleep(c.tempos.troca_modo);
        c.drenar(50)?;
        c.ex.limpar();

        for tentativa in 0..3 {
            match sondar_versao(c) {
                Ok(true) => return Ok(()),
                Ok(false) => {}
                // A porta pode cair e voltar na troca de modo.
                Err(_) => reabrir(c)?,
            }
            if tentativa < 2 {
                std::thread::sleep(c.tempos.troca_modo);
            }
        }
    }
    Err(format!(
        "troquei a HexaPad para o modo transparent, mas ela não respondeu na porta {}",
        c.porta
    ))
}

fn exigir_ok(r: Option<tm::Resposta>, o_que: &str) -> Result<tm::Resposta, String> {
    match r {
        Some(r) if r.ok() => Ok(r),
        Some(r) => Err(format!(
            "a mesa HexaPad recusou {o_que} (status 0x{:04X})",
            r.status
        )),
        None => Err(format!("a mesa HexaPad não respondeu ao {o_que}")),
    }
}

/// Comando que a mesa pode recusar sem derrubar a conexão: recusa (ou falta de
/// resposta) vira aviso no log. Só erro de IO propaga. `Ok(true)` = aceitou.
fn opcional(
    c: &mut ConexaoTm,
    quadro: &[u8],
    opcode: u8,
    o_que: &str,
) -> Result<bool, String> {
    match c.transacao(quadro, opcode, c.tempos.resposta)? {
        Some(r) if r.ok() => Ok(true),
        Some(r) => {
            eprintln!("[hexapad] a mesa recusou {o_que} (status 0x{:04X}); seguindo", r.status);
            Ok(false)
        }
        None => {
            eprintln!("[hexapad] a mesa não respondeu ao {o_que}; seguindo");
            Ok(false)
        }
    }
}

/// Garante que a mesa só transmite em canal liberado no Brasil.
///
/// Tenta gravar a nossa hop table (915,25 a 927,25 MHz). Há mesa que a recusa
/// com status 0x0104 (frequência inválida pra região dela: a NA2, por exemplo,
/// vai de 917,4 a 927,2 MHz em outra grade de canais; visto em bancada em
/// 10/12/2026). Nesse caso lê a tabela que a mesa já usa: se toda ela é legal
/// no Brasil, fica como está; se só parte é, regrava só a parte legal (são
/// canais que a própria mesa informou, então a região aceita). Sem nenhum canal
/// legal, ou sem resposta, é erro: não lê fora da faixa.
fn garantir_faixa_brasil(c: &mut ConexaoTm) -> Result<(), String> {
    let prazo = c.tempos.resposta;
    let hop = tm::cmd_hop_table(&tm::hop_table_brasil()).ok_or("hop table inválida")?;
    let recusa = match c.transacao(&hop, tm::OP_SET_HOP_TABLE, prazo)? {
        Some(r) if r.ok() => return Ok(()),
        Some(r) => r.status,
        None => {
            return Err(
                "a mesa HexaPad não respondeu ao gravar a faixa de frequências do Brasil. \
                 Não vou ler fora da faixa brasileira (915 a 928 MHz)"
                    .to_string(),
            )
        }
    };
    let sem_saida = |motivo: String| {
        format!(
            "a mesa HexaPad recusou gravar a faixa de frequências do Brasil (status 0x{recusa:04X}) e {motivo}. \
             Não vou ler fora da faixa brasileira (915 a 928 MHz)"
        )
    };
    let atual = match c.transacao(&tm::cmd_ler_hop_table(), tm::OP_GET_HOP_TABLE, prazo)? {
        Some(r) if r.ok() => tm::hop_table_da_resposta(&r.dados),
        Some(r) => {
            return Err(sem_saida(format!(
                "não informou a faixa que usa (status 0x{:04X})",
                r.status
            )))
        }
        None => return Err(sem_saida("não informou a faixa que usa".to_string())),
    };
    let legais: Vec<u32> = atual
        .iter()
        .copied()
        .filter(|&f| tm::frequencia_legal_no_brasil(f))
        .collect();
    let (min, max) = (
        atual.iter().copied().min().unwrap_or(0),
        atual.iter().copied().max().unwrap_or(0),
    );
    if legais.is_empty() {
        return Err(sem_saida(format!(
            "a faixa dela ({min} a {max} kHz, {} canais) não tem canal liberado no Brasil",
            atual.len()
        )));
    }
    if legais.len() == atual.len() {
        eprintln!(
            "[hexapad] a mesa recusou a nossa hop table (status 0x{recusa:04X}); \
             a dela já é legal no Brasil ({min} a {max} kHz, {} canais), mantida",
            atual.len()
        );
        return Ok(());
    }
    let parte = tm::cmd_hop_table(&legais).ok_or("hop table inválida")?;
    match c.transacao(&parte, tm::OP_SET_HOP_TABLE, prazo)? {
        Some(r) if r.ok() => {
            eprintln!(
                "[hexapad] hop table reduzida aos {} canais legais no Brasil (de {})",
                legais.len(),
                atual.len()
            );
            Ok(())
        }
        Some(r) => Err(sem_saida(format!(
            "também recusou ficar só com os canais legais dela (status 0x{:04X})",
            r.status
        ))),
        None => Err(sem_saida(
            "não respondeu ao ficar só com os canais legais dela".to_string(),
        )),
    }
}

/// Boot, região (e hop table do Brasil), protocolo, antena, filtro, sessão e
/// potência.
fn preparar(c: &mut ConexaoTm) -> Result<(), String> {
    let prazo = c.tempos.resposta;
    // Se a mesa ficou lendo, só o "parar" é aceito: tira dúvida antes de tudo.
    let _ = c.transacao(&tm::cmd_parar_leitura(), tm::OP_MULTI_PROTOCOLO, c.tempos.versao)?;

    // Boot: 0x0101 = já estava no aplicativo, não é erro.
    match c.transacao(&tm::cmd_boot(), tm::OP_BOOT_FIRMWARE, prazo)? {
        Some(r) if r.ok() || r.status == tm::STATUS_JA_NO_APP => {}
        Some(r) => eprintln!(
            "[hexapad] boot respondeu status 0x{:04X}; seguindo, a versão já respondeu",
            r.status
        ),
        None => return Err("a mesa HexaPad não respondeu ao boot do firmware".to_string()),
    }

    let r = exigir_ok(
        c.transacao(&tm::cmd_ler_regiao(), tm::OP_GET_REGIAO, prazo)?,
        "ler a região",
    )?;
    let mut regiao =
        tm::regiao_da_resposta(&r.dados).ok_or("a mesa HexaPad não informou a região")?;
    if regiao == tm::REGIAO_NENHUMA {
        let r = exigir_ok(
            c.transacao(&tm::cmd_regioes_disponiveis(), tm::OP_REGIOES_DISPONIVEIS, prazo)?,
            "listar as regiões",
        )?;
        regiao = tm::escolher_regiao(&tm::regioes_da_resposta(&r.dados))
            .ok_or("a mesa HexaPad não tem nenhuma região disponível")?;
        exigir_ok(
            c.transacao(&tm::cmd_definir_regiao(regiao), tm::OP_SET_REGIAO, prazo)?,
            "definir a região",
        )?;
    }
    // Região NA/NA2 (lida ou escolhida): SEMPRE a hop table do Brasil, mesmo
    // que a mesa já viesse configurada (a faixa padrão vai de 902 a 928 MHz).
    // Outra região já configurada é respeitada.
    if tm::regiao_pede_hop_brasil(regiao) {
        garantir_faixa_brasil(c)?;
    }

    exigir_ok(
        c.transacao(&tm::cmd_protocolo_gen2(), tm::OP_SET_PROTOCOLO, prazo)?,
        "definir o protocolo Gen2",
    )?;
    // Antena 1/1; se o firmware recusar o par, tenta a forma de 1 byte.
    if !opcional(c, &tm::cmd_antena_1(), tm::OP_SET_ANTENA, "a antena (01 01)")? {
        opcional(c, &tm::cmd_antena_1_curto(), tm::OP_SET_ANTENA, "a antena (01)")?;
    }
    // Sem filtro de leitura a mesa reporta toda leitura, então "limpar" faz as
    // peças que continuam na mesa voltarem. Sessão S0: a tag responde a cada
    // consulta. Recusa de qualquer um só vira aviso.
    opcional(
        c,
        &tm::cmd_desligar_filtro_leitura(),
        tm::OP_SET_PARAMS_OPCIONAIS,
        "desligar o filtro de leitura",
    )?;
    opcional(
        c,
        &tm::cmd_sessao_gen2_s0(),
        tm::OP_SET_PARAM_PROTOCOLO,
        "fixar a sessão Gen2 em S0",
    )?;

    let dbm = estado()
        .potencia_hexapad
        .filter(|d| potencia_valida(*d))
        .unwrap_or(POTENCIA_PADRAO_DBM);
    exigir_ok(
        c.transacao(&tm::cmd_definir_potencia(dbm), tm::OP_SET_POTENCIA_LEITURA, prazo)?,
        "definir a potência",
    )?;
    let mut p = estado();
    p.potencia = Some(dbm);
    p.faixa = Some((POTENCIA_MIN_DBM, POTENCIA_MAX_DBM));
    Ok(())
}

fn negociar(alvo: &Alvo, porta: &str, tempos: Tempos) -> Result<ConexaoTm, String> {
    let t = abrir_serial(porta)?;
    let mut c = ConexaoTm::nova(t, alvo.clone(), porta.to_string(), tempos);
    negociar_modo(&mut c)?;
    preparar(&mut c)?;
    Ok(c)
}

fn portas_usb() -> Vec<String> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| match p.port_type {
            serialport::SerialPortType::UsbPort(i)
                if eh_candidata(
                    i.vid,
                    i.pid,
                    i.manufacturer.as_deref(),
                    i.product.as_deref(),
                    i.serial_number.as_deref(),
                ) =>
            {
                Some(p.port_name)
            }
            _ => None,
        })
        .collect()
}

/// Abre a mesa. Sem porta, varre as portas USB serial (a última que deu certo
/// primeiro). `Ok` traz a conexão e o nome da porta.
pub fn conectar(alvo: &Alvo, porta: Option<&str>) -> Result<(ConexaoTm, String), String> {
    if let Some(p) = porta {
        let c = negociar(alvo, p, Tempos::reais())
            .map_err(|e| prefixar_porta(e, p))?;
        memoria().porta_achada = Some(p.to_string());
        return Ok((c, p.to_string()));
    }

    {
        let m = memoria();
        if let Some((quando, erro)) = &m.ultima_varredura {
            if quando.elapsed() < PAUSA_ENTRE_VARREDURAS {
                return Err(erro.clone());
            }
        }
    }

    let mut portas = portas_usb();
    if portas.is_empty() {
        let e = "não achei a mesa HexaPad sozinha; informe a porta (nativo:hexapad:COM5)".to_string();
        memoria().ultima_varredura = Some((Instant::now(), e.clone()));
        return Err(e);
    }
    if let Some(achada) = memoria().porta_achada.clone() {
        if let Some(pos) = portas.iter().position(|p| *p == achada) {
            let p = portas.remove(pos);
            portas.insert(0, p);
        }
    }
    let total = portas.len();
    let mut ultimo_erro = String::new();
    for p in &portas {
        match negociar(alvo, p, Tempos::reais()) {
            Ok(c) => {
                let mut m = memoria();
                m.porta_achada = Some(p.clone());
                m.ultima_varredura = None;
                return Ok((c, p.clone()));
            }
            Err(e) => ultimo_erro = prefixar_porta(e, p),
        }
    }
    let e = format!(
        "a mesa HexaPad não respondeu em nenhuma das {total} portas USB serial. Último erro: {ultimo_erro}"
    );
    memoria().ultima_varredura = Some((Instant::now(), e.clone()));
    Err(e)
}

fn prefixar_porta(erro: String, porta: &str) -> String {
    if erro.contains(porta) {
        erro
    } else {
        format!("{porta}: {erro}")
    }
}

// --------------------------------------------------------------------- passo

impl Mesa for ConexaoTm {
    fn alvo(&self) -> &Alvo {
        &self.alvo
    }

    fn modelo(&self) -> Option<String> {
        Some(format!("HexaPad {}", self.porta))
    }

    fn aviso(&self) -> Option<String> {
        self.modo_original.as_ref().map(|m| {
            format!(
                "A HexaPad estava em modo teclado ({m}) e agora está em transparent: ela não digita mais. Pra voltar ao teclado: CapsLock 5 vezes seguidas com a porta livre, ou `$off` num terminal serial."
            )
        })
    }

    fn passo(
        &mut self,
        quer_ler: bool,
        reiniciar: bool,
        pot: Option<(u8, mpsc::Sender<Result<u8, String>>)>,
    ) -> Result<(), String> {
        if let Some((dbm, tx)) = pot {
            if self.lendo {
                self.parar()?;
            }
            let r = self.definir_potencia(dbm)?;
            if let Ok(v) = r {
                let mut p = estado();
                p.potencia = Some(v);
                p.potencia_hexapad = Some(v);
            }
            let _ = tx.send(r);
        }
        if reiniciar && self.lendo {
            self.parar()?;
            limpar_tags(&mut estado());
        }
        if !quer_ler && self.lendo {
            self.parar()?;
        }
        if quer_ler && !self.lendo && Instant::now() >= self.proximo_inicio {
            match self.iniciar()? {
                Ok(()) => {
                    let mut p = estado();
                    p.erro = None;
                    p.falha_inicio = None;
                }
                Err(motivo) => {
                    self.proximo_inicio = Instant::now() + ESPERA_NOVO_INICIO;
                    let msg = format!("leitura não iniciou: {motivo}");
                    let mut p = estado();
                    p.erro = Some(msg.clone());
                    p.falha_inicio = Some(msg);
                }
            }
        }
        {
            let mut p = estado();
            p.lendo = self.lendo;
            if !quer_ler {
                p.falha_inicio = None;
            }
        }

        for r in self.bombear(if self.lendo { 50 } else { 120 })? {
            self.tratar(&r);
        }

        if self.lendo {
            if self.ultimo_sinal.elapsed() > SILENCIO_ATE_CONFERIR {
                // Mesa vazia fica calada, mesa travada também. "Parar" tira a
                // dúvida: respondeu, o próximo passo religa; não respondeu,
                // cai a conexão e reconecta.
                self.parar()?;
            }
        } else if self.ultima_saude.elapsed() > INTERVALO_SAUDE {
            self.ultima_saude = Instant::now();
            match self.ler_potencia()? {
                Some(v) => estado().potencia = Some(v),
                None => return Err("a mesa HexaPad parou de responder".to_string()),
            }
        }
        Ok(())
    }

    /// Só para a leitura. O modo da mesa NÃO é devolvido: ela segue em
    /// transparent (não digita nada). Voltar ao teclado é manual (CapsLock 5
    /// vezes com a porta livre, ou `$off` num terminal serial).
    fn liberar(&mut self) {
        if self.lendo {
            let _ = self.parar();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn modo_do_console_le_a_resposta_do_readmode() {
        assert_eq!(modo_do_console("readmode\r\nHid\r\n>"), Some("hid"));
        assert_eq!(modo_do_console("HIDSERIAL\r\n"), Some("hidserial"));
        assert_eq!(modo_do_console("serial\r>"), Some("serial"));
        assert_eq!(modo_do_console("\r\n>"), None);
        assert_eq!(modo_do_console(""), None);
        assert_eq!(modo_do_console("readmode\r"), None);
    }

    #[test]
    fn auto_deteccao_so_com_porta_que_se_identifica() {
        // Sem nenhuma pista: NÃO é candidata (não escrevemos em porta desconhecida).
        assert!(!eh_candidata(0x0403, 0x6001, None, None, None));
        assert!(!eh_candidata(0x0403, 0x6001, Some("FTDI"), Some("USB Serial"), Some("A123")));
        // Pista em qualquer um dos três campos, sem diferenciar caixa.
        assert!(eh_candidata(0x1234, 0x5678, Some("ACURA Tecnologia"), None, None));
        assert!(eh_candidata(0x1234, 0x5678, None, Some("HexaPad-10 BC"), None));
        assert!(eh_candidata(0x1234, 0x5678, None, None, Some("ThingMagic-001")));
        // A mesa Cykeo nunca, mesmo com texto que combine.
        assert!(!eh_candidata(0x03EB, 0x2421, Some("Acura"), None, None));
    }

    #[test]
    fn vid_pid_da_bancada_e_candidato_sem_texto() {
        assert!(VID_PID_CONHECIDOS.contains(&(0x03EB, 0x2000)));
        assert!(eh_candidata(0x03EB, 0x2000, None, None, None));
        assert!(eh_candidata(0x03EB, 0x2000, None, Some("USB Serial Device"), None));
        // A Cykeo (mesmo VID) segue excluída, com ou sem texto.
        assert!(!eh_candidata(0x03EB, 0x2421, None, None, None));
        assert!(!VID_PID_CONHECIDOS.contains(&(0x03EB, 0x2421)));
    }

    #[test]
    fn faixa_de_potencia_vai_ate_15() {
        assert!(potencia_valida(5) && potencia_valida(15));
        assert!(!potencia_valida(4) && !potencia_valida(16) && !potencia_valida(27));
        assert_eq!(POTENCIA_MAX_DBM, 15);
    }

    // ---- mesa de mentira ThingMagic (com console standalone opcional)

    struct MesaTmFalsa {
        saida: Vec<u8>,
        pendente: Vec<u8>,
        standalone: Option<&'static str>,
        lendo: bool,
        muda: bool,
        regiao: u8,
        hop_gravada: bool,
        /// Tabela que a mesa usa hoje (a que o "get" devolve).
        hop_atual: Vec<u32>,
        /// Faixa (kHz) fora da qual a mesa recusa a hop table com 0x0104.
        faixa_aceita: Option<(u32, u32)>,
        potencia_centi: u16,
        epcs: Vec<[u8; 12]>,
        console_recebido: Vec<String>,
        comandos: Vec<u8>,
        filtro_desligado: bool,
        sessao_s0: bool,
        antenas: Vec<Vec<u8>>,
        recusa_antena_longa: bool,
        recusa_filtro: bool,
        /// Só aceita a forma `transparent readmode` (o manual se contradiz).
        ordem_invertida: bool,
        /// EPCs já reportados nesta leitura (com o filtro ligado, só a 1ª vez).
        reportados: Vec<usize>,
    }

    impl MesaTmFalsa {
        fn nova(standalone: Option<&'static str>) -> Self {
            MesaTmFalsa {
                saida: Vec::new(),
                pendente: Vec::new(),
                standalone,
                lendo: false,
                muda: false,
                regiao: 0,
                hop_gravada: false,
                hop_atual: Vec::new(),
                faixa_aceita: None,
                potencia_centi: 3000,
                epcs: vec![],
                console_recebido: vec![],
                comandos: vec![],
                filtro_desligado: false,
                sessao_s0: false,
                antenas: vec![],
                recusa_antena_longa: false,
                recusa_filtro: false,
                ordem_invertida: false,
                reportados: vec![],
            }
        }

        fn registro(epc: &[u8; 12]) -> Vec<u8> {
            let mut d = vec![0x10, 0x00, 0x1B, 0x01, 0xFF, 0x01, 0x01, 0xC4, 0x11, 0x0E, 0x16, 0x40];
            d.extend_from_slice(&[0, 0, 1, 0x27, 0, 0, 5, 0, 0, 0x0F, 0, 0x80, 0x30, 0x00]);
            d.extend_from_slice(epc);
            d.extend_from_slice(&[0xE9, 0x4A]);
            tm::montar_resposta(tm::OP_REGISTRO_LEITURA, 0, &d)
        }

        /// Quebra o que o app escreveu em comandos `FF LEN OP DATA CRC`.
        fn comandos_de(&mut self, novos: &[u8]) -> Vec<(u8, Vec<u8>)> {
            self.pendente.extend_from_slice(novos);
            let mut v = Vec::new();
            loop {
                let Some(p) = self.pendente.iter().position(|&b| b == 0xFF) else {
                    self.pendente.clear();
                    break;
                };
                self.pendente.drain(..p);
                if self.pendente.len() < 2 {
                    break;
                }
                let total = usize::from(self.pendente[1]) + 5;
                if self.pendente.len() < total {
                    break;
                }
                let q: Vec<u8> = self.pendente.drain(..total).collect();
                let c = u16::from_be_bytes([q[total - 2], q[total - 1]]);
                assert_eq!(tm::crc(&q[1..total - 2]), c, "o app mandou CRC errado");
                v.push((q[2], q[3..total - 2].to_vec()));
            }
            v
        }
    }

    impl Transporte for MesaTmFalsa {
        fn escrever(&mut self, dados: &[u8]) -> Result<(), String> {
            if self.muda {
                return Ok(());
            }
            if self.standalone.is_some() {
                let texto = String::from_utf8_lossy(dados).to_string();
                for linha in texto.split('\r').filter(|l| !l.is_empty()) {
                    self.console_recebido.push(linha.to_string());
                    if linha == "readmode" {
                        let modo = self.standalone.unwrap();
                        self.saida.extend_from_slice(format!("{modo}\r\n>").as_bytes());
                    } else if (linha == "readmode transparent" && !self.ordem_invertida)
                        || (linha == "transparent readmode" && self.ordem_invertida)
                    {
                        self.standalone = None;
                    }
                }
                return Ok(());
            }
            if dados.starts_with(b"$off") || dados.starts_with(b"readmode") {
                self.console_recebido
                    .push(String::from_utf8_lossy(dados).trim_end().to_string());
                return Ok(());
            }
            for (op, d) in self.comandos_de(dados) {
                self.comandos.push(op);
                let (st, resp): (u16, Vec<u8>) = match op {
                    tm::OP_VERSAO => (0, vec![0; 12]),
                    tm::OP_BOOT_FIRMWARE => (tm::STATUS_JA_NO_APP, vec![]),
                    tm::OP_GET_REGIAO => (0, vec![self.regiao]),
                    tm::OP_REGIOES_DISPONIVEIS => (0, vec![14, 13, 1]),
                    tm::OP_SET_REGIAO => {
                        self.regiao = d[0];
                        (0, vec![])
                    }
                    tm::OP_SET_HOP_TABLE => {
                        let pedida = tm::hop_table_da_resposta(&d);
                        let fora = self
                            .faixa_aceita
                            .is_some_and(|(a, b)| pedida.iter().any(|f| *f < a || *f > b));
                        if fora {
                            (0x0104, vec![])
                        } else {
                            self.hop_gravada = true;
                            self.hop_atual = pedida;
                            (0, vec![])
                        }
                    }
                    tm::OP_GET_HOP_TABLE => (
                        0,
                        self.hop_atual.iter().flat_map(|f| f.to_be_bytes()).collect(),
                    ),
                    tm::OP_SET_PROTOCOLO => (0, vec![]),
                    tm::OP_SET_ANTENA => {
                        self.antenas.push(d.clone());
                        if self.recusa_antena_longa && d.len() == 2 {
                            (0x0105, vec![])
                        } else {
                            (0, vec![])
                        }
                    }
                    tm::OP_SET_PARAMS_OPCIONAIS => {
                        if self.recusa_filtro {
                            (0x0105, vec![])
                        } else {
                            assert_eq!(d, vec![0x01, 0x0C, 0x00]);
                            self.filtro_desligado = true;
                            (0, vec![])
                        }
                    }
                    tm::OP_SET_PARAM_PROTOCOLO => {
                        assert_eq!(d, vec![0x05, 0x00, 0x00]);
                        self.sessao_s0 = true;
                        (0, vec![])
                    }
                    tm::OP_SET_POTENCIA_LEITURA => {
                        self.potencia_centi = u16::from_be_bytes([d[0], d[1]]);
                        (0, vec![])
                    }
                    tm::OP_GET_POTENCIA_LEITURA => {
                        let b = self.potencia_centi.to_be_bytes();
                        (0, vec![0, b[0], b[1]])
                    }
                    tm::OP_MULTI_PROTOCOLO => {
                        self.lendo = d[2] == 1;
                        self.reportados.clear();
                        (0, vec![])
                    }
                    _ => continue,
                };
                self.saida.extend_from_slice(&tm::montar_resposta(op, st, &resp));
            }
            Ok(())
        }

        fn ler(&mut self, buf: &mut [u8], _ms: u64) -> Result<usize, String> {
            if self.lendo && !self.muda {
                let epcs = self.epcs.clone();
                for (i, e) in epcs.iter().enumerate() {
                    if !self.filtro_desligado && self.reportados.contains(&i) {
                        continue; // filtro ligado: cada tag só uma vez por leitura
                    }
                    self.reportados.push(i);
                    self.saida.extend_from_slice(&Self::registro(e));
                }
                self.saida
                    .extend_from_slice(&tm::montar_resposta(tm::OP_REGISTRO_LEITURA, 0x0400, &[]));
            }
            if self.saida.is_empty() {
                std::thread::sleep(Duration::from_millis(2));
            }
            let n = self.saida.len().min(buf.len()).min(29); // pedaços tortos
            buf[..n].copy_from_slice(&self.saida[..n]);
            self.saida.drain(..n);
            Ok(n)
        }
    }

    struct Compartilhada(Arc<Mutex<MesaTmFalsa>>);

    impl Transporte for Compartilhada {
        fn escrever(&mut self, dados: &[u8]) -> Result<(), String> {
            self.0.lock().unwrap().escrever(dados)
        }
        fn ler(&mut self, buf: &mut [u8], ms: u64) -> Result<usize, String> {
            self.0.lock().unwrap().ler(buf, ms)
        }
    }

    fn conexao(mesa: MesaTmFalsa) -> (ConexaoTm, Arc<Mutex<MesaTmFalsa>>) {
        estado().potencia_hexapad = None; // estado global: cada teste parte limpo
        let h = Arc::new(Mutex::new(mesa));
        let c = ConexaoTm::nova(
            Box::new(Compartilhada(h.clone())),
            Alvo::Hexapad { porta: None },
            "COM9".into(),
            Tempos::rapidos(),
        );
        (c, h)
    }

    #[test]
    fn mesa_ja_em_transparent_prepara_regiao_hop_e_potencia() {
        let _g = super::super::trava_de_teste();
        let (mut c, h) = conexao(MesaTmFalsa::nova(None));
        negociar_modo(&mut c).unwrap();
        assert_eq!(c.modo_original, None);
        preparar(&mut c).unwrap();
        let m = h.lock().unwrap();
        assert_eq!(m.regiao, tm::REGIAO_NA); // 1 vence 13 e 14
        assert!(m.hop_gravada, "região NA pede a hop table do Brasil");
        assert_eq!(m.potencia_centi, 1500);
        assert_eq!(estado().faixa, Some((5, 15)));
        assert!(m.filtro_desligado, "o filtro de leitura precisa ficar desligado");
        assert!(m.sessao_s0);
        assert_eq!(m.antenas, vec![vec![1, 1]]);
    }

    #[test]
    fn regiao_ja_configurada_e_respeitada() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.regiao = tm::REGIAO_NA3;
        let (mut c, h) = conexao(mesa);
        preparar(&mut c).unwrap();
        let m = h.lock().unwrap();
        assert_eq!(m.regiao, tm::REGIAO_NA3);
        assert!(!m.hop_gravada);
        assert!(!m.comandos.contains(&tm::OP_SET_REGIAO));
    }

    #[test]
    fn regiao_na_ja_configurada_ainda_leva_a_hop_do_brasil() {
        let _g = super::super::trava_de_teste();
        for regiao in [tm::REGIAO_NA, tm::REGIAO_NA2] {
            let mut mesa = MesaTmFalsa::nova(None);
            mesa.regiao = regiao;
            let (mut c, h) = conexao(mesa);
            preparar(&mut c).unwrap();
            let m = h.lock().unwrap();
            assert_eq!(m.regiao, regiao);
            assert!(m.hop_gravada, "região {regiao}");
            assert!(!m.comandos.contains(&tm::OP_SET_REGIAO));
        }
    }

    /// Bancada, 10/12/2026: mesa em NA2 recusou 915,25 MHz com 0x0104.
    #[test]
    fn mesa_que_recusa_a_hop_do_brasil_fica_com_a_dela_se_for_legal() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.regiao = tm::REGIAO_NA2;
        mesa.faixa_aceita = Some((917_400, 927_200));
        mesa.hop_atual = (0..50).map(|i| 917_400 + i * 200).collect();
        let (mut c, h) = conexao(mesa);
        preparar(&mut c).unwrap();
        let m = h.lock().unwrap();
        assert!(!m.hop_gravada, "a tabela da mesa já é legal, não regrava");
        assert_eq!(m.hop_atual.len(), 50);
        assert!(m.comandos.contains(&tm::OP_GET_HOP_TABLE));
    }

    #[test]
    fn mesa_que_recusa_a_hop_do_brasil_fica_so_com_os_canais_legais() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.regiao = tm::REGIAO_NA;
        // Aceita só a grade dela: 910,1 a 927,9 MHz (a nossa 915,25 cai fora
        // porque o teste restringe a faixa a partir de 915,3).
        mesa.faixa_aceita = Some((915_300, 927_900));
        mesa.hop_atual = vec![915_300, 920_100, 927_900];
        mesa.hop_atual.insert(0, 910_100); // ilegal no Brasil
        let (mut c, h) = conexao(mesa);
        preparar(&mut c).unwrap();
        let m = h.lock().unwrap();
        assert!(m.hop_gravada);
        assert_eq!(m.hop_atual, vec![915_300, 920_100, 927_900]);
    }

    #[test]
    fn mesa_sem_canal_legal_nao_le() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.regiao = tm::REGIAO_NA;
        mesa.faixa_aceita = Some((908_000, 914_000));
        mesa.hop_atual = vec![908_500, 910_000, 913_500];
        let (mut c, _h) = conexao(mesa);
        let e = preparar(&mut c).unwrap_err();
        assert!(e.contains("0x0104"), "{e}");
        assert!(e.contains("não tem canal liberado no Brasil"), "{e}");
    }

    #[test]
    fn antena_recusada_tenta_a_forma_curta_e_filtro_recusado_so_avisa() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.recusa_antena_longa = true;
        mesa.recusa_filtro = true;
        let (mut c, h) = conexao(mesa);
        preparar(&mut c).unwrap(); // não derruba
        let m = h.lock().unwrap();
        assert_eq!(m.antenas, vec![vec![1, 1], vec![1]]);
        assert!(!m.filtro_desligado);
        assert!(m.sessao_s0);
    }

    #[test]
    fn standalone_vira_transparent_e_o_modo_nao_volta_sozinho() {
        let _g = super::super::trava_de_teste();
        for modo in ["serial", "hid"] {
            let (mut c, h) = conexao(MesaTmFalsa::nova(Some(modo)));
            negociar_modo(&mut c).unwrap();
            assert_eq!(c.modo_original.as_deref(), Some(modo));
            assert!(h
                .lock()
                .unwrap()
                .console_recebido
                .contains(&"readmode transparent".to_string()));
            let aviso = c.aviso().expect("deve avisar que o modo mudou");
            assert!(aviso.contains(modo) && aviso.contains("CapsLock"), "{aviso}");
            let antes = h.lock().unwrap().console_recebido.len();
            c.liberar();
            // Nada de `$off` nem `readmode <original>`: o modo NÃO é devolvido.
            let m = h.lock().unwrap();
            assert_eq!(m.console_recebido.len(), antes);
            assert!(!m.console_recebido.iter().any(|l| l.starts_with("$off")));
        }
    }

    #[test]
    fn mesa_ja_transparent_nao_gera_aviso() {
        let _g = super::super::trava_de_teste();
        let (mut c, _h) = conexao(MesaTmFalsa::nova(None));
        negociar_modo(&mut c).unwrap();
        assert_eq!(c.aviso(), None);
    }

    #[test]
    fn troca_de_modo_tenta_a_ordem_invertida_do_manual() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(Some("hid"));
        mesa.ordem_invertida = true;
        let (mut c, h) = conexao(mesa);
        negociar_modo(&mut c).unwrap();
        let m = h.lock().unwrap();
        let i1 = m.console_recebido.iter().position(|l| l == "readmode transparent");
        let i2 = m.console_recebido.iter().position(|l| l == "transparent readmode");
        assert!(i1.is_some() && i2.is_some() && i1 < i2);
    }

    #[test]
    fn mesa_sem_resposta_nenhuma_da_erro_claro() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.muda = true;
        let (mut c, _h) = conexao(mesa);
        let e = negociar_modo(&mut c).unwrap_err();
        assert!(e.contains("não respondeu na porta COM9"), "{e}");
    }

    #[test]
    fn ciclo_de_leitura_contra_mesa_falsa() {
        let _g = super::super::trava_de_teste();
        let mut mesa = MesaTmFalsa::nova(None);
        mesa.epcs = vec![[0xA1; 12], [0xB2; 12]];
        let (mut c, h) = conexao(mesa);
        preparar(&mut c).unwrap();

        limpar_tags(&mut estado());
        for _ in 0..20 {
            c.passo(true, false, None).unwrap();
        }
        assert!(c.lendo);
        {
            let p = estado();
            assert_eq!(p.tags, vec!["A1".repeat(12), "B2".repeat(12)]);
            assert!(p.leituras > 2);
        }

        // "Limpar" do front (limparLeitura) na HexaPad = parar + limpar + iniciar:
        // sem isso o filtro/sessão da mesa não reporta de novo as peças que
        // continuam nela.
        {
            let mut p = estado();
            p.alvo = Some(Alvo::Hexapad { porta: None });
            p.reiniciar = false;
        }
        super::super::comando("limparLeitura").unwrap();
        assert!(estado().tags.is_empty());
        let reiniciar = std::mem::take(&mut estado().reiniciar);
        assert!(reiniciar, "limpar na HexaPad pede reinício da leitura");
        c.passo(true, reiniciar, None).unwrap();
        for _ in 0..10 {
            c.passo(true, false, None).unwrap();
        }
        assert_eq!(estado().tags.len(), 2, "as peças que continuam na mesa voltam");
        assert!(c.lendo);
        estado().alvo = None;

        // Reinventário: para, limpa e volta a ler as que continuam na mesa.
        c.passo(true, true, None).unwrap();
        for _ in 0..10 {
            c.passo(true, false, None).unwrap();
        }
        assert_eq!(estado().tags.len(), 2);
        assert!(c.lendo);

        // Potência no meio da leitura: para, ajusta, religa.
        let (tx, rx) = mpsc::channel();
        c.passo(true, false, Some((12, tx))).unwrap();
        assert_eq!(rx.try_recv().unwrap(), Ok(12));
        assert_eq!(estado().potencia, Some(12));
        assert!(c.lendo);
        // Fora da faixa nem chega na mesa.
        let (tx, rx) = mpsc::channel();
        c.passo(true, false, Some((16, tx))).unwrap();
        assert!(rx.try_recv().unwrap().is_err());

        // Parar.
        c.passo(false, false, None).unwrap();
        assert!(!c.lendo);

        // Mesa travou durante a leitura: o silêncio vira erro (reconexão).
        c.passo(true, false, None).unwrap();
        assert!(c.lendo);
        h.lock().unwrap().muda = true;
        c.ultimo_sinal = Instant::now() - SILENCIO_ATE_CONFERIR - Duration::from_secs(1);
        assert!(c.passo(true, false, None).is_err());
    }

    #[test]
    fn potencia_escolhida_sobrevive_a_reconexao() {
        let _g = super::super::trava_de_teste();
        let (mut c, h) = conexao(MesaTmFalsa::nova(None));
        estado().potencia_hexapad = Some(11);
        preparar(&mut c).unwrap();
        assert_eq!(h.lock().unwrap().potencia_centi, 1100);
        estado().potencia_hexapad = None;
    }
}
