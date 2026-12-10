// Protocolo serial ThingMagic (o da Mercury API), que a mesa Acura HexaPad-10
// fala quando está em modo TRANSPARENT. Só bytes (sem serial), pra poder ser
// testado inteiro, como o `gx_protocolo.rs`.
//
// Comando:   FF | LEN | OPCODE | DATA[LEN] | CRC_HI | CRC_LO
// Resposta:  FF | LEN | OPCODE | STATUS_HI | STATUS_LO | DATA[LEN] | CRC_HI | CRC_LO
//            (tamanho total = LEN + 7)
//
// O CRC cobre tudo entre o FF e o CRC. Não é o CCITT padrão: é o CRC da
// biblioteca do fabricante (tabela de 16 entradas, um nibble por vez, início
// 0xFFFF). Fonte de verdade: `calculateCRC` do SparkFun e `tm_reader` da
// Mercury API em C. Vetor conhecido: o comando de versão é `FF 00 03 1D 0C`.
//
// Nada aqui foi validado em bancada com a HexaPad real; os testes usam o
// exemplo documentado no código do SparkFun (`parseResponse`).

pub const CABECA: u8 = 0xFF;

pub const OP_VERSAO: u8 = 0x03;
pub const OP_BOOT_FIRMWARE: u8 = 0x04;
/// Leitura contínua (e o "parar") vão por este opcode "multi protocolo".
pub const OP_MULTI_PROTOCOLO: u8 = 0x2F;
/// Opcode dos registros que chegam DURANTE a leitura contínua.
pub const OP_REGISTRO_LEITURA: u8 = 0x22;
pub const OP_GET_POTENCIA_LEITURA: u8 = 0x62;
pub const OP_GET_HOP_TABLE: u8 = 0x65;
pub const OP_GET_REGIAO: u8 = 0x67;
pub const OP_REGIOES_DISPONIVEIS: u8 = 0x71;
pub const OP_SET_ANTENA: u8 = 0x91;
pub const OP_SET_POTENCIA_LEITURA: u8 = 0x92;
pub const OP_SET_PROTOCOLO: u8 = 0x93;
pub const OP_SET_HOP_TABLE: u8 = 0x95;
pub const OP_SET_REGIAO: u8 = 0x97;
/// Parâmetros opcionais do leitor (o filtro de leitura é o 0x0C).
pub const OP_SET_PARAMS_OPCIONAIS: u8 = 0x9A;
/// Parâmetros do protocolo de tag (a sessão Gen2 é o 0x00).
pub const OP_SET_PARAM_PROTOCOLO: u8 = 0x9B;

/// Status 0x0101 na resposta do boot = o módulo já estava no aplicativo.
pub const STATUS_JA_NO_APP: u16 = 0x0101;

/// Regiões da Mercury API (`tmr_region.h`).
pub const REGIAO_NENHUMA: u8 = 0;
pub const REGIAO_NA: u8 = 1;
pub const REGIAO_NA2: u8 = 13;
pub const REGIAO_NA3: u8 = 14;

/// A hop table cabe em até 62 frequências (`TMR_SR_cmdSetFrequencyHopTable`).
const HOP_MAX: usize = 62;
/// Maior LEN que o decodificador aceita (o campo é 1 byte, então 255).
const TAM_MAX_DADOS: usize = 255;
/// Maior quadro possível (LEN 255 + 7).
const TAM_MAX_QUADRO: usize = TAM_MAX_DADOS + 7;
/// Acima deste LEN um quadro incompleto passa a ser suspeito (as respostas
/// reais daqui são bem menores).
const LEN_DESCONFIADO: usize = 64;

const TABELA_CRC: [u16; 16] = [
    0x0000, 0x1021, 0x2042, 0x3063, 0x4084, 0x50a5, 0x60c6, 0x70e7, 0x8108, 0x9129, 0xa14a, 0xb16b,
    0xc18c, 0xd1ad, 0xe1ce, 0xf1ef,
];

/// CRC do protocolo ThingMagic sobre `bytes` (sem o FF e sem o CRC).
pub fn crc(bytes: &[u8]) -> u16 {
    let mut c: u16 = 0xFFFF;
    for &b in bytes {
        c = ((c << 4) | u16::from(b >> 4)) ^ TABELA_CRC[usize::from(c >> 12)];
        c = ((c << 4) | u16::from(b & 0x0F)) ^ TABELA_CRC[usize::from(c >> 12)];
    }
    c
}

// ------------------------------------------------------------------ comandos

/// Monta um quadro de comando. `dados` com mais de 255 bytes é erro de quem
/// chama (nenhum comando daqui chega perto).
pub fn montar_comando(opcode: u8, dados: &[u8]) -> Vec<u8> {
    debug_assert!(dados.len() <= TAM_MAX_DADOS);
    let mut q = Vec::with_capacity(dados.len() + 5);
    q.push(CABECA);
    q.push(dados.len() as u8);
    q.push(opcode);
    q.extend_from_slice(dados);
    let c = crc(&q[1..]);
    q.extend_from_slice(&c.to_be_bytes());
    q
}

pub fn cmd_versao() -> Vec<u8> {
    montar_comando(OP_VERSAO, &[])
}

/// Sobe o firmware de aplicação. Resposta com status 0x0101 = já estava nele.
pub fn cmd_boot() -> Vec<u8> {
    montar_comando(OP_BOOT_FIRMWARE, &[])
}

pub fn cmd_ler_regiao() -> Vec<u8> {
    montar_comando(OP_GET_REGIAO, &[])
}

pub fn cmd_regioes_disponiveis() -> Vec<u8> {
    montar_comando(OP_REGIOES_DISPONIVEIS, &[])
}

pub fn cmd_definir_regiao(regiao: u8) -> Vec<u8> {
    montar_comando(OP_SET_REGIAO, &[regiao])
}

/// Protocolo de tag Gen2 (`00 05`).
pub fn cmd_protocolo_gen2() -> Vec<u8> {
    montar_comando(OP_SET_PROTOCOLO, &[0x00, 0x05])
}

/// Antena de leitura e de envio na porta 1 (`01 01`).
pub fn cmd_antena_1() -> Vec<u8> {
    montar_comando(OP_SET_ANTENA, &[0x01, 0x01])
}

/// Antena na forma curta (só `01`), pra firmware que recusa o par `01 01`.
pub fn cmd_antena_1_curto() -> Vec<u8> {
    montar_comando(OP_SET_ANTENA, &[0x01])
}

/// Desliga o filtro de leitura (`disableReadFilter` do SparkFun: chave 1,
/// parâmetro 0x0C, valor 0), senão a mesa reporta cada tag uma vez só e depois
/// de um "limpar" as peças que continuam nela não voltam.
pub fn cmd_desligar_filtro_leitura() -> Vec<u8> {
    montar_comando(OP_SET_PARAMS_OPCIONAIS, &[0x01, 0x0C, 0x00])
}

/// Fixa a sessão Gen2 em S0 (`TMR_SR_cmdSetProtocolConfiguration`: protocolo
/// Gen2 = 05, chave SESSION = 00, valor S0 = 00). Em S0 a tag responde a cada
/// consulta, sem ficar "dormindo" em outras sessões.
pub fn cmd_sessao_gen2_s0() -> Vec<u8> {
    montar_comando(OP_SET_PARAM_PROTOCOLO, &[0x05, 0x00, 0x00])
}

/// Potência de leitura em centésimos de dBm (15 dBm = 1500), u16 big-endian.
pub fn cmd_definir_potencia_centi(centi_dbm: u16) -> Vec<u8> {
    montar_comando(OP_SET_POTENCIA_LEITURA, &centi_dbm.to_be_bytes())
}

pub fn cmd_definir_potencia(dbm: u8) -> Vec<u8> {
    cmd_definir_potencia_centi(u16::from(dbm) * 100)
}

/// Lê só a potência configurada (opção `00`). A resposta ecoa a opção e traz a
/// potência em centésimos de dBm (i16 big-endian) logo depois.
pub fn cmd_ler_potencia() -> Vec<u8> {
    montar_comando(OP_GET_POTENCIA_LEITURA, &[0x00])
}

/// Grava a hop table (N × u32 big-endian, em kHz). `None` se vazia ou com mais
/// de 62 frequências.
pub fn cmd_hop_table(khz: &[u32]) -> Option<Vec<u8>> {
    if khz.is_empty() || khz.len() > HOP_MAX {
        return None;
    }
    let mut d = Vec::with_capacity(khz.len() * 4);
    for f in khz {
        d.extend_from_slice(&f.to_be_bytes());
    }
    Some(montar_comando(OP_SET_HOP_TABLE, &d))
}

/// Lê a hop table em uso (resposta: N × u32 big-endian, em kHz).
pub fn cmd_ler_hop_table() -> Vec<u8> {
    montar_comando(OP_GET_HOP_TABLE, &[])
}

/// Frequências (kHz) da resposta do "get hop table". Sobra de bytes é ignorada.
pub fn hop_table_da_resposta(dados: &[u8]) -> Vec<u32> {
    dados
        .chunks_exact(4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

/// Canal dentro do que a Anatel libera pra RFID UHF: 902 a 907,5 MHz ou 915 a
/// 928 MHz.
pub fn frequencia_legal_no_brasil(khz: u32) -> bool {
    (902_000..=907_500).contains(&khz) || (915_000..=928_000).contains(&khz)
}

/// Faixa brasileira (Anatel, 915 a 928 MHz): 915250 a 927250 kHz em passos de
/// 500 kHz (25 canais), dentro do que as regiões NA/NA2 permitem.
pub fn hop_table_brasil() -> Vec<u32> {
    (0..25).map(|i| 915_250 + i * 500).collect()
}

/// Leitura contínua de tags Gen2 (o "blob" do SparkFun, tirado do URA).
pub fn cmd_iniciar_leitura() -> Vec<u8> {
    montar_comando(
        OP_MULTI_PROTOCOLO,
        &[
            0x00, 0x00, 0x01, 0x22, 0x00, 0x00, 0x05, 0x07, 0x22, 0x10, 0x00, 0x1B, 0x03, 0xE8,
            0x01, 0xFF,
        ],
    )
}

pub fn cmd_parar_leitura() -> Vec<u8> {
    montar_comando(OP_MULTI_PROTOCOLO, &[0x00, 0x00, 0x02])
}

// ----------------------------------------------------------------- respostas

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resposta {
    pub opcode: u8,
    pub status: u16,
    pub dados: Vec<u8>,
}

impl Resposta {
    pub fn ok(&self) -> bool {
        self.status == 0
    }
}

/// Monta um quadro de resposta (a mesa faz isso; aqui serve pros testes e pra
/// mesa de mentira).
#[cfg(test)]
pub fn montar_resposta(opcode: u8, status: u16, dados: &[u8]) -> Vec<u8> {
    let mut q = Vec::with_capacity(dados.len() + 7);
    q.push(CABECA);
    q.push(dados.len() as u8);
    q.push(opcode);
    q.extend_from_slice(&status.to_be_bytes());
    q.extend_from_slice(dados);
    let c = crc(&q[1..]);
    q.extend_from_slice(&c.to_be_bytes());
    q
}

/// Resposta do "get região": 1 byte.
pub fn regiao_da_resposta(dados: &[u8]) -> Option<u8> {
    dados.first().copied()
}

/// Resposta das regiões disponíveis: um byte por região.
pub fn regioes_da_resposta(dados: &[u8]) -> Vec<u8> {
    dados.to_vec()
}

/// Escolhe a região quando a mesa veio sem nenhuma: NA (1), NA2 (13), NA3 (14),
/// nessa ordem; senão a primeira disponível (que não seja a 0).
pub fn escolher_regiao(disponiveis: &[u8]) -> Option<u8> {
    for pref in [REGIAO_NA, REGIAO_NA2, REGIAO_NA3] {
        if disponiveis.contains(&pref) {
            return Some(pref);
        }
    }
    disponiveis.iter().copied().find(|&r| r != REGIAO_NENHUMA)
}

/// Só NA e NA2 têm a faixa 902 a 928 MHz onde cabe a hop table do Brasil.
pub fn regiao_pede_hop_brasil(regiao: u8) -> bool {
    regiao == REGIAO_NA || regiao == REGIAO_NA2
}

/// Resposta do "get potência" (opção 0): `[eco da opção, hi, lo]`, em
/// centésimos de dBm. Devolve dBm inteiro arredondado.
pub fn potencia_da_resposta(dados: &[u8]) -> Option<u8> {
    if dados.len() < 3 {
        return None;
    }
    let centi = i16::from_be_bytes([dados[1], dados[2]]);
    if centi < 0 {
        return None;
    }
    Some(((centi as u32 + 50) / 100).min(255) as u8)
}

fn quadro_valido(b: &[u8], total: usize) -> bool {
    let c = u16::from_be_bytes([b[total - 2], b[total - 1]]);
    crc(&b[1..total - 2]) == c
}

/// Posição do primeiro quadro completo e com CRC certo dentro de `b`.
fn primeiro_valido(b: &[u8]) -> Option<usize> {
    (0..b.len()).find(|&p| {
        if b[p] != CABECA || p + 1 >= b.len() {
            return false;
        }
        let total = usize::from(b[p + 1]) + 7;
        p + total <= b.len() && quadro_valido(&b[p..], total)
    })
}

/// Junta os bytes que chegam (em pedaços de qualquer tamanho, com texto ASCII
/// do console e lixo no meio) e devolve as respostas inteiras e com CRC certo.
/// Quando o CRC não fecha, anda um byte e procura o próximo FF.
#[derive(Default)]
pub struct Extrator {
    buf: Vec<u8>,
}

impl Extrator {
    pub fn novo() -> Self {
        Self::default()
    }

    pub fn alimentar(&mut self, bytes: &[u8]) -> Vec<Resposta> {
        self.buf.extend_from_slice(bytes);
        let mut quadros = Vec::new();
        let mut i = 0usize;
        loop {
            match self.buf[i..].iter().position(|&b| b == CABECA) {
                Some(p) => i += p,
                None => {
                    i = self.buf.len();
                    break;
                }
            }
            let resto = &self.buf[i..];
            if resto.len() < 2 {
                break;
            }
            let total = usize::from(resto[1]) + 7;
            if resto.len() < total {
                // Candidato incompleto. Respostas normais são curtas: só com LEN
                // grande (> 64) ou muito lixo pendente (> 262 bytes, mais que o
                // maior quadro possível) desconfia de FF falso e pula pro quadro
                // inteiro e válido mais adiante, se houver.
                if usize::from(resto[1]) > LEN_DESCONFIADO || resto.len() > TAM_MAX_QUADRO {
                    if let Some(off) = primeiro_valido(&resto[1..]) {
                        i += 1 + off;
                        continue;
                    }
                }
                break;
            }
            if !quadro_valido(resto, total) {
                i += 1;
                continue;
            }
            quadros.push(Resposta {
                opcode: resto[2],
                status: u16::from_be_bytes([resto[3], resto[4]]),
                dados: resto[5..total - 2].to_vec(),
            });
            i += total;
        }
        self.buf.drain(..i);
        quadros
    }

    /// Descarta o que estiver pendente (depois de trocar de modo, por exemplo).
    pub fn limpar(&mut self) {
        self.buf.clear();
    }
}

// ----------------------------------------------------- registros de leitura

/// Uma tag lida na leitura contínua.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagLida {
    /// EPC em hex MAIÚSCULO, sem PC e sem CRC (o mesmo formato da mesa Gx).
    pub epc: String,
    pub rssi: i8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Leitura {
    Tag(TagLida),
    /// Status 0x0400, um por segundo: a mesa está viva.
    KeepAlive,
    /// 0x0504: limite de temperatura (a mesa reduziu a potência).
    LimiteTemperatura,
    /// 0x0505: retorno de potência alto (antena desadaptada).
    RetornoAlto,
    /// Registro de outro tipo ou malformado: ignorado, mas prova que a mesa fala.
    Outro,
}

/// No quadro completo os dados começam no índice 5 (FF, LEN, OP, ST, ST).
const BASE: usize = 5;

fn byte_em(d: &[u8], i: usize) -> Option<u8> {
    d.get(i.checked_sub(BASE)?).copied()
}

fn u16_em(d: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_be_bytes([byte_em(d, i)?, byte_em(d, i + 1)?]))
}

/// Interpreta uma resposta de opcode 0x22 (registro da leitura contínua).
/// Índices da spec contados a partir do FF = 0: RSSI em 12, bits de dado
/// embutido em 24..25 (M = ceil(bits/8) bytes), tamanho do EPC em bits em
/// 27+M..28+M (inclui PC e CRC do EPC), PC em 29+M..30+M, EPC a partir de 31+M.
pub fn interpretar_leitura(r: &Resposta) -> Leitura {
    if r.opcode != OP_REGISTRO_LEITURA {
        return Leitura::Outro;
    }
    if r.dados.is_empty() {
        return match r.status {
            0x0400 => Leitura::KeepAlive,
            0x0504 => Leitura::LimiteTemperatura,
            0x0505 => Leitura::RetornoAlto,
            _ => Leitura::Outro,
        };
    }
    // Registros curtos (0x08 desconhecido, 0x0A temperatura) não são tag.
    match tag_do_registro(&r.dados) {
        Some(t) => Leitura::Tag(t),
        None => Leitura::Outro,
    }
}

fn tag_do_registro(d: &[u8]) -> Option<TagLida> {
    let rssi = byte_em(d, 12)? as i8;
    let bits_dado = usize::from(u16_em(d, 24)?);
    let m = bits_dado.div_ceil(8);
    let bits_epc = usize::from(u16_em(d, 27 + m)?);
    let bytes_epc_total = bits_epc / 8; // PC (2) + EPC + CRC (2)
    if bytes_epc_total < 5 {
        return None;
    }
    let n = bytes_epc_total - 4;
    let ini = 31 + m;
    // PC + EPC + CRC do EPC precisam caber inteiros no registro.
    if 29 + m + bytes_epc_total > BASE + d.len() {
        return None;
    }
    let bytes = d.get(ini - BASE..ini - BASE + n)?;
    let mut epc = String::with_capacity(n * 2);
    for b in bytes {
        epc.push_str(&format!("{b:02X}"));
    }
    Some(TagLida { epc, rssi })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// O exemplo comentado em `parseResponse` do SparkFun, sem os 2 bytes de CRC
    /// (que o teste confere contra o CRC do comentário, 56 1D).
    const EXEMPLO_SF: [u8; 47] = [
        0xFF, 0x28, 0x22, 0x00, 0x00, 0x10, 0x00, 0x1B, 0x01, 0xFF, 0x01, 0x01, 0xC4, 0x11, 0x0E,
        0x16, 0x40, 0x00, 0x00, 0x01, 0x27, 0x00, 0x00, 0x05, 0x00, 0x00, 0x0F, 0x00, 0x80, 0x30,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x15, 0x45, 0xE9, 0x4A,
        0x56, 0x1D,
    ];

    /// Registro de tag de 96 bits (EPC de 12 bytes) com `extra` bytes de dado
    /// embutido, montado como a mesa monta.
    fn registro_tag(epc: &[u8], rssi: u8, embutido: &[u8]) -> Vec<u8> {
        let mut d = vec![0x10, 0x00, 0x1B, 0x01, 0xFF, 0x01, 0x01]; // [5..11] RFU
        d.push(rssi); // [12]
        d.push(0x11); // [13] antena
        d.extend_from_slice(&[0x0E, 0x16, 0x40]); // [14..16] frequência
        d.extend_from_slice(&[0, 0, 1, 0x27]); // [17..20] timestamp
        d.extend_from_slice(&[0, 0]); // [21..22] fase
        d.push(0x05); // [23] protocolo
        d.extend_from_slice(&((embutido.len() * 8) as u16).to_be_bytes()); // [24..25]
        d.extend_from_slice(embutido);
        d.push(0x0F); // [26+M] RFU
        let bits = ((epc.len() + 4) * 8) as u16;
        d.extend_from_slice(&bits.to_be_bytes()); // [27+M..28+M]
        d.extend_from_slice(&[0x30, 0x00]); // PC
        d.extend_from_slice(epc);
        d.extend_from_slice(&[0xE9, 0x4A]); // CRC do EPC
        montar_resposta(OP_REGISTRO_LEITURA, 0, &d)
    }

    #[test]
    fn crc_do_comando_de_versao() {
        assert_eq!(crc(&[0x00, 0x03]), 0x1D0C);
        assert_eq!(cmd_versao(), vec![0xFF, 0x00, 0x03, 0x1D, 0x0C]);
    }

    #[test]
    fn crc_confere_com_o_exemplo_do_sparkfun() {
        let n = EXEMPLO_SF.len();
        assert_eq!(crc(&EXEMPLO_SF[1..n - 2]), 0x561D);
    }

    #[test]
    fn comandos_simples_tem_o_formato_da_mercury_api() {
        assert_eq!(cmd_boot(), vec![0xFF, 0x00, 0x04, 0x1D, 0x0B]);
        for q in [
            cmd_ler_regiao(),
            cmd_regioes_disponiveis(),
            cmd_definir_regiao(1),
            cmd_protocolo_gen2(),
            cmd_antena_1(),
            cmd_ler_potencia(),
            cmd_iniciar_leitura(),
            cmd_parar_leitura(),
        ] {
            let n = q.len();
            assert_eq!(q[0], 0xFF);
            assert_eq!(usize::from(q[1]) + 5, n);
            assert_eq!(crc(&q[1..n - 2]).to_be_bytes(), [q[n - 2], q[n - 1]]);
        }
        assert_eq!(cmd_ler_regiao()[2], 0x67);
        assert_eq!(cmd_regioes_disponiveis()[2], 0x71);
        assert_eq!(&cmd_definir_regiao(13)[..4], &[0xFF, 0x01, 0x97, 13]);
        assert_eq!(&cmd_protocolo_gen2()[..5], &[0xFF, 0x02, 0x93, 0x00, 0x05]);
        assert_eq!(&cmd_antena_1()[..5], &[0xFF, 0x02, 0x91, 0x01, 0x01]);
        assert_eq!(&cmd_ler_potencia()[..4], &[0xFF, 0x01, 0x62, 0x00]);
        assert_eq!(&cmd_antena_1_curto()[..4], &[0xFF, 0x01, 0x91, 0x01]);
    }

    #[test]
    fn filtro_de_leitura_e_sessao_s0() {
        // 9A: chave 1, parâmetro 0x0C, valor 0 (SparkFun disableReadFilter).
        assert_eq!(&cmd_desligar_filtro_leitura()[..6], &[0xFF, 0x03, 0x9A, 0x01, 0x0C, 0x00]);
        // 9B: protocolo Gen2 (05), chave sessão (00), S0 (00).
        assert_eq!(&cmd_sessao_gen2_s0()[..6], &[0xFF, 0x03, 0x9B, 0x05, 0x00, 0x00]);
        for q in [cmd_desligar_filtro_leitura(), cmd_sessao_gen2_s0(), cmd_antena_1_curto()] {
            let n = q.len();
            assert_eq!(crc(&q[1..n - 2]).to_be_bytes(), [q[n - 2], q[n - 1]]);
        }
    }

    #[test]
    fn iniciar_e_parar_leitura_sao_os_blobs_conhecidos() {
        assert_eq!(
            cmd_iniciar_leitura(),
            vec![
                0xFF, 0x10, 0x2F, 0x00, 0x00, 0x01, 0x22, 0x00, 0x00, 0x05, 0x07, 0x22, 0x10, 0x00,
                0x1B, 0x03, 0xE8, 0x01, 0xFF, 0xDD, 0x2B
            ]
        );
        assert_eq!(
            cmd_parar_leitura(),
            vec![0xFF, 0x03, 0x2F, 0x00, 0x00, 0x02, 0x5E, 0x86]
        );
    }

    #[test]
    fn potencia_em_centesimos_de_dbm_big_endian() {
        // 15 dBm = 1500 = 0x05DC; 27 dBm = 2700 = 0x0A8C.
        assert_eq!(
            &cmd_definir_potencia(15)[..5],
            &[0xFF, 0x02, 0x92, 0x05, 0xDC]
        );
        assert_eq!(
            &cmd_definir_potencia(27)[..5],
            &[0xFF, 0x02, 0x92, 0x0A, 0x8C]
        );
        assert_eq!(&cmd_definir_potencia_centi(1005)[3..5], &[0x03, 0xED]);
    }

    #[test]
    fn hop_table_brasileira() {
        let t = hop_table_brasil();
        assert_eq!(t.len(), 25);
        assert_eq!(t[0], 915_250);
        assert_eq!(*t.last().unwrap(), 927_250);
        assert!(t.windows(2).all(|w| w[1] - w[0] == 500));
        let q = cmd_hop_table(&t).unwrap();
        assert_eq!(q[1], 100);
        assert_eq!(q[2], 0x95);
        // 915250 = 0x000DF732
        assert_eq!(&q[3..7], &[0x00, 0x0D, 0xF7, 0x32]);
        assert_eq!(cmd_hop_table(&[]), None);
        assert_eq!(cmd_hop_table(&[1; 63]), None);
        assert!(cmd_hop_table(&[1; 62]).is_some());
    }

    #[test]
    fn extrator_le_a_resposta_da_versao_em_pedacos() {
        let bruto = montar_resposta(
            OP_VERSAO,
            0,
            &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        );
        let mut ex = Extrator::novo();
        let mut todos = Vec::new();
        for pedaco in bruto.chunks(3) {
            todos.extend(ex.alimentar(pedaco));
        }
        assert_eq!(todos.len(), 1);
        assert_eq!(todos[0].opcode, OP_VERSAO);
        assert!(todos[0].ok());
        assert_eq!(todos[0].dados.len(), 15);
    }

    #[test]
    fn extrator_ignora_texto_ascii_do_console() {
        let mut bruto = b"readmode\r\nhid\r\n> ".to_vec();
        bruto.extend_from_slice(&montar_resposta(OP_VERSAO, 0, &[9]));
        bruto.extend_from_slice(b"\r>");
        let q = Extrator::novo().alimentar(&bruto);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].dados, vec![9]);
    }

    #[test]
    fn crc_errado_resincroniza_no_proximo_ff() {
        let mut ruim = montar_resposta(OP_GET_REGIAO, 0, &[1]);
        let n = ruim.len();
        ruim[n - 1] ^= 0xFF;
        ruim.extend_from_slice(&montar_resposta(OP_VERSAO, 0, &[7]));
        let q = Extrator::novo().alimentar(&ruim);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].opcode, OP_VERSAO);
    }

    #[test]
    fn ff_falso_no_lixo_nao_derruba_nada() {
        let mut bruto = vec![0xFF, 0x02, 0xFF, 0x00];
        bruto.extend_from_slice(&[0x00, 0x13, 0xFF]);
        bruto.extend_from_slice(&montar_resposta(OP_VERSAO, 0, &[5, 5]));
        // O último FF falso tem LEN 0xFF (> 64): sem o salto pro quadro bom ele
        // prenderia a leitura.
        let q = Extrator::novo().alimentar(&bruto);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].dados, vec![5, 5]);
    }

    #[test]
    fn quadro_curto_incompleto_espera_o_resto_sem_pular() {
        // LEN <= 64 e pouco pendente: é um quadro em chegada, não lixo. Um FF
        // dentro dos dados NÃO pode fazer o decodificador pular o quadro.
        let inteiro = montar_resposta(OP_VERSAO, 0, &[0xFF, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        let mut ex = Extrator::novo();
        assert!(ex.alimentar(&inteiro[..8]).is_empty());
        let q = ex.alimentar(&inteiro[8..]);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].dados[0], 0xFF);
    }

    #[test]
    fn extrator_nao_entra_em_panico_com_lixo_aleatorio() {
        let mut ex = Extrator::novo();
        let mut x: u32 = 12345;
        for _ in 0..2000 {
            let mut chunk = Vec::new();
            for _ in 0..40 {
                x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                chunk.push((x >> 24) as u8);
            }
            let _ = ex.alimentar(&chunk);
        }
        // Depois do lixo ainda lê um quadro bom (empurra o que estiver pendente).
        let mut ok = vec![];
        for _ in 0..8 {
            ok.extend(ex.alimentar(&[0u8; 64]));
        }
        ok.extend(ex.alimentar(&montar_resposta(OP_VERSAO, 0, &[1])));
        assert!(ok
            .iter()
            .any(|r| r.opcode == OP_VERSAO && r.dados == vec![1]));
    }

    #[test]
    fn exemplo_do_sparkfun_vira_tag() {
        let q = Extrator::novo().alimentar(&EXEMPLO_SF);
        assert_eq!(q.len(), 1);
        match interpretar_leitura(&q[0]) {
            Leitura::Tag(t) => {
                assert_eq!(t.epc, "000000000000000000001545");
                assert_eq!(t.rssi, -60);
            }
            outro => panic!("esperava tag, veio {outro:?}"),
        }
    }

    #[test]
    fn epc_de_96_bits_real() {
        let epc = [
            0x30, 0x35, 0xE2, 0x2D, 0x28, 0x48, 0x67, 0x80, 0x00, 0x00, 0x7C, 0x50,
        ];
        let q = Extrator::novo().alimentar(&registro_tag(&epc, 0xC4, &[]));
        assert_eq!(q.len(), 1);
        assert_eq!(
            interpretar_leitura(&q[0]),
            Leitura::Tag(TagLida {
                epc: "3035E22D2848678000007C50".into(),
                rssi: -60
            })
        );
    }

    #[test]
    fn dado_embutido_desloca_o_epc() {
        let epc = [0xAB; 12];
        // 16 bits de dado embutido => M = 2 bytes, e o EPC começa em 31 + M.
        let q = Extrator::novo().alimentar(&registro_tag(&epc, 0xB0, &[0xDE, 0xAD]));
        match interpretar_leitura(&q[0]) {
            Leitura::Tag(t) => {
                assert_eq!(t.epc, "ABABABABABABABABABABABAB");
                assert_eq!(t.rssi, -80);
            }
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn keep_alive_e_avisos() {
        let r = |st| {
            Extrator::novo().alimentar(&montar_resposta(OP_REGISTRO_LEITURA, st, &[]))[0].clone()
        };
        assert_eq!(interpretar_leitura(&r(0x0400)), Leitura::KeepAlive);
        assert_eq!(interpretar_leitura(&r(0x0504)), Leitura::LimiteTemperatura);
        assert_eq!(interpretar_leitura(&r(0x0505)), Leitura::RetornoAlto);
        assert_eq!(interpretar_leitura(&r(0x0999)), Leitura::Outro);
    }

    #[test]
    fn registros_curtos_ou_incoerentes_sao_descartados_sem_panico() {
        // Registro de temperatura (LEN 0x0A) e um de 8 bytes.
        for tam in [8usize, 10, 3, 20, 25] {
            let r = Resposta {
                opcode: OP_REGISTRO_LEITURA,
                status: 0,
                dados: vec![0u8; tam],
            };
            assert_eq!(interpretar_leitura(&r), Leitura::Outro, "tam {tam}");
        }
        // Declara EPC maior do que o registro carrega.
        let mut bruto = registro_tag(&[0x11; 12], 0xC0, &[]);
        // bits do EPC: índice 27 do quadro (+ BASE de dados já contado no FF=0).
        bruto[27] = 0x03;
        bruto[28] = 0xFF;
        let n = bruto.len();
        let c = crc(&bruto[1..n - 2]).to_be_bytes();
        bruto[n - 2..].copy_from_slice(&c);
        let q = Extrator::novo().alimentar(&bruto);
        assert_eq!(interpretar_leitura(&q[0]), Leitura::Outro);
        // Dado embutido absurdo (65535 bits) não indexa fora.
        let mut ruim = registro_tag(&[0x11; 12], 0xC0, &[]);
        ruim[24] = 0xFF;
        ruim[25] = 0xFF;
        let n = ruim.len();
        let c = crc(&ruim[1..n - 2]).to_be_bytes();
        ruim[n - 2..].copy_from_slice(&c);
        let q = Extrator::novo().alimentar(&ruim);
        assert_eq!(interpretar_leitura(&q[0]), Leitura::Outro);
        // Outro opcode.
        let r = Resposta {
            opcode: OP_VERSAO,
            status: 0,
            dados: vec![1; 40],
        };
        assert_eq!(interpretar_leitura(&r), Leitura::Outro);
    }

    #[test]
    fn respostas_de_configuracao() {
        assert_eq!(regiao_da_resposta(&[13]), Some(13));
        assert_eq!(regiao_da_resposta(&[]), None);
        assert_eq!(regioes_da_resposta(&[1, 13, 14]), vec![1, 13, 14]);
        // eco da opção 0 + 1500 centésimos
        assert_eq!(potencia_da_resposta(&[0x00, 0x05, 0xDC]), Some(15));
        assert_eq!(potencia_da_resposta(&[0x00, 0x0A, 0x8C]), Some(27));
        assert_eq!(potencia_da_resposta(&[0x00, 0x05]), None);
        assert_eq!(potencia_da_resposta(&[0x00, 0xFF, 0xFF]), None);
    }

    #[test]
    fn escolha_de_regiao() {
        assert_eq!(escolher_regiao(&[14, 13, 1]), Some(1));
        assert_eq!(escolher_regiao(&[14, 13]), Some(13));
        assert_eq!(escolher_regiao(&[14]), Some(14));
        assert_eq!(escolher_regiao(&[5, 6]), Some(5));
        assert_eq!(escolher_regiao(&[]), None);
        assert_eq!(escolher_regiao(&[0]), None);
        assert!(regiao_pede_hop_brasil(1) && regiao_pede_hop_brasil(13));
        assert!(!regiao_pede_hop_brasil(14) && !regiao_pede_hop_brasil(5));
    }

    #[test]
    fn boot_ja_no_app_nao_e_erro_de_formato() {
        let q =
            Extrator::novo().alimentar(&montar_resposta(OP_BOOT_FIRMWARE, STATUS_JA_NO_APP, &[]));
        assert_eq!(q[0].status, STATUS_JA_NO_APP);
        assert!(!q[0].ok());
    }

    #[test]
    fn hop_table_le_o_que_grava_e_conhece_a_faixa_do_brasil() {
        let t = hop_table_brasil();
        let q = cmd_hop_table(&t).unwrap();
        // quadro = cabeçalho(1) + len(1) + opcode(1) + dados + crc(2)
        let dados = &q[3..q.len() - 2];
        assert_eq!(hop_table_da_resposta(dados), t);
        assert!(t.iter().all(|f| frequencia_legal_no_brasil(*f)));
        assert!(frequencia_legal_no_brasil(902_750));
        assert!(frequencia_legal_no_brasil(917_400));
        assert!(!frequencia_legal_no_brasil(910_000));
        assert!(!frequencia_legal_no_brasil(928_250));
        assert_eq!(hop_table_da_resposta(&[0, 0x0E, 0x00, 0x18, 9]), vec![917_528]);
    }
}
