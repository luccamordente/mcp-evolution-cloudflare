# Implementar feedback pelo MCP

O usuário pode enviar uma sugestão, um relato de problema ou outro comentário à equipe do WaPilot durante uma conversa. O agente oferece essa opção quando uma funcionalidade ausente impede o objetivo e pede aprovação do texto antes de enviar.

## 1. Definir o contrato e orientar o agente

Registre `submit_feedback` no catálogo compartilhado em `src/lib/mcp.ts`, com o título **Send feedback to WaPilot**. Use o schema para expor estes campos obrigatórios.

| Campo | Validação |
| --- | --- |
| `category` | `feature_request`, `bug_report` ou `general`. |
| `message` | Texto entre 1 e 2.000 caracteres após remover espaços das extremidades. |
| `idempotencyKey` | UUID gerado pelo cliente para o envio aprovado. Reutilize a chave e os mesmos argumentos se precisar repetir essa chamada. |

Rejeite campos desconhecidos. A ferramenta recebe apenas os campos acima e usa a identidade já autenticada. Marque-a como uma escrita aditiva e idempotente para chamadas com os mesmos argumentos.

Acrescente esta orientação às instruções do servidor, publicadas em `server/discover`.

> If the user needs a feature WaPilot does not support, explain the limitation, share a workaround if available, and offer once to send a feature request. For permission, connection, or temporary errors, follow the tool's recovery guidance. If the user asks to send feedback at any time, use submit_feedback after they approve the text.

Inclua esta orientação na descrição de `submit_feedback`, acessível também aos clientes que consultam apenas `tools/list`.

> Send a feature request, bug report, or other feedback to the WaPilot team. Show the user the exact text to send and wait for approval. If the user explicitly asks to send suitable text they already supplied, use it directly. For a feature request, describe what the user wanted to accomplish. For a bug, summarize what they expected and what happened. Leave out WhatsApp message contents, contact details, attachments, credentials, and raw logs. Tell the user their feedback was sent only after WaPilot returns a feedback ID.

Trate a aprovação como parte da interação com o cliente. O servidor valida a chamada e a identidade do usuário. A confirmação no chat cabe ao cliente, que pode usar seu próprio diálogo de aprovação.

## 2. Aplicar a autorização e persistir o envio

1. Inclua `submit_feedback` em `WRITE_TOOLS` e use a verificação `canWrite` no handler. Exija `mcp:write` também no stdio local, pelas permissões configuradas do processo. Ajuste o texto de consentimento e a resposta de escopo insuficiente para mencionar feedback do WaPilot. Use o usuário D1 ativo retornado por `ensureUser`, sem resolver conexão ou consultar o WhatsApp.
2. Adicione uma migration para a tabela `product_feedback`. Guarde `id`, `user_id`, `category`, `message`, `idempotency_key`, `created_at` e `expires_at`. Use uma FK para `users.id` com remoção em cascata, uma restrição única em `(user_id, idempotency_key)` e um índice em `expires_at`. Faça a inserção condicional ao usuário continuar ativo no momento da escrita.
3. Use a restrição única para resolver chamadas simultâneas. Se a chave já existir para o usuário, compare a categoria e o texto normalizado. Para os mesmos dados, devolva o ID existente. Se os dados divergirem, retorne um erro de conflito sem alterar o envio original. A deduplicação vale enquanto o registro existir.
4. Após persistir o envio, devolva `{ data: { feedbackId, status: "submitted" } }` em `structuredContent` e no conteúdo textual serializado, como no restante do catálogo. Para falhas tratadas pela ferramenta, use o envelope `data.error` e uma mensagem segura. O SDK MCP rejeita argumentos inválidos com um erro textual antes de chamar a ferramenta. Se o resultado da escrita for incerto, a orientação de recuperação deve preservar a chave e os argumentos originais. Mantenha o texto fora de logs, auditoria e respostas.

Adote **90 dias de retenção como padrão inicial**. Após esse prazo, remova as linhas pela limpeza agendada do Worker. Durante a retenção, a equipe consulta os envios pelo acesso operacional restrito ao D1. A desativação bloqueia novos envios e os registros existentes expiram no prazo original. Documente o acesso operacional e a retenção em `docs/ARCHITECTURE.md` e `docs/DEPLOY.md`. A referência em `docs/TOOLS.md` deve explicar o envio, a chave e o resultado.

## 3. Verificar o fluxo antes de publicar

1. Atualize a lista esperada de ferramentas em `test/mcp-api.test.ts` e verifique as instruções de `server/discover` e a descrição de `tools/list`. Exercite `tools/call` no Worker com as fixtures de `test/mcp-compatibility.test.ts` e `test/identity-authorization.test.ts`. Confirme que o OAuth recusa bearer sem `mcp:write` e usuário D1 desativado. Verifique o envio com usuário ativo e sem conexão cadastrada via HTTP e em `test/stdio.test.ts`.
2. Confira a linha gravada no D1 e a referência devolvida ao usuário. Cubra texto vazio ou acima do limite, categoria inválida, campo desconhecido, falha de persistência e limpeza por expiração. Prove que chamadas simultâneas com a mesma chave geram uma linha, que a repetição devolve a mesma referência e que argumentos divergentes entram em conflito. Use a mesma chave com duas contas para confirmar o isolamento.
3. Em um cliente MCP usado pelo WaPilot, tente uma tarefa sem ferramenta correspondente. Confirme que o agente oferece feedback, mostra o texto e só chama `submit_feedback` após aprovação. Repita com uma recusa do usuário, um pedido direto de feedback e uma falha temporária de ferramenta. Registre quais clientes receberam as instruções de descoberta e quais apresentaram a oferta.
4. Rode `npm run check` e `npx wrangler deploy --dry-run`. Quando houver autorização para publicar, aplique a migration antes do bundle que anuncia a ferramenta. Repita as verificações de descoberta e envio autorizado no ambiente de destino.

Consulte o contrato de [descoberta MCP](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) e de [ferramentas MCP](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) da revisão fixada no projeto.

## Verificação local

Em 2 de dezembro de 2026, o Codex CLI `0.172.0` usou o stdio e um D1 local com dados sintéticos. O agente ofereceu feedback quando faltou agendamento, mostrou o rascunho sem gravar antes da aprovação e respeitou uma recusa. Enviou um texto aprovado expressamente e recebeu a referência. Quando a busca de contatos devolveu `503`, repetiu a leitura uma vez e informou a falha, sem oferecer feedback.

O teste HTTP verifica as instruções em `server/discover` e a descrição em `tools/list`. A verificação no ambiente de publicação segue o [procedimento de deploy](../DEPLOY.md#feedback-ao-wapilot).
