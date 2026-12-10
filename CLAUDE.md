# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

**Berzerk Client** — the factory-floor desktop app for RFID labeling and shipping. GitHub remote is `Berzerk-Tech/berzerk-client`; this local checkout is named `berzerk-rfid` (same project, different dir name — don't be thrown by the mismatch). Tauri 2 + React 19 + TypeScript + Vite + Bun, packaged as a signed Windows installer (NSIS) for factory-floor PCs, with a Linux AppImage build also produced.

Four modules cover the industrial flow: **Etiquetagem** (RFID identity onto confirmed production batches), **Separação** (batch order picking against an RFID table), **Expedição** (final RFID scan, J&T shipping label + DANFE, marks the order shipped), **Devolução** (returned pieces read on the RFID table into an open Nexus *lote*; closing it unlinks them from their orders and, if the Nexus switch is on, restocks Shopify). Login is Google Workspace (`@berzerk.com.br`) via Cognito Hosted UI, orchestrated by the **Nexus** backend.

Ignore `minhacontaberzerk/` (a stray sibling-repo checkout, not part of this project), `node_modules/`, and `dist/`.

## Key Commands

```sh
bun install                          # deps
bun run dev                          # vite only, http://localhost:1420 (no Tauri shell)
bun run tauri dev                    # full app w/ Rust shell — first run ~5-10min (compiles Rust), then <10s
bun run build                        # tsc && vite build — this IS the typecheck gate, no separate typecheck script
bun run test                         # vitest run — jsdom, no Tauri; test/**/*.spec.{ts,tsx}
bun run tauri build                  # full bundle for the host platform
bun run tauri build --bundles appimage   # Linux AppImage only, output in src-tauri/target/release/bundle/appimage/
```

No lint script / no ESLint config in this repo — `tsc` via `bun run build` is the only static gate.

**Release:** bump the version in **three** places (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`), `bun install` to refresh `bun.lock`, then commit, `git tag vX.Y.Z`, `git push --follow-tags`. `.github/workflows/release.yml` builds+signs on tag push (Windows nsis+updater, Ubuntu 22.04 appimage+updater) and publishes the GitHub release with `latest.json`. `release.ps1` exists as a Windows helper but has a stale hardcoded commit message left over from an old version bump — don't trust its commit message, just the git plumbing.

**Supabase migrations** (`migrations/*.sql`): plain numbered SQL files, **not** an automated pipeline — apply manually via the Supabase SQL editor or CLI against the "Industrial" project. Note: as of 0.8.0 this app itself no longer talks to Supabase at runtime (see Architecture) — these are legacy/manually-applied schema for tables other services still touch.

## Architecture

```
src/                     React app
  components/            UI (HomeMenu, Login, Separacao, Expedicao, BatchBrowser, ...)
  lib/                    cognito.ts (login), auth.ts (loopback), api.ts, realtime.ts (WS),
                          deep-link.ts, updater.ts, printer.ts, imagens.ts (CDN thumbnailing), rfid.ts
  services/               data access — calls into the Nexus API (orders, batches, expedicao, print jobs)
src-tauri/src/
  lib.rs                 entry point — registers plugins + all invoke_handler commands
  itag_client.rs         talks to the local iTAG Monitor HTTP service (127.0.0.1:9093) — continuous RFID read
  leitor_nativo.rs       native driver for the bench reader (Cykeo CKD1L, USB HID 03EB:2421 or serial) — no iTAG Monitor needed
  gx_protocolo.rs        the reader's wire protocol (frames, CRC, commands), pure bytes, fully unit-tested
  leitor_nativo/hexapad.rs  second driver of the same thread/state: Acura HexaPad-10 (serial, ThingMagic protocol), host `nativo:hexapad[:COM5]`
  tm_protocolo.rs        ThingMagic wire protocol (frames, CRC, commands, tag record parser), pure bytes, fully unit-tested
  impressora_rfid.rs     TEST-ONLY direct RFID print to the Printronix T820 (ZPL that reproduces the iTAG job byte for byte; tcp/fila/arquivo destinations)
  itag_iprint.rs          talks to the iTAG REST API (itag2.itagalert.com.br) — burns RFID into printed labels
  printing.rs             silent printing via bundled SumatraPDF.exe (no Windows dialog)
  oauth_loopback.rs        local HTTP server for the Cognito PKCE callback
  usb_devices.rs / rfid_usb.rs   serial port enumeration / sniffing
migrations/               manual SQL, see Key Commands
NEXUS_EXPEDICAO.md        contract doc for the Nexus Expedição endpoints — read before touching src/services/expedicao.ts
NEXUS_DEVOLUCOES.md       contract doc for the Nexus Devoluções (lotes) endpoints — read before touching src/services/devolucoes.ts
```

**Data flow / Nexus:** since 0.8.0 the app has **no Supabase runtime dependency at all** — Etiquetagem and Rastreio migrated off it (`docs/plano-corte-supabase.md` in the nexus repo). Everything goes through the Nexus API (`VITE_SEPARACAO_API_URL`, must end in `/api`) with the Cognito **`id_token`** as Bearer (not the access token — it's the one carrying `email`), plus a `X-Berzerk-Client-Version` header on every call (`src/lib/api.ts`) that lets the server force-block outdated clients with `426 app_desatualizado`. A WebSocket (`VITE_SEPARACAO_WS_URL`) pushes `queue.changed` and `print-jobs.changed`; slow polling is the fallback.

**Tauri IPC boundary** (`src-tauri/src/lib.rs` `invoke_handler`): `oauth_loopback::start_oauth_listener`; `itag_client::{itag_ping, itag_send_command, itag_poll_tags, itag_reinventory}`; `leitor_nativo::{leitor_nativo_status, leitor_nativo_definir_potencia}`; `impressora_rfid::{impressora_rfid_montar_zpl, impressora_rfid_enviar}` (Settings test card and the opt-in direct print in Etiquetagem, see below); `itag_iprint::{itag_iprint_ping, itag_iprint_gerar_rfid, itag_iprint_query_inventory, itag_iprint_movimentar, itag_epc_details}`; `usb_devices::list_serial_ports`; `rfid_usb::serial_sniff`; `dispositivo::{dispositivo_gerar_chave,dispositivo_assinar,dispositivo_tem_chave,dispositivo_apagar,sessao_rosto_guardar,sessao_rosto_ler,sessao_rosto_apagar}`; `printing::{print_pdf_silent, print_image_silent, list_windows_printers, print_engine_status}`. The front end never talks to hardware directly — always through `invoke(...)`.

**Native bench reader (opt-in per station, 0.10.10):** when the station's reader host (`itagHost` in `src/lib/devices.ts`) is `nativo` (USB) or `nativo:COM5` (serial), the four `itag_*` read commands are routed to `leitor_nativo.rs` instead of the iTAG Monitor HTTP service; any other host goes to the Monitor as before and releases the device. One thread owns the device; commands only set the desired state. Only one program can drive the reader at a time (close iTAG Monitor / the C# connector on that PC). The protocol was reimplemented from the vendor's .NET library; it was NOT validated on a bench at merge time. EPC→product resolution on read no longer calls the iTAG cloud from the app (cache → Nexus `epc-lookup` → provisional → SGTIN); the Nexus does that lookup server-side. Etiquetagem uses the iTAG cloud unless direct print is on.

**HexaPad-10 bench reader (opt-in, validated on the bench on 2026-12-10 with a single piece; dense pile not tested yet):** host `nativo:hexapad` (auto-detect) or `nativo:hexapad:COM5`. Auto-detect only touches USB serial ports whose manufacturer/product/serial mention acura, hexapad or thingmagic (or a VID:PID in `VID_PID_CONHECIDOS`, currently `03EB:2000` from the bench; the VID is Atmel's, shared with the Cykeo 03EB:2421 which stays excluded, so the PID may collide with other Atmel CDC devices and the version probe is what confirms); it never writes to unknown ports, so with no candidate the user must give the port. An explicit port gets the full probe (binary version command, then the ASCII console). Same thread, public state and commands as the Cykeo (`Mesa` trait with two drivers). If the table is in standalone it is switched with `readmode transparent` (falling back to `transparent readmode`, the manual contradicts itself). **The Client does NOT give the keyboard mode back**: the table stays in transparent (it no longer types) and `StatusLeitor.aviso` says so; going back is manual (CapsLock 5 times with the port free, or `$off` in a serial terminal). Setup: boot, region (NA/NA2 always get the Brazilian hop table 915.25 to 927.25 MHz, other regions already set are respected), Gen2, antenna (`01 01`, else `01`), read filter OFF (opcode 0x9A) and Gen2 session S0 (0x9B), both only logged if refused. The front-end "limpar" on the HexaPad restarts the continuous read (stop, clear, start) so pieces still on the table come back. Power 5 to 15 dBm only (above needs extra power supply and drops the USB); a higher request saturates at 15. `StatusLeitor.modelo` carries "HexaPad <porta>".

**Direct RFID print test (Settings, "Impressora RFID direta (teste)"):** the webview sends only the label FIELDS (`impressora_rfid_enviar(destino, etiqueta)`); Rust builds the ZPL (`montar_zpl`, golden test against the real iTAG job in `src-tauri/src/impressora_rfid/job-itag-referencia.zpl`) and sends it by `tcp:<host>` (port 9100 only, name or IPv4) or `fila:<Windows printer>` (RAW spooler, Windows only; the iTAG uses `Printronix Auto ID T820 - PGL`). `arquivo:<path>` exists only in debug builds. The ZPL textarea in the card is a read-only preview. EPC of test comes from `encodeSgtin96` with serial >= 2^37. Etiquetagem goes through the iTAG unless the per-PC direct print is on (next section).

**Direct RFID print in Etiquetagem (opt-in per PC):** `DeviceConfig.etiquetagemDireta { ativo, destino }` (`src/lib/devices.ts`, Settings card "Impressora RFID direta", default off). With it on and a destination set, `BatchBrowser` (lote and avulso) creates the job with `emissor: 'nexus'`, calls `POST /etiquetagem/print-jobs/:id/epcs/alocar` and `src/lib/etiquetagemDireta.ts` sends one label at a time (`impressora_rfid_enviar`, in series, NO send retry: a failed send stops the job, the last label may or may not have come out), confirming EPCs with `.../epcs/impressos` every 25 labels and at the end (3 tries; if it cannot register, printing stops). The `alocar` answer is validated before anything prints (EPC/EAN format, exact Nexus-layout EPC matching the EAN, no duplicates, count = job total). Incomplete (error, "Interromper" button) = `markFailed("X de N impressas ... Faltaram: P 12, M 30.")` and the lote stays in the queue (finish with manual print; there is no automatic resume); EPCs the server refused definitively (404/409/422) are never a success (own error, logged); complete = `markDone` + the usual `markBatchRfidPrinted`. Direct jobs never call `POST /etiquetagem/epcs` nor "movimentar". 409 `emissao_nexus_desligada` does NOT fall back to the iTAG (would duplicate labels). Nexus EPC layout: SGTIN-96 with `serial = 2^37 | (digito13 << 33) | seq` (`serialNexus`); `decodeSgtin96Detalhado` returns the exact EAN-13 (`exato: true`) in that range, otherwise the recalculated check digit as before. With the flag off nothing changes on the iTAG path.
**Rule: every label that left (or may have left) the printer must get its EPC registered in the Nexus.** The server never deletes an allocated EPC and accepts `impressos` with the job in any status; the durable list is what guarantees the registration. Each EPC is written to `berzerk_etiquetagem_direta_pendentes_v1` (localStorage, `src/lib/etiquetagemDiretaPendentes.ts`) BEFORE it is sent to the printer (re-read and checked; if it did not persist the job stops before sending) and removed only when `epcs/impressos` confirms; `registrarPendentes()` (screen open, every 30 s, before any new direct job and before cancelling a job with local pendency; cancelling the running direct job is refused, interrupt first) flushes in blocks of 500, definitive 404/409/422 discards the pendency with a log, network/5xx keeps it.
If the flush fails the job is NOT closed (no `markFailed`/cancel): the pending outcome is stored with the pendency and applied only after the EPCs are registered, and new direct jobs are blocked meanwhile.

**RFID hardware, two separate paths:** (1) the bench RFID reader is driven through the local **iTAG Monitor** Windows service (plain HTTP on `127.0.0.1:9093`, no TLS needed since it's native-side) — start/stop/poll continuous reads; (2) burning a fresh RFID tag during Etiquetagem goes through the **iTAG iPrint REST API** (`itag2.itagalert.com.br`, Basic auth configured per-station in Settings). See "Fluxo padrão de integração V1.2.pdf" at repo root for the vendor spec both are built against.

**Printing:** all labels (J&T shipping label, DANFE, Picking Geral sheet) print silently via the bundled `SumatraPDF.exe` (`src-tauri/resources/`) — `window.print()` would pop a Windows dialog the bench can't answer. `-print-settings "1,fit"` matters operationally: the packing machine drops one bag per page printed.

**Updater/signing:** `tauri-plugin-updater`, endpoint is the GitHub releases `latest.json`, public key embedded in `tauri.conf.json` (`plugins.updater.pubkey`). Private signing key lives outside the repo (`~/.berzerk-rfid-keys/tauri-updater.key`, Leonardo's machine) + GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY`. Since 0.9.2 updates are **forced**: the real gate is the Nexus-side minimum version (`426 app_desatualizado`, configured in Nexus → Configurações), the GitHub update check is only an early warning and never blocks on its own network failure.

**Auth:** Cognito Authorization Code + PKCE against the Nexus's Hosted UI (Google IdP, `@berzerk.com.br`), via a local loopback HTTP server on `127.0.0.1:54321` (Chrome blocks custom-scheme redirects without a user gesture, hence the loopback instead of a `berzerk://` redirect). Bearer for API+WS is the Cognito **id_token**.

**Login por rosto (Fase 2, 0.10.x; contrato = `docs/auth-rosto.md` e `packages/contracts/src/auth-rosto.ts` do Nexus, que vence em qualquer divergência):** só existe em bancada **registrada**. Sem registro o app é exatamente o de antes (Google); o `Login` só ganha o link discreto "Registrar esta bancada" (e o card Bancada em Configurações). Registrada, "Entrar com o rosto" vira a ação principal e o Google fica como alternativa (decisão em `lib/telaInicial.ts`); 409 `auth_rosto_desligado` volta a oferecer só o Google até reiniciar o app (`lib/rostoDesligado.ts`: cada prova de vida custa dinheiro, então nunca há reabertura automática — toda tentativa é um clique).
- **Chave do aparelho:** par ECDSA P-256 gerado e guardado no **cofre do SO** pelo Rust (`src-tauri/src/dispositivo.rs`: crates `keyring` 4 + `p256` 0.14; Windows Credential Manager, Secret Service no Linux, com fallback em arquivo 0600 só fora do Windows). A privada nunca chega ao webview: o front chama `dispositivo_assinar(mensagem)` (assinatura DER base64, SHA-256). Registro: `lib/registrarBancada.ts` (`POST /dispositivos/registrar`; falha apaga a chave gerada); id/tipo/nome (não secretos) ficam em `localStorage`. O token `bzr_…` e a sessão moram no mesmo cofre (`sessao_rosto_*`), não no `localStorage`.
- **Assinatura:** `lib/api.ts` (`apiRequest`, único cliente HTTP) acrescenta `x-berzerk-dispositivo`, `-ts` e `-assinatura` com sessão por rosto e nas rotas assinadas sem sessão (`/auth/rosto/{liveness,identificar,usuarios,liberar,liberar-sso}`). Mensagem = `"<METODO>\n<pathname+search da URL final, com /api>\n<ts>\n<sha256 hex do corpo JSON enviado | vazio>"` (`lib/assinatura.ts`; o corpo é serializado UMA vez). Com sessão Google nada muda. O relógio do servidor vem do header `date` (`lib/relogio.ts`; só chega se o CORS expuser) e 401 `dispositivo_nao_autorizado`/`relogio` repete UMA vez. O Bearer sai de um ponto só (`lib/bearer.ts`, rosto antes de Google); `lib/operador.ts` dá `sub`/e-mail do operador pras telas (nunca leia `getSessaoSync()` direto: com rosto o dono do claim é o `actorId` do `/separacao/me`). WebSocket: `?token=bzr_…&dispositivo&ts&assinatura` com mensagem `WS\n$connect\n<ts>\n`, assinada a cada (re)conexão.
- **Sessão (`lib/sessaoRosto.ts`):** `nenhuma | ativa | bloqueada`. Ausência (`IdleSessionGuard`) **bloqueia**, não desloga nem devolve o lote: o `App` marca a árvore `inert` (continua montada) e mostra `BloqueioOverlay` por cima; teclado é engolido por um listener de captura registrado no import do módulo; `RfidContext` descarta leituras e limpa o buffer; `apiRequest` rejeita local (sem rede) tudo que não seja `desbloquear`, `sair` e `POST /separacao/lote/devolver`; o WS fecha e só volta ao desbloquear. Mesmo rosto desbloqueia e tudo segue; **outra pessoa** roda `executarHooksDeSaida()` (devolve o lote da anterior, ainda com o token antigo) e depois troca a sessão — a árvore remonta pela `key` = token. Heartbeat `POST /auth/rosto/atividade` no máx. 1/min e só com atividade local. Sair = `POST /auth/rosto/sair` + cofre (sem `/logout` do Cognito).
- **Prova de vida:** `components/rosto/ProvaDeVida.tsx` + `LivenessDetector.tsx` (chunk lazy; `@aws-amplify/ui-react-liveness` 3.7.0, credenciais STS vindas de `POST /auth/rosto/liveness`, sem Amplify Auth). Visual (0.10.11): tema Berzerk no `ThemeProvider` (tokens apontam pras variáveis do `index.css`), `disableStartScreen` (sem a tela inicial da AWS) e `desafio?: 'luz' | 'movimento'` na resposta de `/auth/rosto/liveness` (ausente = `luz`): com `luz` (liberar, API antiga) o `ProvaDeVida` mostra antes da câmera o aviso de luzes piscando (Continuar/Cancelar), com `movimento` (login, desbloqueio) vai direto à câmera. O CSS do Amplify entra como texto e **escopado** (`amplifyCss.ts`: tira `html`/`body`/`*`/`input…` globais; `amplify-css.spec.ts` confere no CSS real). Contingência: `LiberarComSupervisor` (rosto ou Google do supervisor, `liberar`/`liberar-sso`); admin: `BancadaCard` → `elevar` (id token Google avulso e recente, `obterIdTokenAvulso` em `cognito.ts`, sem tocar a sessão guardada).

**Deep link:** `berzerk://` scheme (`tauri-plugin-deep-link` + `tauri-plugin-single-instance`), used by the Nexus web UI to hand off an already-authenticated session to the desktop app.

## Conventions

- UI text and code comments are predominantly **pt-BR**; match existing style in new code.
- Version bump is **always** three files in lockstep (see Key Commands) — a mismatch silently breaks the updater/signing pipeline.
- Never hand-edit `src-tauri/gen/` or `src-tauri/target/` (generated/build output, gitignored).
- New migrations go in `migrations/` as `YYYYMMDD_description.sql`, applied manually — there is no migration runner in this repo.
- Don't reintroduce a Supabase runtime dependency without checking `docs/plano-corte-supabase.md` in the nexus repo first — it was deliberately removed in 0.8.0.

## Gotchas

- First run on a factory PC always trips Windows SmartScreen ("O Windows protegeu seu PC") — expected, there's no code-signing certificate yet, only the Tauri updater's own Ed25519 signature.
- `src-tauri/resources/SumatraPDF.exe` must be present and committed or the installer ships with **no printing at all**; `release.ps1` force-adds it for exactly this reason.
- Don't load full-resolution Shopify CDN images — this caused a WebView2 out-of-memory crash on the bench in production (0.9.7). Use `src/lib/imagens.ts`'s CDN-thumbnail helper for any new `<img>`.
- `.env` needs `VITE_COGNITO_DOMAIN`/`VITE_COGNITO_CLIENT_ID`/`VITE_COGNITO_REGION` and `VITE_SEPARACAO_API_URL` (`VITE_SEPARACAO_WS_URL` optional, falls back to polling). `VITE_SUPABASE_*` in an old `.env` is dead — nothing reads it — but the release workflow still passes those secrets through; don't read that as evidence Supabase is still live.
- `bun run tauri dev` on Linux runs the webview from `http://localhost:1420`, which the prod API Gateway CORS allowlist rejects (only `tauri.localhost`, by audit decision in `berzerk-infra`). `.env.development` + the `server.proxy` in `vite.config.ts` route `/api` and `/ws` through Vite (same-origin) — don't point `VITE_SEPARACAO_*` at the API directly in dev. Change the targets via `DEV_PROXY_*_TARGET`; env changes need a `tauri dev` restart.
- Deep-link window focus is unreliable on wlroots/Hyprland (Wayland refuses foreground-steal) — works fine on Windows, the actual target platform.
- AppImage deep-link registration is path-based; moving/renaming the AppImage after first run breaks it until it's re-run from the new path.
- Raising "Versão mínima do Berzerk Client" in Nexus before the matching release is actually published locks out every station at once — always deploy API → release client → then raise the minimum.
- CI Windows and Linux runners both build (`release.yml` matrix); don't assume Linux is unbuilt without checking that workflow first.

## Related repos

- **nexus** (ex-`berzerk-industrial`, NestJS monolith, `Berzerk-Tech/nexus`) — the backend for all three modules. `NEXUS_EXPEDICAO.md` at this repo's root is the contract doc for the Expedição endpoints; read it before touching `src/services/expedicao.ts`.
- **minhacontaberzerk** (posvenda webapp, Supabase/Lovable) — the legacy app being migrated off; its business rules (e.g. Expedição conferência guards) are still the reference until fully ported. The copy nested in this working directory is stray and out of scope.
- **berzerk-infra** — Terraform for the Cognito user pool / Hosted UI this app authenticates against. No IaC lives in this repo.

## Cross-project Berzerk conventions

- No IaC in app repos — Terraform lives in `berzerk-infra`.
- No static AWS credentials.
- Auth is Google Workspace federation; this app's specific mechanism is Cognito Hosted UI + PKCE via Nexus (not a direct Supabase Auth call — Supabase itself was removed from this app in 0.8.0).
- Tickets are `BER-<n>`.
