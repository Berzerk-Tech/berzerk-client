mod dispositivo;
mod gpu_prefs;
mod gx_protocolo;
mod itag_client;
mod impressora_rfid;
mod itag_iprint;
mod leitor_nativo;
mod oauth_loopback;
mod printing;
mod rfid_usb;
mod tm_protocolo;
mod usb_devices;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg_attr(not(windows), allow(unused_variables))]
    let identifier = context.config().identifier.clone();

    // `--disable-gpu` precisa chegar no WebView2 ANTES dele subir — por isso
    // é lido aqui, direto do arquivo (gpu_prefs::read), sem depender do
    // AppHandle/plugins. WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS é a env var que
    // o WebView2 anexa aos argumentos do Chromium interno; mexer em
    // `additional_browser_args` no tauri.conf.json substituiria os defaults
    // do Tauri em vez de só adicionar essa flag.
    #[cfg(windows)]
    if gpu_prefs::read(&identifier) {
        let mut args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !args.is_empty() {
            args.push(' ');
        }
        args.push_str("--disable-gpu");
        // SAFETY: ainda estamos single-thread, antes de qualquer plugin ou
        // thread do Tauri subir — nenhum outro código pode estar lendo/
        // escrevendo env vars concorrentemente neste ponto.
        // (`set_var` só é `unsafe` a partir da edition 2024; o `allow` evita o
        // aviso `unused_unsafe` na 2021 sem perder a anotação quando migrar.)
        #[allow(unused_unsafe)]
        unsafe {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
        }
    }

    tauri::Builder::default()
        // Single-instance PRIMEIRO na cadeia (doc oficial do Tauri): se já tem uma
        // instância rodando, essa aqui precisa desistir o quanto antes, sem gastar
        // tempo inicializando os outros plugins. Com a feature `deep-link`, o
        // callback abaixo já repassa a URL da segunda instância pro plugin
        // deep-link (que reemite `deep-link://new-url` pro front ouvir via
        // `onOpenUrl`) — só falta focar a janela, que o plugin não faz sozinho.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // Registro em runtime cobre dois casos que o instalador não cobre
            // sozinho: AppImage não integrado ao desktop (Linux) e `tauri dev`
            // (Windows) — em produção Windows o instalador NSIS já registra o
            // protocolo, então chamar de novo aqui é redundante mas inofensivo.
            #[cfg(any(target_os = "linux", windows))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(err) = app.deep_link().register_all() {
                    eprintln!("[deep-link] falha ao registrar esquema: {err}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            oauth_loopback::start_oauth_listener,
            itag_client::itag_ping,
            itag_client::itag_send_command,
            itag_client::itag_poll_tags,
            itag_client::itag_reinventory,
            leitor_nativo::leitor_nativo_status,
            leitor_nativo::leitor_nativo_definir_potencia,
            impressora_rfid::impressora_rfid_montar_zpl,
            impressora_rfid::impressora_rfid_enviar,
            itag_iprint::itag_iprint_ping,
            itag_iprint::itag_iprint_gerar_rfid,
            itag_iprint::itag_iprint_query_inventory,
            itag_iprint::itag_iprint_movimentar,
            itag_iprint::itag_epc_details,
            usb_devices::list_serial_ports,
            rfid_usb::serial_sniff,
            printing::print_pdf_silent,
            printing::print_image_silent,
            printing::save_pdf_to_downloads,
            printing::list_windows_printers,
            printing::print_engine_status,
            gpu_prefs::gpu_get_disabled,
            gpu_prefs::gpu_set_disabled,
            dispositivo::dispositivo_gerar_chave,
            dispositivo::dispositivo_assinar,
            dispositivo::dispositivo_tem_chave,
            dispositivo::dispositivo_apagar,
            dispositivo::sessao_rosto_guardar,
            dispositivo::sessao_rosto_ler,
            dispositivo::sessao_rosto_apagar,
        ])
        .run(context)
        .expect("error while running tauri application");
}

/// Traz a janela principal pra frente — chamado quando uma segunda instância
/// é aberta (com ou sem deep link junto) via `berzerk://open` ou `berzerk://auth`.
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
