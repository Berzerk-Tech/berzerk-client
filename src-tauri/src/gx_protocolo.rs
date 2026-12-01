// Protocolo de fio da mesa RFID Cykeo CKD1L (família "GX" do fabricante),
// reimplementado a partir da biblioteca .NET do fabricante (GReaderApi.DLL)
// pra o Client falar com a mesa sem programa intermediário.
//
// Quadro (tudo big-endian):
//
//   5A | tipo(1) | versão(1)=01 | flags(1) | mid(1) | [end. RS485] | tam(2) | dados | CRC16(2)
//
//   tipo   0 = leitor (0x0F = hub de antenas, que não usamos)
//   flags  bits 0–3 = categoria (2 = banda base, 1 = aplicação)
//          bit 4    = 1 quando é notificação espontânea da mesa (EPC lido…)
//          bit 5    = 1 quando o quadro leva endereço RS485 (não usamos)
//   CRC    CRC-16/XMODEM (polinômio 0x1021, início 0) sobre tudo DEPOIS do 5A
//
// A resposta de um comando volta com o MESMO tipo/flags/mid do pedido; as
// notificações chegam com o bit 4 ligado.
//
// Este arquivo é só bytes (sem USB nem serial), pra poder ser testado inteiro.

pub const CABECA: u8 = 0x5A;
const VERSAO: u8 = 0x01;
/// Maior campo de dados que a mesa manda (`Message.BUFFER_SIZE` da biblioteca).
const TAM_MAX_DADOS: usize = 1056;
/// 5A + tipo + versão + flags + mid + tamanho(2).
const TAM_CABECALHO: usize = 7;

pub const CAT_BASE: u8 = 0x02;

pub const MID_CAPACIDADES: u8 = 0x00;
pub const MID_DEFINIR_POTENCIA: u8 = 0x01;
pub const MID_LER_POTENCIA: u8 = 0x02;
pub const MID_INVENTARIO_EPC: u8 = 0x10;
pub const MID_PARAR: u8 = 0xFF;

/// Notificações (bit 4 ligado) da categoria base.
pub const NOTIF_EPC: u8 = 0x00;
pub const NOTIF_FIM_INVENTARIO: u8 = 0x01;

const FLAG_NOTIFICACAO: u8 = 0x10;
const FLAG_RS485: u8 = 0x20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quadro {
    pub tipo: u8,
    pub flags: u8,
    pub mid: u8,
    pub dados: Vec<u8>,
}

impl Quadro {
    pub fn categoria(&self) -> u8 {
        self.flags & 0x0F
    }
    pub fn notificacao(&self) -> bool {
        self.flags & FLAG_NOTIFICACAO != 0
    }
    /// É a resposta do comando (categoria, mid)?
    pub fn responde(&self, categoria: u8, mid: u8) -> bool {
        self.tipo == 0 && !self.notificacao() && self.categoria() == categoria && self.mid == mid
    }
}

pub fn crc16(dados: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in dados {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
        }
    }
    crc
}

pub fn montar(categoria: u8, mid: u8, dados: &[u8]) -> Vec<u8> {
    let mut q = Vec::with_capacity(TAM_CABECALHO + dados.len() + 2);
    q.push(CABECA);
    q.push(0x00);
    q.push(VERSAO);
    q.push(categoria & 0x0F);
    q.push(mid);
    q.extend_from_slice(&(dados.len() as u16).to_be_bytes());
    q.extend_from_slice(dados);
    let crc = crc16(&q[1..]);
    q.extend_from_slice(&crc.to_be_bytes());
    q
}

pub fn cmd_parar() -> Vec<u8> {
    montar(CAT_BASE, MID_PARAR, &[])
}

/// Inventário contínuo de EPC na antena 1 (a mesa só tem uma). Mesmos
/// parâmetros que o conector e o iTAG Monitor mandam: máscara de antenas
/// (4 bytes) + modo (1 = contínuo). Sem filtro, sem TID.
pub fn cmd_inventario_continuo() -> Vec<u8> {
    montar(
        CAT_BASE,
        MID_INVENTARIO_EPC,
        &[0x00, 0x00, 0x00, 0x01, 0x01],
    )
}

pub fn cmd_ler_potencia() -> Vec<u8> {
    montar(CAT_BASE, MID_LER_POTENCIA, &[])
}

pub fn cmd_capacidades() -> Vec<u8> {
    montar(CAT_BASE, MID_CAPACIDADES, &[])
}

/// Potência da antena 1 em dBm. Sem o par opcional (0xFF, 0) a mesa GUARDA o
/// valor: continua valendo depois de desligar, igual ao conector.
pub fn cmd_definir_potencia(dbm: u8) -> Vec<u8> {
    montar(CAT_BASE, MID_DEFINIR_POTENCIA, &[0x01, dbm])
}

/// Resposta de "ler potência": pares (antena, dBm). Devolve a da antena 1.
pub fn potencia_da_resposta(dados: &[u8]) -> Option<u8> {
    dados.chunks_exact(2).find(|p| p[0] == 1).map(|p| p[1])
}

/// Resposta de "capacidades": potência mínima e máxima.
pub fn faixa_de_potencia(dados: &[u8]) -> Option<(u8, u8)> {
    if dados.len() > 6 && dados[1] > 0 {
        Some((dados[0].max(1), dados[1]))
    } else {
        None
    }
}

/// EPC (hex maiúsculo) de uma notificação de etiqueta lida: tamanho(2) + EPC.
/// O resto (PC, antena, RSSI…) não interessa à mesa.
pub fn epc_da_notificacao(dados: &[u8]) -> Option<String> {
    if dados.len() < 2 {
        return None;
    }
    let n = u16::from_be_bytes([dados[0], dados[1]]) as usize;
    if n == 0 || dados.len() < 2 + n {
        return None;
    }
    let mut s = String::with_capacity(n * 2);
    for b in &dados[2..2 + n] {
        s.push_str(&format!("{:02X}", b));
    }
    Some(s)
}

/// Junta os bytes que chegam (em pedaços de qualquer tamanho, com lixo e os
/// zeros de preenchimento do relatório HID no meio) e devolve os quadros
/// inteiros e com CRC certo.
#[derive(Default)]
pub struct Extrator {
    buf: Vec<u8>,
}

impl Extrator {
    pub fn novo() -> Self {
        Self::default()
    }

    pub fn alimentar(&mut self, bytes: &[u8]) -> Vec<Quadro> {
        self.buf.extend_from_slice(bytes);
        let mut quadros = Vec::new();
        let mut i = 0usize;
        loop {
            // Pula direto até o próximo 5A.
            match self.buf[i..].iter().position(|&b| b == CABECA) {
                Some(p) => i += p,
                None => {
                    i = self.buf.len();
                    break;
                }
            }
            let resto = &self.buf[i..];
            if resto.len() < TAM_CABECALHO {
                break;
            }
            let tipo = resto[1];
            let flags = resto[3];
            // Mesmas checagens da biblioteca: tipo 0 ou 0x0F, versão 1. Quadro
            // com endereço RS485 não é nosso (o tamanho estaria deslocado).
            if (tipo != 0x00 && tipo != 0x0F) || resto[2] != VERSAO || flags & FLAG_RS485 != 0 {
                i += 1;
                continue;
            }
            let tam = u16::from_be_bytes([resto[5], resto[6]]) as usize;
            if tam > TAM_MAX_DADOS {
                i += 1;
                continue;
            }
            let total = TAM_CABECALHO + tam + 2;
            if resto.len() < total {
                break;
            }
            let crc = u16::from_be_bytes([resto[total - 2], resto[total - 1]]);
            if crc16(&resto[1..total - 2]) != crc {
                // 5A falso no meio do lixo: anda um byte só, pra não engolir
                // um quadro bom que comece logo depois.
                i += 1;
                continue;
            }
            quadros.push(Quadro {
                tipo,
                flags,
                mid: resto[4],
                dados: resto[TAM_CABECALHO..TAM_CABECALHO + tam].to_vec(),
            });
            i += total;
        }
        self.buf.drain(..i);
        quadros
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notif_epc(epc: &[u8]) -> Vec<u8> {
        let mut d = (epc.len() as u16).to_be_bytes().to_vec();
        d.extend_from_slice(epc);
        d.extend_from_slice(&[0x30, 0x00, 0x01, 0x01, 0x40]); // PC, antena, RSSI
        let mut q = montar(CAT_BASE, NOTIF_EPC, &d);
        q[3] |= FLAG_NOTIFICACAO;
        let n = q.len();
        let crc = crc16(&q[1..n - 2]);
        q[n - 2..].copy_from_slice(&crc.to_be_bytes());
        q
    }

    #[test]
    fn crc_e_o_xmodem() {
        // Vetor de conferência padrão do CRC-16/XMODEM.
        assert_eq!(crc16(b"123456789"), 0x31C3);
    }

    #[test]
    fn parar_tem_o_formato_da_biblioteca() {
        let q = cmd_parar();
        assert_eq!(&q[..7], &[0x5A, 0x00, 0x01, 0x02, 0xFF, 0x00, 0x00]);
        assert_eq!(q.len(), 9);
        assert_eq!(u16::from_be_bytes([q[7], q[8]]), crc16(&q[1..7]));
    }

    #[test]
    fn inventario_continuo_na_antena_1() {
        let q = cmd_inventario_continuo();
        assert_eq!(
            &q[..12],
            &[0x5A, 0x00, 0x01, 0x02, 0x10, 0x00, 0x05, 0x00, 0x00, 0x00, 0x01, 0x01]
        );
    }

    #[test]
    fn potencia_persistente_na_antena_1() {
        let q = cmd_definir_potencia(20);
        assert_eq!(
            &q[..9],
            &[0x5A, 0x00, 0x01, 0x02, 0x01, 0x00, 0x02, 0x01, 20]
        );
    }

    #[test]
    fn extrai_quadro_inteiro() {
        let mut e = Extrator::novo();
        let q = e.alimentar(&montar(CAT_BASE, MID_LER_POTENCIA, &[1, 25]));
        assert_eq!(q.len(), 1);
        assert!(q[0].responde(CAT_BASE, MID_LER_POTENCIA));
        assert_eq!(potencia_da_resposta(&q[0].dados), Some(25));
    }

    #[test]
    fn extrai_quadro_partido_e_com_preenchimento_do_hid() {
        let epc = [
            0x30, 0x34, 0x25, 0x7B, 0xF4, 0x00, 0xB7, 0x80, 0x00, 0x00, 0x00, 0x01,
        ];
        let bruto = notif_epc(&epc);
        let mut e = Extrator::novo();
        // Zeros antes (relatório HID), quadro em três pedaços, zeros depois.
        assert!(e.alimentar(&[0, 0, 0]).is_empty());
        assert!(e.alimentar(&bruto[..4]).is_empty());
        assert!(e.alimentar(&bruto[4..11]).is_empty());
        let mut fim = bruto[11..].to_vec();
        fim.extend_from_slice(&[0; 40]);
        let q = e.alimentar(&fim);
        assert_eq!(q.len(), 1);
        assert!(q[0].notificacao());
        assert_eq!(q[0].mid, NOTIF_EPC);
        assert_eq!(
            epc_da_notificacao(&q[0].dados).as_deref(),
            Some("3034257BF400B78000000001")
        );
    }

    #[test]
    fn varios_quadros_no_mesmo_pedaco() {
        let mut bruto = notif_epc(&[0xAA; 12]);
        bruto.extend_from_slice(&[0, 0]);
        bruto.extend_from_slice(&notif_epc(&[0xBB; 12]));
        bruto.extend_from_slice(&montar(CAT_BASE, MID_PARAR, &[0]));
        let q = Extrator::novo().alimentar(&bruto);
        assert_eq!(q.len(), 3);
        assert!(q[2].responde(CAT_BASE, MID_PARAR));
    }

    #[test]
    fn crc_errado_e_descartado_sem_perder_o_proximo() {
        let mut ruim = notif_epc(&[0xAA; 12]);
        let n = ruim.len();
        ruim[n - 1] ^= 0xFF;
        ruim.extend_from_slice(&notif_epc(&[0xBB; 12]));
        let q = Extrator::novo().alimentar(&ruim);
        assert_eq!(q.len(), 1);
        assert_eq!(
            epc_da_notificacao(&q[0].dados).as_deref(),
            Some("BBBBBBBBBBBBBBBBBBBBBBBB")
        );
    }

    #[test]
    fn lixo_com_5a_falso_nao_trava() {
        // 5A seguido de cabeçalho inválido (versão ≠ 1) e depois um quadro bom.
        let mut bruto = vec![0x5A, 0x77, 0x09, 0x5A, 0x5A];
        bruto.extend_from_slice(&montar(CAT_BASE, MID_PARAR, &[0]));
        let q = Extrator::novo().alimentar(&bruto);
        assert_eq!(q.len(), 1);
    }

    #[test]
    fn resposta_nao_se_confunde_com_notificacao() {
        // Notificação de EPC (mid 0) × resposta de capacidades (mid 0).
        let q = Extrator::novo().alimentar(&notif_epc(&[0xAA; 12]));
        assert!(!q[0].responde(CAT_BASE, MID_CAPACIDADES));
    }

    #[test]
    fn epc_curto_ou_vazio_e_ignorado() {
        assert_eq!(epc_da_notificacao(&[]), None);
        assert_eq!(epc_da_notificacao(&[0x00, 0x00]), None);
        assert_eq!(epc_da_notificacao(&[0x00, 0x0C, 0x01]), None);
    }

    #[test]
    fn faixa_de_potencia_das_capacidades() {
        assert_eq!(
            faixa_de_potencia(&[0, 33, 1, 0, 1, 3, 0, 1, 0]),
            Some((1, 33))
        );
        assert_eq!(faixa_de_potencia(&[0, 33]), None);
    }
}
