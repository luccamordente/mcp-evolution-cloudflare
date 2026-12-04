# message.activity no webhook e no MCP Events

A ferramenta `manage_webhook_subscription` é a referência de acompanhamento de mensagens do WaPilot. Assinaturas equivalentes no webhook gerenciado e no MCP Events selecionam os mesmos IDs, aplicam as mesmas regras de vigência e autorização e entregam os mesmos dados da mensagem dentro do limite de cada corpo. Cada caminho mantém os métodos de cadastro e cancelamento, o envelope e as credenciais do receptor.

A [spec #85](https://github.com/luccamordente/mcp-evolution-cloudflare/issues/85) prevalece sobre a #84 quanto à conexão, ao conteúdo e à vigência de `message.activity` no MCP Events. O [contrato público](../TOOLS.md#assinaturas-mcp-events) e as [instruções de corte](../DEPLOY.md#corte-do-contrato-de-webhook-e-alinhamento-nativo-da-85) descrevem a transição.

## Webhook

- O callback passará a usar `name: "message.activity"` nas duas direções. O receptor continuará recebendo o tipo concreto da ocorrência em `type`, a direção em `data.direction`, o texto ou a legenda integral em `data.text` e os metadados disponíveis.
- A ferramenta aceitará `filter.events` opcional com `message.received`, `message.sent` ou ambos. Omitir a lista equivale a selecionar ambos. A seleção será aplicada junto com os critérios de conversa, palavras-chave e menções.
- O cadastro usa `filter`, com `connectionId` e `conversationIds` obrigatórios. A ferramenta continua retornando `subscriptionId`, que também identifica a assinatura no cancelamento. URL, credenciais e prazos seguem o contrato da ferramenta, inclusive `ttlMs: null` para vigência sem expiração.
- As assinaturas existentes passam a emitir o novo nome automaticamente. Preservar identidade, destino, credenciais, prazo e filtros. No formato gerenciado, uma assinatura anterior à seleção de direções equivale a ambas, inclusive ao renovar.
- No canário bearer, manter a cobertura histórica de entrada para seleção omitida ou dupla e informar o filtro efetivo. Respeitar uma seleção de direção única. Novos callbacks de prévia identificam o tipo e a direção. Converter para o formato gerenciado preservando o ID.

## Alinhamento do MCP Events

O contrato de produto do nativo deverá acompanhar o da ferramenta. As divergências conhecidas na implementação da #84 são a conexão implícita para novas assinaturas, a entrega de uma prévia em vez do conteúdo do webhook e o prazo finito concedido para `ttlMs: null`. Ajustar o nativo para exigir a conexão no novo cadastro, entregar o conteúdo e os metadados do webhook dentro do limite de 256 KiB e conceder vigência sem expiração quando solicitada. Preservar o escopo e a autorização das assinaturas existentes.

O perfil MCP define o envelope dos métodos. O aplicativo fornece o callback e o segredo em `delivery`, transmite os filtros em `arguments`, recebe o identificador em `id` e encerra a assinatura com o nome, argumentos e URL originais. A concessão de vigência sem expiração é representada por `refreshBefore: null`. [Perfil MCP Events](https://developers.openai.com/plugins/build/mcp-events)
