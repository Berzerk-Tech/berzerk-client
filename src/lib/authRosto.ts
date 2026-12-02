// Cliente das rotas `/auth/rosto/*` do Nexus (login por rosto, `docs/auth-rosto.md` lá) e o fluxo de
// encerrar sessão. Os shapes são os de `packages/contracts/src/auth-rosto.ts`; se divergirem, o Nexus vence.

import { ApiError, apiRequest, codigoDoErro, motivoDoErro } from "./api";
import { sair as sairDoGoogle } from "./cognito";
import type { TipoDispositivo } from "./chaveDispositivo";
import { executarHooksDeSaida, touchActivity } from "./idleSession";
import {
  desbloquearSessaoRosto,
  getSessaoRostoSync,
  iniciarSessaoRosto,
  limparSessaoRosto,
  type DadosSessaoRosto,
} from "./sessaoRosto";

export type FinalidadeLiveness = "identificar" | "desbloquear" | "liberar";

/** Desafio da sessão de liveness: `luz` pisca cores na tela; `movimento` não (login e desbloqueio). */
export type DesafioLiveness = "luz" | "movimento";

export type LivenessResponse = {
  sessionId: string;
  regiao: string;
  credenciais: { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiraEm: string };
  /** Opcional no contrato do Nexus: ausente (API antiga) = `luz`. */
  desafio?: DesafioLiveness;
};

/** Sessão já normalizada: `desafio` sempre presente. */
export type LivenessSessao = LivenessResponse & { desafio: DesafioLiveness };

/** Parse tolerante: só `movimento` dispensa o aviso de luzes; ausente ou desconhecido vale como `luz`. */
export function desafioDaSessao(valor: unknown): DesafioLiveness {
  return valor === "movimento" ? "movimento" : "luz";
}

export type SessaoRostoResponse = {
  token: string;
  expiraEm: string;
  usuario: { id: string; nome: string };
  inatividadeMinutos: number | null;
  tipoDispositivo: TipoDispositivo;
};

export type DesbloquearResponse =
  | { mesmoUsuario: true; expiraEm: string }
  | ({ mesmoUsuario: false } & SessaoRostoResponse);

export type LiberarResponse = SessaoRostoResponse & { liberadaPor: { id: string; nome: string } };

export type UsuarioParaLiberar = { id: string; nome: string };

/** Limites do contrato (`liberarRequestSchema`). */
export const MOTIVO_LIBERACAO_MIN = 3;
export const MOTIVO_LIBERACAO_MAX = 300;
/** Mínimo de letras da busca de quem liberar. */
export const BUSCA_USUARIO_MIN = 3;

export function dadosDaSessao(r: SessaoRostoResponse): DadosSessaoRosto {
  return {
    token: r.token,
    expiraEm: r.expiraEm,
    usuario: { id: r.usuario.id, nome: r.usuario.nome },
    inatividadeMinutos: r.inatividadeMinutos,
    tipoDispositivo: r.tipoDispositivo,
  };
}

// ── Rotas ────────────────────────────────────────────────────────────────────

export async function abrirLiveness(finalidade: FinalidadeLiveness): Promise<LivenessSessao> {
  const r = await apiRequest<LivenessResponse>("/auth/rosto/liveness", { method: "POST", body: { finalidade } });
  return { ...r, desafio: desafioDaSessao(r.desafio) };
}

export function identificar(livenessSessionId: string): Promise<SessaoRostoResponse> {
  return apiRequest<SessaoRostoResponse>("/auth/rosto/identificar", {
    method: "POST",
    body: { livenessSessionId },
  });
}

export function desbloquear(livenessSessionId: string): Promise<DesbloquearResponse> {
  return apiRequest<DesbloquearResponse>("/auth/rosto/desbloquear", {
    method: "POST",
    body: { livenessSessionId },
  });
}

/** Heartbeat (204). */
export function enviarAtividade(): Promise<void> {
  return apiRequest<void>("/auth/rosto/atividade", { method: "POST" });
}

export function buscarUsuariosParaLiberar(busca: string, signal?: AbortSignal): Promise<{ itens: UsuarioParaLiberar[] }> {
  return apiRequest<{ itens: UsuarioParaLiberar[] }>("/auth/rosto/usuarios", { query: { busca }, signal });
}

export function liberarComRosto(input: {
  livenessSessionId: string;
  usuarioId: string;
  motivo: string;
}): Promise<LiberarResponse> {
  return apiRequest<LiberarResponse>("/auth/rosto/liberar", { method: "POST", body: input });
}

/** Liberação pelo Google do supervisor: o id token dele vai de Bearer (assinado pelo dispositivo). */
export function liberarComGoogle(input: {
  usuarioId: string;
  motivo: string;
  idTokenDoSupervisor: string;
}): Promise<LiberarResponse> {
  return apiRequest<LiberarResponse>("/auth/rosto/liberar-sso", {
    method: "POST",
    body: { usuarioId: input.usuarioId, motivo: input.motivo },
    bearer: input.idTokenDoSupervisor,
  });
}

export function elevar(idToken: string): Promise<{ elevadaAte: string }> {
  return apiRequest<{ elevadaAte: string }>("/auth/rosto/elevar", { method: "POST", body: { idToken } });
}

// ── Fluxos ───────────────────────────────────────────────────────────────────

/** Rosto reconhecido: a sessão por rosto passa a ser a identidade do app. */
export function aceitarSessao(r: SessaoRostoResponse): void {
  iniciarSessaoRosto(dadosDaSessao(r));
  touchActivity();
}

/**
 * Desbloqueio pelo rosto.
 * - Mesmo usuário: a sessão volta a ativa e NADA mais muda (mesa, lote e telas continuam).
 * - Outra pessoa: ANTES de trocar o token, os hooks de saída rodam (o lote da pessoa anterior volta pra fila,
 *   ainda com o token dela — `POST /separacao/lote/devolver` aceita sessão bloqueada) e só então a sessão nova
 *   assume. Devolve `trocouDeUsuario` pra o app remontar a árvore do zero.
 */
export async function concluirDesbloqueio(livenessSessionId: string): Promise<{ trocouDeUsuario: boolean }> {
  const r = await desbloquear(livenessSessionId);
  if (r.mesmoUsuario) {
    desbloquearSessaoRosto(r.expiraEm);
    touchActivity();
    return { trocouDeUsuario: false };
  }
  await executarHooksDeSaida();
  // A sessão da pessoa anterior acaba aqui, com o token ANTIGO (melhor esforço): sem isso ela ficaria viva,
  // só bloqueada, no servidor até expirar.
  await sairNoServidor();
  iniciarSessaoRosto(dadosDaSessao(r));
  touchActivity();
  return { trocouDeUsuario: true };
}

/** Teto do `POST /auth/rosto/sair`: sair não pode ficar preso numa API lenta. */
const SAIR_TETO_MS = 3000;

/** `POST /auth/rosto/sair` com a sessão atual, em melhor esforço e com teto (aceita sessão bloqueada). */
async function sairNoServidor(): Promise<void> {
  if (!getSessaoRostoSync()) return;
  try {
    await Promise.race([
      apiRequest<void>("/auth/rosto/sair", { method: "POST" }),
      new Promise((r) => setTimeout(r, SAIR_TETO_MS)),
    ]);
  } catch {
    /* melhor esforço: a sessão local sai de qualquer jeito */
  }
}

/** Sair da sessão por rosto: `POST /auth/rosto/sair` (melhor esforço) e limpa o cofre. Sem `/logout` do Cognito. */
export async function encerrarSessaoRosto(): Promise<void> {
  await sairNoServidor();
  limparSessaoRosto();
}

/** Encerra a sessão que existir: por rosto (sem Hosted UI) ou Google (Cognito + Hosted UI). */
export async function encerrarSessaoAtual(opcoes: { encerrarNoNavegador?: boolean } = {}): Promise<void> {
  if (getSessaoRostoSync()) {
    await encerrarSessaoRosto();
    return;
  }
  await sairDoGoogle(opcoes);
}

// ── Mensagens ────────────────────────────────────────────────────────────────

const MSG: Record<string, string> = {
  auth_rosto_desligado: "Login por rosto ainda não está ligado.",
  liveness_invalida: "A prova de vida expirou ou já foi usada. Tente de novo.",
  liveness_em_andamento: "A verificação ainda não terminou. Tente de novo.",
  prova_de_vida_reprovada: "A prova de vida não passou. Fique de frente, com boa luz, e tente de novo.",
  liveness_indisponivel: "A prova de vida está indisponível no momento. Entre com o Google ou chame um supervisor.",
  liveness_muitas_tentativas: "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.",
  usuarios_muitas_tentativas: "Muitas buscas seguidas. Espere alguns minutos e tente de novo.",
  facial_muitas_tentativas: "Muitas tentativas sem reconhecer o rosto. Espere alguns minutos ou chame um supervisor.",
  pareamento_muitas_tentativas: "Muitos códigos errados seguidos. Espere alguns minutos e tente de novo.",
  rosto_nao_reconhecido: "Rosto não reconhecido. Tente de novo, de frente e com boa luz, ou chame um supervisor.",
  operador_inativo: "Seu cadastro está inativo. Procure o administrador.",
  pareamento_invalido: "Código inválido, expirado ou já usado. Peça um novo ao administrador.",
  sessao_rosto_invalida: "Sua sessão por rosto terminou. Entre de novo.",
  sessao_rosto_bloqueada: "Sessão bloqueada por ausência.",
  sessao_rosto_fora_do_escopo: "Esta sessão não tem acesso a essa função.",
  missing_permission: "Esta conta não tem permissão para isso.",
  permission_required: "Esta conta não tem permissão para isso.",
};

const MOTIVOS_LIBERACAO: Record<string, string> = {
  sem_permissao: "Você não tem permissão para liberar outras pessoas.",
  a_si_mesmo: "Você não pode liberar a si mesmo.",
  alvo_invalido: "Essa pessoa não pode ser liberada (inativa ou sem cadastro).",
  rosto_nao_reconhecido: "Seu rosto não foi reconhecido. Tente de novo ou use o login Google.",
  ator_invalido: "Este login não pode liberar outras pessoas.",
  escalada: "Essa pessoa tem mais acesso do que você pode liberar. Chame um supervisor com acesso maior.",
};

const MOTIVOS_ELEVACAO: Record<string, string> = {
  token_invalido: "O login Google não foi aceito. Tente de novo.",
  outro_usuario: "Entre com a MESMA conta Google da sua sessão.",
  token_antigo: "O login Google não foi recente o bastante. Tente de novo e confirme o login.",
  sem_permissao: "Você não tem permissão de administrador.",
  sessao_liberada: "Uma sessão liberada por supervisor não pode ser elevada.",
};

const MOTIVOS_DISPOSITIVO: Record<string, string> = {
  relogio: "O relógio deste computador está errado. Ajuste a data e a hora.",
  revogado: "Esta bancada foi desvinculada. Peça um novo código ao administrador.",
  desconhecido: "Esta bancada foi desvinculada. Peça um novo código ao administrador.",
  assinatura: "O servidor não aceitou a assinatura desta bancada. Chame o suporte.",
  corpo: "O servidor não aceitou a assinatura desta bancada. Chame o suporte.",
  ausente: "O servidor não aceitou a assinatura desta bancada. Chame o suporte.",
  outro_dispositivo: "O servidor não aceitou a assinatura desta bancada. Chame o suporte.",
};

/** Mensagem pt-BR de um erro do login por rosto (códigos e `motivo` do Nexus, rede, câmera). */
export function mensagemDeErroRosto(err: unknown): string {
  if (err instanceof ApiError) {
    const codigo = codigoDoErro(err.body);
    const motivo = motivoDoErro(err.body);
    if (codigo === "liberacao_nao_permitida") return (motivo && MOTIVOS_LIBERACAO[motivo]) || "Liberação não permitida.";
    if (codigo === "elevacao_nao_permitida") return (motivo && MOTIVOS_ELEVACAO[motivo]) || "Elevação não permitida.";
    if (codigo === "dispositivo_nao_autorizado")
      return (motivo && MOTIVOS_DISPOSITIVO[motivo]) || "Esta bancada não foi autorizada pelo servidor.";
    if (codigo && MSG[codigo]) return MSG[codigo]!;
    if (err.status === 503) return MSG.liveness_indisponivel!;
    if (err.status === 429) return "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.";
    if (err.status === 404 && err.message === "HTTP 404") return "Recurso não encontrado no servidor.";
    return err.message || "Não foi possível concluir. Tente de novo.";
  }
  if (err instanceof TypeError) return "Sem conexão com o servidor. Confira a rede e tente de novo.";
  if (err instanceof Error && err.message) return err.message;
  return "Não foi possível concluir. Tente de novo.";
}

/** Resumo curto de um erro do componente de liveness (`LivenessErrorState`) e de câmera. */
export function mensagemDeErroLiveness(estado: string): string {
  switch (estado) {
    case "CAMERA_ACCESS_ERROR":
      return "Não foi possível usar a câmera. Libere o acesso à câmera para o app (Configurações do Windows > Privacidade > Câmera) e tente de novo.";
    case "DEFAULT_CAMERA_NOT_FOUND_ERROR":
      return "Nenhuma câmera encontrada. Confira se a webcam está conectada e não está em uso por outro programa.";
    case "CAMERA_FRAMERATE_ERROR":
      return "A câmera não atende ao mínimo (320x240, 15 quadros por segundo).";
    case "MULTIPLE_FACES_ERROR":
      return "Mais de um rosto na imagem. Faça a verificação sozinho(a).";
    case "CONNECTION_TIMEOUT":
    case "TIMEOUT":
    case "FRESHNESS_TIMEOUT":
      return "A verificação demorou demais. Tente de novo.";
    case "FACE_DISTANCE_ERROR":
      return "Não se aproxime da câmera enquanto conecta. Tente de novo.";
    case "SERVER_ERROR":
    case "RUNTIME_ERROR":
      return "A verificação falhou. Confira a conexão com a internet e tente de novo.";
    default:
      return "A verificação falhou. Tente de novo.";
  }
}
