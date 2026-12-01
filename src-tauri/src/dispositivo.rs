//! Chave do aparelho e sessão do login por rosto (Fase 2, `docs/auth-rosto.md` do Nexus).
//!
//! A chave privada ECDSA P-256 do aparelho NUNCA chega ao webview: nasce aqui, mora no cofre do SO
//! (Windows Credential Manager; Secret Service no Linux) em PKCS#8 e só sai como assinatura. O front
//! pede `dispositivo_assinar(mensagem)` e manda o resultado nos headers `x-berzerk-dispositivo-*`.
//! O token `bzr_…` da sessão por rosto e os dados dela ficam no MESMO cofre (não no `localStorage`).
//!
//! Formatos que a API do Nexus exige (`modules/dispositivos`): chave pública SPKI DER em base64 e
//! assinatura ECDSA P-256 / SHA-256 em DER, também em base64.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use p256::elliptic_curve::Generate;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey};

const SERVICO: &str = "com.berzerk.printstation";
const CONTA_CHAVE: &str = "dispositivo-chave-p256";
const CONTA_SESSAO: &str = "sessao-rosto";
const LIMITE_SESSAO_BYTES: usize = 2400;

// ── Cofre ────────────────────────────────────────────────────────────────────

/// Onde os segredos moram. A implementação real é o cofre do SO; os testes usam memória.
trait Cofre {
    fn ler(&self, conta: &str) -> Result<Option<Vec<u8>>, String>;
    fn gravar(&self, conta: &str, valor: &[u8]) -> Result<(), String>;
    fn apagar(&self, conta: &str) -> Result<(), String>;
}

/// Cofre do SO (Windows Credential Manager; Secret Service no Linux).
///
/// Fora do Windows, o arquivo 0600 no diretório de dados do app só entra quando NÃO existe Secret Service
/// (o store não inicializa: sem sessão D-Bus, por exemplo). Cofre trancado, negado ou qualquer outro erro é
/// ERRO: a chave não vai pra arquivo "porque o cofre reclamou". No Windows, sem cofre é erro claro.
struct CofreDoSistema;

/// Sem Secret Service (o store do SO nem inicializou) — única situação em que o arquivo vale.
#[cfg(not(windows))]
fn sem_cofre_do_so() -> bool {
    keyring::Entry::store_status().is_err()
}

impl CofreDoSistema {
    fn entrada(conta: &str) -> keyring_core::Result<keyring_core::Entry> {
        // Inicializa o store padrão do SO (uma vez); falhou = sem cofre.
        if keyring::Entry::store_status().is_err() {
            return Err(keyring_core::Error::NoDefaultStore);
        }
        // Windows: a credencial é LOCAL da máquina. O padrão do store é `Enterprise`, que o Windows pode
        // sincronizar (roaming) com o perfil de domínio — uma chave de dispositivo não pode sair do PC.
        #[cfg(windows)]
        {
            let mods = std::collections::HashMap::from([("persistence", "Local")]);
            keyring_core::Entry::new_with_modifiers(SERVICO, conta, &mods)
        }
        #[cfg(not(windows))]
        {
            keyring_core::Entry::new(SERVICO, conta)
        }
    }
}

fn erro_cofre(e: &keyring_core::Error) -> String {
    format!("Não foi possível acessar o cofre de credenciais do sistema: {e}")
}

impl Cofre for CofreDoSistema {
    fn ler(&self, conta: &str) -> Result<Option<Vec<u8>>, String> {
        #[cfg(not(windows))]
        if sem_cofre_do_so() {
            return arquivo::ler(conta);
        }
        match Self::entrada(conta).and_then(|e| e.get_secret()) {
            Ok(v) => Ok(Some(v)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(erro_cofre(&e)),
        }
    }

    fn gravar(&self, conta: &str, valor: &[u8]) -> Result<(), String> {
        #[cfg(not(windows))]
        if sem_cofre_do_so() {
            return arquivo::gravar(conta, valor);
        }
        Self::entrada(conta)
            .and_then(|e| e.set_secret(valor))
            .map_err(|e| erro_cofre(&e))?;
        // Cópia antiga em arquivo (de uma execução sem cofre) some.
        #[cfg(not(windows))]
        let _ = arquivo::apagar(conta);
        Ok(())
    }

    fn apagar(&self, conta: &str) -> Result<(), String> {
        #[cfg(not(windows))]
        {
            arquivo::apagar(conta)?;
            if sem_cofre_do_so() {
                return Ok(());
            }
        }
        match Self::entrada(conta).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(erro_cofre(&e)),
        }
    }
}

/// Fallback de arquivo (só fora do Windows).
#[cfg(not(windows))]
mod arquivo {
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;

    fn pasta() -> Result<PathBuf, String> {
        let base = dirs::data_dir().ok_or("Sem diretório de dados do usuário para guardar a chave.")?;
        Ok(base.join(super::SERVICO).join("cofre"))
    }

    pub fn ler(conta: &str) -> Result<Option<Vec<u8>>, String> {
        ler_de(&pasta()?, conta)
    }

    pub fn gravar(conta: &str, valor: &[u8]) -> Result<(), String> {
        gravar_em(&pasta()?, conta, valor)
    }

    pub fn apagar(conta: &str) -> Result<(), String> {
        apagar_de(&pasta()?, conta)
    }

    pub(super) fn ler_de(dir: &std::path::Path, conta: &str) -> Result<Option<Vec<u8>>, String> {
        match fs::read(dir.join(conta)) {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Falha ao ler o arquivo do cofre: {e}")),
        }
    }

    pub(super) fn gravar_em(dir: &std::path::Path, conta: &str, valor: &[u8]) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| format!("Falha ao criar a pasta do cofre: {e}"))?;
        let destino = dir.join(conta);
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&destino).map_err(|e| format!("Falha ao gravar o arquivo do cofre: {e}"))?;
        // `mode` só vale na criação: garante 0600 também num arquivo que já existia.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
        }
        f.write_all(valor).map_err(|e| format!("Falha ao gravar o arquivo do cofre: {e}"))
    }

    pub(super) fn apagar_de(dir: &std::path::Path, conta: &str) -> Result<(), String> {
        match fs::remove_file(dir.join(conta)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Falha ao apagar o arquivo do cofre: {e}")),
        }
    }
}

// ── Núcleo (sem cofre, testável) ─────────────────────────────────────────────

/// Par novo: `(PKCS#8 DER da privada, SPKI DER da pública em base64)`.
fn gerar_par() -> Result<(Vec<u8>, String), String> {
    let chave = SigningKey::generate();
    let pkcs8 = chave
        .to_pkcs8_der()
        .map_err(|e| format!("Falha ao serializar a chave: {e}"))?;
    let spki = chave
        .verifying_key()
        .to_public_key_der()
        .map_err(|e| format!("Falha ao serializar a chave pública: {e}"))?;
    Ok((pkcs8.as_bytes().to_vec(), B64.encode(spki.as_bytes())))
}

/// Assina `mensagem` (UTF-8) com a chave PKCS#8: ECDSA P-256 / SHA-256, assinatura em DER, base64.
fn assinar_com(pkcs8: &[u8], mensagem: &str) -> Result<String, String> {
    let chave = SigningKey::from_pkcs8_der(pkcs8).map_err(|e| format!("Chave do aparelho ilegível: {e}"))?;
    let assinatura: Signature = chave.sign(mensagem.as_bytes());
    Ok(B64.encode(assinatura.to_der().as_bytes()))
}

// ── Operações sobre um cofre ─────────────────────────────────────────────────

fn gerar_chave_em(cofre: &dyn Cofre) -> Result<String, String> {
    let (pkcs8, publica) = gerar_par()?;
    cofre.gravar(CONTA_CHAVE, &pkcs8)?;
    Ok(publica)
}

fn assinar_em(cofre: &dyn Cofre, mensagem: &str) -> Result<String, String> {
    let pkcs8 = cofre
        .ler(CONTA_CHAVE)?
        .ok_or("Esta bancada não tem chave registrada.")?;
    assinar_com(&pkcs8, mensagem)
}

fn tem_chave_em(cofre: &dyn Cofre) -> Result<bool, String> {
    Ok(cofre.ler(CONTA_CHAVE)?.is_some())
}

// ── Assinatura: só mensagens no formato do Nexus ─────────────────────────────

/// `^(GET|POST|PUT|PATCH|DELETE|WS)\n(/[^\n]*|\$connect)\n\d{13}\n([0-9a-f]{64})?$`. O webview não é
/// confiável o bastante pra ganhar uma assinatura de texto livre: com a chave do aparelho, qualquer script
/// injetado assinaria o que quisesse. Só o formato de request da API passa.
fn mensagem_valida(m: &str) -> bool {
    let partes: Vec<&str> = m.split('\n').collect();
    if partes.len() != 4 {
        return false;
    }
    let metodo_ok = matches!(partes[0], "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "WS");
    let caminho_ok = partes[1] == "$connect" || partes[1].starts_with('/');
    let ts_ok = partes[2].len() == 13 && partes[2].bytes().all(|b| b.is_ascii_digit());
    let hash_ok = partes[3].is_empty()
        || (partes[3].len() == 64 && partes[3].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    metodo_ok && caminho_ok && ts_ok && hash_ok
}

// ── Comandos Tauri ───────────────────────────────────────────────────────────
// `async` + `spawn_blocking`: o cofre do SO é bloqueante (D-Bus, Credential Manager) e comando síncrono do
// Tauri roda na thread principal, que é a da janela.

async fn fora_da_thread_principal<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Falha ao acessar o cofre: {e}"))?
}

/// Gera um par novo, guarda a privada no cofre (substitui uma chave pendente) e devolve a pública
/// (SPKI DER em base64) pra registrar no Nexus.
#[tauri::command]
pub async fn dispositivo_gerar_chave() -> Result<String, String> {
    fora_da_thread_principal(|| gerar_chave_em(&CofreDoSistema)).await
}

/// Assina a mensagem com a chave do aparelho. Devolve a assinatura DER em base64. Recusa mensagem fora do
/// formato de request da API.
#[tauri::command]
pub async fn dispositivo_assinar(mensagem: String) -> Result<String, String> {
    if !mensagem_valida(&mensagem) {
        return Err("Mensagem fora do formato de assinatura de request.".to_string());
    }
    fora_da_thread_principal(move || assinar_em(&CofreDoSistema, &mensagem)).await
}

#[tauri::command]
pub async fn dispositivo_tem_chave() -> Result<bool, String> {
    fora_da_thread_principal(|| tem_chave_em(&CofreDoSistema)).await
}

/// Apaga a chave do aparelho (registro desfeito ou revogado).
#[tauri::command]
pub async fn dispositivo_apagar() -> Result<(), String> {
    fora_da_thread_principal(|| CofreDoSistema.apagar(CONTA_CHAVE)).await
}

/// Guarda os dados da sessão por rosto (JSON com o token `bzr_…`) no cofre.
#[tauri::command]
pub async fn sessao_rosto_guardar(json: String) -> Result<(), String> {
    // O Credential Manager do Windows aceita até 2560 bytes por credencial.
    if json.len() > LIMITE_SESSAO_BYTES {
        return Err("Sessão grande demais para o cofre de credenciais.".to_string());
    }
    fora_da_thread_principal(move || CofreDoSistema.gravar(CONTA_SESSAO, json.as_bytes())).await
}

/// Lê a sessão por rosto guardada (JSON), ou `None`.
#[tauri::command]
pub async fn sessao_rosto_ler() -> Result<Option<String>, String> {
    fora_da_thread_principal(|| match CofreDoSistema.ler(CONTA_SESSAO)? {
        Some(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "Sessão guardada ilegível.".to_string()),
        None => Ok(None),
    })
    .await
}

#[tauri::command]
pub async fn sessao_rosto_apagar() -> Result<(), String> {
    fora_da_thread_principal(|| CofreDoSistema.apagar(CONTA_SESSAO)).await
}

#[cfg(test)]
mod testes {
    use super::*;
    use p256::ecdsa::{signature::Verifier, VerifyingKey};
    use p256::pkcs8::DecodePublicKey;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Memoria(RefCell<HashMap<String, Vec<u8>>>);

    impl Cofre for Memoria {
        fn ler(&self, conta: &str) -> Result<Option<Vec<u8>>, String> {
            Ok(self.0.borrow().get(conta).cloned())
        }
        fn gravar(&self, conta: &str, valor: &[u8]) -> Result<(), String> {
            self.0.borrow_mut().insert(conta.to_string(), valor.to_vec());
            Ok(())
        }
        fn apagar(&self, conta: &str) -> Result<(), String> {
            self.0.borrow_mut().remove(conta);
            Ok(())
        }
    }

    fn verificar(publica_b64: &str, mensagem: &str, assinatura_b64: &str) -> bool {
        let spki = B64.decode(publica_b64).unwrap();
        let chave = VerifyingKey::from_public_key_der(&spki).unwrap();
        let der = B64.decode(assinatura_b64).unwrap();
        let assinatura = Signature::from_der(&der).unwrap();
        chave.verify(mensagem.as_bytes(), &assinatura).is_ok()
    }

    #[test]
    fn gerar_assinar_e_verificar_com_a_publica() {
        let cofre = Memoria::default();
        assert!(!tem_chave_em(&cofre).unwrap());
        let publica = gerar_chave_em(&cofre).unwrap();
        assert!(tem_chave_em(&cofre).unwrap());

        // SPKI DER de P-256 sem compressão: 91 bytes, começa com a SEQUENCE 0x30 0x59.
        let spki = B64.decode(&publica).unwrap();
        assert_eq!(spki.len(), 91);
        assert_eq!(&spki[..2], &[0x30, 0x59]);

        let msg = "POST\n/api/auth/rosto/identificar\n1796000000000\nabc";
        let assinatura = assinar_em(&cofre, msg).unwrap();
        // DER: SEQUENCE (0x30) de dois INTEGER, nunca os 64 bytes crus de r||s.
        let der = B64.decode(&assinatura).unwrap();
        assert_eq!(der[0], 0x30);
        assert!(der.len() >= 8 && der.len() <= 72);
        assert!(verificar(&publica, msg, &assinatura));
        assert!(!verificar(&publica, "outra mensagem", &assinatura));
    }

    #[test]
    fn gerar_de_novo_substitui_a_chave() {
        let cofre = Memoria::default();
        let a = gerar_chave_em(&cofre).unwrap();
        let b = gerar_chave_em(&cofre).unwrap();
        assert_ne!(a, b);
        let assinatura = assinar_em(&cofre, "x").unwrap();
        assert!(verificar(&b, "x", &assinatura));
        assert!(!verificar(&a, "x", &assinatura));
    }

    /// Fallback de arquivo (só fora do Windows): grava, lê, sobrescreve e apaga, com permissão 0600.
    #[cfg(not(windows))]
    #[test]
    fn arquivo_de_fallback_com_permissao_0600() {
        let dir = std::env::temp_dir().join(format!("berzerk-cofre-teste-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(arquivo::ler_de(&dir, "k").unwrap(), None);
        arquivo::gravar_em(&dir, "k", b"um").unwrap();
        arquivo::gravar_em(&dir, "k", b"dois").unwrap();
        assert_eq!(arquivo::ler_de(&dir, "k").unwrap().unwrap(), b"dois");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let modo = std::fs::metadata(dir.join("k")).unwrap().permissions().mode() & 0o777;
            assert_eq!(modo, 0o600);
        }
        arquivo::apagar_de(&dir, "k").unwrap();
        arquivo::apagar_de(&dir, "k").unwrap(); // idempotente
        assert_eq!(arquivo::ler_de(&dir, "k").unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn so_assina_mensagem_no_formato_da_api() {
        let h = "a".repeat(64);
        assert!(mensagem_valida(&format!("POST\n/api/auth/rosto/identificar?x=1\n1796000000000\n{h}")));
        assert!(mensagem_valida("GET\n/api/separacao/me\n1796000000000\n"));
        assert!(mensagem_valida("WS\n$connect\n1796000000000\n"));
        // Texto livre, método estranho, caminho sem barra, ts curto, hash maiúsculo/curto, campo a mais.
        assert!(!mensagem_valida("qualquer coisa"));
        assert!(!mensagem_valida("TRACE\n/x\n1796000000000\n"));
        assert!(!mensagem_valida("GET\nx\n1796000000000\n"));
        assert!(!mensagem_valida("GET\n/x\n179600000000\n"));
        assert!(!mensagem_valida("GET\n/x\n17960000000000\n"));
        assert!(!mensagem_valida(&format!("GET\n/x\n1796000000000\n{}", "A".repeat(64))));
        assert!(!mensagem_valida("GET\n/x\n1796000000000\nabc"));
        assert!(!mensagem_valida(&format!("GET\n/x\n1796000000000\n{h}\nextra")));
        assert!(!mensagem_valida("WS\n$outro\n1796000000000\n"));
        assert!(!mensagem_valida(""));
    }

    #[test]
    fn sem_chave_o_erro_e_claro() {
        let cofre = Memoria::default();
        let e = assinar_em(&cofre, "x").unwrap_err();
        assert!(e.contains("não tem chave"));
    }

    #[test]
    fn apagar_remove_a_chave() {
        let cofre = Memoria::default();
        gerar_chave_em(&cofre).unwrap();
        cofre.apagar(CONTA_CHAVE).unwrap();
        assert!(!tem_chave_em(&cofre).unwrap());
    }

    /// Imprime um vetor (chave pública, mensagem, assinatura) pra conferir com o `crypto` do Node que a
    /// API do Nexus usa: `cargo test vetor_cruzado -- --nocapture`.
    #[test]
    fn vetor_cruzado_com_o_servidor() {
        let cofre = Memoria::default();
        let publica = gerar_chave_em(&cofre).unwrap();
        let mensagem = "POST\n/api/auth/rosto/identificar?x=1\n1796000000000\n3b1f0c9d5e";
        let assinatura = assinar_em(&cofre, mensagem).unwrap();
        println!(
            "VETOR {}",
            serde_json::json!({ "chavePublica": publica, "mensagem": mensagem, "assinatura": assinatura })
        );
        assert!(verificar(&publica, mensagem, &assinatura));
    }
}
