// O Nexus responde 409 `auth_rosto_desligado` quando a trava do login por rosto está desligada. Cada prova de
// vida custa dinheiro, então, uma vez visto isso, o app não abre outra nesta execução: a tela volta a oferecer
// só o Google (o estado vale até o app reiniciar). O mesmo vale quando o cofre do SO falha na abertura
// (`motivo: "cofre"`): o registro da bancada fica intacto no disco, só o rosto fica desligado em memória.

export type MotivoRostoDesligado = "servidor" | "cofre";

let desligado: MotivoRostoDesligado | null = null;
const ouvintes = new Set<(d: boolean) => void>();

export function rostoDesligado(): boolean {
  return desligado !== null;
}

export function motivoRostoDesligado(): MotivoRostoDesligado | null {
  return desligado;
}

export function marcarRostoDesligado(motivo: MotivoRostoDesligado = "servidor"): void {
  if (desligado) return;
  desligado = motivo;
  for (const fn of ouvintes) fn(true);
}

export function onRostoDesligadoChange(fn: (d: boolean) => void): () => void {
  ouvintes.add(fn);
  return () => {
    ouvintes.delete(fn);
  };
}

/** Só pra testes. */
export function __religarRosto(): void {
  desligado = null;
  for (const fn of ouvintes) fn(false);
}
