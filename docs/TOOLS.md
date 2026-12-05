# Ferramentas WaPilot

O catálogo compartilhado inclui as ferramentas abaixo. O HTTP também pode anunciar `manage_webhook_subscription`, conforme a autorização. Títulos, descrições e campos de entrada orientam o agente sobre tipos de envio, limites, processamento e recuperação. As instruções do servidor explicam o envelope de erros e resultados parciais; os tipos de envio continuam derivados do schema, com descrição por variante. Argumentos comuns ficam em `options`; omitir `options.connectionId` usa a conexão padrão do usuário. Os UUIDs de conexão são internos e cada leitura resolve a propriedade da conexão. Não use IDs de instância como UUIDs de conexão.

| Ferramenta | Argumentos | Fonte interna |
| --- | --- | --- |
| `search_connections` | `options?: {query, include: ('status' | 'profile')[], offset, limit}` | D1 do usuário; consulta ao vivo quando falta o número salvo ou quando o status é solicitado |
| `search_contacts` | `query: string, options?: {connectionId, offset, limit}` | `/user/contacts`; busca por nome/telefone e deduplicação por ID/JID |
| `search_groups` | `options?: {connectionId, query, include: ['participants'], offset, limit}` | `/group/list`; filtro por nome/JID antes da paginação local |
| `search_messages` | `options?: {connectionId, conversationId, text, include, includeReceiptOnly, offset, limit}` | `/message/search`; filtros aplicados no provedor |
| `get_message` | `messageId?: string, options?: GetMessageOptions` | `/message/status`, mídia e relações autorizadas |
| `update_contact` | `contactId, operation, options?` | Bloqueio e etiquetas do contato |
| `update_message` | `targets, operation, options?` | Ações sobre mensagens retidas na conexão escolhida |
| `send_message` | `message, options` | Rotas de envio existentes; veja [SEND-MESSAGE.md](SEND-MESSAGE.md) |
| `submit_feedback` | `category, message, idempotencyKey` | Feedback privado do usuário no D1 |

Não há ferramentas separadas de status, galeria, respostas ou mídia. A UI de comprovante de envio permanece disponível; a galeria não é publicada.

## Feedback ao WaPilot

`submit_feedback` registra uma sugestão, um relato de problema ou outro comentário para a equipe do WaPilot. A ferramenta exige usuário ativo e escopo `mcp:write`. O envio usa a conta autenticada e dispensa conexão com o WhatsApp.

| Campo obrigatório | Valor |
| --- | --- |
| `category` | `feature_request`, `bug_report` ou `general`. |
| `message` | Texto com 1 a 2.000 caracteres após remover espaços das extremidades. |
| `idempotencyKey` | UUID gerado pelo cliente para o envio aprovado. |

O schema rejeita campos desconhecidos. Ao detectar uma funcionalidade ausente, o agente explica a limitação, sugere uma alternativa se houver e oferece uma vez o envio de feedback. Para erros de permissão, conexão ou falhas temporárias, o agente segue a orientação de recuperação. O agente mostra o texto ao usuário e aguarda aprovação, ou usa o texto apropriado que o usuário pediu expressamente para enviar. O relato deve omitir conteúdo de conversas, dados de contatos, anexos, credenciais e logs brutos.

Após gravar o feedback, a ferramenta retorna `feedbackId` e `status: "submitted"` em `structuredContent.data` e na representação textual do resultado. A resposta de sucesso contém somente a referência e o estado do envio. Enquanto o registro existir, a mesma chave na mesma conta devolve a referência original se a categoria e o texto normalizado coincidirem. Se algum deles divergir, a chamada retorna um conflito em `data.error` e preserva o envio original. Se a resposta da escrita for incerta, reutilize a mesma chave, categoria e mensagem ao repetir a chamada. Argumentos inválidos retornam o erro textual de validação do MCP antes da escrita.

## Busca e paginação

Cada item inclui `lastConnectedAt` em ISO 8601 UTC, inclusive quando a conta está offline. Ele registra o evento de conexão ou pareamento bem-sucedido mais recente com horário de origem. Sem um evento datado para a instância atual, o campo é `null`.

Cada conexão retorna `phoneNumber` com o telefone da conta WhatsApp em dígitos internacionais ou `null` quando indisponível. A listagem usa o número salvo quando disponível. Com `include: ["status"]`, `status.phoneNumber` identifica a conta conectada e pode ser `null`. Um número obtido ao vivo também tem prioridade em `phoneNumber`. O filtro de telefone consulta os números salvos.

Com `include: ["profile"]`, `profile.displayName` mostra o nome da conta no WhatsApp, `profile.jid` traz o endereço da conta e `profile.avatarUrl` traz a URL da prévia da foto. A URL pode expirar. Campos indisponíveis retornam `null`. Sem uma conta conectada, o perfil inteiro é `null`. Combine `profile` e `status` na mesma chamada para identificar a conta e verificar sua disponibilidade.

`offset` é inteiro não negativo. `search_connections` e `search_groups` usam limite padrão 50, máximo 100. `query` filtra conexões por nome amigável, telefone ou ID de instância; grupos por nome ou JID. Participantes só aparecem quando solicitados. As respostas incluem `items` e `hasMore`.

`search_messages` usa limite padrão 25, entre 1 e 50, e exige `offset + limit <= 200`. `conversationId` aceita número ou JID de contato/grupo, com espaços externos removidos e entre 1 e 200 caracteres. Como o provedor limita cada busca a 50, o cliente percorre páginas com `before` até preencher a janela e aplica o offset. Não envia um parâmetro `offset` ao provedor. A busca não cria um snapshot: alterações no histórico entre chamadas podem deslocar resultados. A retenção do provedor determina a disponibilidade; vazio não comprova ausência de mensagens. Timestamps empatados dependem das limitações do cursor temporal existente.

`search_contacts` restaura a busca por nome, nome de exibição, telefone ou JID e a deduplicação por ID/JID. `query` é obrigatório, com espaços externos removidos e entre 1 e 200 caracteres. `options.connectionId` seleciona uma conexão autorizada; omitir usa a padrão. `offset` começa em 0 e `limit` usa padrão 50, entre 1 e 100. A paginação ocorre depois do filtro e da deduplicação, sobre os contatos retornados pelo provedor. A resposta contém `connectionId`, `items` e `hasMore`. Exemplo:

```json
{"query": "Ana", "options": {"offset": 0, "limit": 25}}
```

## Leitura unificada

Sem `encodingFormat`, `get_message` devolve `connectionId`, `messageId` e `message`: texto integral, `status` quando informado pelo provedor, conteúdo nativo validado e metadados de anexos. URLs privadas e bytes de anexos não são retornados nesse modo. `status` preserva o valor retido (`Sent`, `Delivered`, `Read`, etc.); ausência do campo não significa falha de entrega. A leitura usa o ID fornecido, inclusive um `customMessageId` conhecido pelo cliente.

| Pedido | Resultado |
| --- | --- |
| `encodingFormat` omitido ou `application/json` | JSON da mensagem, com texto, status e metadados disponíveis; sem download |
| `include: ["attachments"]` | Representações JSON dos anexos e links temporários para baixar os originais |
| `include: ["transcript"]` | Campo `transcript` com transcrição do áudio |
| `include: ["document-text"]` | Campo `documentText` com texto/Markdown do PDF, sem OCR |
| `encodingFormat: "image/*"` | Imagem MCP nativa ou páginas de PDF renderizadas |
| `encodingFormat: "application/pdf"` | PDF original como recurso binário incorporado MCP |
| MIME original ou `encodingFormat: "application/octet-stream"` | Anexo original como recurso binário incorporado MCP |

`encodingFormat` escolhe a representação da resposta da mensagem. Atualmente os formatos binários contêm o anexo selecionado, sem incorporar texto ou outros dados da mensagem nos bytes. Os metadados continuam no JSON que acompanha o recurso. `text/plain` deixou de acionar transcrição/extração: ele só recupera um anexo original com esse MIME. Texto de mensagens permanece em `message.text` no JSON.

`attachmentIndex` seleciona um anexo para retorno binário, começando em 0 (padrão: primeiro). Obtenha os índices por `include: ["attachments"]`. Essa seleção exige um formato de arquivo original; não se aplica a JSON nem à renderização `image/*`. Um MIME específico precisa corresponder ao anexo; `application/octet-stream` aceita qualquer MIME original. A resposta binária anuncia o MIME real. Não há conversão genérica entre formatos.

### Observação e disponibilidade do conteúdo

As mensagens podem incluir `observation` e `delivery` com `version: 1`. `observation.state` aceita `receipt_only`, `pending_decryption` ou `original_received`. `observedAt` usa Unix milliseconds. `timestampSource` é `receipt` no primeiro estado e `message` nos demais. `delivery.state` aceita `sent`, `delivered`, `read` ou `played`; `delivery.at` usa Unix milliseconds. O maior avanço observado não comprova leitura por todos os participantes de um grupo. Provedores antigos e versões desconhecidas preservam o comportamento legado.

`search_messages.options.includeReceiptOnly` é booleano e usa `false` por padrão. `true` permite inspecionar observações de recibo. O provedor aplica esse filtro antes da paginação. Os limites continuam 1–50 e `offset + limit <= 200`. `pending_decryption` aparece na busca sem texto sintético. Polling lê histórico parcial; um recibo não é uma nova mensagem. MIME desconhecido não comprova anexo.

`get_message` em JSON retorna sucesso para os dois estados incompletos, sem `data.error`. A resposta inclui `data.message.observation`, `contentUnavailable: true`, `contentUnavailableReason` com o estado e `data.availability`. Os textos de produto são:

| Estado | `availability.message` |
| --- | --- |
| `receipt_only` | WaPilot observed a delivery or read receipt for this message ID, but has not observed the original message in this connection. This record is not message content. |
| `pending_decryption` | WaPilot observed the message, but its content is awaiting decryption. Content may become available after WhatsApp resends the message; recovery is not guaranteed. |

`receipt_only` usa `direction: "unknown"` e `messageType: "unknown"`, sem autor, timestamp original ou MIME de conteúdo. Os horários de recibo permanecem em `observation` e `delivery`. `pending_decryption` preserva autoria e horário original quando conhecidos.

Exemplo de resultado JSON, com campos opcionais omitidos:

```json
{
  "data": {
    "connectionId": "<connection-id>",
    "messageId": "<message-id>",
    "encodingFormat": "application/json",
    "mimeType": "application/json",
    "message": {
      "id": "<message-id>",
      "direction": "unknown",
      "messageType": "unknown",
      "observation": {"version": 1, "state": "receipt_only", "observedAt": 1794790925000, "timestampSource": "receipt"},
      "contentUnavailable": true,
      "contentUnavailableReason": "receipt_only"
    },
    "availability": {
      "state": "receipt_only",
      "reason": "receipt_only",
      "message": "WaPilot observed a delivery or read receipt for this message ID, but has not observed the original message in this connection. This record is not message content.",
      "recovery": {
        "action": "inspect_message",
        "tool": "get_message",
        "steps": ["Keep the same connection and message ID. You may inspect this state again later. Do not automatically resend the message or repeatedly request content processing."]
      }
    }
  }
}
```

Um formato de conteúdo explícito retorna `message_content_pending`, status de domínio 409 e `retryable: false`, preservando a observação e `availability`. Nenhum processamento é iniciado. Includes opcionais indisponíveis seguem o contrato de resultado parcial e preservam a leitura de estado. Uma citação incompleta inclui a observação do alvo sem falhar a leitura do pai. `retryable: false` impede loops automáticos, sem afirmar perda permanente.

Conteúdo original não retido mantém `message_content_unavailable`/404 e os diagnósticos existentes, com o texto "WaPilot found the message, but its content is not available in retained history. This does not establish deletion or permanent loss." ID ausente mantém `message_not_found`/404. Falhas de infraestrutura continuam erros de infraestrutura.

### Reações nas mensagens

Em `search_messages` e `get_message`, peça `options.include: ["reactions"]` para receber as reações ativas no campo `reactions` de cada mensagem. Você pode combinar `attachments` e `reactions` na mesma consulta. A inclusão preserva a ordem e a paginação das mensagens. A lista se refere apenas aos eventos retidos naquela conexão. Use `get_message` com o ID da ação. O campo `reaction` identifica a ação, o alvo e o emoji de uma adição ou substituição. Para uma reação indisponível, a leitura retorna `message_content_unavailable` com o tipo `application/vnd.whatsapp.reaction` e o diagnóstico disponível.

Para encaminhar a mensagem original, informe o ID dela como origem. Se a origem for uma reação, WaPilot retorna `reaction_forward_unsupported` com `dispatchState: "not_started"`.

### Anexos com links temporários

`search_messages` também aceita `options.encodingFormat: "application/json"` e `options.include: ["attachments"]`, com a mesma representação de anexos de `get_message`. A busca não transcreve nem extrai PDFs em lote. Para processar conteúdo, selecione uma mensagem e use `get_message`.

Cada anexo inclui `index`, `mimeType` e os metadados disponíveis, como `fileName`, `fileSize`, duração, dimensões e quantidade de páginas. Campos ausentes são desconhecidos. `downloadAvailable: true` acompanha `downloadUrl` e `expiresAt`; `false` informa que não foi possível emitir um link, por ausência de mídia recuperável, configuração pública ou origem aprovada. Pedir links não baixa os arquivos nem executa IA.

Os links WaPilot expiram em 15 minutos, são credenciais de acesso ao anexo e podem ser usados por quem os receber. Não exponha os links além do destinatário autorizado. Eles não contêm URL privada nem credenciais da conexão. Após expirar, consulte a mensagem novamente. O download depende da retenção e disponibilidade atuais e pode falhar mesmo com um link ainda válido. O cliente precisa suportar arquivos para entregá-los ao usuário.

Exemplos:

```json
{"messageId":"message-id","options":{"encodingFormat":"application/json","include":["attachments"]}}
{"options":{"conversationId":"group@g.us","include":["attachments"],"limit":10}}
{"messageId":"audio-id","options":{"include":["transcript"]}}
{"messageId":"pdf-id","options":{"include":["document-text","attachments"]}}
{"messageId":"video-id","options":{"encodingFormat":"video/mp4","attachmentIndex":0}}
```

Vídeo e figurinha não habilitam conversão textual. Formatos incompatíveis retornam `incompatible_encoding_format`, com os formatos disponíveis. PDF textual não comprova cobertura visual; páginas sem texto não são necessariamente vazias. A transcrição pode levar cinco minutos (cliente: seis minutos); PDF requer até 90 segundos no cliente. Não repita processamento automaticamente. O prazo total de `get_message` conta desde a primeira consulta de metadados: 300 segundos para transcrição de áudio ou 60 segundos para as demais leituras, compartilhados entre includes e conversões da mesma chamada. A leitura de imagem e cada página de respostas de enquete/evento recebem o sinal desse mesmo prazo, inclusive nas consultas de metadados e no download; seus timeouts individuais não reiniciam o orçamento total.

Para renderizar PDF, use `page` (posição física a partir de 1, padrão 1) ou `pages` (até três posições distintas), `preset: preview | reading | detail` (640, 1600 ou 2400 pixels na maior dimensão) e `crop: {x,y,width,height}` normalizado. O recorte precisa ficar dentro da página e exige uma única página. O resultado identifica páginas entregues e falhas; entrega não comprova que o agente examinou as imagens. O cliente deve consumir os blocos nativos antes de citar evidência visual. O PDF original exige um cliente capaz de receber recursos binários; a limpeza de arquivos temporários pertence ao cliente.

`options.include` aceita, além de `attachments`, `transcript` e `document-text`:

- `metadata`: inspeção de PDF com páginas, dimensões, rótulos, bookmarks e trechos de texto. `limit` entre 1 e 5 (padrão 5), `cursor` e `bookmarkCursor` continuam a inspeção. Outros tipos retornam `incompatible_include`.
- `poll-responses`: votos de enquete via relação autorizada `votes`.
- `event-responses`: respostas do evento via relação autorizada `eventResponses`.
- `quoted`: resolve `quotedId` na mesma conexão quando presente; uma citação indisponível retorna `null`.
- `reactions`: inclui em `message.reactions` as reações ativas observadas no histórico, com um par `{reactor, emoji}` por participante. Uma remoção retira o participante da lista. O array vazio indica uma consulta bem-sucedida sem reações ativas retidas. Quando a consulta está indisponível, a resposta identifica a parte afetada em `errors`.

Respostas de enquete/evento usam `offset` e `limit` (padrão 5, máximo 100). O cliente percorre cursores internos das relações existentes e retorna `items`, `meta` e `hasMore`. O estado observado é parcial, sem garantia de lista completa de participantes ou snapshot. Um include incompatível retorna `incompatible_include`; ausência de relação retida pode impedir a consulta. Não são inventadas rotas de resposta adicionais.

Conflitos entre `page` e `pages`, recortes inválidos, paginação inválida e opções desconhecidas retornam `invalid_options` antes de acesso remoto. Identificadores e tipos de argumento inválidos também podem ser recusados pelo validador MCP.

## Atualização de mensagens

Use `update_message` para aplicar uma operação a 1–10 mensagens da mesma conexão. Copie `conversationId` e `messageId` de `search_messages` ou `get_message`. A ferramenta também usa o formato de lista para uma única mensagem. O escopo HTTP exigido é `mcp:write`.

```json
{
  "targets": [{"conversationId": "120363000000001@g.us", "messageId": "message-a"}],
  "operation": {"kind": "mark_read"},
  "options": {"idempotencyKey": "read-a"}
}
```

| Operação | Campos e efeito |
| --- | --- |
| `edit_text` | `text`. Substitui o texto de todas as mensagens próprias elegíveis pelo mesmo texto. A janela de edição é de 15 minutos. |
| `delete_for_everyone` | Solicita a exclusão de mensagens próprias para todos dentro de 48 horas. |
| `mark_read` | Envia recibos para mensagens recebidas, sujeito à privacidade de leitura. |
| `mark_played` | Envia recibos de reprodução para mensagens de voz recebidas. |
| `set_reaction` | `emoji`. Define ou substitui a reação da conta por um emoji. |
| `remove_reaction` | Remove a reação da conta. |
| `add_label`, `remove_label` | `labelId`. Aplica ou remove uma etiqueta Business existente na conexão. |

O retorno apresenta um item por alvo, na ordem da seleção. `accepted` indica que o despacho terminou. `rejected` indica uma recusa, `not_started` indica que o despacho daquele alvo não começou, e `unknown` indica que a ação pode ter sido aplicada. Resultados parciais preservam os itens aceitos. Alguns itens aceitos incluem `actionId` para identificar a ação. O `messageId` continua sendo o ID da mensagem original.

Para consultar o estado observado, use `get_message` ou `search_messages` na mesma conexão. O aceite de despacho e a atualização de histórico são observações independentes. Os horários `editedAt` e `revokedAt` estão em ISO 8601 no resultado WaPilot.

| Ação | Alteração no histórico armazenado | Leitura pelo WaPilot |
| --- | --- | --- |
| `edit_text` | Atualiza o texto da mensagem original elegível e registra `edited_at` e o ID da edição. Preserva o ID e horário original. A gravação do texto depende da retenção configurada. | Texto atualizado e `editedAt` quando a edição foi projetada. |
| `delete_for_everyone` | Registra `revoked_at` e limpa texto, mídia e conteúdo das edições retidas da mesma mensagem. Replays preservam a revogação. | Registro com `revokedAt`, sem texto nem anexos. Links WaPilot antigos falham ao consultar o original. URLs diretas de armazenamento seguem a própria expiração. |
| `set_reaction`, `remove_reaction` | Armazena uma ação separada, com alvo, autor e ordem temporal. A leitura calcula a reação ativa de cada autor. | `reactions` quando solicitado. A remoção retira a reação do autor da lista. |
| `mark_read`, `mark_played` | O despacho envia um recibo. Um recibo observado depois pode atualizar a entrega na cópia de envio da mensagem. | Quando o recibo consta no histórico, `delivery` pode indicar `read` ou `played`. A privacidade de leitura afeta o que o remetente observa. |
| `add_label`, `remove_label` | Envia uma alteração ao estado sincronizado da conta Business. O histórico de mensagens não mantém uma lista de etiquetas por mensagem. | Resultado por alvo. A leitura da mensagem não mostra a etiqueta. |

Uma revogação recebida antes de o original ser retido ainda não se aplica a uma mensagem que chega depois.

Use `options.connectionId` para selecionar uma conexão explicitamente. Com `options.idempotencyKey`, o mesmo pedido pode recuperar o resultado armazenado por 24 horas. Alterar os argumentos com a mesma chave gera conflito. Após um resultado desconhecido, consulte o estado da mensagem antes de decidir se precisa de uma nova ação.

## Envio e idempotência

Exemplo:

```json
{
  "message": {"kind": "text", "text": "Olá"},
  "options": {"to": "5511999999999", "idempotencyKey": "opaque-action-1"}
}
```

`options` contém `to` obrigatório, `connectionId`, `idempotencyKey`, `replyTo`, `mentions`, `delayMs`, `customMessageId` e `formatJid`. Para anexos e mídia no Status, `message.url` contém uma URL de dados no formato `data:<mime>;base64,<bytes>`. Figurinha e cabeçalhos de botões e carrosséis também aceitam URLs de dados em seus campos de mídia. `message` contém somente campos específicos da variante, como `kind`, texto, legenda, nome de arquivo ou opções da enquete. O encaminhamento mantém sua `message.source: {conversationId, messageId}`. O validador continua recusando campos comuns incompatíveis com uma variante. A variante nativa `event` já publicada permanece disponível, com nome, início/fim com timezone explícito e localização opcional. Status usa `message.kind: text | image | video` e `options.to: "status"`; variantes `status_*` não são públicas.

A chave opaca reserva `(usuário, conexão, operação, chave)` no D1 por 24 horas. Argumentos iguais reaproveitam o resultado; argumentos diferentes conflitam. Estados pendentes ou desconhecidos impedem novo despacho. Não altere a chave nem repita automaticamente um envio não confirmado. A proteção não garante entrega exatamente uma vez. Nenhum texto ou arquivo de envio é arquivado no D1.

Sem um ID conhecido, use `get_message({options: {connectionId, idempotencyKey}})`. Essa consulta resolve somente o registro operacional de `send_message`, sem descriptografar credenciais nem enviar mensagens. Retorna `accepted` com `messageId` quando registrado, ou `pending`, `unknown`, `not_found`. Depois, consulte o ID para ler seu status retido. `not_found` não comprova ausência de envio; uma chave expirada ou uma falha após despacho pode impedir reconciliação. Registros legados continuam protegendo chaves, sem ferramenta pública para consultá-los por nome de operação antiga.

Erros e auditoria não expõem tokens, URLs privadas, payloads brutos ou conteúdo de anexos. A migração não altera transporte HTTP, OAuth, Clerk, retenção ou infraestrutura.

`npm run test:acceptance:gif` executa a aceitação local do WaPilot com handler MCP e cliente reais, D1 e backend simulados, conforme os [pré-requisitos e limites da validação](GIF-ACCEPTANCE.md). A suíte verifica transporte, escopo de usuário, contrato, metadados e falhas, exigindo somente Node 22+ e dependências npm. A conversão real deve ser testada no repositório do backend. Esta suíte não envia mensagens reais nem comprova entrega ou reprodução nos aplicativos WhatsApp.

## Assinaturas MCP Events

O HTTP autenticado anuncia `events: {}` e lista somente `message.activity` em `events/list`. Os métodos nativos `events/subscribe` e `events/unsubscribe` exigem OAuth com `mcp:read`. O stdio não anuncia eventos. [Perfil MCP Events da OpenAI](https://developers.openai.com/plugins/build/mcp-events)

`events/subscribe` recebe `name: "message.activity"`, `arguments` e `delivery: { mode: "webhook", url, secret }`. O aplicativo fornece a URL e seu segredo. O fluxo funciona independentemente da configuração de destinos de rotina. A URL deve ser HTTPS, sem credenciais ou fragmento, e o segredo `whsec_` deve conter 24–64 bytes em Base64. O sender valida DNS, IP e TLS também no desafio. Só uma resposta `2xx` com JSON íntegro e o desafio correto permite ativação. Falhas devolvem `-32015` com `data.reason` seguro, como `challenge_failed`, `timeout` ou `destination_blocked`.

| Argumento | Contrato |
| --- | --- |
| `connectionId` | UUID interno de uma conexão própria, obrigatório para novos acompanhamentos. |
| `conversationIds` | Obrigatório. Informe de 1 a 25 números ou JIDs de conversas na conexão ou use a string `"all"` para acompanhar envios em todas as conversas individuais e grupos. |
| `events` | Opcional. Com `"all"`, omita o campo ou use exatamente `["message.sent"]`. Com uma lista de conversas, aceita `message.received`, `message.sent` ou ambos e a omissão seleciona ambas as direções. |
| `keywords` | Opcional, de 1 a 20 trechos literais de até 100 pontos de código Unicode cada após aparar espaços externos. Compara o texto ou a legenda integral em NFC, ignorando caixa e preservando acentos. |
| `mentions` | Opcional, de 1 a 20 números ou JIDs de pessoas. Compara as menções estruturadas da própria mensagem. |

A mensagem deve corresponder ao escopo de conversas e a pelo menos um item de cada lista opcional fornecida. O MCP Events e o webhook gerenciado validam os mesmos filtros. Assinaturas equivalentes e autorizadas na mesma conexão selecionam os mesmos IDs de mensagem e entregam o mesmo conteúdo, desde que os corpos caibam no limite de entrega. O número e o JID telefônico são equivalentes, inclusive com sufixo de dispositivo. Para conversas individuais, a observação pode indicar um JID alternativo equivalente. Grupos exigem o JID exato e autor de mensagem em grupo não conta como conversa. Um `@lid` por si só é um identificador distinto do número de telefone. Texto digitado com `@`, autoria e menções em citações não satisfazem `mentions`. Listas vazias, identificadores inválidos, propriedades de argumento desconhecidas e eventos repetidos ou desconhecidos são rejeitados. Use `"all"` como valor inteiro do campo. O valor é inválido dentro da lista de IDs.

Com `"all"`, a conversa principal deve ser um número de telefone, JID telefônico, LID ou JID de grupo válido. O escopo inclui novas conversas após a ativação e envios próprios observados em dispositivos ou pela API. Status, listas de transmissão, canais e outros identificadores ficam fora do escopo, inclusive quando a observação traz um alias individual.

A resposta contém `id`, `refreshBefore`, `cursor: null` e `truncated: false`, além do envelope da revisão MCP. Omitir `ttlMs` concede sete dias. Um inteiro positivo em milissegundos concede até sete dias e retorna a expiração em ISO 8601. `ttlMs: null` concede vigência sem expiração e retorna `refreshBefore: null`. Omita `cursor` ou use `null`. Para uma vigência finita, renove antes de `refreshBefore` usando o mesmo evento, filtros e callback.

A ordem das listas e as duplicatas aceitas em conversas, palavras-chave e menções não alteram a identidade. Omitir `events` equivale a selecionar `["message.sent"]` com `"all"` e os dois tipos com uma lista de conversas. Uma assinatura criada com a conexão implícita pode ser renovada enquanto vigente e encerrada com os argumentos originais, inclusive após mudança da conexão padrão. Informar explicitamente o UUID gera outra identidade.

A identidade inclui a autorização OAuth: grants diferentes, mesmo do mesmo cliente e usuário, são independentes. Uma renovação pode substituir o segredo; por até cinco minutos são preservadas as chaves atual e anterior, sem ampliar a janela ao repetir a mesma chave. A verificação do callback é reutilizada por até cinco minutos, somente dentro do mesmo principal OAuth e URL; renovações que usam o cache não prolongam esse prazo.

`events/unsubscribe` recebe o mesmo evento, filtros e `delivery: { mode: "webhook", url }`, sem segredo, e retorna resultado vazio com o envelope MCP. É idempotente e limitado ao grant do solicitante. O cliente deve chamá-lo quando o usuário pedir ou o objetivo de acompanhamento estiver cumprido. Texto recebido de terceiros é dado não confiável e não autoriza alterar, cancelar ou recriar assinaturas.

O titular também pode encerrar a assinatura no painel do WaPilot. Nesse caso, `events/subscribe` retorna `-32003` se a mesma autorização tentar cadastrar novamente a assinatura encerrada. Uma nova autorização concedida pelo titular pode criar outra assinatura.

Se a edição no cliente exigir substituição, confirme o cancelamento antes de recriar com a conexão, filtros, prazo e condições adequados ao pedido do usuário. A nova cobertura começa na ativação, e o intervalo fica sem notificações. Se a recriação falhar, informe que o acompanhamento está inativo.

O callback recebe `{eventId,name:"message.activity",timestamp,data,cursor:null}`, assinado com Standard Webhooks. `data.event` indica `message.received` ou `message.sent`, e `data.direction` indica `inbound` ou `outbound`. `data` inclui `connectionId`, `conversationId`, `messageId`, `author`, `timestamp` da ocorrência, `type` e o texto ou legenda integral em `text`. Quando disponíveis, inclui `quotedId`, `mentions`, `senderAlt`, `recipientAlt`, `source`, `media` e `attachments`. Os metadados de mídia incluem MIME, nome e tamanho disponíveis. Use `get_message` para consultar a mensagem citada ou obter anexos.

Se o corpo JSON serializado exceder 256 KiB, o painel registra a falha de tamanho e o WaPilot descarta a entrega inteira. O corpo e o `eventId` permanecem iguais entre tentativas, com timestamp de assinatura novo. `2xx` comprova somente aceite HTTP.

Assinaturas nativas anteriores de `message.received` mantêm a seleção de mensagens recebidas, a prévia e a vigência finita. Uma assinatura ativa e vigente pode ser renovada com seus argumentos antigos, inclusive com `conversationId` omitido para cobrir a conexão inteira. O encerramento permanece idempotente. Novos cadastros, inclusive depois de cancelamento ou expiração de uma assinatura antiga, usam `message.activity`. Para acompanhar somente entradas, informe uma lista de conversas e `events: ["message.received"]`.

Mensagens novas elegíveis desde a ativação podem gerar entrega. O WaPilot aplica filtros e autorização antes de guardar conteúdo e revalida a autorização antes de cada envio. Cancelamento, revogação, desativação, remoção da conexão e expiração impedem novas tentativas. Nenhuma tentativa começa depois de uma hora do recebimento. O corpo é removido após aceite, vencimento ou invalidação. IDs, deduplicação e resultado operacional ficam por até 24 horas.

Observações repetidas da mesma mensagem compartilham uma origem dentro da janela de deduplicação. Cada assinatura que corresponde à mensagem gera sua própria entrega. Duas assinaturas para a mesma URL podem receber dois POSTs com o mesmo `eventId`. Em callbacks assinados, `X-MCP-Subscription-Id` identifica a assinatura.

Observações v1 `receipt_only` e `pending_decryption` são ignoradas antes da deduplicação. O original posterior continua elegível. Marcadores ausentes ou desconhecidos mantêm o comportamento anterior. Histórico, protocolos e observações sem direção válida ficam fora da seleção. `keys.refreshed` e `lastKeysSync` indicam atividade geral da sessão, sem confirmar chaves de uma mensagem específica nem iniciar reprocessamento.

O WaPilot faz até seis tentativas dentro dessa hora, com intervalos de 1, 2, 4, 8 e 15 minutos para `408`, `429`, `5xx`, timeout e indisponibilidade transitória. `410`, `413`, redirects e outras falhas permanentes encerram a entrega. Reinício ou recuperação não ampliam prazo nem reiniciam o orçamento. Uma falha local depois do aceite HTTP pode repetir o mesmo `eventId` e corpo; o cliente deve reconhecer duplicatas. O timestamp e a assinatura HTTP são regenerados em cada tentativa, respeitando a janela fixa de rotação do segredo.

## Erros e recuperação pelo agente

Erros das ferramentas retornam `isError: true` e `data.error`. O erro contém `code`, `status`, `operation`, `message`, `retryable`, `hint` e `recovery`. Os códigos públicos descrevem falhas do serviço, sem nomes de implementação nem aliases anteriores. `hint` é a versão textual das instruções de `recovery`.

`isError`, `structuredContent` e `content` fazem parte do resultado padrão de ferramenta MCP. O objeto `data.error` e sua política `recovery` são o contrato de aplicação do WaPilot. O cliente recebe `structuredContent.data.error` e também um bloco `content` de texto com o mesmo JSON serializado. Assim, clientes podem consumir os campos por código ou apresentá-los ao modelo como saída da ferramenta. A política recomenda ações; o servidor não executa a ferramenta indicada nem inicia retries automaticamente.

Uma falha de domínio, como anexo indisponível ou envio não confirmado, permanece no resultado de `tools/call` com `isError: true`, normalmente em uma resposta HTTP 200. `data.error.status` descreve a falha da operação, não o status HTTP do transporte MCP. Falhas do protocolo, como método desconhecido ou envelope inválido, usam o erro JSON-RPC do SDK. Falhas de autenticação de `/mcp` permanecem HTTP 401/403 com o contrato OAuth, fora deste envelope de ferramenta.

`recovery.action` indica a ação recomendada: `correct_arguments`, `select_connection`, `inspect_message`, `retry_read`, `reconcile_send`, `reauthorize`, `contact_operator` ou `stop`. `recovery.tool`, quando presente, indica uma ferramenta atual que pode ajudar; `recovery.steps` explica como montar a próxima chamada. `retryAfterMs` informa a espera mínima sugerida para uma leitura transitória. `retryable: true` não autoriza loops: a orientação é esperar e repetir a leitura uma vez. Não repita automaticamente transcrição, extração de PDF ou envios.

Erros de validação tratados pelo handler acrescentam `validationIssues: [{path, code, message}]`, com caminhos públicos como `options.limit` e `message.url`. Erros de tipos ou de estrutura recusados antes do handler podem usar a resposta padrão de validação MCP. Nenhuma resposta devolve valores de credenciais ou corpos privados recebidos de serviços externos.

Exemplo de recuperação (campos principais):

```json
{
  "code": "incompatible_encoding_format",
  "status": 400,
  "operation": "get_message",
  "message": "WaPilot cannot return audio/ogg for attachment index 0. Available MIME: video/mp4. Request application/json with include: [\"attachments\"].",
  "retryable": false,
  "recovery": {
    "action": "correct_arguments",
    "tool": "get_message",
    "steps": [
      "Request application/json with include: [\"attachments\"] for the same message to inspect attachment indices and MIME types.",
      "Use the original MIME or application/octet-stream for a file. Use image/* for supported images or PDF pages. Use include: [\"transcript\"] for audio or [\"document-text\"] for PDF text."
    ]
  }
}
```

| Falha | Próxima ação |
| --- | --- |
| Conexão ausente ou padrão ambíguo | `search_connections`; selecionar um UUID explícito |
| Autorização para envio ausente | Reautorizar o cliente com `mcp:write` |
| Mensagem ausente | Buscar na conversa e conexão corretas; ausência é inconclusiva |
| Include ou formato incompatível | Inspecionar JSON e metadados, corrigir o pedido |
| PDF sem texto ou extração indisponível | Inspeção limitada, páginas como imagens ou arquivo original |
| Transcrição indisponível ou sem fala reconhecida | Recuperar áudio original, usar uma capacidade disponível ou pedir esclarecimento |
| Arquivo grande demais | Obter arquivo menor; recortar páginas não reduz o download do PDF original |
| Link expirado ou adulterado | Gerar outro com `get_message` e `include: ["attachments"]` |
| Fonte do anexo ausente ou recusada | Pedir outra cópia ou reparo de acesso ao operador; novo link não recria o arquivo |
| Leitura transitória | Esperar pelo menos 5 segundos e repetir uma vez |
| Envio pendente ou desconhecido | Consultar `get_message` por ID ou chave; nunca trocar a chave para contornar a incerteza |

### Resultados parciais

`get_message` preserva texto, metadados e partes concluídas quando um include ou formato solicitado falha. A resposta tem `partial: true`, `errors: [{part, error}]`, `error` com a primeira falha e `isError: true`. O agente pode usar os dados presentes e tentar somente a alternativa indicada para a parte indisponível. Não precisa repetir etapas caras já concluídas. Páginas PDF válidas são preservadas; falhas de outras páginas continuam explícitas e não contam como cobertura visual. Cancelamento impede o início de novas etapas.

`search_connections` também preserva registros e status obtidos se uma consulta live falhar. O registro afetado tem `statusUnavailable: true`; isso não significa que a conexão esteja desconectada. Buscas sem resultados retornam uma orientação para ajustar filtros, paginação ou conexão, sem transformar vazio em erro.

Anexos com `downloadAvailable: false` incluem um `error` próprio com código e recuperação. `get_message` e `search_messages` também marcam a resposta como parcial e identificam o anexo em `errors`; os metadados e os demais resultados permanecem disponíveis.

### Estado de envio em falhas

Falhas de envio acrescentam `dispatchState`. `not_started` confirma que a tentativa atual parou antes do despacho; não esclarece tentativas anteriores. `unconfirmed` indica que a ação atual ou uma anterior relacionada à mesma chave pode ter sido despachada. Preserve a conexão, a chave e os argumentos para reconciliação. Se não houver chave nem ID conhecido, inspecione a conversa por `search_messages` e reconcilie com o usuário; histórico parcial não autoriza um reenvio automático.

### Continuação da inspeção de recibos

`search_messages` mantém limites de 1–50 e janela máxima de 200. Quando o provedor anuncia `meta.messageSearchCursor: "beforeId"`, o cliente continua pelo ID da última mensagem. O provedor compara o horário armazenado e o ID, preservando recibos com horários iguais e precisão abaixo de um milissegundo. Os filtros permanecem no provedor antes do limite.

Provedores antigos sem esse anúncio conservam a paginação por timestamp. Um grupo de horários iguais maior que uma página pode ficar incompleto nesse contrato antigo. A busca lê o histórico atual, sem cache ou snapshot. Mudanças ou remoção da âncora entre consultas podem alterar a continuação.

Se o provedor deixar de anunciar a capacidade durante uma continuação por ID, a consulta falha com erro 502 sanitizado. O cliente não reinicia silenciosamente a busca nem repete páginas. Uma nova consulta explícita pode usar o contrato anunciado naquele momento.

### update_contact

Altera um contato por chamada. Use o número internacional ou JID individual em
`contactId`. Os tipos disponíveis em `operation.kind` são `block`, `unblock`,
`add_label` e `remove_label`. As operações de etiqueta exigem `labelId`.
Consulte as etiquetas da conexão com
`search_contacts({options:{contactId,include:["management"]}})`.
O catálogo e as associações observadas podem estar incompletos. Um campo nulo
indica estado desconhecido. Favoritos e gravação de nomes aguardam verificação.

`options.connectionId` seleciona a conexão. `options.idempotencyKey` protege uma
intenção por 24 horas. `accepted` indica aceite, `confirmed` indica confirmação
pelo estado retornado e `unchanged` indica que o estado já estava correto.
Em caso de resultado desconhecido, consulte o contato antes de decidir se uma
nova alteração é necessária.

## Assinaturas por webhook para clientes sem MCP Events

O HTTP autenticado anuncia `manage_webhook_subscription` quando o host de rotinas está configurado e a autorização OAuth inclui `mcp:read`. Clientes identificados como compatíveis com MCP Events usam os métodos `events/*`. Use a ferramenta quando o usuário pedir acompanhamento e o cliente não oferecer MCP Events.

- `operation: "subscribe"` exige a URL HTTPS da rotina e `filter` com `connectionId` de uma conexão própria e `conversationIds` com 1 a 25 IDs de conversa ou a string `"all"`. Omitir `ttlMs` define uma vigência de sete dias. Use um inteiro positivo em milissegundos para escolher um prazo de até sete dias ou `ttlMs: null` para uma assinatura sem expiração. A resposta inclui `subscriptionId`, o filtro efetivo e `refreshBefore`, que é `null` quando a assinatura não expira.
- `operation: "unsubscribe"` exige `subscriptionId` e encerra a assinatura para a mesma autorização.

O webhook usa as mesmas regras de escopo por conversa e de direção do MCP Events. Uma mensagem precisa corresponder ao escopo e a pelo menos um item de cada lista opcional informada.

- Com `"all"`, omita `events` ou informe exatamente `["message.sent"]`. Com uma lista de conversas no formato gerenciado, `events` aceita `message.received`, `message.sent` ou ambos em qualquer ordem. Omitir `events` seleciona ambas as direções. Lista vazia, valores repetidos e tipos desconhecidos são rejeitados.
- `keywords` aceita 1 a 20 termos literais com até 100 pontos de código Unicode cada após aparar espaços externos. O WaPilot busca trechos no texto ou na legenda completos, sem distinguir maiúsculas de minúsculas. Acentos continuam distintos. Use esse filtro para buscar texto digitado como `@bot`.
- `mentions` aceita 1 a 20 números de telefone ou IDs de usuários. Uma menção precisa constar nos metadados da própria mensagem. Para selecionar um grupo específico, use o ID do grupo na lista de `conversationIds` e o ID da pessoa em `mentions`.

A ordem dos itens e as duplicatas aceitas nos filtros de conversa, palavras-chave e menções não mudam a identidade. Com uma lista de conversas, selecionar os dois eventos equivale a omitir `events`, inclusive ao renovar uma assinatura criada antes da seleção de direções. Com `"all"`, selecionar `["message.sent"]` equivale a omitir `events`. Uma seleção diferente cria outra assinatura. Encerre a anterior antes de reutilizar uma chave de assinatura explícita.

`signingKey` e `senderKey` são opcionais e independentes. Omitir um campo mantém a chave existente ou gera uma se estiver ausente. Envie a chave configurada no destino para preservar a autenticação esperada. Use `signingKey` no formato `whsec_` e informe `senderKey` sem o prefixo `Bearer`. Passe `null` para remover a chave e omitir seus cabeçalhos. As chaves ficam cifradas e não aparecem nas respostas. Repita `subscribe` com a mesma autorização, URL e filtro para alterar credenciais ou prazo sem trocar o ID.

O titular pode acompanhar o alcance e encerrar a assinatura pelo painel do WaPilot. A autorização original perde a capacidade de renovar a assinatura encerrada pelo titular.

Novas notificações usam `name: "message.activity"` também nas assinaturas já ativas. O campo `type` identifica `message.received` ou `message.sent`, e `data.direction` identifica `inbound` ou `outbound`. Rotinas que decidem pela direção devem usar `type` ou `data.direction`. Entregas já preparadas preservam seu corpo em novas tentativas. As notificações incluem texto ou legenda integral em `data.text` e os metadados disponíveis. Use `get_message` para consultar mensagens citadas e obter anexos. O limite do corpo JSON é de 256 KiB. O painel informa quando o tamanho impediu uma entrega.

Destinos do canário que ainda usam autenticação bearer mantêm a prévia até a conversão para o formato gerenciado. Cada novo callback inclui `type` e `data.direction`. Para listas de conversas, a cobertura é de entrada até a conversão quando `filter.events` é omitido ou contém as duas direções. A seleção de uma única direção é respeitada. Com `"all"`, o modo bearer entrega somente prévias de saída. A resposta informa o filtro efetivo e a renovação usa o filtro solicitado originalmente.
