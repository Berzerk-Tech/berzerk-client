# Nexus — Panorama da Separação ("onde estão os pedidos")

Prompt pro agente do repo `nexus` (`Berzerk-Tech/nexus`, NestJS + Drizzle, pt-BR). Também é o **contrato** que o Berzerk Client implementa (`src/services/orders.ts` → `getPanorama()`, `src/lib/panorama.ts`, `src/components/PanoramaFilas.tsx`). Leia o `CLAUDE.md` do nexus antes.

Contexto de negócio (07/12/2026): na tela de filas da Separação as operadoras só veem "quantos pedidos estão prontos" por fila. Elas não sabem com quem está o resto. O Leonardo pediu uma visão tipo organograma: ao clicar numa fila, aparece a fila no topo e, embaixo, "na fila" + uma caixa por operadora com a quantidade de pedidos que ela tem; e um botão "Ver todas as filas" com a mesma coisa pra todas de uma vez.

Ordem de deploy: **API primeiro, client depois**, mas não quebra na ordem inversa: com `404` o client esconde o painel e a tela funciona como hoje.

## Contrato

### `GET /separacao/panorama`

- Sem query, sem body. **Uma chamada devolve todas as filas dos dois canais.**
- Permissão: a mesma de `GET /separacao/queues` (toda operadora com acesso à Separação vê; não é tela de supervisor).
- Não aceita filtros (data da seleção, BLACK, produto): é a foto real do chão, independente do filtro que cada mesa está usando. O client avisa no painel quando o número do card está filtrado.

```ts
type PanoramaResponse = {
  /** ISO do instante em que a foto foi tirada (o client mostra "atualizado há X"). */
  geradoEm: string;
  /** Só filas com alguma coisa (aguardando > 0 ou alguma operadora). Ordem livre. */
  filas: PanoramaFila[];
};

type PanoramaFila = {
  canal: "ecommerce" | "mercado_livre";
  /** "puro" = grade normal; "mistos" = separationMode "total". */
  modo: "puro" | "mistos";
  /** Tamanho predominante CRU, a mesma chave de `sizes`/`mixedBySize` do
   *  `GET /separacao/queues`. `null` = sem tamanho reconhecido. O client
   *  agrupa em P/M/G/GG/XG/"Sem tamanho" com a regra dele (`queueFor`). */
  tamanho: string | null;
  /** Prontos e sem dono. TEM que bater com `GET /separacao/queues` sem filtro. */
  aguardando: number;
  /** Quem está com pedido desta fila agora. Vazio = ninguém. */
  operadoras: PanoramaOperadora[];
};

type PanoramaOperadora = {
  /** Identificador da operadora: o MESMO valor do `actorId` de `GET /separacao/me`
   *  (vale pra sessão Google e pra login por rosto). O client compara com o dele
   *  pra marcar "Você". */
  sub: string;
  /** Nome de exibição; `null` se não resolver (o client mostra "Operadora"). */
  nome: string | null;
  /** Pedidos desta fila que estão com ela agora. */
  pedidos: number;
  /** Soma das quantidades dos itens desses pedidos. */
  pecas: number;
  /** Quantos desses pedidos estão presos em lista impressa (`listaEm` não nulo). */
  naLista: number;
  /** Menor `claimedAt` entre esses pedidos (ISO); `null` se não houver. */
  desde: string | null;
  /** Números dos pedidos (`orders.numero`), ordem de claim, no máximo 60. */
  numeros: string[];
};
```

### Como o nexus implementou (07/12/2026) e o que o client faz

- **`503 panorama_indisponivel`** quando ainda não há foto no cache (partida a frio ou erro recente): o client não mostra o painel (ou mantém a última foto, com a idade no rodapé) e tenta de novo em 5 s.
- **`tamanho` nunca vem `null`**: vem a chave do `queues`, inclusive a sentinela `'SEM TAMANHO'`, que o `queueFor` do client já trata. O tipo continua aceitando `null` por segurança.
- **Únicos reservados** pela impressão manual não contam como "com a operadora" na fila de puros; entrega em mãos claimada conta.
- Permissão `separacao:operate`; cache de 8 s compartilhado entre containers.

### Regras

- **"Com a operadora"** = exatamente os pedidos que `GET /separacao/meus-pedidos` devolveria pra ela agora (claim vigente, ainda não concluído/devolvido), incluindo os de lista impressa. Não inventar predicado novo: reusar o de `meus-pedidos`.
- **"Aguardando"** = o mesmo predicado da contagem de `GET /separacao/queues` sem filtros. A soma `aguardando + Σ pedidos` é o total da fila que o client mostra no topo.
- **Classificação do pedido claimado na fila** (`canal`, `modo`, `tamanho`): a mesma regra que o colocava na fila antes do claim (`predominantSize` + `separationMode`). Pedido de entrega em mãos claimado entra na fila do tamanho dele normalmente.
- **Fila Mercado Livre desligada** (trava do Nexus): simplesmente não manda filas com `canal: "mercado_livre"`. Sem `409` aqui.
- **Nome**: mesma resolução do `claimedPorNome` de `GET /separacao/entrega-em-maos`.
- Pedidos em exclusão global de produto seguem a regra que `queues` já aplica ao `aguardando`.

### Custo

Toda estação **parada na tela de filas** (com a mesa aberta o client não chama) chama isso a cada `queue.changed` (o client segura em no mínimo 10 s entre chamadas) e a cada 60 s como rede de segurança. Então:

- cache em memória compartilhado de **5 a 10 s** (chave única, não tem parâmetro);
- duas agregações (`aguardando` por fila; claimados por fila × operadora), nada de N+1 por operadora;
- `numeros` limitado a 60 por operadora/fila.

Lembrar do incidente de 27/07 (`epc-replicate`): nada de varrer tabela inteira; filtrar pelos status vivos.

## Dicas de implementação

- Contrato zod em `packages/contracts` ao lado dos de separação (`panoramaResponseSchema`).
- Rota no módulo de separação, junto de `queues`; teste cobrindo: (1) `aguardando` igual ao de `queues`, (2) pedido claimado aparece na operadora certa e some do `aguardando`, (3) lista impressa conta em `naLista`, (4) canal ML desligado não aparece.

## O que NÃO é escopo (v1)

- Etapas depois da separação (separado aguardando expedição, gaiola, expedido).
- Estação/máquina da operadora (o client não manda `estacaoId` na Separação).
- Evento realtime com payload: o client refaz o `GET` no `queue.changed` que já existe.
